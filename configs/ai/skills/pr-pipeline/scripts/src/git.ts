import { spawnSync } from 'node:child_process';

export interface RunResult {
	status: number;
	stdout: string;
	stderr: string;
}

/** Runs a command without a shell. Every git and gh call in pr-pipeline goes through one of these. */
export type Runner = (cmd: string, args: string[], cwd?: string, input?: string) => RunResult;

export const run: Runner = (cmd, args, cwd, input) => {
	const out = spawnSync(cmd, args, { cwd, input, encoding: 'utf8', maxBuffer: 1 << 28 });
	return { status: out.status ?? 1, stdout: out.stdout ?? '', stderr: out.stderr ?? String(out.error ?? '') };
};

export class Git {
	readonly dir: string;
	readonly exec: Runner;

	constructor(dir: string, exec: Runner = run) {
		this.dir = dir;
		this.exec = exec;
	}

	/** stdout, or throws with git's stderr. */
	out(...args: string[]): string {
		const res = this.exec('git', args, this.dir);
		if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.trim()}`);
		return res.stdout;
	}

	sha(ref: string): string {
		return this.out('rev-parse', '--verify', `${ref}^{commit}`).trim();
	}

	changedFiles(base: string, head: string): string[] {
		return this.out('diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean);
	}

	/** `git diff -U0` between two commits, for hunk ranges. */
	diffU0(from: string, to: string): string {
		return this.out('diff', '-U0', '--no-color', from, to);
	}

	mergeBase(a: string, b: string): string {
		return this.out('merge-base', a, b).trim();
	}

	/** Files that conflict when merging `head` into `base`, from `git merge-tree --write-tree`. */
	conflicts(base: string, head: string): string[] {
		const res = this.exec('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', base, head], this.dir);
		if (res.status === 0) return [];
		if (res.status !== 1) throw new Error(`git merge-tree ${base} ${head}: ${res.stderr.trim()}`);
		return res.stdout.split('\n').slice(1).filter(Boolean);
	}

	/** Commit messages on `base..head`, oldest first. */
	messages(base: string, head: string): string[] {
		return this.out('log', '--reverse', '--format=%B%x00', `${base}..${head}`)
			.split('\0')
			.map((m) => m.trim())
			.filter(Boolean);
	}

	isAncestor(a: string, b: string): boolean {
		return this.exec('git', ['merge-base', '--is-ancestor', a, b], this.dir).status === 0;
	}

	isClean(): boolean {
		return this.out('status', '--porcelain').trim() === '';
	}
}
