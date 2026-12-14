import type { Runner } from './git.ts';
import type { BranchState } from './ledger.ts';
import type { RepoConfig } from './types.ts';

export interface Capacity {
	streams: number;
	cap: number;
	freeStreams: number;
	diskFreeGiB: number;
	heavyFree: number;
	/** Why nothing new may start, if so. */
	hold?: string;
}

/** Free GiB on a volume, from `df -k`. */
export function diskFreeGiB(exec: Runner, path: string): number {
	const res = exec('df', ['-k', path]);
	const fields = res.stdout.trim().split('\n').at(-1)?.split(/\s+/) ?? [];
	const kib = Number(fields[3]);
	if (res.status !== 0 || !Number.isFinite(kib)) throw new Error(`df -k ${path}: ${res.stderr.trim() || 'no data'}`);
	return Math.round((kib / 1024 / 1024) * 10) / 10;
}

/**
 * A stream is a branch being built (or blocked while building) whose builder is still alive, when
 * `live` can tell (live.ts); a dead builder frees its stream.
 * Branches waiting on CI or review don't count, as in the work-in-flight-cap rule.
 */
export function capacity(
	config: RepoConfig,
	branches: Iterable<BranchState>,
	diskGiB: number,
	opts: { slow: boolean; heavyInUse: number; queueWaitHours?: number; live?: (b: BranchState) => boolean }
): Capacity {
	const building = [...branches].filter((b) => b.state === 'building' || b.before === 'building');
	const streams = opts.live ? building.filter(opts.live).length : building.length;
	const cap = opts.slow ? config.capacity.wipCapSlow : config.capacity.wipCap;
	const heavyFree = Math.max(0, config.capacity.heavySlots - opts.heavyInUse);
	let hold: string | undefined;
	if (diskGiB < config.capacity.diskFloorGiB)
		hold = `disk ${diskGiB} GiB free is under the ${config.capacity.diskFloorGiB} GiB floor: run repo-cleanup first`;
	else if (opts.queueWaitHours !== undefined && opts.queueWaitHours > 2)
		hold = `merge queue wait ${opts.queueWaitHours} h is over 2 h: land before building more`;
	return { streams, cap, freeStreams: hold ? 0 : Math.max(0, cap - streams), diskFreeGiB: diskGiB, heavyFree, hold };
}
