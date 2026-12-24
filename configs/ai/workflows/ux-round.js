export const meta = {
  name: 'ux-round',
  description: 'A persona UX round over a CLI and TUI, from a ux-loop project config: sandbox, testers per cluster, a verifier per tester, synthesis and the gate check',
  whenToUse: 'A full (gate) or targeted UX round under the ux-loop skill. args: { config, round, bin, repo, at, previous?, issues?, tasks? }',
  phases: [
    { title: 'Load', detail: 'read the project config' },
    { title: 'Sandbox', detail: 'a golden sandbox from fixtures, never real data' },
    { title: 'Test', detail: 'one persona per cluster, every surface, rated out of 100' },
    { title: 'Verify', detail: 'rerun every finding in a fresh sandbox copy' },
    { title: 'Synthesize', detail: 'dedupe, rank, group into fix concerns, record the gate' },
  ],
}

// args: config (path to the project's config.json), round (4, or "t20261225-loc1748"),
// bin (the build to test), repo (a checkout of that build, for the docs and the sandbox),
// at (ISO time, stamped into results.json), and optionally previous (earlier
// synthesis.md paths; defaults to every round folder's), issues or tasks (a targeted round).
const A = args || {}
for (const key of ['config', 'round', 'bin', 'repo']) {
  if (A[key] === undefined) throw new Error(`ux-round needs args.${key}`)
}
const R = String(A.round)
const targeted = Boolean((A.issues && A.issues.length) || (A.tasks && A.tasks.length))
const KIND = targeted ? 'targeted' : 'full'

const LOAD_SCHEMA = {
  type: 'object',
  properties: {
    dir: { type: 'string' },
    config: { type: 'object' },
    issue_tasks: { type: 'array', items: { type: 'string' } },
    previous: { type: 'array', items: { type: 'string' } },
    prior: { type: ['object', 'null'], properties: { round: { type: 'string' }, streak: { type: 'integer' } } },
  },
  required: ['dir', 'config', 'issue_tasks', 'previous', 'prior'],
}

phase('Load')
const loaded = await agent(`Load a ux-loop project config for round ${R} (a ${KIND} round). Read files only; change nothing.
1. Print ${A.config} with \`jq . ${JSON.stringify(A.config)}\` and return it as \`config\`, exactly as the file has it: every key, string and list unchanged. \`dir\` is that file's folder, absolute.
2. ${A.issues && A.issues.length ? `Issues: ${A.issues.join(', ')}. In the file named by config.task_map (relative to dir), find the rows of its task table whose LOC column names any of these issues, and return their task ids (without backticks) as \`issue_tasks\`.` : 'Return `issue_tasks` as [].'}
3. Output folders are config.output.round_dir (with {round} filled in) under config.output.root, relative to dir. Return \`previous\`: the absolute paths of every existing synthesis.md in those round folders except round ${R}'s, oldest first.
4. ${KIND === 'full' ? `Return \`prior\`: of the results.json files in those round folders with "kind": "full" and a round other than ${R}, the one with the latest "at", as { round, streak: its gate.streak }. null if there is none.` : 'Return `prior` as null.'}`,
  { label: 'config', phase: 'Load', schema: LOAD_SCHEMA })
if (!loaded) throw new Error('could not load the config')

const cfg = loaded.config
const DIR = loaded.dir
const rel = (p) => (p.startsWith('/') ? p : p === '.' ? DIR : `${DIR}/${p.replace(/^\.\//, '')}`)
const base = (s) => String(s).replaceAll('{round}', R).replaceAll('{bin}', A.bin).replaceAll('{repo}', A.repo)
const SB = base(cfg.sandbox.root)
const OUT = `${rel(cfg.output.root)}/${base(cfg.output.round_dir)}`
const fill = (s) => base(s).replaceAll('{sandbox}', SB).replaceAll('{out}', OUT)
const FRESH = cfg.sandbox.fresh ? fill(cfg.sandbox.fresh) : null
const TASKS = rel(cfg.tasks_file)
const SURF = Object.keys(cfg.surfaces)
const T = cfg.gate.threshold
const NA = cfg.gate.na || {}
const HANDOFF = cfg.gate.handoff_counts || {}
const BLOCK_ON = cfg.gate.block_on || []
const previous = A.previous || loaded.previous

const only = new Set([...(A.tasks || []), ...loaded.issue_tasks])
if (targeted) {
  const known = new Set(cfg.clusters.flatMap((c) => c.tasks))
  const outside = [...only].filter((t) => !known.has(t))
  if (outside.length) log(`not in any cluster, so not scored: ${outside.join(', ')}`)
}
const clusters = cfg.clusters
  .map((c) => ({ ...c, tasks: targeted ? c.tasks.filter((t) => only.has(t)) : c.tasks }))
  .filter((c) => c.tasks.length)
if (!clusters.length) return { round: R, kind: KIND, skipped: 'no cluster task matches' }
log(`${KIND} round ${R}: ${clusters.length} clusters, ${clusters.reduce((n, c) => n + c.tasks.length, 0)} tasks, output ${OUT}`)

const SAFETY = `SAFETY, non-negotiable:
${cfg.sandbox.safety.map((line) => `- ${fill(line)}`).join('\n')}
- Don't read the source. You're a user: use only what the program shows and the user docs a person would find (${(cfg.user_docs || []).map((d) => `${A.repo}/${d}`).join(', ')}). Note when you had to go to the docs.
- Keep disk use small: copy sandboxes with \`cp -cR\` (clones), and delete your copies when you're done.
- Don't commit, push, comment, file issues or edit any repo file.`

const sandboxCopies = (name) => `Sandbox: copy it with \`cp -cR ${SB}/golden ${SB}/${name}-<n>\`${FRESH ? ` (and \`cp -cR ${FRESH} ${SB}/${name}-fresh\` for first-run tasks)` : ''}, a fresh copy whenever a task needs a clean start.`

const scoringFor = (c) => SURF.map((s) => {
  const na = c.tasks.filter((t) => (NA[s] || []).includes(t))
  const handoff = c.tasks.filter((t) => (HANDOFF[s] || []).includes(t))
  return `- ${s}: ${na.length ? `${na.join(', ')} ${na.length === 1 ? 'is' : 'are'} n/a here` : 'every task counts'}${handoff.length ? `; a correct, copyable command shown for ${handoff.join(', ')} counts as its route, judged on its merits` : ''}.`
}).join('\n')

const RESULTS = ['done', 'struggled', 'failed', 'no route', 'n/a']
const SEVERITY = ['blocker', 'major', 'minor', 'nit']

const TEST_SCHEMA = {
  type: 'object',
  properties: {
    ratings: { type: 'array', items: { type: 'object', properties: { surface: { type: 'string' }, rating: { type: 'integer', minimum: 0, maximum: 100 }, why: { type: 'string' } }, required: ['surface', 'rating', 'why'] } },
    results: { type: 'array', items: { type: 'object', properties: { task: { type: 'string' }, surface: { type: 'string' }, result: { type: 'string', enum: RESULTS }, steps: { type: 'integer' }, dead_ends: { type: 'integer' }, note: { type: 'string' } }, required: ['task', 'surface', 'result', 'steps', 'dead_ends', 'note'] } },
    findings: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, surface: { type: 'string' }, severity: { type: 'string', enum: SEVERITY }, task: { type: 'string' }, title: { type: 'string' }, repro: { type: 'string' }, observed: { type: 'string' }, expected: { type: 'string' } }, required: ['id', 'surface', 'severity', 'task', 'title', 'repro', 'observed', 'expected'] } },
    good: { type: 'array', items: { type: 'string' } },
    report_path: { type: 'string' },
  },
  required: ['ratings', 'results', 'findings', 'good', 'report_path'],
}

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    verdicts: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, reproduced: { type: 'boolean' }, severity: { type: 'string', enum: SEVERITY }, note: { type: 'string' } }, required: ['id', 'reproduced', 'severity', 'note'] } },
  },
  required: ['verdicts'],
}

phase('Sandbox')
const facts = await agent(`Build the golden sandbox for round ${R} of a UX evaluation of ${cfg.product}. The build to test is ${A.bin}, from ${A.repo}. Sandbox root: ${SB}/golden. Create it fresh: rm -rf it first if it exists, and only it.
${cfg.sandbox.build.map(fill).join('\n')}
Return in a few lines the facts testers need: what's in the sandbox, how each part shows up, anything surprising.`,
  { label: 'golden sandbox', phase: 'Sandbox' })
if (!facts) throw new Error('sandbox setup failed')
log(`sandbox ready at ${SB}/golden`)

const tests = await pipeline(
  clusters,
  (c) => agent(`You're testing the UX of ${cfg.product}, round ${R}, cluster "${c.key}".
Persona: ${cfg.personas[c.persona]}
${SAFETY}
${sandboxCopies(c.key)} Sandbox notes: ${facts}

Your tasks are these rows of ${TASKS}: ${c.tasks.join(', ')}. Read only each row's "${cfg.task_goal_column}" column, as a user would hear the goal from a friend. The other columns${cfg.task_map ? ` and ${rel(cfg.task_map)}` : ''} are spoilers: don't read them. Find the way yourself, trying what seems natural.
Do every task once on each surface, using only that surface:
${SURF.map((s) => `- ${s}: ${fill(cfg.surfaces[s])}`).join('\n')}
A task may have no route on a surface: say how far you got and what you'd expect, and mark it "no route".
Make a mistake on purpose in at least two tasks (${cfg.mistakes || 'a wrong name, a typo, interrupting something mid-way'}) and judge how the program helps you recover.
For every finding give the exact commands or keys and the exact output, or a screenshot under ${OUT}/${c.key}-shots/.

Scoring, the same every round so rounds compare:
- Rate each surface out of 100 as this persona, over your tasks: 90+ means you did every task without help or a dead end and would trust it for real; 50 means you got there with real struggle; under 30 means you gave up. Be honest; don't inflate.
- A task with no route on a surface is a fail there, and so is a hand-off (the surface only shows a command to run somewhere else) unless it's listed below. Either keeps that surface under ${T}.
${scoringFor(c)}
- An n/a task gets the result "n/a" on that surface and doesn't count toward its rating. If every task is n/a on a surface, leave that surface out of ratings.

Write your full report to ${OUT}/${c.key}.md (mkdir -p it): ratings with why, a per-task table, then each task's steps and findings. American English, no em dashes, no emoji. Finding ids like ${c.key}-1. Delete your sandbox copies at the end. Return the structured result.`,
    { label: `test:${c.key}`, phase: 'Test', schema: TEST_SCHEMA }),
  (ev, c) => (ev && ev.findings.length
    ? agent(`Reproduce these UX findings on ${cfg.product} from one tester (cluster ${c.key}) in a fresh sandbox, and judge each.
${SAFETY}
${sandboxCopies(`verify-${c.key}`)} Notes: ${facts}
Follow each finding's repro exactly; reproduced is true only if you saw it yourself. Set the severity you'd give it: blocker stops the persona finishing a core task; major finishes with real struggle or risk; minor is friction; nit is polish. Sandbox or test-harness artifacts are reproduced=false with a note. Be adversarial, but don't refute what you saw. Delete your sandbox copies at the end.
Findings: ${JSON.stringify(ev.findings)}`,
      { label: `verify:${c.key}`, phase: 'Verify', schema: VERDICT_SCHEMA }).then((v) => ({ ev, v }), () => ({ ev, v: null }))
    : { ev, v: null }),
)

const missing = clusters.filter((c, i) => !tests[i] || !tests[i].ev).map((c) => c.key)
if (missing.length) log(`no result from: ${missing.join(', ')}`)

const rows = clusters.flatMap((c, i) => {
  const t = tests[i]
  if (!t || !t.ev) return []
  const byId = new Map(((t.v && t.v.verdicts) || []).map((x) => [x.id, x]))
  const surfaces = {}
  for (const s of SURF) {
    const r = t.ev.ratings.find((x) => x.surface === s)
    const counted = t.ev.results.filter((x) => x.surface === s && x.result !== 'n/a')
    const blocked = counted.filter((x) => x.result === 'failed' || x.result === 'no route').map((x) => x.task)
    // a surface with no rating is left out only when every task on it was n/a
    surfaces[s] = r
      ? { rating: r.rating, pass: r.rating >= T && !blocked.length, blocked }
      : { rating: null, pass: counted.length ? false : null, blocked }
  }
  return [{
    cluster: c.key,
    persona: c.persona,
    surfaces,
    results: t.ev.results.map((x) => ({ task: x.task, surface: x.surface, result: x.result })),
    report: t.ev.report_path,
    findings: t.ev.findings.map((f) => ({ ...f, verdict: byId.get(f.id) || null })),
  }]
})
log(`ratings: ${rows.map((r) => `${r.cluster} ${SURF.map((s) => `${s} ${r.surfaces[s].rating === null ? 'n/a' : r.surfaces[s].rating}`).join(' ')}`).join('; ')}`)

const under = Object.fromEntries(SURF.map((s) => [s, rows
  .filter((r) => r.surfaces[s].pass === false)
  .map((r) => ({ cluster: r.cluster, rating: r.surfaces[s].rating, blocked: r.surfaces[s].blocked }))
  .sort((a, b) => (a.rating ?? -1) - (b.rating ?? -1))]))
const all = rows.flatMap((r) => r.findings)
const isSevere = (f) => f.verdict && f.verdict.reproduced && (f.verdict.severity === 'blocker' || f.verdict.severity === 'major')
// a reproduced finding at a gate severity fails the round whatever the ratings say
const open = all.filter((f) => f.verdict && f.verdict.reproduced && BLOCK_ON.includes(f.verdict.severity)).map((f) => `${f.id} ${f.verdict.severity}: ${f.title}`)
const roundPass = !missing.length && !open.length && SURF.every((s) => !under[s].length)
const streak = roundPass ? ((loaded.prior && loaded.prior.streak) || 0) + 1 : 0
// targeted rounds never count toward the gate
const gate = KIND === 'full'
  ? { threshold: T, round_pass: roundPass, streak, passed: streak >= cfg.gate.rounds_in_a_row, prior: loaded.prior, missing, under, open }
  : null
const findings = {
  total: all.length,
  reproduced: all.filter((f) => f.verdict && f.verdict.reproduced).length,
  unverified: all.filter((f) => !f.verdict).length,
  severe: all.filter(isSevere).length,
}
const results = {
  round: R,
  kind: KIND,
  at: A.at || null,
  bin: A.bin,
  repo: A.repo,
  issues: A.issues || [],
  gate,
  findings,
  clusters: rows.map((r) => ({ key: r.cluster, persona: r.persona, surfaces: r.surfaces, results: r.results, report: r.report })),
}

phase('Synthesize')
const synthesis = await agent(`You're synthesizing ${KIND} round ${R} of a UX evaluation of ${cfg.product}, run over task clusters from ${TASKS}.
First write ${OUT}/results.json with exactly this JSON, unchanged (pipe it through jq . to format):
${JSON.stringify(results)}

Tester results with each finding's verdict:
${JSON.stringify(rows)}
Earlier rounds' syntheses: ${previous.length ? previous.join(', ') : 'none'}. Read them. A concern there that this round hits again isn't new: name it and say whether it's fixed, improved or still there.
Do this:
1. Drop findings with reproduced=false (list them at the end with why). Keep unverified ones, marked.
2. Merge duplicates across clusters, listing who hit each. Use the verifier's severity.
3. Group new findings into fix concerns, each ${cfg.synthesis.pr_size}. Rank them by how much they'd raise the ratings.
4. For each concern, give the fix as a product and UX design, concretely enough for a builder, with the source files involved (you may read ${A.repo} now). Push back where a tester's suggestion is wrong.
5. ${cfg.synthesis.match} Issue index: ${cfg.synthesis.issue_index}.
6. A per-task table: each task id, its result on each surface, and its status in ${TASKS}, so the task list can be updated.
${gate ? `7. The gate (${T}+ on every surface of every cluster${BLOCK_ON.length ? ` with no reproduced ${BLOCK_ON.join(' or ')} finding` : ''}, ${cfg.gate.rounds_in_a_row} full rounds in a row): this round ${gate.round_pass ? 'passed' : 'did not pass'}, ${gate.streak} in a row, so the gate ${gate.passed ? 'has passed' : 'is still closed'}; the previous full round was ${gate.prior ? `${gate.prior.round} (streak ${gate.prior.streak})` : 'none'}. Under ${T}: ${JSON.stringify(under)}${missing.length ? `; no result from ${missing.join(', ')}, which fails the round` : ''}${open.length ? `; open ${BLOCK_ON.join(' or ')} findings, which fail the round: ${JSON.stringify(open)}` : ''}. Open with it: clusters at ${T}+, the three lowest on each surface, and whether this round and the one before both passed.` : '7. A targeted round never counts toward the gate: compare each task with its last full round instead.'}
Write ${OUT}/synthesis.md: ${gate ? 'the gate, then ' : ''}the ratings table (cluster, persona, one column per surface), the median and minimum of each surface, the per-task table, concerns in rank order with findings and repro, then dropped findings. American English, no em dashes, no emoji.
Return ONLY a short summary: ${gate ? 'the gate line, ' : ''}medians and minimums, tasks failed per surface, and the concern list one line each with the issues each matches.`,
  { label: 'synthesis', phase: 'Synthesize' })

return {
  round: R,
  kind: KIND,
  out: OUT,
  gate: gate && { round_pass: gate.round_pass, streak: gate.streak, passed: gate.passed, missing, open, under: Object.fromEntries(SURF.map((s) => [s, under[s].map((u) => `${u.cluster} ${u.rating ?? 'unrated'}`)])) },
  clusters: rows.map((r) => ({ cluster: r.cluster, ...Object.fromEntries(SURF.map((s) => [s, r.surfaces[s].rating])) })),
  findings,
  synthesis,
}
