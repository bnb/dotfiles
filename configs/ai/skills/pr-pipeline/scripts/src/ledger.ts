import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LedgerEvent, State } from './types.ts';

// Where each state may go next. `blocked` returns to the state it left; `dropped` and `landed`
// end a branch. A push dismisses approval, so approved and queued go back to pushed.
export const TRANSITIONS: Record<State, State[]> = {
	building: ['ready-local', 'blocked', 'dropped'],
	'ready-local': ['building', 'pushed', 'blocked', 'dropped'],
	pushed: ['building', 'ci-green', 'blocked', 'dropped', 'landed'],
	'ci-green': ['building', 'pushed', 'approved', 'blocked', 'dropped', 'landed'],
	approved: ['building', 'pushed', 'queued', 'blocked', 'dropped', 'landed'],
	queued: ['pushed', 'approved', 'landed', 'blocked'],
	landed: [],
	blocked: ['building', 'ready-local', 'pushed', 'ci-green', 'approved', 'queued', 'dropped'],
	dropped: [],
};

export interface BranchState {
	branch: string;
	pr?: number;
	state: State;
	/** The state a blocked branch returns to. */
	before?: State;
	reason?: string;
	since: string;
	sha?: string;
	/** The builder session working on it, from a `building` event's `data.session`. */
	session?: string;
}

export function canMove(from: State | undefined, to: State): boolean {
	if (from === undefined) return to === 'building' || to === 'ready-local' || to === 'pushed';
	return TRANSITIONS[from].includes(to);
}

/** Folds the event log into each branch's current state. Bad transitions throw with the line. */
export function fold(events: LedgerEvent[]): Map<string, BranchState> {
	const branches = new Map<string, BranchState>();
	for (const event of events) {
		const current = branches.get(event.branch);
		if (!event.state) {
			if (current && event.pr) current.pr = event.pr;
			continue;
		}
		if (!canMove(current?.state, event.state))
			throw new Error(`${event.branch}: ${current?.state ?? 'new'} -> ${event.state} at ${event.ts} isn't allowed`);
		branches.set(event.branch, {
			branch: event.branch,
			pr: event.pr ?? current?.pr,
			state: event.state,
			before: event.state === 'blocked' ? current?.state : undefined,
			reason: event.reason,
			since: event.ts,
			sha: event.sha ?? current?.sha,
			session: typeof event.data?.session === 'string' ? event.data.session : current?.session,
		});
	}
	return branches;
}

export function readLedger(file: string): LedgerEvent[] {
	if (!existsSync(file)) return [];
	return readFileSync(file, 'utf8')
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as LedgerEvent);
}

/** Appends one event after checking it against the fold, so the ledger never holds a bad move. */
export function record(file: string, event: Omit<LedgerEvent, 'ts'> & { ts?: string }): LedgerEvent {
	const full: LedgerEvent = { ts: new Date().toISOString(), ...event };
	fold([...readLedger(file), full]);
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${JSON.stringify(full)}\n`);
	return full;
}

/** The ledger as a table people read: open branches first, by state. */
export function render(branches: Map<string, BranchState>, now = new Date()): string {
	const order = ['blocked', 'queued', 'approved', 'ci-green', 'pushed', 'ready-local', 'building', 'landed', 'dropped'];
	const rows = [...branches.values()].sort(
		(a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.branch.localeCompare(b.branch)
	);
	const hours = (since: string) => ((now.getTime() - Date.parse(since)) / 3_600_000).toFixed(1);
	return [
		'| branch | PR | state | for (h) | reason |',
		'|---|---|---|---|---|',
		...rows.map(
			(row) =>
				`| ${row.branch} | ${row.pr ? `#${row.pr}` : ''} | ${row.state}${row.before ? ` (from ${row.before})` : ''} | ${hours(row.since)} | ${row.reason ?? ''} |`
		),
	].join('\n');
}
