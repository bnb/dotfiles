import picomatch from 'picomatch';
import { parse } from 'yaml';
import type { FailureClass, RepoConfig } from './types.ts';

/** filter name -> globs, from every dorny/paths-filter step in a workflow. */
export type Filters = Map<string, string[]>;

interface Step {
	uses?: string;
	with?: { filters?: string };
}

const globsOf = (entries: unknown): string[] =>
	(Array.isArray(entries) ? entries : [entries]).flatMap((entry): string[] => {
		if (typeof entry === 'string') return [entry];
		if (Array.isArray(entry)) return globsOf(entry);
		// `- added|modified: 'glob'` entries.
		if (entry && typeof entry === 'object') return Object.values(entry).flatMap(globsOf);
		return [];
	});

export function readFilters(workflowYaml: string): Filters {
	const workflow = parse(workflowYaml, { merge: true, maxAliasCount: -1 }) as {
		jobs?: Record<string, { steps?: Step[] }>;
	};
	const filters: Filters = new Map();
	for (const job of Object.values(workflow.jobs ?? {}))
		for (const step of job.steps ?? []) {
			if (!step.uses?.startsWith('dorny/paths-filter') || typeof step.with?.filters !== 'string') continue;
			const parsed = parse(step.with.filters, { merge: true, maxAliasCount: -1 }) as Record<string, unknown>;
			for (const [name, entries] of Object.entries(parsed ?? {}))
				filters.set(name, [...(filters.get(name) ?? []), ...globsOf(entries)]);
		}
	return filters;
}

/** Which filters a change matches. A `!glob` excludes, the way paths-filter's `every` quantifier reads it. */
export function matchFilters(filters: Filters, files: string[]): string[] {
	return [...filters]
		.filter(([, globs]) => {
			const include = globs.filter((g) => !g.startsWith('!'));
			const exclude = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1));
			const isIn = picomatch(include.length ? include : ['\0'], { dot: true });
			const isOut = picomatch(exclude.length ? exclude : ['\0'], { dot: true });
			return files.some((f) => isIn(f) && !isOut(f));
		})
		.map(([name]) => name);
}

export interface CiForecast {
	filters: string[];
	/** Jobs the run starts, from the config's per-filter costs. */
	jobs: number;
	/** Fraction of an hour of the Actions pool's full-run throughput this run takes. */
	poolHours: number;
	/** Failure classes the matched filters are known for. */
	risks: FailureClass[];
}

export function forecast(config: RepoConfig, filters: Filters, files: string[]): CiForecast {
	const matched = matchFilters(filters, files);
	const jobs = matched.reduce((sum, name) => sum + (config.ci.jobCost[name] ?? config.ci.defaultCost), 0);
	const perHour = config.actions.fullRunsPerHour * config.actions.jobsPerFullRun;
	return {
		filters: matched,
		jobs,
		poolHours: Math.round((jobs / perHour) * 100) / 100,
		risks: [...new Set(matched.flatMap((name) => config.ci.classOf[name] ?? []))],
	};
}

/** How many of these forecast runs fit in the pool's next hour, in order. The rest wait. */
export function fitHour(config: RepoConfig, runs: Array<{ id: string; jobs: number }>, busyJobs = 0) {
	let left = config.actions.fullRunsPerHour * config.actions.jobsPerFullRun - busyJobs;
	const now: string[] = [];
	const later: string[] = [];
	for (const item of runs) {
		if (item.jobs <= left) {
			now.push(item.id);
			left -= item.jobs;
		} else later.push(item.id);
	}
	return { now, later };
}
