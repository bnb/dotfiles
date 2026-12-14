import { describe, expect, it } from 'vitest';
import { branchRisk, changedLines, overlap, parseHunks, planWithQueue, score } from '../src/risk.ts';
import { commit, lines, remote, repo } from './helpers.ts';

const weights = { conflict: 10, hunkOverlap: 3, fileOverlap: 1, hotFile: 2, perLine: 0.5 };

describe('hunks', () => {
	const diff = [
		'diff --git a/x.ts b/x.ts',
		'--- a/x.ts',
		'+++ b/x.ts',
		'@@ -3,2 +3,2 @@',
		'-old',
		'+new',
		'@@ -10 +10,0 @@',
		'-gone',
		'@@ -20,0 +21 @@',
		'+added',
	].join('\n');

	it('reads old-side ranges, with insertions touching the line they follow', () => {
		expect(parseHunks(diff).get('x.ts')).toEqual([
			[3, 4],
			[10, 10],
			[20, 20],
		]);
		expect(changedLines(diff)).toBe(4);
	});

	it('counts hunks within the slack as overlapping', () => {
		const a = new Map([['x', [[10, 12]] as Array<[number, number]>], ['y', [[1, 1]] as Array<[number, number]>]]);
		const b = new Map([['x', [[15, 16]] as Array<[number, number]>], ['y', [[90, 90]] as Array<[number, number]>]]);
		expect(overlap(a, b, 3)).toEqual({ files: ['x', 'y'], hunkFiles: ['x'] });
		expect(overlap(a, b, 2).hunkFiles).toEqual([]);
	});

	it('weights conflicts, near hunks, plain file overlap, hot files and size', () => {
		const result = score(
			{ conflicts: ['a'], overlap: { files: ['a', 'b', 'c'], hunkFiles: ['a', 'b'] }, files: ['a', 'pnpm-lock.yaml'], lines: 4 },
			weights,
			['pnpm-lock.yaml']
		);
		expect(result.score).toBe(10 + 6 + 1 + 2 + 2);
		expect(result.why).toHaveLength(3);
		expect(score({ conflicts: [], overlap: { files: [], hunkFiles: [] }, files: ['a'], lines: 0 }, weights, []).score).toBe(0);
	});
});

describe('branchRisk on a real repo', () => {
	it('finds the conflict and the near hunk that main landed since the fork', () => {
		const git = repo();
		const fork = commit(git, { 'a.txt': lines(40), 'b.txt': lines(40) });
		git.out('checkout', '-q', '-b', 'feature');
		commit(git, { 'a.txt': lines(40).replace('line 5\n', 'line 5 feature\n'), 'b.txt': lines(40).replace('line 30\n', 'line 30 f\n') });
		git.out('checkout', '-q', 'main');
		const main = commit(git, { 'a.txt': lines(40).replace('line 5\n', 'line 5 main\n'), 'b.txt': lines(40).replace('line 32\n', 'line 32 m\n') });
		remote(git, 'main', main);

		const risk = branchRisk(git, 'feature', 'origin/main', weights, []);
		expect(risk.conflicts).toEqual(['a.txt']);
		expect(risk.overlap.hunkFiles.sort()).toEqual(['a.txt', 'b.txt']);
		expect(git.mergeBase('feature', 'main')).toBe(fork);

		// No movement on main means nothing landed to overlap with.
		expect(branchRisk(git, 'feature', 'feature', weights, [], 'feature').overlap.files).toEqual([]);
	});
});

describe('planWithQueue', () => {
	it('passes the queue before the tracked heads in given order and parses coord\'s JSON', () => {
		const calls: string[][] = [];
		const out = { base: { ref: 'm', sha: 's' }, heads: [], pairs: [], hotFiles: [], chain: [{ label: '#2', landed: false, after: '#1', conflicts: ['f'] }] };
		const plan = planWithQueue((cmd, args) => (calls.push([cmd, ...args]), { status: 0, stdout: JSON.stringify(out), stderr: '' }), '/c', 'origin/main', ['#1=q'], ['#2=h']);
		expect(calls[0]).toEqual(['coord', 'merge-plan', '--repo', '/c', '--base', 'origin/main', '--order', 'given', '--json', '#1=q', '#2=h']);
		expect(plan.chain[0]?.conflicts).toEqual(['f']);
		expect(() => planWithQueue(() => ({ status: 2, stdout: '', stderr: 'boom' }), '/c', 'm', [], [])).toThrow(/boom/);
	});
});
