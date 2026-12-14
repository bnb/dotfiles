// The checks from the lessons (2026-12-14) and the P1 to P3 fixes that aren't in landing.test.ts.
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { latestReview, loadBacklog, picks, rank } from '../src/backlog.ts';
import { capacity } from '../src/capacity.ts';
import { loadConfig } from '../src/config.ts';
import { Git, run, type Runner } from '../src/git.ts';
import { fold } from '../src/ledger.ts';
import { linearClient } from '../src/linear.ts';
import { liveAgents, liveBuilder, worktrees } from '../src/live.ts';
import { applies, evaluate, facts, runChecks } from '../src/preflight.ts';
import type { BacklogConfig, PreflightCheck } from '../src/types.ts';
import { commit, config, remote, repo } from './helpers.ts';

const umbrella: PreflightCheck = { id: 'fixes', kind: 'fixes-open-children', class: 'policy', pattern: '\\bFixes (LOC-\\d+)' };
const reopenCheck: PreflightCheck = { id: 'reopen', kind: 'merge-ref-ready', class: 'stale-merge-ref' };
const plain = { files: ['a.ts'], messages: [], stacked: false };

describe('when: merged and the push range', () => {
	it('matches merged branches only, and push-range globs against the push files', () => {
		const metadata: PreflightCheck = { id: 'm', kind: 'note', class: 'regen', when: { merged: true }, text: 'x' };
		expect(applies(metadata, plain)).toBe(false);
		expect(applies(metadata, { ...plain, merged: true })).toBe(true);
		const slot: PreflightCheck = { id: 's', kind: 'note', class: 'cross-platform', when: { globs: ['**/*.rs'], range: 'push' }, text: 'x' };
		expect(applies(slot, { ...plain, pushFiles: ['crates/x/lib.rs'] })).toBe(true);
		expect(applies(slot, { ...plain, files: ['lib.rs'], pushFiles: ['a.ts'] })).toBe(false);
		expect(applies(slot, { ...plain, files: ['lib.rs'] })).toBe(true);
	});

	it('sees a merge of main and the files it brought into the push range', () => {
		const git = repo();
		const base = commit(git, { 'a.ts': '1\n' });
		remote(git, 'main', base);
		git.out('checkout', '-q', '-b', 'f');
		remote(git, 'f', commit(git, { 'b.ts': '1\n' }, 'feat: b'));
		git.out('checkout', '-q', 'main');
		remote(git, 'main', commit(git, { 'src/lib.rs': 'fn a() {}\n' }, 'feat: rust'));
		git.out('checkout', '-q', 'f');
		expect(facts(git, 'origin/main', 'HEAD', 'main')).toMatchObject({ merged: false, pushFiles: [] });
		git.out('merge', '-q', '--no-ff', '--no-edit', 'origin/main');
		const f = facts(git, 'origin/main', 'HEAD', 'main', { vars: { title: 'feat: b' } });
		expect(f).toMatchObject({ files: ['b.ts'], pushFiles: ['src/lib.rs'], merged: true, vars: { base: 'origin/main', title: 'feat: b' } });
		git.out('checkout', '-q', '-b', 'unpushed');
		expect(facts(git, 'origin/main', 'HEAD', 'main').pushFiles).toEqual(['b.ts']);
	});
});

describe('run placeholders and stdin', () => {
	const lint: PreflightCheck = { id: 'title', kind: 'run', class: 'policy', command: ['grep', '-q', '^feat'], stdin: '{title}' };
	const from: PreflightCheck = { id: 'from', kind: 'run', class: 'policy', command: ['git', 'rev-parse', '{base}'] };

	it('fills the command and stdin, and waits for a value it lacks', () => {
		const [waiting] = evaluate([lint], plain);
		expect(waiting).toMatchObject({ status: 'todo', detail: 'grep -q ^feat (needs --title)' });
		expect(waiting?.command).toBeUndefined();
		expect(evaluate([from], { ...plain, vars: { base: 'origin/x' } })[0]).toMatchObject({ command: ['git', 'rev-parse', 'origin/x'] });
		const note: PreflightCheck = { id: 'n', kind: 'note', class: 'stacked', text: 'diff from {base}' };
		expect(evaluate([note], { ...plain, vars: { base: 'origin/x' } })[0]?.detail).toBe('diff from origin/x');
	});

	it('pipes stdin to the command, so a bad title fails', async () => {
		const git = repo();
		commit(git, { 'a.ts': '1\n' });
		const check = async (title: string) =>
			(await runChecks([lint], evaluate([lint], { ...plain, vars: { title } }), git, { heavy: false }))[0]?.status;
		expect(await check('feat: ok')).toBe('pass');
		expect(await check('Fix: Capital')).toBe('fail');
		expect((await runChecks([lint], evaluate([lint], plain), git, { heavy: false }))[0]?.status).toBe('todo');
	});
});

describe('fixes-open-children', () => {
	const git = new Git('/nonexistent');
	const children = (open: Record<string, string[]>) => async (ids: string[]) => new Map(ids.map((id) => [id, open[id] ?? []]));

	it('passes without a closing keyword and collects ids from the body and commits', async () => {
		expect(evaluate([umbrella], plain)[0]?.status).toBe('pass');
		await expect(runChecks([umbrella], evaluate([umbrella], plain), git, { heavy: false })).resolves.toMatchObject([{ status: 'pass' }]);
		const f = { ...plain, body: 'Fixes LOC-1\nPart of LOC-9', messages: ['fix: x\n\nFixes LOC-2', 'Fixes LOC-1'] };
		expect(evaluate([umbrella], f)[0]).toMatchObject({ status: 'todo', ids: ['LOC-1', 'LOC-2'] });
	});

	it('refuses an umbrella with open children and suggests Part of', async () => {
		const results = evaluate([umbrella], { ...plain, body: 'Fixes LOC-1 and Fixes LOC-2' });
		const [bad] = await runChecks([umbrella], results, git, { heavy: false, openChildren: children({ 'LOC-1': ['LOC-3'] }) });
		expect(bad).toMatchObject({ status: 'fail', detail: 'LOC-1 has open children LOC-3: write "Part of LOC-1"' });
		const [ok] = await runChecks([umbrella], results, git, { heavy: false, openChildren: children({}) });
		expect(ok?.status).toBe('pass');
		const [noKey] = await runChecks([umbrella], results, git, { heavy: false });
		expect(noKey).toMatchObject({ status: 'todo', detail: expect.stringMatching(/LINEAR_API_KEY/) });
	});

	it('reads open children from Linear, with the key only in the header', async () => {
		const sent: RequestInit[] = [];
		const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
		const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
			sent.push(init ?? {});
			const nodes = [
				{ identifier: 'LOC-3', state: { type: 'started' } },
				{ identifier: 'LOC-4', state: { type: 'completed' } },
				{ identifier: 'LOC-5', state: { type: 'canceled' } },
			];
			return reply({ data: { issue: { children: { nodes } } } });
		}) as typeof fetch;
		expect(await linearClient('secret', fake)(['LOC-1'])).toEqual(new Map([['LOC-1', ['LOC-3']]]));
		expect(sent[0]?.headers).toMatchObject({ Authorization: 'secret' });
		expect(String(sent[0]?.body)).not.toContain('secret');
		const missing = (async () => reply({ data: { issue: null }, errors: [{ message: 'not found' }] })) as typeof fetch;
		await expect(linearClient('secret', missing)(['LOC-9'])).rejects.toThrow(/LOC-9: 200 not found/);
	});
});

describe('merge-ref-ready', () => {
	it('is skipped unless a reopen is planned', () => {
		expect(evaluate([reopenCheck], plain)[0]?.status).toBe('skipped');
	});

	it('passes only once the merge ref sits on the main commit', async () => {
		const real = repo();
		const old = commit(real, { 'a.ts': '1\n' });
		const fresh = commit(real, { 'a.ts': '2\n' });
		real.out('checkout', '-q', '-b', 'pr', old);
		const head = commit(real, { 'b.ts': '1\n' });
		const mergeOn = (base: string) => real.out('commit-tree', `${head}^{tree}`, '-p', base, '-p', head, '-m', 'merge').trim();
		const check = async (mergeSha: string, ok = true) => {
			const exec: Runner = (cmd, args, cwd, input) =>
				cmd === 'gh' ? { status: ok ? 0 : 1, stdout: ok ? `${mergeSha}\n` : '', stderr: '' } : args[0] === 'fetch' ? { status: 0, stdout: '', stderr: '' } : run(cmd, args, cwd, input);
			const git = new Git(real.dir, exec);
			const reopen = { pr: 7, mainCommit: fresh };
			const [result] = await runChecks([reopenCheck], evaluate([reopenCheck], { ...plain, reopen }), git, { heavy: false, repo: 'o/r', reopen });
			return result;
		};
		expect((await check(mergeOn(fresh)))?.status).toBe('pass');
		expect(await check(mergeOn(old))).toMatchObject({ status: 'fail', detail: expect.stringMatching(/older main/) });
		expect(await check('', false)).toMatchObject({ status: 'fail', detail: expect.stringMatching(/no merge_commit_sha for #7/) });
		const reopen = { pr: 7, mainCommit: fresh };
		const [noRepo] = await runChecks([reopenCheck], evaluate([reopenCheck], { ...plain, reopen }), real, { heavy: false });
		expect(noRepo?.status).toBe('todo');
	});
});

describe('backlog picks', () => {
	const review = '## Plan changes\n\n1. LOC-99 moved\n\n## Next picks\n\n1. LOC-3: after #870, and 2 h of CI.\n2. LOC-1, then 40 and 50.\n\nHeld: LOC-8.\n\n## Notes\n1. LOC-7\n';
	const backlog: BacklogConfig = { kind: 'jsonl', path: '', idField: 'id', titleField: 'title', where: {}, rankBy: [{ field: 'wave' }], briefFields: [] };

	it('reads ids from the numbered next picks only, with bare numbers after an id', () => {
		expect(picks(review, 'Next picks')).toEqual(['LOC-3', 'LOC-1', 'LOC-40', 'LOC-50']);
		expect(picks(review, 'Missing')).toEqual([]);
	});

	it('ranks picks first in their order, then the rest by the rank keys', () => {
		const items = ['LOC-1', 'LOC-2', 'LOC-3', 'LOC-6', 'LOC-7'].map((id, i) => ({ id, wave: Math.min(i, 3) }));
		expect(rank(backlog, items, ['LOC-3', 'LOC-1']).map((i) => i.id)).toEqual(['LOC-3', 'LOC-1', 'LOC-2', 'LOC-6', 'LOC-7']);
	});

	it('loads the newest review in the folder', () => {
		const dir = mkdtempSync(join(tmpdir(), 'pr-pipeline-reviews-'));
		writeFileSync(join(dir, 'old.md'), '## Next picks\n\n1. LOC-2\n');
		utimesSync(join(dir, 'old.md'), 1, 1);
		writeFileSync(join(dir, 'new.md'), review);
		writeFileSync(join(dir, 'notes.txt'), '');
		expect(latestReview(dir)).toBe(join(dir, 'new.md'));
		const plan = join(dir, 'plan.jsonl');
		writeFileSync(plan, '{"id":"LOC-2","wave":0}\n{"id":"LOC-1","wave":1}\n');
		const loaded = loadBacklog({ ...backlog, path: plan, picks: { dir, heading: 'Next picks' } });
		expect(loaded.map((i) => i.id)).toEqual(['LOC-1', 'LOC-2']);
	});
});

describe('live builders', () => {
	it('counts only building branches whose session runs or whose worktree has an agent', () => {
		const git = repo();
		commit(git, { 'a.ts': '1\n' });
		const tree = mkdtempSync(join(tmpdir(), 'pr-pipeline-tree-'));
		git.out('worktree', 'add', '-q', '-b', 'b-tree', join(tree, 'w'));
		const trees = worktrees(git);
		expect(trees.get('b-tree')).toMatch(/\/w$/);
		const at = '2026-01-01T00:00:00Z';
		const branches = fold([
			{ ts: at, branch: 'b-session', state: 'building', data: { session: 's1' } },
			{ ts: at, branch: 'b-tree', state: 'building' },
			{ ts: at, branch: 'b-dead', state: 'building', data: { session: 'gone' } },
			{ ts: at, branch: 'b-dead', state: 'blocked', reason: 'waits' },
		]);
		expect(branches.get('b-dead')?.session).toBe('gone');
		const agents = [
			{ id: 'a1', sessionId: 's1', cwd: '/elsewhere' },
			{ id: 'a2', sessionId: 's2', cwd: `${trees.get('b-tree')}/apps` },
		];
		const live = liveBuilder(agents, trees);
		const opts = { slow: false, heavyInUse: 0 };
		expect(capacity(config(), branches.values(), 100, opts).streams).toBe(3);
		expect(capacity(config(), branches.values(), 100, { ...opts, live }).streams).toBe(2);
		expect(capacity(config(), branches.values(), 100, { ...opts, live: liveBuilder([], trees) }).streams).toBe(0);
	});

	it('reads agents from claude agents --json', () => {
		const ok: Runner = () => ({ status: 0, stdout: '[{"id":"a","sessionId":"s","cwd":"/x","state":"blocked"}]', stderr: '' });
		expect(liveAgents(ok)).toEqual([{ id: 'a', sessionId: 's', cwd: '/x', state: 'blocked' }]);
		expect(() => liveAgents(() => ({ status: 1, stdout: '', stderr: 'no' }))).toThrow(/claude agents --json: no/);
	});
});

describe('the localnetwork config', () => {
	const { preflight } = loadConfig(join(import.meta.dirname, '../../repos/localnetwork.json'));
	const live = (f: Parameters<typeof evaluate>[1]) =>
		evaluate(preflight, f)
			.filter((r) => r.status !== 'skipped')
			.map((r) => r.id);

	it('runs the lessons checks where their lessons say', () => {
		const merged = live({ ...plain, files: ['apps/web/x.ts'], pushFiles: ['fuzz/Cargo.lock'], merged: true });
		expect(merged).toEqual(expect.arrayContaining(['cargo-metadata-root', 'cargo-metadata-fuzz', 'windows-clippy', 'patch-coverage-web', 'commitlint-commits']));
		const stacked = live({ ...plain, files: ['pnpm-lock.yaml', 'lexicons/a.json'], stacked: true });
		expect(stacked).toEqual(expect.arrayContaining(['verify-changed-stacked', 'happyview-project', 'pnpm-dedupe', 'pnpm-audit']));
		expect(stacked).not.toEqual(expect.arrayContaining(['verify-changed']));
		expect(live(plain)).not.toEqual(expect.arrayContaining(['cargo-metadata-root', 'windows-clippy', 'pnpm-audit', 'merge-ref-ready']));
		const [fixes] = evaluate(preflight.filter((c) => c.id === 'fixes-umbrella'), { ...plain, body: 'Fixes LOC-12\ncloses: LOC-13\nPart of LOC-14' });
		expect(fixes?.ids).toEqual(['LOC-12', 'LOC-13']);
	});
});
