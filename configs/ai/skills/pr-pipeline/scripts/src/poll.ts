import { changes, type Snapshot } from './gh.ts';
import type { Runner } from './git.ts';

/** What ended a wait: an rly event (`at` is the hub's receive time), or rly can't be used right now. */
export type Wake = { via: 'rly'; at?: string } | { via: 'gh'; why: string };

/** Waits up to `timeoutSecs` for an event after `since` (an rly duration); undefined on timeout. */
export type Wait = (since: string, timeoutSecs: number) => Wake | undefined;

export interface LatencyLine {
	by: 'pipeline';
	event: 'pr-state';
	repo: string;
	ref: string;
	github_at: string;
	seen_at: string;
	via: Wake['via'];
}

export interface PollDeps {
	/** One GraphQL snapshot. */
	read: () => Snapshot;
	wait: Wait;
	sleep: (ms: number) => Promise<unknown>;
	beat: () => void;
	now: () => number;
	latency: (line: LatencyLine) => void;
	warn: (text: string) => void;
}

// A burst of events (a push starts a dozen) settles before the one read it gets.
export const DEBOUNCE_MS = 5_000;
export const MIN_READ_GAP_MS = 20_000;

/**
 * Events that can change a snapshot, in rly-wait.sh's kind[:action[:conclusion]] form so it narrows
 * `rly wait --kind`. A success check_run can't change the rollup or the failing list until its suite
 * completes. That form can't name a branch, so `push` wakes for any branch; PR branches send a
 * pull_request event anyway, and the read floor caps what the rest cost.
 */
export const WAKE_EVENTS = [
	'pull_request',
	'pull_request_review',
	'merge_group',
	'check_run:completed:failure',
	'check_suite:completed',
	'workflow_run:completed',
	'push',
].join(',');

/** `rly wait` through rly-wait.sh, which owns the mirror health rules and says when to fall back. */
export function rlyWait(exec: Runner, script: string, repo: string): Wait {
	return (since, timeoutSecs) => {
		// -c makes it skip its own gh reread; -n leaves the latency line to the poll, which knows what changed.
		const res = exec(script, ['-n', '-c', 'echo woke', '-s', since, repo, '*', WAKE_EVENTS, `${timeoutSecs}s`]);
		if (res.status === 124) return undefined;
		const lines = res.stdout.split('\n');
		if (res.status === 0 && lines.includes('via rly')) {
			const event = lines.find((l) => l.startsWith('event '));
			return { via: 'rly', at: event && (JSON.parse(event.slice('event '.length)) as { at?: string }).at };
		}
		const why = /gh fallback \((.*)\)/.exec(res.stderr)?.[1] ?? `rly-wait exited ${res.status}: ${res.stderr.trim()}`;
		return { via: 'gh', why };
	};
}

const toSeconds = (iso: string) => iso.replace(/\.\d+Z$/, 'Z');

/**
 * Waits for the first change against the snapshot taken at start: one read per rly wake, debounced
 * and at least MIN_READ_GAP_MS apart, or one read every `interval` seconds while rly can't be used.
 * Beats after every wait so the watchdog sees a quiet poll as alive. Returns the changes, or none
 * once `max` seconds pass (a full pass is due).
 */
export async function poll(d: PollDeps, opts: { repo: string; interval: number; max: number }): Promise<string[]> {
	const end = d.now() + opts.max * 1000;
	let readAt = d.now();
	const first = d.read();
	d.beat();
	let fallback = '';
	while (d.now() < end) {
		const chunk = Math.min(opts.interval * 1000, end - d.now());
		// Events since the last read started, so one landing during a read still wakes the next wait.
		const wake = d.wait(`${Math.max(1, d.now() - readAt)}ms`, Math.ceil(chunk / 1000));
		d.beat();
		if (!wake) continue;
		if (wake.via === 'gh') {
			if (wake.why !== fallback) d.warn(`rly unavailable, polling every ${opts.interval} s: ${wake.why}`);
			fallback = wake.why;
			await d.sleep(chunk);
			d.beat();
		} else {
			fallback = '';
			await d.sleep(Math.max(DEBOUNCE_MS, MIN_READ_GAP_MS - (d.now() - readAt)));
		}
		const lastRead = readAt;
		readAt = d.now();
		let next: Snapshot;
		try {
			next = d.read();
		} catch (error) {
			d.warn(String(error));
			readAt = lastRead;
			continue;
		}
		const diff = changes(first, next);
		if (!diff.length) continue;
		// Over gh the change landed some time after the last read, so that's the latency's upper bound.
		const githubAt = toSeconds((wake.via === 'rly' && wake.at) || new Date(lastRead).toISOString());
		const seenAt = toSeconds(new Date(d.now()).toISOString());
		for (const line of diff)
			d.latency({ by: 'pipeline', event: 'pr-state', repo: opts.repo, ref: line.slice(0, line.indexOf(' ')), github_at: githubAt, seen_at: seenAt, via: wake.via });
		return diff;
	}
	return [];
}
