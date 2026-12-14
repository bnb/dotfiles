import type { FailureClass, Outcome, RepoConfig, RiskWeights } from './types.ts';

export interface Proposal {
	kind: 'check' | 'weight' | 'lesson';
	what: string;
	why: string;
	evidence: string[];
}

export interface Report {
	count: number;
	firstPushPassRate?: number;
	medianTimeToMergeHours?: number;
	/** How often a predicted conflict happened, and how often a real one was predicted. */
	conflictPrecision?: number;
	conflictRecall?: number;
	classes: Array<{ class: FailureClass; count: number; checked: boolean }>;
	proposals: Proposal[];
}

const median = (xs: number[]) => {
	if (!xs.length) return undefined;
	const s = xs.toSorted((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	// SAFETY: `s` is non-empty, so both indexes exist.
	return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};
const ratio = (a: number, b: number) => (b ? Math.round((a / b) * 100) / 100 : undefined);
const link = (o: Outcome) => o.ciRuns.find((r) => r.link)?.link ?? (o.pr ? `#${o.pr}` : o.branch);

/**
 * Turns outcomes into numbers and proposals. It never edits the config or lessons: MARVIN reads the
 * proposals, confirms the ones that touch Tierney's rules with them, and applies the rest.
 * `minRepeats` is how many outcomes a pattern needs before it's proposed.
 */
export function learn(config: RepoConfig, outcomes: Outcome[], minRepeats = 3): Report {
	const checkedClasses = new Set(config.preflight.map((c) => c.class));
	const byClass = new Map<FailureClass, Outcome[]>();
	for (const o of outcomes) for (const c of o.failureClasses) byClass.set(c, [...(byClass.get(c) ?? []), o]);

	const classes = [...byClass]
		.map(([cls, list]) => ({ class: cls, count: list.length, checked: checkedClasses.has(cls) }))
		.sort((a, b) => b.count - a.count);

	const proposals: Proposal[] = [];
	for (const { class: cls, count, checked } of classes) {
		if (count < minRepeats) continue;
		const evidence = (byClass.get(cls) ?? []).map(link);
		if (!checked)
			proposals.push({
				kind: 'check',
				what: `add a preflight check for ${cls} failures`,
				why: `${count} PRs failed CI as ${cls} and no preflight check covers that class`,
				evidence,
			});
		else
			proposals.push({
				kind: 'lesson',
				what: `${cls} failures still reach CI despite the ${cls} checks`,
				why: `${count} PRs failed as ${cls} after preflight: the check misses a case, or builders skip it`,
				evidence,
			});
	}

	const predicted = outcomes.filter((o) => o.predicted);
	const said = predicted.filter((o) => o.predicted?.conflicts.length);
	const hit = said.filter((o) => o.actualConflicts.length);
	const real = predicted.filter((o) => o.actualConflicts.length);
	const precision = ratio(hit.length, said.length);
	const recall = ratio(hit.length, real.length);
	const weights = config.risk;
	const nudge = (key: keyof RiskWeights, factor: number, why: string, list: Outcome[]) =>
		proposals.push({
			kind: 'weight',
			what: `risk.${key}: ${weights[key]} -> ${Math.round(weights[key] * factor * 100) / 100}`,
			why,
			evidence: list.map(link),
		});
	const missed = real.filter((o) => !o.predicted?.conflicts.length);
	if (missed.length >= minRepeats && recall !== undefined && recall < 0.7)
		nudge('hunkOverlap', 1.5, `conflict recall ${recall}: ${missed.length} conflicts the merge-tree check didn't foresee`, missed);
	const falseAlarms = said.filter((o) => !o.actualConflicts.length);
	if (falseAlarms.length >= minRepeats && precision !== undefined && precision < 0.5)
		nudge('fileOverlap', 0.67, `conflict precision ${precision}: ${falseAlarms.length} predicted conflicts never happened`, falseAlarms);

	const firstPush = outcomes.filter((o) => o.firstPushPassed !== undefined);
	const ttm = outcomes.flatMap((o) => (o.timeToMerge === undefined ? [] : [o.timeToMerge / 3600]));
	return {
		count: outcomes.length,
		firstPushPassRate: ratio(firstPush.filter((o) => o.firstPushPassed).length, firstPush.length),
		medianTimeToMergeHours: ttm.length ? Math.round((median(ttm) ?? 0) * 10) / 10 : undefined,
		conflictPrecision: precision,
		conflictRecall: recall,
		classes,
		proposals,
	};
}

/** Proposals as lessons.md entries, numbered from `next`, for MARVIN to confirm and append. */
export const asLessons = (proposals: Proposal[], next: number): string =>
	proposals
		.map(
			(p, i) =>
				`## ${next + i}. ${p.what[0]?.toUpperCase()}${p.what.slice(1)}\n${p.why}. Evidence: ${p.evidence.join(', ')}. Check: proposed by pr-pipeline's learning report, not yet confirmed.`
		)
		.join('\n\n');

export const nextLessonNumber = (lessons: string): number =>
	Math.max(0, ...[...lessons.matchAll(/^(?:## )?(\d+)\. /gm)].map((m) => Number(m[1]))) + 1;
