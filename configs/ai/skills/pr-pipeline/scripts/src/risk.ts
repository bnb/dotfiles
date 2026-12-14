import picomatch from 'picomatch';
import type { Git, Runner } from './git.ts';
import { list } from './plan.ts';
import type { RiskWeights } from './types.ts';

/** Line ranges each file's change touches, on the old side of the diff. */
export type Hunks = Map<string, Array<[number, number]>>;

export function parseHunks(diff: string): Hunks {
	const hunks: Hunks = new Map();
	let file: string | undefined;
	for (const line of diff.split('\n')) {
		const name = /^diff --git a\/(.+) b\//.exec(line);
		if (name?.[1]) {
			file = name[1];
			hunks.set(file, []);
			continue;
		}
		const hunk = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
		if (!hunk || !file) continue;
		const start = Number(hunk[1]);
		const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
		// A pure insertion (count 0) sits between two lines; treat it as touching the line it follows.
		hunks.get(file)?.push([start, start + Math.max(count, 1) - 1]);
	}
	return hunks;
}

/** Changed lines (added plus removed) per diff, for the size term. */
export const changedLines = (diff: string): number =>
	diff.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l)).length;

const overlaps = (a: [number, number], b: [number, number], slack: number) =>
	a[0] <= b[1] + slack && b[0] <= a[1] + slack;

export interface Overlap {
	files: string[];
	/** Files where a hunk on each side sits within `slack` lines of the other. */
	hunkFiles: string[];
}

export function overlap(a: Hunks, b: Hunks, slack = 3): Overlap {
	const files = [...a.keys()].filter((f) => b.has(f));
	const hunkFiles = files.filter((f) =>
		(a.get(f) ?? []).some((x) => (b.get(f) ?? []).some((y) => overlaps(x, y, slack)))
	);
	return { files, hunkFiles };
}

export interface RiskInput {
	conflicts: string[];
	overlap: Overlap;
	files: string[];
	lines: number;
}

export interface RiskScore {
	score: number;
	why: string[];
}

export function score(input: RiskInput, weights: RiskWeights, hotFiles: string[]): RiskScore {
	const isHot = picomatch(hotFiles.length ? hotFiles : ['\0']);
	const hot = input.files.filter((f) => isHot(f));
	const why: string[] = [];
	if (input.conflicts.length) why.push(`conflicts in ${list(input.conflicts)}`);
	if (input.overlap.hunkFiles.length) why.push(`hunks near others in ${list(input.overlap.hunkFiles)}`);
	if (hot.length) why.push(`touches hot files ${list(hot)}`);
	const value =
		weights.conflict * input.conflicts.length +
		weights.hunkOverlap * input.overlap.hunkFiles.length +
		weights.fileOverlap * (input.overlap.files.length - input.overlap.hunkFiles.length) +
		weights.hotFile * hot.length +
		weights.perLine * input.lines;
	return { score: Math.round(value * 100) / 100, why };
}

/** A branch's risk against what moved on base since it forked (`fromBase..toBase`). */
export function branchRisk(
	git: Git,
	head: string,
	toBase: string,
	weights: RiskWeights,
	hotFiles: string[],
	fromBase = git.mergeBase(toBase, head)
): RiskScore & RiskInput {
	const own = git.diffU0(git.mergeBase(fromBase, head), head);
	const ownHunks = parseHunks(own);
	const landed: Hunks = fromBase === toBase ? new Map() : parseHunks(git.diffU0(fromBase, toBase));
	const input: RiskInput = {
		conflicts: git.conflicts(toBase, head),
		overlap: overlap(ownHunks, landed),
		files: [...ownHunks.keys()],
		lines: changedLines(own),
	};
	return { ...input, ...score(input, weights, hotFiles) };
}

/** The subset of `coord merge-plan --json` that pr-pipeline reads. */
export interface MergePlan {
	base: { ref: string; sha: string };
	heads: Array<{ label: string; vsBase: { clean: boolean; conflicts: string[] } }>;
	pairs: Array<{ a: string; b: string; files: string[] }>;
	hotFiles: Array<{ path: string; pairs: number }>;
	chain: Array<{ label: string; landed: boolean; after: string | null; conflicts: string[] }>;
}

/**
 * Main plus the queue: coord lands the queue's heads first, in queue order, then each tracked
 * head on top of everything before it. A tracked head that doesn't land there will conflict once
 * the queue lands, even if it merges cleanly into main today.
 */
export function planWithQueue(
	exec: Runner,
	clone: string,
	base: string,
	queue: string[],
	tracked: string[]
): MergePlan {
	const args = ['merge-plan', '--repo', clone, '--base', base, '--order', 'given', '--json', ...queue, ...tracked];
	const res = exec('coord', args);
	if (res.status !== 0) throw new Error(`coord ${args.join(' ')}: ${res.stderr.trim()}`);
	return JSON.parse(res.stdout) as MergePlan;
}
