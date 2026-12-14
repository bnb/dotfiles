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

/** A git ref name from GitHub, kept to characters a branch can safely hold in a shell command. */
export const safeRef = (ref: string): string => ref.replace(/[^A-Za-z0-9._/-]/g, '').slice(0, 120);

/**
 * The fix brief's PR fields. Outside contributors write the title, branch names and even check
 * names, so each is cleaned here, and the template shows them only inside its untrusted block.
 */
export function fixBriefFields(pr: Pr, fix: string): Record<string, string | number> {
	if (!(FIXES as readonly string[]).includes(fix)) throw new Error(`--fix must be one of ${FIXES.join(', ')}`);
	return {
		pr: pr.number,
		fix,
		branch: safeRef(pr.headRefName),
		prBase: safeRef(pr.baseRefName),
		title: oneLine(pr.title, 200),
		failing: pr.failing.map((name) => oneLine(name, 120)).join(', ') || 'none',
	};
}
