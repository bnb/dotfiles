import type { Snapshot } from './gh.ts';
import type { Git } from './git.ts';
import { changedLines } from './risk.ts';
import type { RepoConfig } from './types.ts';

export interface LocalBranch {
	branch: string;
	files: string[];
	size: number;
	/** Files it conflicts in against main, so a conflicting branch merges main before it pushes. */
	risk: number;
	conflicts: string[];
}

/** Commits on `branch` that no remote-tracking ref has, whatever its upstream setting says. */
export const unpushed = (git: Git, branch: string): number =>
	Number(git.out('rev-list', '--count', branch, '--not', '--remotes').trim());

/**
 * Local branches with commits no remote has. Only those committed within `days`, newest first, at
 * most `limit`.
 */
export function localReady(git: Git, config: RepoConfig, snap: Snapshot, days = 14, limit = 20): LocalBranch[] {
	const main = `origin/${config.base}`;
	const cutoff = Date.now() / 1000 - days * 86_400;
	const pushedHeads = new Set(snap.prs.map((p) => p.headRefOid));
	return git
		.out('for-each-ref', '--sort=-committerdate', '--format=%(refname:short)\t%(committerdate:unix)\t%(objectname)', 'refs/heads')
		.split('\n')
		.filter(Boolean)
		.map((line) => line.split('\t'))
		.filter(([name, date, sha]) => {
			if (!name || name === config.base || Number(date) < cutoff || pushedHeads.has(sha ?? '')) return false;
			return unpushed(git, name) > 0;
		})
		.slice(0, limit)
		.map(([name = '']) => {
			const conflicts = git.conflicts(main, name);
			return {
				branch: name,
				files: git.changedFiles(main, name),
				size: changedLines(git.diffU0(git.mergeBase(main, name), name)),
				risk: conflicts.length * config.risk.conflict,
				conflicts,
			};
		});
}

/**
 * Local branches with nothing unpushed that sit behind their origin branch: a stale local ref, not
 * work to push.
 */
export function staleRefs(git: Git, config: RepoConfig): string[] {
	return git
		.out('for-each-ref', '--format=%(refname:short)', 'refs/heads')
		.split('\n')
		.filter((name) => name && name !== config.base)
		.filter((name) => {
			const remote = `refs/remotes/origin/${name}`;
			const hasRemote = git.exec('git', ['rev-parse', '--verify', '--quiet', remote], git.dir).status === 0;
			return hasRemote && git.sha(name) !== git.sha(remote) && unpushed(git, name) === 0;
		});
}
