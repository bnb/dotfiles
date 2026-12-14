import type { CiResult, FailureClass, LedgerEvent, Outcome, Prediction, State } from './types.ts';

const seconds = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 1000);

/** One branch's outcome, from its ledger events. Returns undefined until it lands or is dropped. */
export function outcomeOf(branch: string, events: LedgerEvent[]): Outcome | undefined {
	const mine = events.filter((e) => e.branch === branch);
	const end = mine.findLast((e) => e.state === 'landed' || e.state === 'dropped');
	if (!end) return undefined;

	const timeInState: Partial<Record<State, number>> = {};
	const moves = mine.filter((e) => e.state);
	moves.forEach((move, i) => {
		const next = moves[i + 1];
		// SAFETY: `moves` only holds events with a state.
		const state = move.state as State;
		if (next) timeInState[state] = (timeInState[state] ?? 0) + seconds(move.ts, next.ts);
	});

	const predicted = mine.findLast((e) => e.kind === 'predict')?.data as Prediction | undefined;
	const ciRuns = mine.filter((e) => e.kind === 'ci').map((e) => e.data as unknown as CiResult);
	const actualConflicts = [
		...new Set(mine.filter((e) => e.kind === 'conflict').flatMap((e) => (e.data?.files as string[] | undefined) ?? [])),
	];
	const failureClasses = [
		...new Set<FailureClass>([
			...ciRuns.flatMap((r) => (r.result === 'fail' ? [r.class ?? 'other'] : [])),
			...(actualConflicts.length ? (['conflict'] as const) : []),
		]),
	];
	const firstPush = mine.find((e) => e.state === 'pushed');

	return {
		branch,
		pr: mine.findLast((e) => e.pr)?.pr,
		landed: end.state === 'landed',
		predicted,
		actualConflicts,
		ciRuns,
		firstPushPassed: ciRuns.length ? ciRuns[0]?.result === 'pass' : undefined,
		failureClasses,
		timeInState,
		timeToMerge: end.state === 'landed' && firstPush ? seconds(firstPush.ts, end.ts) : undefined,
	};
}

/** Outcomes for every finished branch not already in `done`. */
export function newOutcomes(events: LedgerEvent[], done: Set<string>): Outcome[] {
	const branches = [...new Set(events.map((e) => e.branch))].filter((b) => !done.has(b));
	return branches.flatMap((b) => outcomeOf(b, events) ?? []);
}
