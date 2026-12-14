import { describe, expect, it } from 'vitest';
import { Git, type Runner, run } from '../src/git.ts';
import { beat, check, heartbeatAge, readSeen, writeSeen } from '../src/landing.ts';
import { localReady, staleRefs } from '../src/local.ts';
import { commit, config, lines, pr, remote, repo } from './helpers.ts';

/** A repo where main changed line 5 after `clash` and `clean` forked, and `queued` is in the queue. */
function world() {
	const git = repo();
	const fork = commit(git, { 'a.txt': lines(40) });
	for (const [name, files] of [
		['clash', { 'a.txt': lines(40).replace('line 5\n', 'line 5 clash\n') }],
		['clean', { 'b.txt': 'new\n' }],
		['queued', { 'b.txt': 'other\n' }],
	] as const) {
		git.out('checkout', '-q', '-b', name, fork);
		remote(git, name, commit(git, files));
	}
	git.out('checkout', '-q', 'main');
	remote(git, 'main', commit(git, { 'a.txt': lines(40).replace('line 5\n', 'line 5 main\n') }));
	return git;
}

describe('landing check', () => {
	const c = config();
	const snap = (git: Git, queue: number[]) => ({
		mainSha: git.sha('origin/main'),
		queue,
		prs: [pr({ number: 1, headRefName: 'clash' }), pr({ number: 2, headRefName: 'clean' }), pr({ number: 3, headRefName: 'queued' }), pr({ number: 4, isDraft: true })],
	});

	it('rechecks against main and main plus the queue through coord, and records what changed', () => {
		const git = world();
		const coordCalls: string[][] = [];
		// coord is Tierney's CLI; stand in for it, and pass git through to the real thing.
		const exec: Runner = (cmd, args, cwd) => {
			if (cmd !== 'coord') return run(cmd, args, cwd);
			coordCalls.push(args);
			const label = (args.at(-1) ?? '').split('=')[0] ?? '';
			return { status: 0, stdout: JSON.stringify({ chain: [{ label: '#3', landed: true }, { label, landed: false, conflicts: ['b.txt'] }] }), stderr: '' };
		};
		const g = new Git(git.dir, exec);
		const pass = check(c, g, snap(git, [3]), undefined);
		expect(pass.moved).toBe(true);
		expect(pass.conflicts.get(1)).toEqual(['a.txt']);
		expect(pass.queueConflicts.get(2)).toEqual(['b.txt']);
		expect(coordCalls).toHaveLength(1);
		expect(pass.changed.map((x) => [x.pr.number, x.files])).toEqual([
			[1, ['a.txt']],
			[2, ['b.txt']],
		]);
		expect(pass.risk.get(1)).toBeGreaterThan(pass.risk.get(2) ?? 0);

		// Same main, same queue: nothing to do unless forced, and nothing changed when forced.
		const quiet = check(c, g, snap(git, [3]), pass.seen);
		expect([quiet.moved, quiet.conflicts.size]).toEqual([false, 0]);
		expect(check(c, g, snap(git, [3]), pass.seen, { force: true }).changed).toEqual([]);
	});

	it('keeps seen state and a heartbeat on disk', () => {
		expect(readSeen(c)).toBeUndefined();
		expect(heartbeatAge(c)).toBeUndefined();
		writeSeen(c, { mainSha: 'a', queue: [1], conflicts: {} });
		expect(readSeen(c)).toEqual({ mainSha: 'a', queue: [1], conflicts: {} });
		const then = new Date(Date.now() - 700_000);
		beat(c, then);
		expect(heartbeatAge(c)).toBeGreaterThanOrEqual(699);
		beat(c);
		expect(heartbeatAge(c)).toBeLessThan(5);
	});
});

describe('local ready branches', () => {
	it('lists branches with commits no remote has, not pushed PR heads or pushed work without an upstream', () => {
		const git = world();
		git.out('checkout', '-q', '-b', 'mine', 'origin/clash');
		commit(git, { 'c.txt': 'c\n' });
		git.out('checkout', '-q', '-b', 'tracked', 'origin/clean');
		git.out('branch', '-q', '--set-upstream-to', 'origin/clean');
		commit(git, { 'd.txt': 'd\n' });
		git.out('branch', '-q', '--track', 'synced', 'origin/queued');
		git.out('checkout', '-q', 'main');
		const ready = localReady(git, config(), { mainSha: '', queue: [], prs: [pr({ number: 2, headRefOid: git.sha('clean') })] });
		expect(ready.map((r) => [r.branch, r.conflicts, r.files])).toEqual(
			expect.arrayContaining([
				['mine', ['a.txt'], ['a.txt', 'c.txt']],
				['tracked', [], ['b.txt', 'd.txt']],
			])
		);
		// queued has no upstream setting, but origin/queued holds its one commit (P1, 2026-12-14).
		expect(ready.map((r) => r.branch)).not.toContain('queued');
		expect(ready.map((r) => r.branch)).not.toContain('clean');
		expect(ready.map((r) => r.branch)).not.toContain('synced');
		expect(ready.map((r) => r.branch)).not.toContain('main');
	});

	it('names local refs that only sit behind their origin branch as stale', () => {
		const git = world();
		git.out('branch', '-q', 'old', 'clean~1');
		remote(git, 'old', git.sha('clean'));
		git.out('checkout', '-q', '-b', 'ahead', 'clean');
		commit(git, { 'e.txt': 'e\n' });
		remote(git, 'ahead', git.sha('clean'));
		expect(staleRefs(git, config())).toEqual(['old']);
	});
});
