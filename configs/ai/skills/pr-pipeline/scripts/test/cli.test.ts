import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../src/git.ts';
import { config } from './helpers.ts';

const cli = join(import.meta.dirname, '../src/cli.ts');

describe('cli', () => {
	const c = config({ lessonsPath: '/nonexistent' });
	const file = join(c.stateDir, 'repo.json');
	writeFileSync(file, JSON.stringify(c));
	const node = (...args: string[]) => run('node', [cli, ...args, '--config', file]);

	it('records moves, renders the ledger, and logs outcomes for the learning report', () => {
		expect(node('record', '--branch', 'a', '--state', 'building').status).toBe(0);
		expect(node('record', '--branch', 'a', '--state', 'landed').status).not.toBe(0);
		node('record', '--branch', 'a', '--state', 'ready-local');
		node('record', '--branch', 'a', '--state', 'pushed', '--pr', '5');
		node('record', '--branch', 'a', '--kind', 'ci', '--data', '{"result":"fail","class":"budget"}');
		node('record', '--branch', 'a', '--state', 'landed');
		expect(node('status').stdout).toContain('| a | #5 | landed |');
		expect(node('outcomes').stdout).toBe('1 new outcomes\n');
		expect(node('outcomes').stdout).toBe('0 new outcomes\n');
		expect(node('learn').stdout).toContain('"count": 1');
		expect(readFileSync(join(c.stateDir, 'proposals.md'), 'utf8')).toContain('Nothing here is applied');
	});

	it('fails the watchdog until the poll beats', () => {
		const lapsed = node('watchdog');
		expect([lapsed.status, lapsed.stdout]).toEqual([1, 'poll never ran\n']);
		writeFileSync(join(c.stateDir, 'heartbeat'), '');
		expect(node('watchdog').status).toBe(0);
	});

	it('lists commands for help and refuses unknown ones', () => {
		expect(node('help').stdout).toMatch(/^commands: status, record/);
		expect(node('nope').status).toBe(2);
	});
});
