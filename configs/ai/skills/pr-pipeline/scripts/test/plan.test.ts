import { describe, expect, it } from 'vitest';
import { changes, parseSnapshot, snapshot } from '../src/gh.ts';
import { decide, plan, renderActions, stacks, tierOf, type PlanInput } from '../src/plan.ts';
import { config, pr } from './helpers.ts';

describe('gh snapshot', () => {
	const raw = {
		data: {
			repository: {
				defaultBranchRef: { target: { oid: 'm1' } },
				mergeQueue: { entries: { nodes: [{ pullRequest: { number: 3 } }] } },
				pullRequests: {
					nodes: [
						{
							...pr({ number: 1 }),
							author: { login: 'ext' },
							commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ name: 'web', conclusion: 'FAILURE' }, { name: 'ok', conclusion: 'SUCCESS' }, {}] } } } }] },
						},
						{ ...pr({ number: 2 }), author: null, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } },
					],
				},
			},
		},
	};

	it('flattens author, rollup and failing checks', () => {
		const snap = parseSnapshot(JSON.stringify(raw));
		expect(snap.mainSha).toBe('m1');
		expect(snap.queue).toEqual([3]);
		expect(snap.prs.map((p) => [p.author, p.rollup, p.failing])).toEqual([
			['ext', 'FAILURE', ['web']],
			['ghost', null, []],
		]);
		const noQueue = structuredClone(raw) as { data: { repository: { mergeQueue: unknown } } };
		noQueue.data.repository.mergeQueue = null;
		expect(parseSnapshot(JSON.stringify(noQueue)).queue).toEqual([]);
	});

	it('makes one GraphQL call and reports what changed', () => {
		const calls: string[][] = [];
		const a = snapshot((cmd, args) => (calls.push([cmd, ...args.slice(0, 2)]), { status: 0, stdout: JSON.stringify(raw), stderr: '' }), 'o/r', 'main');
		expect(calls).toEqual([['gh', 'api', 'graphql']]);
		expect(() => snapshot(() => ({ status: 1, stdout: '', stderr: 'rate' }), 'o/r', 'main')).toThrow(/rate/);
		const b = { mainSha: 'm2', queue: [], prs: [{ ...(a.prs[0] as (typeof a.prs)[0]), reviewDecision: 'APPROVED' }, pr({ number: 9 })] };
		const diff = changes(a, b);
		expect(diff[0]).toBe('main m1 -> m2');
		expect(diff[1]).toBe('queue [3] -> []');
		expect(diff[2]).toMatch(/^#1 .* -> .*APPROVED/);
		expect(diff[3]).toMatch(/^#9 new ->/);
		expect(diff[4]).toBe('#2 closed or merged');
		expect(changes(a, a)).toEqual([]);
	});
});

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
	snapshot: { mainSha: 'm', queue: [], prs: [] },
	conflicts: new Map(),
	queueConflicts: new Map(),
	risk: new Map(),
	front: [],
	readyLocal: [],
	freeStreams: 0,
	backlog: [],
	...over,
});

describe('plan', () => {
	const c = config();

	it('finds stacks bottom first, branches included', () => {
		const prs = [pr({ number: 3, baseRefName: 'b2' }), pr({ number: 1 }), pr({ number: 2, baseRefName: 'b1' }), pr({ number: 5, baseRefName: 'b2' }), pr({ number: 4 })];
		expect(stacks(prs, 'main').map((s) => s.layers.map((l) => l.number))).toEqual([[1, 2, 3, 5]]);
	});

	it('tiers front, system, external and ours', () => {
		expect(tierOf(c, pr({ number: 1 }), [1])).toBe('front');
		expect(tierOf(c, pr({ number: 1, title: 'ci: x' }), [])).toBe('system');
		expect(tierOf(c, pr({ number: 1, author: 'stranger' }), [])).toBe('external');
		expect(tierOf(c, pr({ number: 1, author: 'dependabot[bot]' }), [])).toBe('rest');
	});

	it('decides each PR by how close it is to landing', () => {
		const d = (p: Parameters<typeof pr>[0], over: Partial<PlanInput> = {}) => decide(c, pr(p), input(over)).kind;
		expect(d({ number: 1, isDraft: true })).toBe('hold');
		expect(d({ number: 1, title: 'chore(release): v2' })).toBe('report-release');
		expect(d({ number: 1, mergeStateStatus: 'DIRTY' })).toBe('merge-main');
		expect(d({ number: 1 }, { conflicts: new Map([[1, ['f']]]) })).toBe('merge-main');
		expect(decide(c, pr({ number: 1, rollup: 'FAILURE', failing: ['web', 'CI passed'] }), input()).why).toBe('red on the head: web');
		expect(d({ number: 1, rollup: 'FAILURE' })).toBe('fix-ci');
		expect(d({ number: 1, reviewDecision: 'APPROVED' }, { queueConflicts: new Map([[1, ['f']]]) })).toBe('hold');
		expect(d({ number: 1, reviewDecision: 'APPROVED' })).toBe('queue');
		expect(d({ number: 1, mergeStateStatus: 'UNKNOWN', rollup: 'PENDING' })).toBe('recheck');
		expect(d({ number: 1 })).toBe('ask-approval');
		expect(d({ number: 1, rollup: 'PENDING' })).toBe('hold');
	});

	it('holds upper stack layers, merges them up when below is dirty, and queues the bottom by merge-async', () => {
		const bottom = pr({ number: 1, reviewDecision: 'APPROVED' });
		const top = pr({ number: 2, baseRefName: 'b1' });
		const stack = { layers: [bottom, top] };
		expect(decide(c, top, input(), stack).kind).toBe('hold');
		expect(decide(c, bottom, input(), stack).kind).toBe('queue-stack');
		expect(decide(c, top, input(), { layers: [{ ...bottom, mergeStateStatus: 'DIRTY' }, top] }).kind).toBe('merge-up');
	});

	it('orders by tier, then closeness, then risk and size, and adds pushes and builds', () => {
		const actions = plan(c, input({
			snapshot: {
				mainSha: 'm',
				queue: [9],
				prs: [
					pr({ number: 9, reviewDecision: 'APPROVED', headRefName: 'q' }),
					pr({ number: 6, reviewDecision: 'APPROVED', headRefName: 'bottom', additions: 1 }),
					pr({ number: 7, baseRefName: 'bottom', headRefName: 'upper' }),
					pr({ number: 1, mergeStateStatus: 'DIRTY' }),
					pr({ number: 2, reviewDecision: 'APPROVED', additions: 50 }),
					pr({ number: 3, reviewDecision: 'APPROVED', additions: 5 }),
					pr({ number: 4, author: 'stranger', rollup: 'PENDING' }),
				],
			},
			readyLocal: [
				{ branch: 'local', jobs: 3, risk: 0, size: 1, conflicts: [] },
				{ branch: 'q', jobs: 3, risk: 0, size: 1, conflicts: [] },
				{ branch: 'upper', jobs: 0, risk: 0, size: 1, conflicts: ['g'] },
				{ branch: 'clash', jobs: 3, risk: 10, size: 1, conflicts: ['f'] },
			],
			freeStreams: 1,
			backlog: [{ id: 'LOC-1', title: 't' }, { id: 'LOC-2', title: 'u' }],
		}));
		expect(actions.map((a) => `${a.kind}:${a.pr ?? a.target}`)).toEqual([
			'queue:3',
			'queue:2',
			'queue-stack:6',
			'merge-main:1',
			'merge-main:clash',
			'push:local',
			'push:7',
			'build:LOC-1',
			'hold:4',
			'hold:9',
			'hold:#7',
		]);
		expect(actions.find((a) => a.pr === 9)?.why).toMatch(/dismisses/);
		expect(actions.find((a) => a.pr === 7 && a.kind === 'push')?.why).toMatch(/stacked/);
		const dirty = plan(c, input({ snapshot: { mainSha: 'm', queue: [], prs: [pr({ number: 6, mergeStateStatus: 'DIRTY', headRefName: 'bottom' }), pr({ number: 7, baseRefName: 'bottom' })] } }));
		expect(dirty.map((a) => a.kind)).toEqual(['merge-main', 'merge-up']);
		expect(renderActions(actions.filter((a) => a.pr === 4))).toContain('| 1 | hold | #4 b4 | external | pipeline | waiting on CI (PENDING) |');
	});
});
