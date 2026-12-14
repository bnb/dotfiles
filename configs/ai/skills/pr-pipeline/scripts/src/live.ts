import type { Git, Runner } from './git.ts';
import type { BranchState } from './ledger.ts';

export interface Agent {
	id: string;
	sessionId: string;
	cwd: string;
}

/** Background agents that haven't finished, from `claude agents --json`. */
export function liveAgents(exec: Runner): Agent[] {
	const res = exec('claude', ['agents', '--json']);
	if (res.status !== 0) throw new Error(`claude agents --json: ${res.stderr.trim()}`);
	return JSON.parse(res.stdout) as Agent[];
}

/** Branch name to the worktree it's checked out in, from `git worktree list --porcelain`. */
export function worktrees(git: Git): Map<string, string> {
	const trees = new Map<string, string>();
	let path = '';
	for (const line of git.out('worktree', 'list', '--porcelain').split('\n')) {
		if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
		if (line.startsWith('branch refs/heads/')) trees.set(line.slice('branch refs/heads/'.length), path);
	}
	return trees;
}

/**
 * A branch has a live builder when the session the ledger recorded for it is still running, or a
 * running agent works inside the branch's worktree. Ledger states alone count builders that died.
 */
export function liveBuilder(agents: Agent[], trees: Map<string, string>) {
	return (b: BranchState): boolean => {
		const tree = trees.get(b.branch);
		return agents.some(
			(a) =>
				(b.session !== undefined && (a.id === b.session || a.sessionId === b.session)) ||
				(tree !== undefined && (a.cwd === tree || a.cwd.startsWith(`${tree}/`)))
		);
	};
}
