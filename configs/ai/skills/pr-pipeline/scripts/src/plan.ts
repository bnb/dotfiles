import type { Pr, Snapshot } from './gh.ts';
import type { RepoConfig } from './types.ts';

export type ActionKind =
	| 'queue'
	| 'queue-stack'
	| 'report-release'
	| 'ask-approval'
	| 'fix-ci'
	| 'merge-main'
	| 'recheck'
	| 'merge-up'
	| 'push'
	| 'hold'
	| 'build';

/** Closest to landing first: the heavy-slots grant order, with cheap gh-only steps ahead. */
const CLOSENESS: ActionKind[] = [
	'queue',
	'queue-stack',
	'report-release',
	'ask-approval',
	'fix-ci',
	'merge-main',
	'recheck',
	'push',
	'merge-up',
	'build',
	'hold',
];

export type Tier = 'front' | 'system' | 'external' | 'rest';
const TIERS: Tier[] = ['front', 'system', 'external', 'rest'];

export interface Action {
	kind: ActionKind;
	target: string;
	pr?: number;
	tier: Tier;
	/** Who does it: the merge coordinator, MARVIN (for Tierney), a builder, or nobody yet. */
	owner: 'merge-coordinator' | 'marvin' | 'builder' | 'pipeline';
	why: string;
	size: number;
	risk?: number;
}

export interface Stack {
	/** Bottom (base is main) first, then breadth-first: a layer can carry more than one PR above it. */
	layers: Pr[];
}

/** Trees of PRs where each one's base is the head of the one below. */
export function stacks(prs: Pr[], base: string): Stack[] {
	const byHead = new Map(prs.map((p) => [p.headRefName, p]));
	const above = new Map<string, Pr[]>();
	for (const pr of prs)
		if (byHead.has(pr.baseRefName)) above.set(pr.baseRefName, [...(above.get(pr.baseRefName) ?? []), pr]);
	return prs
		.filter((p) => p.baseRefName === base && above.has(p.headRefName))
		.map((bottom) => {
			const layers = [bottom];
			for (const layer of layers) layers.push(...(above.get(layer.headRefName) ?? []));
			return { layers };
		});
}

export function tierOf(config: RepoConfig, pr: Pr, front: number[]): Tier {
	if (front.includes(pr.number)) return 'front';
	if (new RegExp(config.systemPattern).test(pr.title)) return 'system';
	const ours = config.ownLogins.includes(pr.author) || pr.author.endsWith('[bot]') || pr.author === 'dependabot';
	return ours ? 'rest' : 'external';
}

export interface PlanInput {
	snapshot: Snapshot;
	/** Files each PR conflicts in against main, from a local merge-tree; absent when not checked. */
	conflicts: Map<number, string[]>;
	/** Files each PR would conflict in once the queue lands (coord merge-plan). */
	queueConflicts: Map<number, string[]>;
	risk: Map<number, number>;
	/** Tierney's "merge #N", front of the line. */
	front: number[];
	/** Local branches ready to push, with their predicted CI job count. */
	readyLocal: Array<{ branch: string; jobs: number; risk: number; size: number; conflicts: string[] }>;
	freeStreams: number;
	backlog: Array<{ id: string; title: string }>;
}

/** The first few files, then a count, so a 1,900-file conflict stays one table row. */
export const list = (files: string[], show = 3): string =>
	files.length > show ? `${files.slice(0, show).join(", ")} and ${files.length - show} more` : files.join(", ");

const approved = (pr: Pr) => pr.reviewDecision === 'APPROVED';
const green = (pr: Pr) => pr.rollup === 'SUCCESS';

export function decide(config: RepoConfig, pr: Pr, input: PlanInput, stack?: Stack): Omit<Action, 'tier' | 'size' | 'target'> {
	const local = input.conflicts.get(pr.number) ?? [];
	const queued = input.queueConflicts.get(pr.number) ?? [];
	const layer = stack ? stack.layers.indexOf(pr) : -1;
	if (pr.isDraft) return { kind: 'hold', owner: 'pipeline', why: 'draft' };
	if (layer > 0) {
		const lowerDirty = stack?.layers.slice(0, layer).some((l) => l.mergeStateStatus === 'DIRTY');
		return {
			kind: lowerDirty || pr.mergeStateStatus === 'DIRTY' ? 'merge-up' : 'hold',
			owner: lowerDirty || pr.mergeStateStatus === 'DIRTY' ? 'builder' : 'pipeline',
			why: `stack layer ${layer + 1} of ${stack?.layers.length}: no CI until the layer below lands${lowerDirty ? '; merge up after the bottom merges main' : ''}`,
		};
	}
	if (new RegExp(config.releasePattern).test(pr.title) || new RegExp(config.releasePattern).test(pr.headRefName))
		return { kind: 'report-release', owner: 'marvin', why: 'release PR: Tierney merges it, never the pipeline' };
	if (pr.mergeStateStatus === 'DIRTY' || local.length)
		return { kind: 'merge-main', owner: 'builder', why: `conflicts with main${local.length ? ` in ${list(local)}` : ''}` };
	// "CI passed" style aggregate checks fail whenever anything does; name the real ones.
	const failing = pr.failing.filter((name) => !/ passed$/.test(name));
	if (failing.length || pr.rollup === 'FAILURE')
		return { kind: 'fix-ci', owner: 'builder', why: `red on the head: ${failing.join(', ') || 'see the rollup'}` };
	if (approved(pr) && green(pr) && queued.length)
		return { kind: 'hold', owner: 'merge-coordinator', why: `conflicts with the queue in ${list(queued)}: wait for it to land, then merge main` };
	if (approved(pr) && green(pr))
		return stack
			? { kind: 'queue-stack', owner: 'merge-coordinator', why: 'approved and green stack bottom: merge-async on the top of its green, approved prefix' }
			: { kind: 'queue', owner: 'merge-coordinator', why: 'approved, green, no conflict with main or the queue' };
	if (pr.mergeStateStatus === 'UNKNOWN')
		return { kind: 'recheck', owner: 'pipeline', why: 'GitHub hasn\'t computed mergeability: `coord why` it live' };
	if (green(pr) && !approved(pr))
		return { kind: 'ask-approval', owner: 'marvin', why: 'green and mergeable: approval is the one thing left' };
	return { kind: 'hold', owner: 'pipeline', why: `waiting on CI (${pr.rollup ?? 'no checks yet'})` };
}

/** Every action the pipeline would take next, most urgent first. Nothing here touches a ref. */
export function plan(config: RepoConfig, input: PlanInput): Action[] {
	const prs = input.snapshot.prs.filter((p) => !input.snapshot.queue.includes(p.number));
	const all = stacks(prs, config.base);
	const stackOf = new Map(all.flatMap((s) => s.layers.map((l) => [l.number, s] as const)));
	const isUpper = (pr: Pr) => (stackOf.get(pr.number)?.layers.indexOf(pr) ?? 0) > 0;
	const actions: Action[] = prs
		.filter((pr) => !isUpper(pr))
		.map((pr) => ({
			...decide(config, pr, input, stackOf.get(pr.number)),
			target: pr.headRefName,
			pr: pr.number,
			tier: tierOf(config, pr, input.front),
			size: pr.additions + pr.deletions,
			risk: input.risk.get(pr.number),
		}));
	// A stack's upper layers move together after their bottom: one row per stack, in layer order.
	for (const stack of all) {
		const [bottom, ...upper] = stack.layers;
		if (!bottom) continue;
		const kinds = upper.map((pr) => decide(config, pr, input, stack).kind);
		actions.push({
			kind: kinds.includes('merge-up') ? 'merge-up' : 'hold',
			target: `${upper.map((p) => `#${p.number}`).join(' ')}`,
			tier: tierOf(config, bottom, input.front),
			owner: kinds.includes('merge-up') ? 'builder' : 'pipeline',
			why: `${upper.length} layers above #${bottom.number}: no CI until the layer below lands${kinds.includes('merge-up') ? '; merge up layer by layer once the bottom merges main' : ''}`,
			size: upper.reduce((sum, p) => sum + p.additions + p.deletions, 0),
		});
	}
	const byHead = new Map(input.snapshot.prs.map((p) => [p.headRefName, p]));
	for (const ready of input.readyLocal) {
		const open = byHead.get(ready.branch);
		const landing = open && (approved(open) || input.snapshot.queue.includes(open.number));
		const stacked = open && open.baseRefName !== config.base;
		// A stacked layer's conflicts with main reach it through its stack's merge-up, not a merge-main.
		const conflicts = stacked ? [] : ready.conflicts;
		const why = landing
			? `local commits on #${open.number}, which is approved or queued: a push dismisses that, so push only a needed fix`
			: conflicts.length
				? `ready locally but conflicts with main in ${list(conflicts)}: merge main before the push`
				: `ready locally, ${stacked ? 'stacked: no CI until the layer below lands' : `${ready.jobs} CI jobs`}`;
		actions.push({
			kind: landing ? 'hold' : conflicts.length ? 'merge-main' : 'push',
			target: ready.branch,
			pr: open?.number,
			tier: open ? tierOf(config, open, input.front) : 'rest',
			owner: landing ? 'marvin' : 'builder',
			why,
			size: ready.size,
			risk: ready.risk,
		});
	}
	for (const item of input.backlog.slice(0, input.freeStreams))
		actions.push({ kind: 'build', target: item.id, tier: 'rest', owner: 'builder', why: item.title, size: 0 });
	// Holds are status, not work: they go after every row someone can act on.
	const isHold = (a: Action) => Number(a.kind === 'hold');
	return actions.sort(
		(a, b) =>
			isHold(a) - isHold(b) ||
			TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) ||
			CLOSENESS.indexOf(a.kind) - CLOSENESS.indexOf(b.kind) ||
			(a.risk ?? 0) - (b.risk ?? 0) ||
			a.size - b.size
	);
}

export const renderActions = (actions: Action[]): string =>
	[
		'| # | action | target | tier | owner | why |',
		'|---|---|---|---|---|---|',
		...actions.map(
			(a, i) => `| ${i + 1} | ${a.kind} | ${a.pr ? `#${a.pr} ` : ''}${a.target} | ${a.tier} | ${a.owner} | ${a.why} |`
		),
	].join('\n');
