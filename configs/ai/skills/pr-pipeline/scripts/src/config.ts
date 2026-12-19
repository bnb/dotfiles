import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { RepoConfig } from './types.ts';

const REQUIRED: Array<keyof RepoConfig> = [
	'name',
	'repo',
	'clone',
	'base',
	'ciWorkflow',
	'stateDir',
	'ownLogins',
	'releasePattern',
	'systemPattern',
	'capacity',
	'actions',
	'backlog',
	'ci',
	'risk',
	'preflight',
	'briefs',
];

/** `~/x` to the home dir; a relative path to the config file's own folder. */
export function expandPath(path: string, from: string): string {
	if (path.startsWith('~/')) return resolve(homedir(), path.slice(2));
	return isAbsolute(path) ? path : resolve(from, path);
}

export function parseConfig(text: string, file: string): RepoConfig {
	const raw = JSON.parse(text) as Partial<RepoConfig>;
	const missing = REQUIRED.filter((key) => raw[key] === undefined);
	if (missing.length) throw new Error(`${file}: missing ${missing.join(', ')}`);

	// SAFETY: every required key was checked just above.
	const config = raw as RepoConfig;
	const ids = new Set<string>();
	for (const check of config.preflight) {
		if (ids.has(check.id)) throw new Error(`${file}: preflight id ${check.id} appears twice`);
		ids.add(check.id);
	}

	const from = dirname(file);
	return {
		...config,
		clone: expandPath(config.clone, from),
		stateDir: expandPath(config.stateDir, from),
		backlog: {
			...config.backlog,
			path: expandPath(config.backlog.path, from),
			picks: config.backlog.picks && { ...config.backlog.picks, dir: expandPath(config.backlog.picks.dir, from) },
		},
		briefs: {
			builder: expandPath(config.briefs.builder, from),
			pipeline: expandPath(config.briefs.pipeline, from),
			fix: expandPath(config.briefs.fix, from),
		},
		lessonsPath: config.lessonsPath && expandPath(config.lessonsPath, from),
		rly: config.rly && { wait: expandPath(config.rly.wait, from), latency: expandPath(config.rly.latency, from) },
	};
}

export const loadConfig = (file: string): RepoConfig => parseConfig(readFileSync(file, 'utf8'), resolve(file));
