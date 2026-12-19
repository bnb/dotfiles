// node src/cli.ts <command> --config <repo.json> [options]. SKILL.md lists the commands.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fill, loadBacklog, readItems } from './backlog.ts';
import { fixBriefFields } from './brief.ts';
import { capacity, diskFreeGiB } from './capacity.ts';
import { fitHour, forecast, readFilters } from './ci.ts';
import { loadConfig } from './config.ts';
import { snapshot } from './gh.ts';
import { Git, run } from './git.ts';
import { beat, check, heartbeatAge, readSeen, writeSeen } from './landing.ts';
import { asLessons, learn, nextLessonNumber } from './learn.ts';
import { linearClient } from './linear.ts';
import { liveAgents, liveBuilder, worktrees } from './live.ts';
import { fold, readLedger, record, render } from './ledger.ts';
import { newOutcomes } from './outcomes.ts';
import { plan, renderActions } from './plan.ts';
import { poll, rlyWait } from './poll.ts';
import { evaluate, facts, runChecks } from './preflight.ts';
import { localReady, staleRefs } from './local.ts';
import type { LedgerEvent, Outcome, RepoConfig, State } from './types.ts';

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		config: { type: 'string' },
		branch: { type: 'string' },
		pr: { type: 'string' },
		state: { type: 'string' },
		reason: { type: 'string' },
		sha: { type: 'string' },
		kind: { type: 'string' },
		data: { type: 'string' },
		worktree: { type: 'string' },
		base: { type: 'string' },
		run: { type: 'boolean', default: false },
		heavy: { type: 'boolean', default: false },
		record: { type: 'boolean', default: false },
		slow: { type: 'boolean', default: false },
		'heavy-in-use': { type: 'string', default: '0' },
		front: { type: 'string', default: '' },
		interval: { type: 'string', default: '180' },
		max: { type: 'string', default: '900' },
		'max-age': { type: 'string', default: '600' },
		id: { type: 'string' },
		fix: { type: 'string' },
		title: { type: 'string' },
		body: { type: 'string' },
		reopen: { type: 'string' },
	},
});

const [command = 'help'] = positionals;
if (!values.config) throw new Error('--config <repo.json> is required');
const config: RepoConfig = loadConfig(values.config);
const ledgerFile = join(config.stateDir, 'ledger.jsonl');
const outcomesFile = join(config.stateDir, 'outcomes.jsonl');
const clone = new Git(config.clone);
const front = values.front.split(',').filter(Boolean).map(Number);

function caps() {
	const branches = fold(readLedger(ledgerFile)).values();
	return capacity(config, branches, diskFreeGiB(run, config.capacity.diskPath), {
		slow: values.slow,
		heavyInUse: Number(values['heavy-in-use']),
		live: liveBuilder(liveAgents(run), worktrees(clone)),
	});
}

const backlogPicks = () =>
	loadBacklog(config.backlog).map((item) => ({
		id: String(item[config.backlog.idField]),
		title: String(item[config.backlog.titleField] ?? ''),
		item,
	}));

/** The read-only core of `watch` and `dryrun`: live state, landing check, ranked actions. */
function assess(force: boolean) {
	clone.out('fetch', '--quiet', 'origin');
	const snap = snapshot(run, config.repo, config.base);
	const seen = force ? undefined : readSeen(config);
	const pass = check(config, clone, snap, seen, { force });
	const filters = readFilters(clone.out('show', `origin/${config.base}:${config.ci.workflowPath}`));
	const heads = new Map(snap.prs.map((p) => [p.headRefName, p]));
	// A stacked layer's push starts no CI (ci-coordinator holds it), so it costs the pool nothing.
	// Only branches the ledger tracks are the pipeline's to push. Other local branches may be
	// superseded or someone else's: list them, and MARVIN adopts one with `record --state ready-local`.
	const tracked = fold(readLedger(ledgerFile));
	const local = localReady(clone, config, snap).filter((b) => !Object.hasOwn(config.skipLocal ?? {}, b.branch));
	const untracked = local.filter((b) => !tracked.has(b.branch)).map((b) => b.branch);
	const ready = local.filter((b) => tracked.has(b.branch)).map((b) => ({
		...b,
		jobs: (heads.get(b.branch)?.baseRefName ?? config.base) === config.base ? forecast(config, filters, b.files).jobs : 0,
	}));
	const cap = caps();
	const actions = plan(config, {
		snapshot: snap,
		conflicts: pass.conflicts,
		queueConflicts: pass.queueConflicts,
		risk: pass.risk,
		front,
		readyLocal: ready,
		freeStreams: cap.freeStreams,
		backlog: backlogPicks(),
	});
	const pushes = fitHour(
		config,
		actions.filter((a) => a.kind === 'push').map((a) => ({ id: a.target, jobs: ready.find((r) => r.branch === a.target)?.jobs ?? 0 }))
	);
	return { snap, pass, actions, cap, pushes, untracked, stale: staleRefs(clone, config) };
}

function report(result: ReturnType<typeof assess>) {
	const { snap, cap, pushes, actions, pass, untracked, stale } = result;
	console.log(`main ${snap.mainSha.slice(0, 9)}, queue [${snap.queue.join(' ')}], ${snap.prs.length} open PRs`);
	if (untracked.length) console.log(`${untracked.length} untracked local branches with unpushed commits (not acted on): ${untracked.join(', ')}`);
	if (stale.length) console.log(`${stale.length} stale local refs, behind origin with nothing unpushed: ${stale.join(', ')}`);
	console.log(
		`capacity: ${cap.streams}/${cap.cap} streams, ${cap.freeStreams} free, ${cap.heavyFree} heavy slots free, disk ${cap.diskFreeGiB} GiB${cap.hold ? `; HOLD: ${cap.hold}` : ''}`
	);
	if (pushes.later.length) console.log(`pushes over this hour's CI budget, wait: ${pushes.later.join(', ')}`);
	console.log(renderActions(actions));
	const risky = [...pass.risk].filter(([, r]) => r > 0).sort((a, b) => b[1] - a[1]).slice(0, 10);
	if (risky.length) console.log(`\nrisk (top 10):\n${risky.map(([n, r]) => `#${n} ${r}: ${(pass.why.get(n) ?? []).join('; ')}`).join('\n')}`);
}

const commands: Record<string, () => Promise<void> | void> = {
	status: () => console.log(render(fold(readLedger(ledgerFile)))),
	record: () => {
		if (!values.branch) throw new Error('--branch is required');
		const event = record(ledgerFile, {
			branch: values.branch,
			pr: values.pr ? Number(values.pr) : undefined,
			state: values.state as State | undefined,
			reason: values.reason,
			sha: values.sha,
			kind: values.kind as LedgerEvent['kind'],
			data: values.data ? (JSON.parse(values.data) as Record<string, unknown>) : undefined,
		});
		console.log(JSON.stringify(event));
	},
	capacity: () => console.log(JSON.stringify(caps(), null, 2)),
	next: () => {
		const cap = caps();
		if (cap.hold) return console.log(`hold: ${cap.hold}`);
		for (const pick of backlogPicks().slice(0, cap.freeStreams)) console.log(`${pick.id}\t${pick.title}`);
	},
	brief: () => {
		const common = { ...config, skillDir: resolve(import.meta.dirname, '../..'), configPath: resolve(values.config ?? '') };
		if (!values.id) return console.log(fill(readFileSync(config.briefs.pipeline, 'utf8'), common));
		if (values.fix) {
			const pr = snapshot(run, config.repo, config.base).prs.find((p) => p.number === Number(values.id?.replace(/^#/, '')));
			if (!pr) throw new Error(`#${values.id} isn't an open PR`);
			return console.log(fill(readFileSync(config.briefs.fix, 'utf8'), { ...common, ...fixBriefFields(pr, values.fix) }));
		}
		// Any backlog item, ranked or not: MARVIN may start one the ranking holds back.
		const item = readItems(config.backlog).find((i) => String(i[config.backlog.idField]) === values.id);
		if (!item) throw new Error(`${values.id} isn't in the backlog`);
		const fields = Object.fromEntries(config.backlog.briefFields.map((f) => [f, item[f]]));
		console.log(fill(readFileSync(config.briefs.builder, 'utf8'), { ...fields, ...common, id: values.id, title: String(item[config.backlog.titleField] ?? '') }));
	},
	preflight: async () => {
		const worktree = new Git(values.worktree ?? process.cwd());
		const base = values.base ?? `origin/${config.base}`;
		const [reopenPr, mainCommit] = (values.reopen ?? '').split('@');
		const reopen = reopenPr && mainCommit ? { pr: Number(reopenPr), mainCommit } : undefined;
		const body = values.body === undefined ? undefined : readFileSync(values.body, 'utf8');
		const f = facts(worktree, base, 'HEAD', config.base, {
			body,
			// An empty body still fills `{body}`, so a check reading it runs without --body.
			vars: { title: values.title, body: body ?? '' },
			reopen,
		});
		const filters = readFilters(worktree.out('show', `${base}:${config.ci.workflowPath}`));
		const ci = forecast(config, filters, f.files);
		let results = evaluate(config.preflight, f);
		const key = process.env.LINEAR_API_KEY;
		if (values.run)
			results = await runChecks(config.preflight, results, worktree, {
				heavy: values.heavy,
				openChildren: key ? linearClient(key) : undefined,
				repo: config.repo,
				reopen,
			});
		console.log(`CI: ${ci.jobs} jobs (${ci.filters.join(', ')}), ${ci.poolHours} h of the pool; known risks: ${ci.risks.join(', ') || 'none'}`);
		for (const r of results.filter((r) => r.status !== 'skipped'))
			console.log(`${r.status.padEnd(5)} ${r.id} [${r.class}${r.source ? `, ${r.source}` : ''}] ${r.detail}`);
		if (values.record) {
			const branch = worktree.out('branch', '--show-current').trim();
			const conflicts = clone.conflicts(`origin/${config.base}`, worktree.sha('HEAD'));
			record(ledgerFile, {
				branch,
				kind: 'predict',
				sha: worktree.sha('HEAD'),
				data: { jobs: ci.filters, cost: ci.jobs, conflicts, risk: 0, checks: results.map((r) => `${r.id}:${r.status}`) },
			});
		}
		if (results.some((r) => r.status === 'fail')) process.exitCode = 1;
	},
	watch: () => {
		const result = assess(false);
		for (const { pr, files } of result.pass.changed)
			record(ledgerFile, { branch: pr.headRefName, pr: pr.number, kind: 'conflict', sha: pr.headRefOid, data: { files, main: result.snap.mainSha } });
		writeSeen(config, result.pass.seen);
		beat(config);
		if (result.pass.moved) report(result);
		else console.log('main and the queue unchanged');
	},
	dryrun: () => report(assess(true)),
	poll: async () => {
		const { rly } = config;
		const diff = await poll(
			{
				read: () => snapshot(run, config.repo, config.base),
				wait: rly ? rlyWait(run, rly.wait, config.repo) : () => ({ via: 'gh', why: 'no rly in the config' }),
				sleep,
				beat: () => beat(config),
				now: Date.now,
				latency: (line) => rly && appendFileSync(rly.latency, `${JSON.stringify(line)}\n`),
				warn: console.error,
			},
			{ repo: config.repo, interval: Math.max(180, Number(values.interval)), max: Number(values.max) }
		);
		console.log(diff.length ? diff.join('\n') : 'full pass due');
	},
	watchdog: () => {
		const age = heartbeatAge(config);
		if (age !== undefined && age <= Number(values['max-age'])) return console.log(`poll alive, last beat ${age} s ago`);
		console.log(age === undefined ? 'poll never ran' : `poll lapsed: last beat ${age} s ago, re-arm it`);
		process.exitCode = 1;
	},
	outcomes: () => {
		const done = existsSync(outcomesFile)
			? new Set(readFileSync(outcomesFile, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as Outcome).branch))
			: new Set<string>();
		const fresh = newOutcomes(readLedger(ledgerFile), done);
		mkdirSync(config.stateDir, { recursive: true });
		for (const o of fresh) appendFileSync(outcomesFile, `${JSON.stringify(o)}\n`);
		console.log(`${fresh.length} new outcomes`);
	},
	learn: () => {
		const outcomes = existsSync(outcomesFile)
			? readFileSync(outcomesFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Outcome)
			: [];
		const result = learn(config, outcomes);
		const { proposals, ...numbers } = result;
		console.log(JSON.stringify(numbers, null, 2));
		const lessons = config.lessonsPath && existsSync(config.lessonsPath) ? readFileSync(config.lessonsPath, 'utf8') : '';
		const text = [
			`# pr-pipeline proposals, ${new Date().toISOString()}`,
			'Nothing here is applied. MARVIN confirms each with Tierney where it touches their rules.',
			...proposals.map((p, i) => `${i + 1}. [${p.kind}] ${p.what}. ${p.why}. Evidence: ${p.evidence.join(', ')}`),
			'## Draft lessons',
			asLessons(proposals.filter((p) => p.kind !== 'weight'), nextLessonNumber(lessons)),
		].join('\n\n');
		writeFileSync(join(config.stateDir, 'proposals.md'), `${text}\n`);
		console.log(`${proposals.length} proposals in ${join(config.stateDir, 'proposals.md')}`);
	},
};

const handler = commands[command];
if (!handler) {
	console.log(`commands: ${Object.keys(commands).join(', ')}`);
	process.exitCode = command === 'help' ? 0 : 2;
} else await handler();
