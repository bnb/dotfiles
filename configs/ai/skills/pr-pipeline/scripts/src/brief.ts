import type { Pr } from './gh.ts';

export const FIXES = ['fix-ci', 'merge-main'] as const;
export type Fix = (typeof FIXES)[number];

/**
 * One line of untrusted text: no control characters or newlines, no angle brackets (so it can't
 * close the template's untrusted block), at most `max` characters.
 */
export const oneLine = (text: string, max: number): string =>
	text
		.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, max);

/**
 * A git ref name from GitHub, returned as is or refused. Rewriting a hostile ref could turn it into
 * a different real branch (`evil;main` into `evilmain`), so anything outside the safe set throws.
 */
export function checkedRef(pr: number, ref: string): string {
	const isSafe =
		/^[A-Za-z0-9._/-]{1,120}$/.test(ref) && !ref.startsWith('-') && !ref.includes('..') && !ref.endsWith('.lock') && !ref.endsWith('/');
	if (!isSafe) throw new Error(`#${pr} has an unsafe branch name ${JSON.stringify(ref.slice(0, 120))}; handle this PR by hand`);
	return ref;
}

/**
 * The fix brief's PR fields. Outside contributors write the title, branch names and even check
 * names, so each is cleaned or checked here, and the template shows them only inside its untrusted
 * block. The builder checks out by PR number, so branch names are only data.
 */
export function fixBriefFields(pr: Pr, fix: string): Record<string, string | number> {
	if (!(FIXES as readonly string[]).includes(fix)) throw new Error(`--fix must be one of ${FIXES.join(', ')}`);
	return {
		pr: pr.number,
		fix,
		branch: checkedRef(pr.number, pr.headRefName),
		prBase: checkedRef(pr.number, pr.baseRefName),
		title: oneLine(pr.title, 200),
		failing: pr.failing.map((name) => oneLine(name, 120)).join(', ') || 'none',
	};
}
