import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pr, Snapshot } from './gh.ts';
import type { Git } from './git.ts';
import { branchRisk, planWithQueue } from './risk.ts';
import type { RepoConfig } from './types.ts';

export interface Seen {
	mainSha: string;
	queue: number[];
	conflicts: Record<string, string[]>;
}

export interface LandingPass {
	moved: boolean;
	conflicts: Map<number, string[]>;
	queueConflicts: Map<number, string[]>;
	risk: Map<number, number>;
	why: Map<number, string[]>;
	/** PRs whose conflict set changed since the last pass: each gets a `conflict` ledger event. */
	changed: Array<{ pr: Pr; files: string[] }>;
	seen: Seen;
}

const remote = (head: string) => `origin/${head}`;

/**
 * One landing check. When main or the queue moved since `seen` (or there is no `seen`), it rechecks
 * every open, non-draft PR based on main against the new main with merge-tree, against main plus
 * the queue with coord merge-plan, and scores its risk against what just landed. Stacked layers
 * ride on their bottom: the bottom's merge-main is what reaches them.
 */
export function check(
	config: RepoConfig,
	git: Git,
	snap: Snapshot,
	seen: Seen | undefined,
	opts: { force?: boolean } = {}
): LandingPass {
	const moved = !seen || seen.mainSha !== snap.mainSha || seen.queue.join() !== snap.queue.join();
	const pass: LandingPass = {
		moved,
		conflicts: new Map(),
		queueConflicts: new Map(),
		risk: new Map(),
		why: new Map(),
		changed: [],
		seen: { mainSha: snap.mainSha, queue: snap.queue, conflicts: { ...seen?.conflicts } },
	};
	if (!moved && !opts.force) return pass;

	const main = remote(config.base);
	const byNumber = new Map(snap.prs.map((p) => [p.number, p]));
	const queueRefs = snap.queue.flatMap((n) => {
		const pr = byNumber.get(n);
		return pr ? [`#${n}=${remote(pr.headRefName)}`] : [];
	});
	for (const pr of snap.prs) {
		if (pr.isDraft || pr.baseRefName !== config.base || snap.queue.includes(pr.number)) continue;
		const head = remote(pr.headRefName);
		// Risk counts everything main gained since the branch forked: that's what a merge-main meets.
		const scored = branchRisk(git, head, main, config.risk, config.risk.hotFiles);
		pass.conflicts.set(pr.number, scored.conflicts);
		pass.risk.set(pr.number, scored.score);
		pass.why.set(pr.number, scored.why);
		if (queueRefs.length && !scored.conflicts.length) {
			const label = `#${pr.number}`;
			const plan = planWithQueue(git.exec, git.dir, main, queueRefs, [`${label}=${head}`]);
			const step = plan.chain.find((s) => s.label === label);
			if (step && !step.landed) pass.queueConflicts.set(pr.number, step.conflicts);
		}
		const files = [...scored.conflicts, ...(pass.queueConflicts.get(pr.number) ?? [])];
		const key = String(pr.number);
		if ((seen?.conflicts[key] ?? []).join() !== files.join()) pass.changed.push({ pr, files });
		pass.seen.conflicts[key] = files;
	}
	return pass;
}

export const seenPath = (config: RepoConfig) => join(config.stateDir, 'seen.json');
export const heartbeatPath = (config: RepoConfig) => join(config.stateDir, 'heartbeat');

export function readSeen(config: RepoConfig): Seen | undefined {
	const file = seenPath(config);
	return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Seen) : undefined;
}

export function writeSeen(config: RepoConfig, seen: Seen): void {
	mkdirSync(config.stateDir, { recursive: true });
	writeFileSync(seenPath(config), `${JSON.stringify(seen, null, 2)}\n`);
}

/** Touched on every poll pass, so the watchdog can tell a lapsed poll from a quiet one. */
export function beat(config: RepoConfig, now = new Date()): void {
	const file = heartbeatPath(config);
	mkdirSync(config.stateDir, { recursive: true });
	if (!existsSync(file)) writeFileSync(file, '');
	utimesSync(file, now, now);
}

/** Seconds since the last beat, or undefined when the poll never ran. */
export function heartbeatAge(config: RepoConfig, now = Date.now()): number | undefined {
	const file = heartbeatPath(config);
	return existsSync(file) ? Math.round((now - statSync(file).mtimeMs) / 1000) : undefined;
}
