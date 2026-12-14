import type { Runner } from './git.ts';

export interface Pr {
	number: number;
	title: string;
	author: string;
	isDraft: boolean;
	baseRefName: string;
	headRefName: string;
	headRefOid: string;
	reviewDecision: string | null;
	mergeable: string;
	mergeStateStatus: string;
	additions: number;
	deletions: number;
	/** The head commit's check rollup: SUCCESS, FAILURE, PENDING, or null with no checks. */
	rollup: string | null;
	failing: string[];
}

export interface Snapshot {
	mainSha: string;
	/** PR numbers in the merge queue, in queue order. */
	queue: number[];
	prs: Pr[];
}

// One query for main, the queue and every open PR, so a poll every 3+ minutes costs one GraphQL
// call. Never `gh run watch` (no-gh-run-watch).
const QUERY = `query($owner:String!,$name:String!,$base:String!){repository(owner:$owner,name:$name){
defaultBranchRef{target{oid}}
mergeQueue(branch:$base){entries(first:30){nodes{pullRequest{number}}}}
pullRequests(states:OPEN,first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
number title isDraft baseRefName headRefName headRefOid reviewDecision mergeable mergeStateStatus additions deletions
author{login}
commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:100){nodes{... on CheckRun{name conclusion}}}}}}}
}}}}`;

interface Raw {
	data: {
		repository: {
			defaultBranchRef: { target: { oid: string } };
			mergeQueue: { entries: { nodes: Array<{ pullRequest: { number: number } }> } } | null;
			pullRequests: {
				nodes: Array<
					Omit<Pr, 'author' | 'rollup' | 'failing'> & {
						author: { login: string } | null;
						commits: {
							nodes: Array<{
								commit: {
									statusCheckRollup: {
										state: string;
										contexts: { nodes: Array<{ name?: string; conclusion?: string | null }> };
									} | null;
								};
							}>;
						};
					}
				>;
			};
		};
	};
}

export function parseSnapshot(json: string): Snapshot {
	const repo = (JSON.parse(json) as Raw).data.repository;
	return {
		mainSha: repo.defaultBranchRef.target.oid,
		queue: repo.mergeQueue?.entries.nodes.map((n) => n.pullRequest.number) ?? [],
		prs: repo.pullRequests.nodes.map(({ commits, author, ...pr }) => {
			const rollup = commits.nodes[0]?.commit.statusCheckRollup;
			return {
				...pr,
				author: author?.login ?? 'ghost',
				rollup: rollup?.state ?? null,
				failing: (rollup?.contexts.nodes ?? [])
					.filter((c) => c.conclusion === 'FAILURE' && c.name)
					.map((c) => c.name as string),
			};
		}),
	};
}

export function snapshot(exec: Runner, repo: string, base: string): Snapshot {
	const [owner = '', name = ''] = repo.split('/');
	const res = exec('gh', ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `base=${base}`]);
	if (res.status !== 0) throw new Error(`gh api graphql: ${res.stderr.trim()}`);
	return parseSnapshot(res.stdout);
}

/** What changed between two polls, one line each, for the agent that re-arms the poll. */
export function changes(a: Snapshot, b: Snapshot): string[] {
	const out: string[] = [];
	if (a.mainSha !== b.mainSha) out.push(`main ${a.mainSha.slice(0, 9)} -> ${b.mainSha.slice(0, 9)}`);
	if (a.queue.join() !== b.queue.join()) out.push(`queue [${a.queue.join(' ')}] -> [${b.queue.join(' ')}]`);
	const line = (p: Pr) => `${p.headRefOid.slice(0, 9)} ${p.reviewDecision} ${p.mergeStateStatus} ${p.rollup} ${p.failing.join(',')}`;
	const before = new Map(a.prs.map((p) => [p.number, line(p)]));
	for (const pr of b.prs) {
		const was = before.get(pr.number);
		if (was !== line(pr)) out.push(`#${pr.number} ${was ?? 'new'} -> ${line(pr)}`);
		before.delete(pr.number);
	}
	for (const gone of before.keys()) out.push(`#${gone} closed or merged`);
	return out;
}
