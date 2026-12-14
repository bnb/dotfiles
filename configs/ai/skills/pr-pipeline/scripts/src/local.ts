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

/**
 * Local branches with commits nobody has pushed: no upstream and ahead of main, or ahead of their
 * upstream. Only those committed within `days`, newest first, at most `limit`.
 */
export function localReady(git: Git, config: RepoConfig, snap: Snapshot, days = 14, limit = 20): LocalBranch[] {
	const main = `origin/${config.base}`;
	const cutoff = Date.now() / 1000 - days * 86_400;
	const pushedHeads = new Set(snap.prs.map((p) => p.headRefOid));
	return git
		.out('for-each-ref', '--sort=-committerdate', '--format=%(refname:short)\t%(upstream:short)\t%(upstream:track)\t%(committerdate:unix)\t%(objectname)', 'refs/heads')
		.split('\n')
		.filter(Boolean)
		.map((line) => line.split('\t'))
		.filter(([name, upstream, track, date, sha]) => {
			if (!name || name === config.base || Number(date) < cutoff || pushedHeads.has(sha ?? '')) return false;
			const unpushed = upstream ? (track ?? '').includes('ahead') : !git.isAncestor(name, main);
			return unpushed;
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
