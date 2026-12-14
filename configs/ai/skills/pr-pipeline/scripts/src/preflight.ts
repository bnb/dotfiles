import picomatch from 'picomatch';
import type { Git } from './git.ts';
import type { FailureClass, PreflightCheck } from './types.ts';

export interface BranchFacts {
	files: string[];
	messages: string[];
	stacked: boolean;
}

export interface CheckResult {
	id: string;
	class: FailureClass;
	status: 'pass' | 'fail' | 'todo' | 'skipped';
	detail: string;
	source?: string;
}

export function applies(check: PreflightCheck, facts: BranchFacts): boolean {
	const when = check.when;
	if (!when) return true;
	if (when.stacked !== undefined && when.stacked !== facts.stacked) return false;
	if (!when.globs) return true;
	const isMatch = picomatch(when.globs, { dot: true });
	return facts.files.some((f) => isMatch(f));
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

/** Checks that need no command. `run` checks come back as todo with their command. */
export function evaluate(checks: PreflightCheck[], facts: BranchFacts): CheckResult[] {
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
				return { ...base, status: 'todo', detail: check.text };
			case 'run':
				return { ...base, status: 'todo', detail: check.command.join(' ') };
		}
	});
}

/**
 * Runs the `run` checks that evaluate left as todo, in the branch's worktree. Heavy ones are left
 * as todo unless `heavy` is set: they need a slot from the coordinator (heavy-slots skill).
 */
export function runChecks(
	checks: PreflightCheck[],
	results: CheckResult[],
	worktree: Git,
	opts: { heavy: boolean }
): CheckResult[] {
	return results.map((result) => {
		const check = checks.find((c) => c.id === result.id);
		if (result.status !== 'todo' || check?.kind !== 'run') return result;
		if (check.heavy && !opts.heavy) return { ...result, detail: `${result.detail} (heavy: needs a slot)` };
		const [cmd = '', ...args] = check.command;
		const res = worktree.exec(cmd, args, worktree.dir);
		if (res.status !== 0)
			return { ...result, status: 'fail', detail: `${result.detail}: exit ${res.status}\n${res.stderr.slice(-800)}` };
		if (check.expectClean && !worktree.isClean())
			return { ...result, status: 'fail', detail: `${result.detail} changed files: commit the regenerated output` };
		return { ...result, status: 'pass' };
	});
}

export function facts(git: Git, base: string, head: string, repoBase: string): BranchFacts {
	return {
		files: git.changedFiles(base, head),
		messages: git.messages(git.mergeBase(base, head), head),
		stacked: base.replace(/^origin\//, '') !== repoBase,
	};
}
