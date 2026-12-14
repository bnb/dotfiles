// outcomes and learn: the outcomes log and what the learning report makes of it.
import { describe, expect, it } from 'vitest';
import { asLessons, learn, nextLessonNumber } from '../src/learn.ts';
import { newOutcomes, outcomeOf } from '../src/outcomes.ts';
import type { LedgerEvent, Outcome } from '../src/types.ts';
import { config } from './helpers.ts';

const events: LedgerEvent[] = [
	{ ts: '2026-01-01T00:00:00Z', branch: 'a', state: 'building' },
	{ ts: '2026-01-01T01:00:00Z', branch: 'a', state: 'ready-local' },
	{ ts: '2026-01-01T01:00:00Z', branch: 'a', kind: 'predict', data: { jobs: [], cost: 3, conflicts: ['x'], risk: 1, checks: [] } },
	{ ts: '2026-01-01T02:00:00Z', branch: 'a', state: 'pushed', pr: 5 },
	{ ts: '2026-01-01T03:00:00Z', branch: 'a', kind: 'ci', data: { result: 'fail', class: 'budget', link: 'run/1' } },
	{ ts: '2026-01-01T03:30:00Z', branch: 'a', kind: 'ci', data: { result: 'fail' } },
	{ ts: '2026-01-01T04:00:00Z', branch: 'a', kind: 'conflict', data: { files: ['x'] } },
	{ ts: '2026-01-01T05:00:00Z', branch: 'a', state: 'landed' },
	{ ts: '2026-01-01T00:00:00Z', branch: 'b', state: 'building' },
	{ ts: '2026-01-01T00:00:00Z', branch: 'c', state: 'building' },
	{ ts: '2026-01-01T01:00:00Z', branch: 'c', state: 'dropped' },
];

describe('outcomes', () => {
	it('derives times, classes, first-push result and predicted vs actual', () => {
		expect(outcomeOf('a', events)).toEqual({
			branch: 'a',
			pr: 5,
			landed: true,
			predicted: { jobs: [], cost: 3, conflicts: ['x'], risk: 1, checks: [] },
			actualConflicts: ['x'],
			ciRuns: [{ result: 'fail', class: 'budget', link: 'run/1' }, { result: 'fail' }],
			firstPushPassed: false,
			failureClasses: ['budget', 'other', 'conflict'],
			timeInState: { building: 3600, 'ready-local': 3600, pushed: 10800 },
			timeToMerge: 10800,
		});
	});

	it('skips open branches and ones already logged', () => {
		expect(outcomeOf('b', events)).toBeUndefined();
		expect(newOutcomes(events, new Set(['a'])).map((o) => [o.branch, o.landed, o.timeToMerge, o.firstPushPassed])).toEqual([['c', false, undefined, undefined]]);
	});
});

const out = (over: Partial<Outcome>): Outcome => ({ branch: 'x', landed: true, actualConflicts: [], ciRuns: [], failureClasses: [], timeInState: {}, ...over });

describe('learn', () => {
	const c = config({ preflight: [{ id: 'b', kind: 'note', class: 'budget', text: '' }] });

	it('proposes a check for a repeated unchecked class and a lesson for a checked one', () => {
		const outcomes = [
			...[1, 2, 3].map((n) => out({ pr: n, failureClasses: ['screenshots'], firstPushPassed: false, timeToMerge: 3600 * n })),
			...[4, 5, 6].map((n) => out({ pr: n, failureClasses: ['budget'], ciRuns: [{ result: 'fail', link: `run/${n}` }], firstPushPassed: true })),
			out({ pr: 7, failureClasses: ['policy'] }),
		];
		const report = learn(c, outcomes);
		expect(report).toMatchObject({ count: 7, firstPushPassRate: 0.5, medianTimeToMergeHours: 2 });
		expect(report.proposals.map((p) => [p.kind, p.evidence])).toEqual([
			['check', ['#1', '#2', '#3']],
			['lesson', ['run/4', 'run/5', 'run/6']],
		]);
		expect(learn(c, outcomes, 4).proposals).toEqual([]);
	});

	it('nudges weights when conflict predictions miss or cry wolf', () => {
		const p = (conflicts: string[]) => ({ jobs: [], cost: 0, conflicts, risk: 0, checks: [] });
		const missed = [1, 2, 3].map((n) => out({ pr: n, predicted: p([]), actualConflicts: ['f'] }));
		const wolf = [4, 5, 6].map((n) => out({ pr: n, predicted: p(['f']) }));
		const report = learn(c, [...missed, ...wolf]);
		expect(report).toMatchObject({ conflictRecall: 0, conflictPrecision: 0 });
		expect(report.proposals.map((x) => x.what)).toEqual(['risk.hunkOverlap: 3 -> 4.5', 'risk.fileOverlap: 1 -> 0.67']);
		expect(learn(c, []).firstPushPassRate).toBeUndefined();
	});

	it('writes lessons in the lessons.md shape with the next free number', () => {
		expect(nextLessonNumber('## CI\n\n1. **a**\n\n## 161. b\n## 162. c')).toBe(163);
		expect(nextLessonNumber('')).toBe(1);
		expect(asLessons([{ kind: 'lesson', what: 'budget again', why: 'three times', evidence: ['#1'] }], 163)).toBe(
			'## 163. Budget again\nthree times. Evidence: #1. Check: proposed by pr-pipeline\'s learning report, not yet confirmed.'
		);
	});
});
