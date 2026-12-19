import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/gh.ts';
import { run } from '../src/git.ts';
import { type LatencyLine, poll, rlyWait, type Wake, WAKE_EVENTS } from '../src/poll.ts';
import { pr } from './helpers.ts';

const quiet: Snapshot = { mainSha: 'a'.repeat(40), queue: [], prs: [pr({ number: 1 })] };
const moved: Snapshot = { ...quiet, prs: [pr({ number: 1, rollup: 'FAILURE', failing: ['test'] })] };

/** A poll on a fake clock: `wakes` answer each wait in turn (a number is a timeout after that many ms). */
function harness(wakes: Array<Wake | number>, reads: Array<Snapshot | Error>) {
	let now = Date.parse('2026-12-19T00:00:00Z');
	const log = { reads: [] as number[], waits: [] as Array<[string, number]>, sleeps: [] as number[], beats: 0, warnings: [] as string[], latency: [] as LatencyLine[] };
	const run = () =>
		poll(
			{
				read: () => {
					log.reads.push(now);
					const next = reads.shift() ?? quiet;
					if (next instanceof Error) throw next;
					return next;
				},
				wait: (since, timeoutSecs) => {
					log.waits.push([since, timeoutSecs]);
					const wake = wakes.shift() ?? timeoutSecs * 1000;
					if (typeof wake !== 'number') return wake;
					now += wake;
					return undefined;
				},
				sleep: async (ms) => {
					log.sleeps.push(ms);
					now += ms;
				},
				beat: () => log.beats++,
				now: () => now,
				latency: (line) => log.latency.push(line),
				warn: (text) => log.warnings.push(text),
			},
			{ repo: 'o/r', interval: 180, max: 900 }
		);
	return { run, log };
}

describe('poll', () => {
	it('reads once per rly wake, debounced and at least 20 s after the last read', async () => {
		const { run, log } = harness([{ via: 'rly', at: '2026-12-19T00:00:01.250Z' }, 40_000, { via: 'rly', at: '2026-12-19T00:00:59.000Z' }], [quiet, quiet, moved]);
		expect(await run()).toEqual(['#1 100000000 REVIEW_REQUIRED BLOCKED SUCCESS  -> 100000000 REVIEW_REQUIRED BLOCKED FAILURE test']);
		const start = Date.parse('2026-12-19T00:00:00Z');
		// The first wake comes at once, so it waits out the 20 s floor; the second, 40 s later, only the debounce.
		expect(log.sleeps).toEqual([20_000, 5_000]);
		expect(log.reads).toEqual([start, start + 20_000, start + 65_000]);
		expect(log.waits.map(([since]) => since)).toEqual(['1ms', '1ms', '40000ms']);
		expect(log.latency).toEqual([
			{ by: 'pipeline', event: 'pr-state', repo: 'o/r', ref: '#1', github_at: '2026-12-19T00:00:59Z', seen_at: '2026-12-19T00:01:05Z', via: 'rly' },
		]);
		expect(log.beats).toBe(4);
	});

	it('falls back to one read per interval while rly is down, and warns once per reason', async () => {
		const down: Wake = { via: 'gh', why: 'mirror pid 9 is dead' };
		const { run, log } = harness([down, down], [quiet, quiet, moved]);
		expect(await run()).toHaveLength(1);
		expect(log.sleeps).toEqual([180_000, 180_000]);
		expect(log.warnings).toEqual(['rly unavailable, polling every 180 s: mirror pid 9 is dead']);
		// Over gh the latency is bounded by the read before the one that saw it.
		expect(log.latency).toMatchObject([{ via: 'gh', github_at: '2026-12-19T00:03:00Z', seen_at: '2026-12-19T00:06:00Z' }]);
	});

	it('beats through quiet waits and says a full pass is due after max', async () => {
		const { run, log } = harness([], []);
		expect(await run()).toEqual([]);
		expect(log.reads).toHaveLength(1);
		expect(log.waits.map(([, t]) => t)).toEqual([180, 180, 180, 180, 180]);
		expect(log.beats).toBe(6);
	});

	it('keeps waiting from the last good read when a read fails', async () => {
		const wake: Wake = { via: 'rly' };
		const { run, log } = harness([wake, wake], [quiet, new Error('gh api graphql: 502'), moved]);
		expect(await run()).toHaveLength(1);
		expect(log.warnings).toEqual(['Error: gh api graphql: 502']);
		expect(log.waits[1]?.[0]).toBe('20000ms');
		expect(log.latency[0]?.github_at).toBe('2026-12-19T00:00:00Z');
	});
});

describe('rlyWait', () => {
	const dir = mkdtempSync(join(tmpdir(), 'pr-pipeline-rly-'));
	const script = (name: string, body: string) => {
		const file = join(dir, name);
		writeFileSync(file, `#!/bin/sh\necho "$@" > "${file}.args"\n${body}\n`);
		chmodSync(file, 0o755);
		return file;
	};

	it('returns the event time on an rly wake and passes the wake filter and window', () => {
		const file = script('rly', `echo 'event {"seq":5,"at":"2026-12-19T00:00:01.000Z","kind":"pull_request"}'\necho 'live woke'\necho 'via rly'`);
		expect(rlyWait(run, file, 'o/r')('5000ms', 60)).toEqual({ via: 'rly', at: '2026-12-19T00:00:01.000Z' });
		expect(readFileSync(`${file}.args`, 'utf8')).toBe(`-n -c echo woke -s 5000ms o/r * ${WAKE_EVENTS} 60s\n`);
	});

	it('reports the fallback reason, a timeout, and a broken script', () => {
		const down = script('down', `echo 'rly-wait: gh fallback (o/r has no rly webhook)' >&2\necho 'live woke'\necho 'via gh'`);
		expect(rlyWait(run, down, 'o/r')('1ms', 60)).toEqual({ via: 'gh', why: 'o/r has no rly webhook' });
		expect(rlyWait(run, script('timeout', 'exit 124'), 'o/r')('1ms', 60)).toBeUndefined();
		expect(rlyWait(run, script('bad', 'echo nope >&2; exit 2'), 'o/r')('1ms', 60)).toEqual({ via: 'gh', why: 'rly-wait exited 2: nope' });
	});
});
