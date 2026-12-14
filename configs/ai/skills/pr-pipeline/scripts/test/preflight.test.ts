import { describe, expect, it } from 'vitest';
import { applies, evaluate, facts, misplacedTrailers, runChecks } from '../src/preflight.ts';
import type { PreflightCheck } from '../src/types.ts';
import { commit, remote, repo } from './helpers.ts';

const checks: PreflightCheck[] = [
	{ id: 'trailer', kind: 'trailer-last-paragraph', class: 'budget', trailers: ['Budget-Raise'], source: 'L2' },
	{ id: 'fuzz-lock', kind: 'paired-change', class: 'regen', when: { globs: ['Cargo.lock'] }, require: ['fuzz/Cargo.lock'] },
	{ id: 'stack', kind: 'note', class: 'stacked', when: { stacked: true }, text: 'no CI on this layer' },
	{ id: 'clippy', kind: 'run', class: 'cross-platform', when: { globs: ['**/*.rs'] }, command: ['true'] },
];

describe('trailers', () => {
	it('flags a trailer a blank line keeps out of the last paragraph', () => {
		const bad = 'fix: x\n\nbody\nBudget-Raise: web +10\n\nCo-Authored-By: a <a@b>';
		expect(misplacedTrailers(bad, ['Budget-Raise'])).toEqual(['Budget-Raise']);
		expect(misplacedTrailers('fix: x\n\nbody\n\nBudget-Raise: web +10\nCo-Authored-By: a', ['Budget-Raise'])).toEqual([]);
	});
});

describe('evaluate', () => {
	it('skips checks whose globs or stacking don\'t apply', () => {
		const f = { files: ['apps/x.ts'], messages: [], stacked: false };
		expect(applies(checks[1] as PreflightCheck, f)).toBe(false);
		expect(applies(checks[2] as PreflightCheck, f)).toBe(false);
		expect(applies({ ...(checks[2] as PreflightCheck), when: { stacked: false } }, f)).toBe(true);
		expect(evaluate(checks, f).map((r) => r.status)).toEqual(['pass', 'skipped', 'skipped', 'skipped']);
	});

	it('fails the misplaced trailer and the unpaired lockfile, and lists the rest as todo', () => {
		const f = { files: ['Cargo.lock', 'a.rs'], messages: ['x\n\nBudget-Raise: a\n\nSigned-off-by: b'], stacked: true };
		expect(evaluate(checks, f).map((r) => [r.id, r.status])).toEqual([
			['trailer', 'fail'],
			['fuzz-lock', 'fail'],
			['stack', 'todo'],
			['clippy', 'todo'],
		]);
		expect(evaluate(checks, { ...f, files: ['Cargo.lock', 'fuzz/Cargo.lock'] })[1]?.status).toBe('pass');
	});
});

describe('runChecks and facts on a real repo', () => {
	it('runs commands, fails a dirty regen, and leaves heavy ones for a slot', async () => {
		const git = repo();
		const base = commit(git, { 'a.rs': 'fn a() {}\n' });
		remote(git, 'main', base);
		git.out('checkout', '-q', '-b', 'f');
		commit(git, { 'a.rs': 'fn b() {}\n' }, 'feat: b\n\nBudget-Raise: x\n\nCo-Authored-By: y');
		const run: PreflightCheck[] = [
			{ id: 'ok', kind: 'run', class: 'policy', command: ['git', 'status'] },
			{ id: 'regen', kind: 'run', class: 'regen', command: ['touch', 'new.txt'], expectClean: true },
			{ id: 'bad', kind: 'run', class: 'policy', command: ['git', 'nope'] },
			{ id: 'heavy', kind: 'run', class: 'coverage', command: ['true'], heavy: true },
			{ id: 'note', kind: 'note', class: 'other', text: 'look' },
		];
		const f = facts(git, 'origin/main', 'HEAD', 'main');
		expect(f).toMatchObject({ files: ['a.rs'], messages: ['feat: b\n\nBudget-Raise: x\n\nCo-Authored-By: y'], stacked: false });
		const results = await runChecks(run, evaluate(run, f), git, { heavy: false });
		expect(results.map((r) => r.status)).toEqual(['pass', 'fail', 'fail', 'todo', 'todo']);
		expect(results[3]?.detail).toMatch(/needs a slot/);
		expect(facts(git, 'origin/main', 'HEAD', 'dev').stacked).toBe(true);
	});
});
