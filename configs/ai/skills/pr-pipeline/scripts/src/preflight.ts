import picomatch from 'picomatch';
import type { Git } from './git.ts';
import type { FailureClass, PreflightCheck } from './types.ts';

export interface BranchFacts {
	/** What the branch changes from where it left its base. */
	files: string[];
	/** What a push sends: the diff from the branch's remote head, which includes main's files after a merge. */
	pushFiles?: string[];
	messages: string[];
	stacked: boolean;
	/** The branch holds a merge commit (a merge of main or of a lower layer). */
	merged?: boolean;
	/** Placeholder values for `run` commands and notes: `{base}`, `{mergeBase}`, `{title}`, `{body}`. */
	vars?: Record<string, string | undefined>;
	/** The planned PR body, for `fixes-open-children`. */
	body?: string;
	/** A close and reopen being planned: the main commit the new merge ref must sit on. */
	reopen?: { pr: number; mainCommit: string };
}

export interface CheckResult {
	id: string;
	class: FailureClass;
	status: 'pass' | 'fail' | 'todo' | 'skipped';
	detail: string;
	source?: string;
	/** A `run` check's command with its placeholders filled. */
	command?: string[];
	stdin?: string;
	/** Issue ids a `fixes-open-children` check still has to look up. */
	ids?: string[];
}

export function applies(check: PreflightCheck, facts: BranchFacts): boolean {
	const when = check.when;
	if (!when) return true;
	if (when.stacked !== undefined && when.stacked !== facts.stacked) return false;
	if (when.merged !== undefined && when.merged !== !!facts.merged) return false;
	if (!when.globs) return true;
	const isMatch = picomatch(when.globs, { dot: true });
	const files = when.range === 'push' ? (facts.pushFiles ?? facts.files) : facts.files;
	return files.some((f) => isMatch(f));
}

const TRAILER = /^([A-Za-z][\w-]*):\s/;

/**
 * Git reads trailers from a message's last paragraph only. A trailer line in an earlier paragraph
 * (a blank line before Co-Authored-By, say) is plain text, and the tool that wanted it sees nothing.
 */
export function misplacedTrailers(message: string, names: string[]): string[] {
	const paragraphs = message.trim().split(/\n\s*\n/);
	return paragraphs
		.slice(0, -1)
		.flatMap((p) => p.split('\n'))
		.map((line) => TRAILER.exec(line)?.[1])
		.filter((name): name is string => !!name && names.includes(name));
}

/** Fills `{name}` placeholders, and lists the ones with no value. */
function fillVars(text: string, vars: Record<string, string | undefined>, missing: Set<string>): string {
	return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
		const value = vars[name];
		if (value === undefined) missing.add(name);
		return value ?? whole;
	});
}

/** Checks that need no command or lookup. `run`, `fixes-open-children` and `merge-ref-ready` come back as todo. */
export function evaluate(checks: PreflightCheck[], facts: BranchFacts): CheckResult[] {
	const vars = facts.vars ?? {};
	return checks.map((check): CheckResult => {
		const base = { id: check.id, class: check.class, source: check.source };
		if (!applies(check, facts)) return { ...base, status: 'skipped', detail: 'not touched' };
		switch (check.kind) {
			case 'trailer-last-paragraph': {
				const bad = facts.messages.flatMap((m) => misplacedTrailers(m, check.trailers));
				return bad.length
					? { ...base, status: 'fail', detail: `${bad.join(', ')} outside the last paragraph, so git ignores it` }
					: { ...base, status: 'pass', detail: 'trailers in place' };
			}
			case 'paired-change': {
				const isMatch = picomatch(check.require, { dot: true });
				return facts.files.some((f) => isMatch(f))
					? { ...base, status: 'pass', detail: 'paired files changed too' }
					: { ...base, status: 'fail', detail: `expected a change in ${check.require.join(', ')} too` };
			}
			case 'note':
				return { ...base, status: 'todo', detail: fillVars(check.text, vars, new Set()) };
			case 'run': {
				const missing = new Set<string>();
				const command = check.command.map((arg) => fillVars(arg, vars, missing));
				const stdin = check.stdin === undefined ? undefined : fillVars(check.stdin, vars, missing);
				const detail = command.join(' ');
				if (missing.size) return { ...base, status: 'todo', detail: `${detail} (needs --${[...missing].join(', --')})` };
				return { ...base, status: 'todo', detail, command, stdin };
			}
			case 'fixes-open-children': {
				const pattern = new RegExp(check.pattern, 'g');
				const texts = [facts.body ?? '', ...facts.messages];
				const ids = [...new Set(texts.flatMap((t) => [...t.matchAll(pattern)].map((m) => m[1] ?? '')))].filter(Boolean);
				if (!ids.length) return { ...base, status: 'pass', detail: 'no closing keyword' };
				return { ...base, status: 'todo', detail: `closes ${ids.join(', ')}: check their children`, ids };
			}
			case 'merge-ref-ready':
				return facts.reopen
					? { ...base, status: 'todo', detail: `#${facts.reopen.pr}'s merge ref must sit on ${facts.reopen.mainCommit}` }
					: { ...base, status: 'skipped', detail: 'not reopening' };
		}
	});
}

export interface RunOptions {
	heavy: boolean;
	/** Open child issue ids per issue id, for `fixes-open-children` (linear.ts). */
	openChildren?: (ids: string[]) => Promise<Map<string, string[]>>;
	/** owner/repo, for `merge-ref-ready`. */
	repo?: string;
	reopen?: BranchFacts['reopen'];
}

/** The commit a PR's merge ref sits on, after fetching it, or why it can't tell. */
function mergeRefParent(worktree: Git, repo: string, pr: number): string {
	const res = worktree.exec('gh', ['api', `repos/${repo}/pulls/${pr}`, '--jq', '.merge_commit_sha'], worktree.dir);
	const sha = res.stdout.trim();
	if (res.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`no merge_commit_sha for #${pr} yet: ${res.stderr.trim() || 'null'}`);
	worktree.out('fetch', '--quiet', 'origin', `+refs/pull/${pr}/merge`);
	return `${sha}^1`;
}

/**
 * Runs what evaluate left as todo, in the branch's worktree. Heavy ones are left as todo unless
 * `heavy` is set: they need a slot from the coordinator (heavy-slots skill).
 */
export async function runChecks(
	checks: PreflightCheck[],
	results: CheckResult[],
	worktree: Git,
	opts: RunOptions
): Promise<CheckResult[]> {
	const done: CheckResult[] = [];
	for (const result of results) {
		const check = checks.find((c) => c.id === result.id);
		if (result.status !== 'todo' || !check) {
			done.push(result);
			continue;
		}
		done.push(await runOne(check, result, worktree, opts));
	}
	return done;
}

async function runOne(check: PreflightCheck, result: CheckResult, worktree: Git, opts: RunOptions): Promise<CheckResult> {
	if (check.kind === 'fixes-open-children') {
		if (!opts.openChildren) return { ...result, detail: `${result.detail} (no Linear client: set LINEAR_API_KEY)` };
		const open = await opts.openChildren(result.ids ?? []);
		const umbrellas = [...open].filter(([, children]) => children.length);
		if (!umbrellas.length) return { ...result, status: 'pass', detail: `${(result.ids ?? []).join(', ')} have no open children` };
		const why = umbrellas.map(([id, children]) => `${id} has open children ${children.join(', ')}: write "Part of ${id}"`);
		return { ...result, status: 'fail', detail: why.join('; ') };
	}
	if (check.kind === 'merge-ref-ready') {
		if (!opts.repo || !opts.reopen) return result;
		const { pr, mainCommit } = opts.reopen;
		try {
			const parent = mergeRefParent(worktree, opts.repo, pr);
			return worktree.isAncestor(mainCommit, parent)
				? { ...result, status: 'pass', detail: `#${pr}'s merge ref includes ${mainCommit}` }
				: { ...result, status: 'fail', detail: `#${pr}'s merge ref is still on an older main: wait before closing and reopening` };
		} catch (error) {
			return { ...result, status: 'fail', detail: String(error) };
		}
	}
	if (check.kind !== 'run' || !result.command) return result;
	if (check.heavy && !opts.heavy) return { ...result, detail: `${result.detail} (heavy: needs a slot)` };
	const [cmd = '', ...args] = result.command;
	const res = worktree.exec(cmd, args, worktree.dir, result.stdin);
	if (res.status !== 0)
		return { ...result, status: 'fail', detail: `${result.detail}: exit ${res.status}\n${(res.stderr || res.stdout).slice(-800)}` };
	if (check.expectClean && !worktree.isClean())
		return { ...result, status: 'fail', detail: `${result.detail} changed files: commit the regenerated output` };
	return { ...result, status: 'pass' };
}

export function facts(git: Git, base: string, head: string, repoBase: string, extra: Partial<BranchFacts> = {}): BranchFacts {
	const mergeBase = git.mergeBase(base, head);
	const files = git.changedFiles(base, head);
	const branch = git.out('branch', '--show-current').trim();
	const pushed = branch && git.exec('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], git.dir).status === 0;
	return {
		files,
		pushFiles: pushed ? git.out('diff', '--name-only', `origin/${branch}`, head).split('\n').filter(Boolean) : files,
		messages: git.messages(mergeBase, head),
		stacked: base.replace(/^origin\//, '') !== repoBase,
		merged: git.out('rev-list', '--merges', '--count', `${mergeBase}..${head}`).trim() !== '0',
		...extra,
		vars: { base, mergeBase, ...extra.vars },
	};
}
