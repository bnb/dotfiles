// backlog, capacity and config: small modules with one describe each.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fill, loadBacklog, rank } from '../src/backlog.ts';
import { capacity, diskFreeGiB } from '../src/capacity.ts';
import { expandPath, loadConfig, parseConfig } from '../src/config.ts';
import type { BranchState } from '../src/ledger.ts';
import { config } from './helpers.ts';

describe('backlog', () => {
	const backlog = {
		...config().backlog,
		where: { action: ['build'], botReady: [true] },
		rankBy: [{ field: 'wave' }, { field: 'size', order: ['S', 'M', 'L'] }],
	};
	const items = [
		{ id: 'a', action: 'build', botReady: true, wave: 2, size: 'S' },
		{ id: 'b', action: 'build', botReady: true, wave: 1, size: 'L' },
		{ id: 'c', action: 'build', botReady: true, wave: 1, size: 'M' },
		{ id: 'd', action: 'done', botReady: true, wave: 0, size: 'S' },
		{ id: 'e', action: 'build', botReady: false, wave: 0, size: 'S' },
		{ id: 'f', action: 'build', botReady: true, size: 'XL' },
		{ id: 'g', action: 'build', botReady: true, wave: 2, size: 'XXL' },
	];

	it('filters by where and sorts by the rank keys, unknowns last', () => {
		expect(rank(backlog, items).map((i) => i.id)).toEqual(['c', 'b', 'a', 'g', 'f']);
		const file = join(config().stateDir, 'plan.jsonl');
		writeFileSync(file, `${items.map((i) => JSON.stringify(i)).join('\n')}\n\n`);
		expect(loadBacklog({ ...backlog, path: file }).map((i) => i.id)).toEqual(['c', 'b', 'a', 'g', 'f']);
	});

	it('fills placeholders, leaving missing fields empty', () => {
		expect(fill('{{id}} {{missing}} {{obj}} {{n}}', { id: 'LOC-1', obj: { a: 1 }, n: null })).toBe('LOC-1  {"a":1} ');
	});
});

describe('capacity', () => {
	const b = (state: BranchState['state'], before?: BranchState['state']): BranchState => ({ branch: state, state, before, since: '' });
	const branches = [b('building'), b('blocked', 'building'), b('pushed'), b('blocked', 'pushed')];

	it('counts building streams against the cap', () => {
		expect(capacity(config(), branches, 100, { slow: false, heavyInUse: 1 })).toEqual({
			streams: 2,
			cap: 6,
			freeStreams: 4,
			diskFreeGiB: 100,
			heavyFree: 1,
			hold: undefined,
		});
		expect(capacity(config(), branches, 100, { slow: true, heavyInUse: 5 })).toMatchObject({ freeStreams: 1, heavyFree: 0 });
	});

	it('holds new work on a short disk or a long queue', () => {
		expect(capacity(config(), [], 39, { slow: false, heavyInUse: 0 })).toMatchObject({ freeStreams: 0, hold: expect.stringMatching(/repo-cleanup/) });
		expect(capacity(config(), [], 99, { slow: false, heavyInUse: 0, queueWaitHours: 3 }).hold).toMatch(/over 2 h/);
	});

	it('reads df', () => {
		const df = 'Filesystem 1024-blocks Used Available Capacity\n/dev/disk3s5 970000000 800000000 52428800 94% /\n';
		expect(diskFreeGiB(() => ({ status: 0, stdout: df, stderr: '' }), '/')).toBe(50);
		expect(() => diskFreeGiB(() => ({ status: 1, stdout: '', stderr: 'no' }), '/')).toThrow(/no/);
	});
});

describe('config', () => {
	it('expands ~ and relative paths, and refuses gaps and duplicate check ids', () => {
		expect(expandPath('~/x', '/a')).toBe(join(homedir(), 'x'));
		expect(expandPath('y', '/a')).toBe('/a/y');
		expect(expandPath('/z', '/a')).toBe('/z');
		const full = { ...config(), clone: '~/c', briefs: { builder: 'b.md', pipeline: '/p.md', fix: 'f.md' }, lessonsPath: 'l.md' };
		const parsed = parseConfig(JSON.stringify(full), '/etc/repos/x.json');
		expect(parsed).toMatchObject({ clone: join(homedir(), 'c'), briefs: { builder: '/etc/repos/b.md', fix: '/etc/repos/f.md' }, lessonsPath: '/etc/repos/l.md' });
		expect(() => parseConfig('{"name":"x"}', 'f')).toThrow(/missing repo/);
		const dup = { id: 'a', kind: 'note', class: 'other', text: '' };
		expect(() => parseConfig(JSON.stringify({ ...full, preflight: [dup, dup] }), 'f')).toThrow(/twice/);
	});

	it('loads the shipped localnetwork config', () => {
		const c = loadConfig(join(import.meta.dirname, '../../repos/localnetwork.json'));
		expect(c.repo).toBe('cutenode/localnetwork');
		expect(c.preflight.length).toBeGreaterThan(5);
	});
});
