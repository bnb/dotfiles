import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Pr } from '../src/gh.ts';
import { Git } from '../src/git.ts';
import type { RepoConfig } from '../src/types.ts';

/** A throwaway repo with signing and hooks off for its own commits only. */
export function repo(): Git {
	const dir = mkdtempSync(join(tmpdir(), 'pr-pipeline-'));
	const git = new Git(dir);
	git.out('init', '-q', '-b', 'main');
	for (const [k, v] of [
		['user.name', 'test'],
		['user.email', 'test@example.com'],
		['commit.gpgsign', 'false'],
		['core.hooksPath', '/dev/null'],
	] as const)
		git.out('config', k, v);
	// Never fetched: tests set origin/* with update-ref. The remote makes upstream tracking work.
	git.out('remote', 'add', 'origin', dir);
	return git;
}

export function commit(git: Git, files: Record<string, string>, message = 'change'): string {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(git.dir, path)), { recursive: true });
		writeFileSync(join(git.dir, path), text);
	}
	git.out('add', '-A');
	git.out('commit', '-q', '-m', message);
	return git.sha('HEAD');
}

/** Points origin/<name> at a commit, the way a fetch would. */
export const remote = (git: Git, name: string, sha: string) => git.out('update-ref', `refs/remotes/origin/${name}`, sha);

export const lines = (n: number, tag = '') => Array.from({ length: n }, (_, i) => `line ${i + 1}${tag}`).join('\n') + '\n';

export function config(over: Partial<RepoConfig> = {}): RepoConfig {
	return {
		name: 'test',
		repo: 'o/r',
		clone: '/tmp/none',
		base: 'main',
		ciWorkflow: 'ci.yml',
		stateDir: mkdtempSync(join(tmpdir(), 'pr-pipeline-state-')),
		ownLogins: ['me', 'bot'],
		releasePattern: '^chore\\(release\\)',
		systemPattern: '^(ci|build)\\b',
		capacity: { wipCap: 6, wipCapSlow: 3, heavySlots: 2, diskFloorGiB: 40, diskPath: '/' },
		actions: { concurrentJobs: 20, jobsPerFullRun: 30, fullRunsPerHour: 4.8 },
		backlog: { kind: 'jsonl', path: '/tmp/none', idField: 'id', titleField: 'title', where: {}, rankBy: [], briefFields: [] },
		ci: { workflowPath: '.github/workflows/ci.yml', jobCost: { rust: 10 }, defaultCost: 1, classOf: { rust: 'coverage' } },
		risk: { conflict: 10, hunkOverlap: 3, fileOverlap: 1, hotFile: 2, perLine: 0, hotFiles: ['pnpm-lock.yaml'] },
		preflight: [],
		briefs: { builder: '/tmp/none', pipeline: '/tmp/none', fix: '/tmp/none' },
		...over,
	};
}

export function pr(over: Partial<Pr> & { number: number }): Pr {
	return {
		title: 'feat: thing',
		author: 'me',
		isDraft: false,
		baseRefName: 'main',
		headRefName: `b${over.number}`,
		headRefOid: `${over.number}`.padEnd(40, '0'),
		reviewDecision: 'REVIEW_REQUIRED',
		mergeable: 'MERGEABLE',
		mergeStateStatus: 'BLOCKED',
		additions: 10,
		deletions: 0,
		rollup: 'SUCCESS',
		failing: [],
		...over,
	};
}
