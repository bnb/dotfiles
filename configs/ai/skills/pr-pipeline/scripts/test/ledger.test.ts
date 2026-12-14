import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canMove, fold, readLedger, record, render } from '../src/ledger.ts';
import type { LedgerEvent } from '../src/types.ts';
import { config } from './helpers.ts';

const ev = (branch: string, state: LedgerEvent['state'], ts: string, extra: Partial<LedgerEvent> = {}): LedgerEvent => ({
	branch,
	state,
	ts,
	...extra,
});

describe('ledger', () => {
	it('starts a branch only as building, ready-local or pushed', () => {
		expect(canMove(undefined, 'building')).toBe(true);
		expect(canMove(undefined, 'approved')).toBe(false);
		expect(canMove('landed', 'pushed')).toBe(false);
		expect(canMove('approved', 'pushed')).toBe(true);
	});

	it('folds moves and remembers what a blocked branch returns to', () => {
		const state = fold([
			ev('a', 'building', '2026-01-01T00:00:00Z'),
			{ branch: 'a', ts: '2026-01-01T00:30:00Z', kind: 'note', pr: 7 },
			ev('a', 'blocked', '2026-01-01T01:00:00Z', { reason: 'disk' }),
			ev('b', 'pushed', '2026-01-01T01:00:00Z', { pr: 9, sha: 'abc' }),
		]);
		expect(state.get('a')).toMatchObject({ state: 'blocked', before: 'building', reason: 'disk', pr: 7 });
		expect(state.get('b')).toMatchObject({ state: 'pushed', pr: 9, sha: 'abc' });
	});

	it('refuses a move the state machine doesn\'t allow', () => {
		expect(() => fold([ev('a', 'building', 't1'), ev('a', 'queued', 't2')])).toThrow(/building -> queued/);
	});

	it('appends only valid events', () => {
		const file = join(config().stateDir, 'ledger.jsonl');
		record(file, { branch: 'a', state: 'building' });
		expect(() => record(file, { branch: 'a', state: 'landed' })).toThrow();
		expect(readLedger(file)).toHaveLength(1);
		expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
	});

	it('renders blocked first with hours in state', () => {
		const table = render(
			fold([ev('z', 'pushed', '2026-01-01T00:00:00Z', { pr: 3 }), ev('a', 'building', '2026-01-01T00:00:00Z'), ev('a', 'blocked', '2026-01-01T00:00:00Z', { reason: 'r' })]),
			new Date('2026-01-01T02:00:00Z')
		);
		const rows = table.split('\n').slice(2);
		expect(rows[0]).toBe('| a |  | blocked (from building) | 2.0 | r |');
		expect(rows[1]).toBe('| z | #3 | pushed | 2.0 |  |');
	});
});
