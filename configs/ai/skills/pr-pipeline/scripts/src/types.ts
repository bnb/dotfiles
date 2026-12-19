// Shapes shared by every pr-pipeline script. The per-repo config format is documented in
// references/config.md; keep the two in step.

export const STATES = [
	'building',
	'ready-local',
	'pushed',
	'ci-green',
	'approved',
	'queued',
	'landed',
	'blocked',
	'dropped',
] as const;
export type State = (typeof STATES)[number];

export type FailureClass =
	| 'conflict'
	| 'policy'
	| 'coverage'
	| 'budget'
	| 'screenshots'
	| 'regen'
	| 'cross-platform'
	| 'stacked'
	| 'stale-merge-ref'
	| 'flaky'
	| 'infra'
	| 'review'
	| 'other';

/** One line of ledger.jsonl. The ledger is append-only; the current state is the fold of it. */
export interface LedgerEvent {
	ts: string;
	branch: string;
	pr?: number;
	state?: State;
	/** Why the branch is blocked, or what moved it. */
	reason?: string;
	/** A prediction, a CI result or a conflict, for the outcomes log. */
	kind?: 'predict' | 'ci' | 'conflict' | 'note';
	sha?: string;
	data?: Record<string, unknown>;
}

export interface Prediction {
	jobs: string[];
	cost: number;
	conflicts: string[];
	risk: number;
	checks: string[];
}

export interface CiResult {
	result: 'pass' | 'fail';
	failedJobs?: string[];
	class?: FailureClass;
	link?: string;
}

/** What the learning loop reads: one line per branch that landed or was dropped. */
export interface Outcome {
	branch: string;
	pr?: number;
	landed: boolean;
	predicted?: Prediction;
	actualConflicts: string[];
	ciRuns: CiResult[];
	firstPushPassed?: boolean;
	failureClasses: FailureClass[];
	/** Seconds spent in each state. */
	timeInState: Partial<Record<State, number>>;
	/** Seconds from the first push to landing. */
	timeToMerge?: number;
}

export interface CheckWhen {
	/** Any changed file matches one of these. */
	globs?: string[];
	/** The branch is a stacked layer (its base isn't the repo's base). */
	stacked?: boolean;
	/** The branch holds a merge commit, or doesn't. */
	merged?: boolean;
	/** Match `globs` against the push range (from the remote head) instead of the branch's own diff. */
	range?: 'push';
}

export type PreflightCheck = {
	id: string;
	class: FailureClass;
	/** The lesson or memory it comes from, as a link or "L12". */
	source?: string;
	when?: CheckWhen;
} & (
	| { kind: 'run'; command: string[]; stdin?: string; expectClean?: boolean; heavy?: boolean }
	| { kind: 'fixes-open-children'; pattern: string }
	| { kind: 'merge-ref-ready' }
	| { kind: 'trailer-last-paragraph'; trailers: string[] }
	| { kind: 'paired-change'; require: string[] }
	| { kind: 'note'; text: string }
);

export interface RepoConfig {
	name: string;
	/** owner/repo on GitHub. */
	repo: string;
	clone: string;
	base: string;
	/** Workflow file name of the required CI run (merge-coordinator rule 4). */
	ciWorkflow: string;
	stateDir: string;
	/** Logins that count as ours; any other non-bot author is an external contributor. */
	ownLogins: string[];
	releasePattern: string;
	/** Title patterns for PRs that change how the system runs (merge order step 2). */
	systemPattern: string;
	capacity: {
		wipCap: number;
		wipCapSlow: number;
		heavySlots: number;
		diskFloorGiB: number;
		diskPath: string;
	};
	actions: { concurrentJobs: number; jobsPerFullRun: number; fullRunsPerHour: number };
	backlog: BacklogConfig;
	ci: {
		workflowPath: string;
		/** Jobs each paths-filter output starts. Filters not listed cost `defaultCost`. */
		jobCost: Record<string, number>;
		defaultCost: number;
		/** Filters whose jobs fail most often, with the failure class they show up as. */
		classOf: Record<string, FailureClass>;
	};
	risk: RiskWeights & { hotFiles: string[] };
	preflight: PreflightCheck[];
	/** Brief templates: a backlog item's builder, the pipeline agent, and a PR fix (fix-ci, merge-main). */
	briefs: { builder: string; pipeline: string; fix: string };
	lessonsPath?: string;
	/** Extra setup a fresh worktree needs after installing deps, printed in builder and fix briefs. */
	setup?: string;
	/** Local branches the pass never lists or pushes, each with why (its plan row state and a one-line reason). */
	skipLocal?: Record<string, string>;
	/** `poll` waits on rly events through the `wait` script (rly-wait.sh) and logs each change it sees to `latency`. */
	rly?: { wait: string; latency: string };
}

export interface BacklogConfig {
	kind: 'jsonl';
	path: string;
	idField: string;
	titleField: string;
	/** Every key must match one of its listed values. */
	where: Record<string, Array<string | number | boolean | null>>;
	/** Sort keys, ascending; a key's `order` list ranks string values. */
	rankBy: Array<{ field: string; order?: string[] }>;
	/** Fields copied into the builder brief. */
	briefFields: string[];
	/** The newest review in `dir` lists its next picks under `## <heading>`; they rank first, in order. */
	picks?: { dir: string; heading: string };
}

export interface RiskWeights {
	conflict: number;
	hunkOverlap: number;
	fileOverlap: number;
	hotFile: number;
	/** Per changed line, so big branches rank riskier. */
	perLine: number;
}
