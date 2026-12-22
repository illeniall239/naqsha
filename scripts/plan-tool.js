#!/usr/bin/env node
// naqsha plan tool: lets the build read one step's working set and update a
// step, instead of reading and rewriting the whole plan.js every step.
//
//   plan-tool.js step <plan.js> <S#>      what this step needs, and which references to read
//   plan-tool.js status <plan.js>         progress at a glance
//   plan-tool.js update-step <plan.js> <S#> < patch.json
//       { "status": "done", "notesAppend": "..." }  (status: todo | doing | done | blocked)
//   plan-tool.js set-meta <plan.js> < patch.json
//       { "status": "building" | "done", "buildReview": "pause" | "run",
//         "buildMode": "solo" | "crew", "crewParallel": 1-4,
//         "effort": "light" | "standard" | "thorough", "autoCompact": "on" | "off" }
//   plan-tool.js ready <plan.js> [S#,S#]  crew mode: steps that can start now, and which can run together,
//                                         beside the steps named as in review
//   plan-tool.js digest <plan.js>         the plan's whys in compact text, for /naqsha:learn
//   plan-tool.js checkpoint <plan.js> [S#] < checkpoint.json
//       { "did": "...", "next": "...", "red": "...", "files": [...], "open": [...] }
//       where you are inside a step, so a compaction or a new session picks up
//       there. Cleared when the step is set done. With no step: the coordinator's
//       own place between steps, cleared when the plan is done.
//   plan-tool.js recommend <plan.js>     when the user says to: each open question and
//                                         decision with a recommendation takes it
//   Any JSON patch can be the last argument instead of stdin: set-meta <plan.js> '{"status":"done"}'
//   plan-tool.js baseline <plan.js> < baseline.json
//       { "commit": "abc1234", "checks": [{ "check": "tests", "command": "npm test",
//         "result": "412 passed, 3 failed", "known": ["auth > refresh keeps the session"] }] }
//       the project's checks as they were before the build changed anything.
//       Only before the first step is done, so it can't be moved to hide a failure.
//   plan-tool.js cost <plan.js> [S#]      what planning, each step and each agent cost, from Claude Code's logs;
//                                         with a step, one line for it (the full breakdown goes on the page)
//   plan-tool.js check <plan.js>          what /naqsha:build would say: "Ready", or every gap it would
//                                         refuse for. Run it before telling the user to approve.
//   plan-tool.js roll <plan.js> [n] [k]   deal which of n candidates become the k options to show, so Claude's
//                                         own ranking, which puts the category default first, doesn't pick:
//                                         a design's worlds (direction.worlds), a demo's storyline ideas
//                                         (story.ideas)
//   plan-tool.js add-guard <plan.js> < guard.json
//       { "prevents", "tool", "rule", "check", "from", "step" } a new guard, numbered G#;
//       or { "id": "G2" } to mark a planned one added
//   plan-tool.js proof <plan.js> <S#> < proof.json
//       { "kind": "screenshot" | "video", "file": "evidence/S#/x.png", "caption" },
//       { "kind": "statechart", "mermaid", "caption" } or { "kind": "log", "text", "caption" }
'use strict';

const fs = require('fs');
const path = require('path');
const { readPlan, writePlan } = require('./plan-file.js');
const { costOf } = require('./cost.js');

// Loaded for every step: security first, test-first, modular, the review
// checklist, and the brief for the independent reviewer.
const ALWAYS = ['secure-coding', 'tdd', 'modularity', 'code-quality', 'independent-review', 'guards'];
// The rest load when a step needs them. The plan says so in steps[].standards;
// these file patterns are the fallback when it doesn't.
const BY_FILES = {
  'data-and-apis': /migrat|schema|\.sql$|openapi|swagger|\.proto$|\.graphql$|(^|\/)(api|routes?|controllers?|handlers?)\//i,
  operability: /config|\.env|docker|compose|health|worker|jobs?\/|queue|logger|telemetry|otel/i,
  reliability: /outbox|saga|consumer|producer|publisher|subscriber|redis|kafka|rabbit|sqs|pubsub|nats|celery|sidekiq|bullmq|(^|\/)(events?|messaging|queues?|jobs?|workers?|cron|schedul\w*|caches?|locks?)\//i,
  // CI, containers, infrastructure and deploy targets.
  delivery: /(^|\/)\.github\/workflows\/|(^|\/)\.gitlab-ci\.ya?ml$|jenkinsfile|(^|\/)\.circleci\/|azure-pipelines|bitbucket-pipelines|dockerfile|containerfile|\.dockerignore$|\.tf$|\.tfvars$|kustomization|skaffold|helmfile|(^|\/)(k8s|kubernetes|helm|charts|manifests|deploy|deployment|infra|infrastructure|terraform|pulumi)\/|(^|\/)(vercel\.json|netlify\.toml|fly\.toml|render\.ya?ml|railway\.(json|toml)|procfile|serverless\.ya?ml|wrangler\.toml|app\.ya?ml)$/i,
  'docs-and-setup': /readme|(^|\/)docs\/|\.md$|package\.json$|makefile$|justfile$|\.env\.example$|compose\.ya?ml$/i,
  'run-like-a-user': /(^|\/)(pages?|app|views?|components?|templates?|routes?|api|cli|cmd|bin)\//i,
  interface: /\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html)$|(^|\/)(components?|pages?|views?|screens?|ui|styles?|layouts?|theme)\//i,
};
const KNOWN = new Set([...ALWAYS, 'performance', ...Object.keys(BY_FILES)]);
const STEP_STATUS = new Set(['todo', 'doing', 'done', 'blocked']);
const LEARNINGS = 'LEARNINGS.md';
// Every agent naqsha starts gets a name, so the user can follow who's doing
// what. A step's names come from its position: the same after a handoff or a
// restart, and different for steps running side by side.
const NAMES = ['Atlas', 'Iris', 'Hermes', 'Athena', 'Orion', 'Nyx', 'Helios', 'Selene', 'Theia', 'Eos', 'Rhea', 'Leto',
  'Apollo', 'Artemis', 'Hestia', 'Demeter', 'Castor', 'Pollux', 'Phoebe', 'Themis', 'Hyperion', 'Calypso', 'Ariadne', 'Perseus'];
const namesFor = i => ({ worker: NAMES[i % NAMES.length], reviewer: NAMES[(i + NAMES.length / 2) % NAMES.length] });

const list = x => (Array.isArray(x) ? x : []);
// As the approval hook reads it: an empty reason isn't one.
const isNa = x => !!x && typeof x === 'object' && !Array.isArray(x) && typeof x.na === 'string' && x.na.trim() !== '';
const existing = plan => !!plan.context && !isNa(plan.context);
const one = x => String(x ?? '').replace(/\s+/g, ' ').trim();
const minute = iso => one(iso).slice(0, 16).replace('T', ' ');

function referencesFor(plan, step) {
  const why = new Map(ALWAYS.map(r => [r, 'always']));
  const add = (r, reason) => { if (!why.has(r)) why.set(r, reason); };
  if (plan.meta && plan.meta.kind === 'design') add('interface', 'a design build');
  for (const r of list(step.standards)) if (KNOWN.has(r)) add(r, 'the plan says so');
  const arch = plan.architecture && !isNa(plan.architecture) ? plan.architecture : {};
  if (list(arch.hotPaths).some(h => h.provedBy === step.id)) add('performance', 'this step proves a hot path');
  if (!Array.isArray(step.standards)) {
    for (const [r, re] of Object.entries(BY_FILES)) {
      const hit = list(step.files).find(f => re.test(f));
      if (hit) add(r, `touches ${hit}`);
    }
  }
  if (list(step.tests).some(t => ['acceptance', 'security'].includes(t.kind))) add('run-like-a-user', 'has acceptance or attack tests');
  const steps = list(plan.steps);
  if (steps[0] && steps[0].id === step.id) add('run-like-a-user', 'first step: take the baseline');
  if (steps.length && steps[steps.length - 1].id === step.id) {
    add('run-like-a-user', 'last step: the finish');
    add('docs-and-setup', 'last step: follow the README from a fresh clone');
  }
  return why;
}

// The independent review costs a fresh agent per step, so it goes where a
// second pair of eyes matters most. Security and test-first never scale with
// effort; this does. The finish review always covers the whole change.
function reviewFor(plan, step, refs) {
  const effort = (plan.meta && plan.meta.effort) || 'standard';
  if (effort === 'thorough') return { effort, why: ['effort is thorough: every step'] };
  const why = [];
  const sec = plan.security && !isNa(plan.security) ? plan.security : {};
  if (list(sec.threats).some(t => t.step === step.id)) why.push('it builds a threat mitigation');
  if (effort === 'standard') {
    if (refs.has('data-and-apis')) why.push('it changes data or an API');
    if (refs.has('reliability')) why.push('it writes to several systems, runs concurrently or caches');
    if (refs.has('delivery')) why.push('it changes CI, a container, infrastructure or a deploy');
    const arch = plan.architecture && !isNa(plan.architecture) ? plan.architecture : {};
    if (list(arch.hotPaths).some(h => h.provedBy === step.id)) why.push('it proves a hot path');
  }
  return { effort, why };
}

// A step changes what users see when a reference says so for its files, tests or the
// plan, not only for being first or last.
function userFacing(plan, step) {
  const why = referencesFor(plan, step).get('run-like-a-user');
  return !!why && !/^(first|last) step/.test(why);
}

// Walking the running app is the slowest serial part of a step (start it, drive it, save
// the proof), so below thorough it is spread out: every third step that changes what
// users see, and the finish. The verify command still grows with every user-facing step,
// so each walk covers what the steps before it added. A design is built to its previews,
// so each of its steps is walked.
function walkFor(plan, step) {
  const effort = (plan.meta && plan.meta.effort) || 'standard';
  const steps = list(plan.steps);
  if (steps[steps.length - 1] === step) return { walk: true, why: 'the last step: the finish walks every acceptance criterion' };
  if (!userFacing(plan, step)) return { walk: false, why: 'nothing a user sees changes' };
  if (effort === 'thorough') return { walk: true, why: 'effort is thorough: every user-facing step' };
  if ((plan.meta || {}).kind === 'design') return { walk: true, why: 'a design step is done when it matches its previews' };
  if (effort === 'light') return { walk: false, why: 'effort is light: the baseline and the finish only' };
  const n = steps.filter(s => userFacing(plan, s)).indexOf(step) + 1;
  return n % 3 === 0 ? { walk: true, why: `user-facing step ${n}: every third one is walked` }
    : { walk: false, why: `user-facing step ${n}: every third one is walked, and that walk covers this one` };
}

// The step and only what it touches, as compact text.
function stepView(plan, id, planFile) {
  const steps = list(plan.steps);
  const step = steps.find(s => s.id === id);
  if (!step) throw new Error(`no step ${id}; steps are ${steps.map(s => s.id).join(', ') || 'none'}`);
  const out = [];
  const section = (title, lines) => { if (lines.length) out.push(`## ${title}`, ...lines, ''); };
  const m = plan.meta || {};
  const done = steps.filter(s => s.status === 'done').length;

  out.push(`# ${one(m.title)} · ${step.id} of ${steps.length} (${done} done) · plan ${one(m.status)} · review: ${one(m.buildReview) || 'not set'}`, '');
  const c = step.checkpoint;
  if (c) {
    section(`Where you left off (${minute(c.at)}); check the files before trusting this`, [
      ...(c.did ? [`Did: ${one(c.did)}`] : []),
      ...(c.red ? [`Red: ${one(c.red)}`] : []),
      ...(c.next ? [`Next: ${one(c.next)}`] : []),
      ...(list(c.files).length ? [`Files in progress: ${c.files.join(', ')}`] : []),
      ...list(c.open).map(q => `Open: ${one(q)}`),
      // Recorded by the hook when a later turn ended without a checkpoint.
      ...(c.since ? [`Since then (${minute(c.since.at)}), uncommitted: ${list(c.since.files).join(', ') || 'nothing'}${c.since.more ? ` and ${c.since.more} more` : ''}${c.since.commit ? `; last commit ${one(c.since.commit)}` : ''}`] : []),
    ]);
  }
  section(`Step ${step.id}: ${one(step.title)} [${one(step.status) || 'todo'}]`, [
    ...(step.detail ? [one(step.detail)] : []),
    ...(list(step.files).length ? [`Files: ${step.files.join(', ')}`] : []),
    ...(list(step.dependsOn).length ? [`After: ${step.dependsOn.join(', ')}`] : []),
    ...(isNa(step.tests) ? [`Tests first: none (${one(step.tests.na)})`]
      : ['Tests first, in order:', ...list(step.tests).map((t, i) => `  ${i + 1}. ${one(t.test)}${t.kind ? ` [${t.kind}]` : ''}${t.seam ? ` at ${one(t.seam)}` : ''}`)]),
    `Done when: ${one(step.doneWhen)}`,
    ...(step.notes ? [`Notes so far: ${one(step.notes).slice(0, 600)}${one(step.notes).length > 600 ? '…' : ''}`] : []),
  ]);

  const sec = plan.security && !isNa(plan.security) ? plan.security : {};
  section('Threat mitigations this step builds', list(sec.threats).filter(t => t.step === step.id)
    .map(t => `- ${t.id}: ${one(t.threat)} → ${one(t.mitigation)}${t.ref ? ` (${one(t.ref)})` : ''}`));
  const req = plan.requirements && !isNa(plan.requirements) ? plan.requirements : {};
  section('Quality scenarios this step checks', list(req.nonFunctional).filter(n => list(n.verifiedBy).includes(step.id))
    .map(n => `- ${n.id}: ${one(n.text)}; measure: ${one(n.measure || n.target)}`));
  const arch = plan.architecture && !isNa(plan.architecture) ? plan.architecture : {};
  section('Hot paths this step proves', list(arch.hotPaths).filter(h => h.provedBy === step.id)
    .map(h => `- ${one(h.flow)}: size ${one(h.size)}, budget ${one(h.budget)}; approach: ${one(h.approach)}`));

  if (m.kind === 'design') {
    section('Screens this step builds (match the approved preview in each state)', list(plan.screens).filter(sc => list(step.screens).includes(sc.id))
      .flatMap(sc => [`- ${sc.id} ${one(sc.name)} [${one(sc.mode)}]: ${one(sc.purpose)}; states: ${list(sc.states).join(', ')}; preview: plan.js screens[id=${sc.id}].previews`,
        ...list(sc.needs).map(n => `  needs ${one(n.what)}: ${n.status === 'contract' ? `contract ${one(n.from)}, faked behind its adapter (owed: ${one(n.owed)})` : `${one(n.status)}, ${one(n.from)}`}`)]));
    const t = plan.tokens || {};
    section('Design tokens (use these, never raw values)', [
      ...(m.approach ? [`Approach: ${m.approach}${m.approach === 'extend' ? ': match the existing system exactly' : m.approach === 'refine' ? ': keep the identity, raise the quality' : ': the new direction, shipped in pieces'}`] : []),
      ...(list(t.color).length ? [`Color: ${list(t.color).map(c => `${one(c.name)} ${one(c.value)} (${one(c.role)})`).join('; ')}`] : []),
      ...(list(t.type && t.type.families).length ? [`Type: ${t.type.families.map(f => `${one(f.name)} for ${one(f.role)}`).join('; ')}; scale ${list(t.type.scale).map(x => `${one(x.name)} ${one(x.size)}`).join(', ')}`] : []),
      ...(list(t.space).length ? [`Space: ${t.space.join(', ')}`] : []),
      ...(list(t.radius).length ? [`Radius: ${t.radius.map(r => typeof r === 'object' ? `${one(r.name)} ${one(r.value)}` : r).join(', ')}`] : []),
      ...(Object.keys(t.motion || {}).length ? [`Motion tokens: ${Object.entries(t.motion).map(([k, v]) => `${k} ${one(v)}`).join(', ')}`] : []),
      ...(plan.direction && plan.direction.motion ? [`Motion language: ${one(plan.direction.motion)}`] : []),
      ...(plan.direction && plan.direction.signature ? [`Signature: ${one(plan.direction.signature)}`] : []),
    ]);
  }

  section('Existing code that relies on what this step changes (update each)', list(plan.impact).flatMap(i =>
    list(i.users).filter(u => u.step === step.id).map(u => `- ${one(u.where)}: ${one(i.change)}${u.what ? ` (${one(u.what)})` : ''}`)));

  const files = list(step.files);
  const touched = list(arch.components).filter(c => c.location && files.some(f => f.startsWith(c.location.replace(/^\.\//, ''))));
  section(touched.length ? 'Modules it touches' : 'Modules', (touched.length ? touched : list(arch.components))
    .map(c => `- ${one(c.name)}${c.location ? ` (${c.location})` : ''}: ${one(c.responsibility)}${c.interface ? `; interface: ${one(c.interface)}` : ''}${c.hides ? `; hides: ${one(c.hides)}` : ''}`));

  const ctx = plan.context && !isNa(plan.context) ? plan.context : {};
  section('Conventions and reuse', [
    ...list(ctx.conventions).map(c => `- ${one(c.text)}${c.ref ? ` (${c.ref})` : ''}`),
    ...list(ctx.reuse).map(r => `- reuse ${one(r.what)}${r.ref ? ` (${r.ref})` : ''}`),
  ]);
  // The plan decided what gets built; this is how it gets built without code it doesn't
  // need. Less code means nothing unneeded, not shorter or cleverer code: what is written
  // stays plain, complete and correct, and the safety work is never what gets cut.
  section('Write only the code this step needs', [
    'Before each piece of code, stop at the first that holds: it isn\'t needed for this step (leave it out, and leave what a later step builds to that step); ' +
    'the codebase already has it (call it); the standard library, the platform or an allowed dependency does it (use that); ' +
    'a few plain lines do it (no module, layer, option or abstraction beyond the modules above). Only then write it, complete.',
    'Fewer pieces, still modular (modularity.md): each line goes in the module whose job it is, behind its interface, and the modules the plan designed are built ' +
    'even if one place calls them today (one owner for each outside system, one place for each security control). What is left out is a wrapper that only ' +
    'forwards, an interface with one implementation, an option nothing sets.',
    'Less code means less that isn\'t needed, never worse code: no packing logic into clever one-liners, no skipped edge cases, no swallowed errors, ' +
    'no names shortened past clear. What you write handles every case this step\'s tests and the plan name, and reads plainly.',
    'Never cut: the tests, input validation at trust boundaries, error and data-loss handling, the threat mitigations, accessibility.',
  ]);
  section('Decisions (all, one line each)', list(plan.decisions)
    .map(d => `- ${d.id}: ${one(d.question)} → ${one(d.choice) || `[${one(d.status)}]`}`));
  section('Dependencies the plan allows', isNa(plan.dependencies) ? [] : list(plan.dependencies)
    .map(d => `- ${one(d.name)}@${one(d.version)}`));

  const t = plan.testing && !isNa(plan.testing) ? plan.testing : {};
  const refs = referencesFor(plan, step);
  section('Checks', [
    ...list(t.securityChecks).map(c => `- ${one(c.check)}: \`${one(c.command)}\`${c.when ? ` (${one(c.when)})` : ''}`),
    ...(isNa(t.uiChecks) ? [] : list(t.uiChecks)).map(c => `- ${one(c.check)}: \`${one(c.command)}\``),
    ...(refs.has('run-like-a-user') && t.runIt && !isNa(t.runIt)
      ? [`- Run it: data \`${one(t.runIt.data)}\`; start \`${one(t.runIt.start)}\`; ready \`${one(t.runIt.ready)}\`; drive by ${one(t.runIt.drive)}; stop \`${one(t.runIt.stop)}\``] : []),
  ]);
  section('Seams tests go through', list(t.seams).map(s => `- ${one(s.seam)}`));
  const b = plan.baseline;
  if (b) {
    section(`Baseline before the build (${minute(b.at)}${b.commit ? `, ${one(b.commit)}` : ''}): what was already failing. Don't fix it here and don't add to it`,
      list(b.checks).flatMap(c => [`- ${one(c.check)}: ${one(c.result)}${c.command ? ` (\`${one(c.command)}\`)` : ''}`,
        ...list(c.known).slice(0, 10).map(k => `  - ${one(k)}`), ...(list(c.known).length > 10 ? [`  - and ${c.known.length - 10} more`] : [])]));
  } else if (existing(plan) && !steps.some(s => s.status === 'done')) {
    section('Baseline', ['Not taken yet. Before this step changes anything, run the whole test suite, the linters and type checks, and the security checks, and record what already fails with `plan-tool.js baseline`.']);
  }
  if (steps[steps.length - 1] === step) {
    section('Acceptance criteria (finish)', list(t.acceptance).map(a => `- ${a.id}: ${one(a.text)}`));
  }
  // The project's guards: what this step adds, and what holds already, so the
  // worker builds inside them instead of around them.
  const guards = Array.isArray(plan.guards) ? plan.guards.filter(g => g && g.id) : [];
  section('Guards (guards.md)', [
    ...guards.filter(g => g.step === step.id && g.status !== 'added').map(g => `- Add in this step: ${g.id} ${one(g.prevents)} (${one(g.tool)}: ${one(g.rule)}; runs in ${one(g.check)})`),
    ...guards.filter(g => g.status === 'added').map(g => `- In place: ${g.id} ${one(g.prevents)} (${one(g.tool)}: ${one(g.rule)})`),
    ...(guards.length ? ['Never loosen, baseline or disable one to get this step through; that is a deviation.'] : []),
  ]);
  const walk = walkFor(plan, step);
  const crewBuild = m.buildMode === 'crew';
  const adds = userFacing(plan, step) || walk.walk ? ` Add this step's flows to the verify command${crewBuild ? ' (the worker does, in its branch)' : ''}, so ${walk.walk ? 'the walk' : 'the next walk'} covers them.` : '';
  section('Walk the app (run-like-a-user.md)', [walk.walk
    ? `After this step: yes (${walk.why}). ${crewBuild ? 'The coordinator walks it after landing, never the worker or the reviewer' : 'Walk it'} through the verify command, and save the proof.${adds}`
    : `Not after this step (${walk.why}).${adds}`]);
  const review = reviewFor(plan, step, refs);
  const names = namesFor(steps.indexOf(step));
  section('Independent review', [review.why.length
    ? `Required: ${review.why.join('; ')}. ${review.effort === 'thorough'
      ? 'Depth: thorough (up to three rounds; the reviewer reruns every check, the whole suite included).'
      : `Depth: ${review.effort} (one round; the reviewer reruns the attack tests of the threats this step builds and breaks the code for a key test or two, and takes the worker's suite, lint and security-check results where they ran at the commit under review, rerunning only what has none there; never the app, an emulator or a device suite. ${m.buildMode === 'crew' ? 'The coordinator checks' : 'You check'} each blocking fix: it comes with a test that fails without it. Only a security fix goes back to the reviewer, once).`}`
    : `Not needed for this step (effort ${review.effort}: no threat mitigation${review.effort === 'standard' ? ', data or API change, concurrency or caching, CI or deploy change, or hot path' : ''}). The builder's own review (code-quality.md) is the check; the finish review covers it.`]);
  // Only a crew build has a worker to name; every build has reviewers.
  const crew = m.buildMode === 'crew';
  const first = crew ? names.worker : names.reviewer;
  section('Names', [
    `${crew ? `Worker: ${names.worker}. ` : ''}Reviewer: ${names.reviewer}.` +
      (steps[steps.length - 1] === step ? ` Finish reviewer: ${namesFor(steps.length).reviewer}.` : ''),
    `Whoever starts the agent puts the name first in its description ("${first} · ${crew ? 'build' : 'review'} ${step.id}"), open its brief with "You are ${first}", and use it when you tell the user who is doing what.`,
  ]);
  section('References to read for this step (skip any already read in this context)',
    [...refs].map(([r, reason]) => `- ${r}.md: ${reason}`));
  const tn = plan.tuning;
  if (tn) {
    section('How this build is tuned (from its own measurements; quality is fixed)', [
      `- Workers hand off at about ${tn.handoffCalls} tool calls: commit at the next green and report a handoff.`,
      ...list(tn.rules).map(r => `- For ${r.who}s: ${one(r.text)}`),
      '- Never changed by tuning: the models, the reviews, and every test and check the step names.',
    ]);
  }
  const learnings = planFile && path.join(path.dirname(path.dirname(planFile)), LEARNINGS);
  if (learnings && fs.existsSync(learnings)) {
    section('Project learnings', [`- ${learnings}: read once per conversation; add what this step teaches`]);
  }
  return out.join('\n');
}

// Everything a guide needs to explain what was built and why, with the ids
// it cites, and without the bulk (pros and cons tables, evidence logs).
function digestView(plan, planFile) {
  const out = [];
  const m = plan.meta || {};
  const section = (title, lines) => { if (lines.length) out.push(`## ${title}`, ...lines, ''); };
  const obj = x => (x && typeof x === 'object' && !isNa(x) ? x : {});
  const ans = a => !a ? '' : typeof a === 'string' ? a : [list(a.choice).join(', '), a.text, a.note && `(${a.note})`].filter(Boolean).join(' · ');
  const short = (x, n = 300) => { const t = one(x); return t.length > n ? t.slice(0, n) + '…' : t; };

  out.push(`# ${one(m.title)} · ${one(m.kind)} · plan ${one(m.status)} · effort ${one(m.effort) || 'standard'}`,
    `Built for: ${one(m.developer) || 'not recorded'}`, '');
  const sum = obj(plan.summary);
  section('What and who', [
    ...(sum.problem ? [`Problem: ${one(sum.problem)}`] : []),
    ...(sum.outcome ? [`Outcome: ${one(sum.outcome)}`] : []),
    ...list(sum.users).map(u => `User: ${one(u)}`),
    ...list(sum.goals).map(g => `Goal: ${one(g)}`),
    ...list(sum.nonGoals).map(g => `Not a goal: ${one(g)}`),
  ]);
  section("The user's answers (cite as Q#)", list(plan.questions).filter(q => q.status === 'answered')
    .map(q => `- ${q.id}: ${one(q.question)} → ${short(ans(q.answer), 200)}`));
  section('Decisions (cite as D#)', list(plan.decisions).map(d => [
    `- ${d.id}: ${one(d.question)} → ${one(d.choice) || `[${one(d.status)}]`} (${one(d.decidedBy) || 'undecided'})`,
    ...(d.why ? [`  why recommended: ${short(d.why)}`] : []),
    ...(d.note ? [`  the user's note: ${short(d.note)}`] : []),
    ...(list(d.options).length > 1 ? [`  passed over: ${list(d.options).map(o => one(o.name)).filter(n => n !== one(d.choice)).join('; ')}`] : []),
    ...(d.consequences ? [`  consequences: ${short(d.consequences)}`] : []),
  ].join('\n')));
  section('Research (cite the source)', isNa(plan.research) ? [] : list(plan.research).map(r =>
    `- ${one(r.topic)}: ${short(r.finding)}${list(r.sources).length ? ` [${list(r.sources).map(x => `${one(x.url || x.title)}${x.accessed ? ` ${one(x.accessed)}` : ''}`).join('; ')}]` : ''}`));
  section('Prior art', isNa(plan.priorArt) ? [`Searched, nothing comparable: ${one(plan.priorArt.na)}`] : list(plan.priorArt).map(a =>
    `- ${one(a.name)} (${one(a.verdict)}): ${short(a.why, 200)}${list(a.takeaways).length ? `; takeaways: ${list(a.takeaways).map(one).join('; ')}` : ''}`));
  const arch = obj(plan.architecture);
  section('Architecture', [
    ...(arch.overview ? [short(arch.overview, 600)] : []),
    ...(arch.style ? [`Style: ${arch.style.existing ? one(arch.style.existing) + ' (already there)' : `decided in ${one(arch.style.decision)}`}`] : []),
    ...list(arch.components).map(c => `- module ${one(c.name)}${c.location ? ` (${one(c.location)})` : ''}: ${one(c.responsibility)}${c.interface ? `; interface: ${one(c.interface)}` : ''}${c.hides ? `; hides: ${one(c.hides)}` : ''}${list(c.uses).length ? `; uses: ${c.uses.join(', ')}` : ''}`),
    ...list(arch.dataModel).map(d => `- data ${one(d.entity)}: ${one(d.fields)}${d.notes ? ` (${one(d.notes)})` : ''}`),
    ...list(arch.interfaces).map(i => `- interface ${one(i.name)}: ${one(i.contract)}`),
    ...list(arch.hotPaths).map(h => `- hot path ${one(h.flow)}: ${one(h.size)}, budget ${one(h.budget)}; ${one(h.approach)}`),
  ]);
  const req = obj(plan.requirements);
  section('Quality scenarios (cite as N#)', list(req.nonFunctional).map(n => `- ${n.id}: ${one(n.text)}; measure: ${one(n.measure || n.target)} (${one(n.priority)}, from ${one(n.source)})`));
  section('Constraints', list(req.constraints).map(c => `- ${one(c)}`));
  const sec = obj(plan.security);
  section('Security (cite as T#)', [
    ...list(sec.assets).map(a => `Protects: ${one(a)}`),
    ...list(sec.threats).map(t => `- ${t.id}: ${one(t.threat)} → ${t.acceptedBy === 'user' ? `accepted by the user: ${one(t.acceptedReason)}` : `${one(t.mitigation)} (built in ${one(t.step)})`}`),
  ]);
  section('New dependencies', isNa(plan.dependencies) ? [] : list(plan.dependencies).map(d => `- ${one(d.name)}@${one(d.version)}: ${one(d.why)} (${one(d.license)})${d.insteadOf ? `; instead of ${one(d.insteadOf)}` : ''}`));
  const t = obj(plan.testing);
  section('Testing', [
    ...list(t.strategy).map(x => `- ${one(x)}`),
    ...list(t.seams).map(x => `- seam ${one(x.seam)}: catches ${one(x.catches)}`),
    ...list(t.securityChecks).map(x => `- check ${one(x.check)}: \`${one(x.command)}\``),
    ...(t.runIt && !isNa(t.runIt) ? [`- run it: start \`${one(t.runIt.start)}\`, driven by ${one(t.runIt.drive)}`] : []),
  ]);
  section('What relied on the changed code', isNa(plan.impact) ? [] : list(plan.impact).map(i =>
    `- ${one(i.change)}: ${list(i.users).map(u => one(u.where)).join(', ') || 'no users found'}${i.outside ? `; outside the repo: ${one(i.outside)}` : ''}`));
  if (m.kind === 'design') {
    const d = obj(plan.direction);
    section('Design direction', [
      ...(d.brief ? [`Brief: ${one(d.brief)}`] : []), ...(d.scene ? [`Scene: ${one(d.scene)}`] : []),
      ...list(d.principles).map(x => `Principle: ${one(x)}`), ...(d.signature ? [`Signature: ${one(d.signature)}`] : []),
      ...list(d.references).map(r => `Reference: ${one(r.name)}${r.url ? ` [${one(r.url)}]` : ''}: ${one(r.take)}`),
      ...list(d.defaultsAvoided).map(x => `Avoided: ${one(x.default)} → ${one(x.instead)}`),
    ]);
    section('Screens (cite as SC#)', list(plan.screens).map(sc => `- ${sc.id} ${one(sc.name)} [${one(sc.mode)}]: ${one(sc.purpose)}; states: ${list(sc.states).join(', ')}`));
  }
  section('Steps (what was built, in order)', list(plan.steps).map(st => `- ${st.id} [${one(st.status) || 'todo'}] ${one(st.title)}${list(st.files).length ? ` — ${st.files.join(', ')}` : ''}`));
  section('Deliberately not done', list(plan.rejected).map(r => `- ${one(r.option)}: ${one(r.why)}`));
  section('Later milestones (planned separately)', list(plan.later).map(l => `- ${one(l.title)}: ${one(l.adds)} (later because ${one(l.why)})`));
  section('Needs the user', list(plan.needsYou).map(n => `- ${one(n.what)} (${one(n.when)})`));
  section('Risks', list(plan.risks).map(r => `- ${one(r.risk)} (${one(r.likelihood)}/${one(r.impact)}): ${one(r.mitigation)}`));
  const learnings = planFile && path.join(path.dirname(path.dirname(planFile)), LEARNINGS);
  if (learnings && fs.existsSync(learnings)) section('Project learnings', [`Read ${learnings} too: what the build learned the hard way.`]);
  return out.join('\n');
}

function statusView(plan) {
  const steps = list(plan.steps);
  const m = plan.meta || {};
  const next = steps.find(s => s.status !== 'done');
  const left = timeLeft(plan);
  const c = plan.checkpoint;
  return [
    `# ${one(m.title)} · plan ${one(m.status)} · ${steps.filter(s => s.status === 'done').length}/${steps.length} steps done`,
    ...steps.map(s => `- ${s.id} [${one(s.status) || 'todo'}] ${one(s.title)}${s.checkpoint ? ` (checkpoint ${minute(s.checkpoint.at)}: next ${one(s.checkpoint.next)})` : ''}`),
    ...(c && m.status !== 'done' ? [`Coordinator's checkpoint (${minute(c.at)}): ${c.did ? `did ${one(c.did)}; ` : ''}next ${one(c.next)}${list(c.open).length ? `; open: ${c.open.map(one).join('; ')}` : ''}`] : []),
    next ? `Next: ${next.id}` : 'All steps done.',
    ...(left ? [`Time left: ${left.text}`] : []),
  ].join('\n');
}

// How long the rest takes, from this build's own measured steps (plan.cost, which
// `cost` fills in after each step): the middle half of the steps done so far, times
// the steps left. Measured, never guessed: nothing is said until two steps are timed.
function timeLeft(plan) {
  const steps = list(plan.steps);
  const per = steps.filter(s => s.status === 'done').map(s => plan.cost && plan.cost.steps && plan.cost.steps[s.id] && plan.cost.steps[s.id].minutes)
    .filter(n => n > 0).sort((a, b) => a - b);
  const todo = steps.filter(s => s.status !== 'done').length;
  if (!todo || per.length < 2) return null;
  const q = f => per[Math.min(per.length - 1, Math.floor(f * per.length))];
  const lo = q(0.25) * todo, hi = q(0.75) * todo;
  const h = n => (n >= 90 ? `${(n / 60).toFixed(n >= 600 ? 0 : 1)} h` : `${Math.round(n)} min`);
  const crew = (plan.meta || {}).buildMode === 'crew' && (Number(plan.meta.crewParallel) || 2) > 1;
  return { lo, hi, text: `about ${h(lo)} to ${h(hi)} of active work, for ${todo} step${todo > 1 ? 's' : ''} at ${h(q(0.25))} to ${h(q(0.75))} each (the middle of the ${per.length} measured so far)${crew ? '; steps running side by side finish sooner' : ''}. Time waiting on the user isn't counted.` };
}

// Steps whose dependencies are done, batched so that steps running at the
// same time never touch the same file (a conflict a merge can't settle well).
// A step whose worker is done and whose review is running (named by the
// coordinator) keeps its files and its dependents waiting, but not a slot: the
// next step builds while it's reviewed.
function readyView(plan, reviewing = []) {
  const steps = list(plan.steps);
  const done = new Set(steps.filter(s => s.status === 'done').map(s => s.id));
  const inReview = new Set(reviewing);
  const unknown = reviewing.filter(id => !steps.some(s => s.id === id && s.status === 'doing'));
  if (unknown.length) throw new Error(`in review must be steps in progress; ${unknown.join(', ')} ${unknown.length === 1 ? 'isn\'t' : 'aren\'t'}`);
  const held = steps.filter(s => s.status === 'doing');
  const doing = held.filter(s => !inReview.has(s.id));
  const ready = steps.filter(s => (s.status || 'todo') === 'todo' && list(s.dependsOn).every(d => done.has(d)));
  // Two at once unless the plan says otherwise: tests that share a database, ports or files set 1.
  const limit = Number(plan.meta.crewParallel) || 2;
  const busy = new Set(held.flatMap(s => list(s.files)));
  const batch = [];
  const wait = [];
  for (const s of ready) {
    const shared = list(s.files).filter(f => busy.has(f));
    if (batch.length + doing.length < limit && !shared.length) {
      batch.push(s);
      list(s.files).forEach(f => busy.add(f));
    } else {
      wait.push(`${s.id}${shared.length ? ` (shares ${shared.join(', ')})` : ' (parallel limit)'}`);
    }
  }
  const blocked = steps.filter(s => (s.status || 'todo') === 'todo' && !ready.includes(s))
    .map(s => `${s.id} (after ${list(s.dependsOn).filter(d => !done.has(d)).join(', ')})`);
  return [
    `# Crew: ${doing.length} building${doing.length ? ` (${doing.map(s => s.id).join(', ')})` : ''}${inReview.size ? `, ${inReview.size} in review (${[...inReview].join(', ')})` : ''}, parallel limit ${limit}`,
    `Start now: ${batch.map(s => s.id).join(', ') || 'nothing'}`,
    ...(wait.length ? [`Ready but waiting: ${wait.join(', ')}`] : []),
    ...(blocked.length ? [`Not ready: ${blocked.join(', ')}`] : []),
    ...(!batch.length && !held.length && !ready.length && !blocked.length ? ['All steps done.'] : []),
  ].join('\n');
}

function updateStep(plan, id, patch) {
  const step = list(plan.steps).find(s => s.id === id);
  if (!step) throw new Error(`no step ${id}`);
  const allowed = new Set(['status', 'notes', 'notesAppend']);
  for (const k of Object.keys(patch)) if (!allowed.has(k)) throw new Error(`can't set "${k}" on a step here; edit the plan for that`);
  if ('status' in patch) {
    if (!STEP_STATUS.has(patch.status)) throw new Error(`step status must be one of ${[...STEP_STATUS].join(', ')}`);
    step.status = patch.status;
    // When it ran, so its cost can be told apart from the steps around it.
    if (patch.status === 'doing' && !step.startedAt) step.startedAt = new Date().toISOString();
    if (patch.status === 'done') step.doneAt = new Date().toISOString();
  }
  if (typeof patch.notes === 'string') step.notes = patch.notes;
  if (step.status === 'done') delete step.checkpoint;
  if (typeof patch.notesAppend === 'string' && patch.notesAppend.trim()) {
    step.notes = step.notes ? `${step.notes}\n${patch.notesAppend.trim()}` : patch.notesAppend.trim();
  }
}

// The latest checkpoint only: where you are now, not a history. Without a step, it is
// the coordinator's own place between steps (what landed, which workers run).
function checkpoint(plan, id, patch) {
  const step = id ? list(plan.steps).find(s => s.id === id) : null;
  if (id && !step) throw new Error(`no step ${id}; steps are ${list(plan.steps).map(s => s.id).join(', ') || 'none'}`);
  if (step && step.status === 'done') throw new Error(`${id} is done; checkpoints are for the step in progress. To keep your own place between steps, checkpoint the plan: checkpoint <plan.js> with no step`);
  const allowed = new Set(['did', 'next', 'red', 'files', 'open']);
  for (const k of Object.keys(patch)) if (!allowed.has(k)) throw new Error(`a checkpoint has did, next, red, files and open, not "${k}"`);
  if (!String(patch.next || '').trim()) throw new Error('a checkpoint needs "next": what you will do when you pick this up');
  const text = v => typeof v === 'string' && v.length <= 2000;
  if (![patch.did ?? '', patch.next, patch.red ?? ''].every(text)) throw new Error('did, next and red are short text');
  for (const k of ['files', 'open']) {
    if (patch[k] !== undefined && !(Array.isArray(patch[k]) && patch[k].length <= 50 && patch[k].every(text))) throw new Error(`${k} is a short list of text`);
  }
  if (step) step.checkpoint = { at: new Date().toISOString(), ...patch };
  else plan.checkpoint = { at: new Date().toISOString(), ...patch };
}

// What the project's checks said before the build touched anything, so a step
// is judged by what it adds, and old failures are reported instead of "fixed"
// on the side. Taken once: after a step is done it would only hide failures.
function baseline(plan, patch) {
  if (list(plan.steps).some(s => s.status === 'done')) throw new Error('a step is already done; the baseline is what the checks said before the build, so it is taken once, before then');
  if (!['approved', 'building'].includes(plan.meta.status)) throw new Error(`the plan is ${plan.meta.status}; the baseline is taken when the build starts`);
  for (const k of Object.keys(patch)) if (!['commit', 'checks'].includes(k)) throw new Error(`a baseline has commit and checks, not "${k}"`);
  const text = (v, n = 2000) => typeof v === 'string' && v.length <= n;
  const ok = Array.isArray(patch.checks) && patch.checks.length && patch.checks.length <= 30 && patch.checks.every(c => c && typeof c === 'object' &&
    text(c.check, 200) && c.check.trim() && text(c.result) && c.result.trim() && (c.command === undefined || text(c.command)) &&
    (c.known === undefined || (Array.isArray(c.known) && c.known.length <= 500 && c.known.every(k => text(k, 500)))));
  if (!ok) throw new Error('checks is a list of { check, command, result, known: [what already fails] }, each with its check and result');
  if (patch.commit !== undefined && !text(patch.commit, 64)) throw new Error('commit is a short hash');
  plan.baseline = { at: new Date().toISOString(), ...patch };
}

// When the user says to take the recommendations ("use recommended"), each open
// question and decision that has one takes it, recorded as theirs to accept. Only on a
// draft, and only what has a recommendation; the rest is named, still open.
function recommend(plan) {
  if (plan.meta.status !== 'draft') throw new Error(`the plan is ${plan.meta.status}; recommendations are taken while it's a draft`);
  const took = [], left = [];
  for (const q of list(plan.questions)) {
    if (!q || q.status === 'answered') continue;
    if (q.recommendation === undefined || q.recommendation === null || q.recommendation === '') { left.push(q.id); continue; }
    q.answer = { choice: [String(q.recommendation)], text: '', note: 'the recommendation, as the user asked' };
    q.status = 'answered';
    took.push(q.id);
  }
  for (const d of list(plan.decisions)) {
    if (!d || d.status === 'decided') continue;
    if (!d.recommendation) { left.push(d.id); continue; }
    Object.assign(d, { choice: d.recommendation, decidedBy: 'user accepted recommendation', status: 'decided' });
    took.push(d.id);
  }
  if (took.length && Array.isArray(plan.changelog)) plan.changelog.push({ date: new Date().toISOString().slice(0, 10), change: `Took the recommendation for ${took.join(', ')}, as the user asked`, by: 'user' });
  return `Took the recommendation for: ${took.join(', ') || 'nothing open'}.${left.length ? ` Still open, with no recommendation: ${left.join(', ')}; ask the user.` : ''}`;
}

// Approval belongs to the user's /naqsha:build; this never sets it.
function setMeta(plan, patch) {
  const rules = {
    status: ['building', 'done'], buildReview: ['pause', 'run'], buildMode: ['solo', 'crew'], crewParallel: [1, 2, 3, 4],
    effort: ['light', 'standard', 'thorough'], autoCompact: ['on', 'off'],
  };
  for (const [k, v] of Object.entries(patch)) {
    if (!rules[k]) throw new Error(`can't set meta.${k} here`);
    if (!rules[k].includes(v)) throw new Error(`meta.${k} must be one of ${rules[k].join(', ')}`);
    if (k === 'status' && !['approved', 'building'].includes(plan.meta.status)) {
      throw new Error(`the plan is ${plan.meta.status}; only an approved plan can be built`);
    }
    plan.meta[k] = v;
  }
  if (plan.meta.status === 'done') delete plan.checkpoint;
}

// How the user last chose to run a build in this project, so the next plan
// starts the same way without asking again. Kept in .claude/naqsha.json.
const BUILD_CHOICES = ['buildReview', 'buildMode', 'crewParallel'];
function rememberBuild(planFile, patch) {
  const picked = BUILD_CHOICES.filter(k => k in patch);
  if (!picked.length) return;
  const { projectRoot } = require('./cost.js');
  const root = projectRoot(planFile);
  // Only in a real project: never beside a plan in a stray folder.
  if (!fs.existsSync(path.join(root, '.git')) && !fs.existsSync(path.join(root, '.naqsha'))) return;
  const config = path.join(root, '.claude', 'naqsha.json');
  let c;
  try { c = readJsonFile(config); } catch { return; } // a broken file is the user's to fix; the plan still records it
  c.build = { ...(c.build && typeof c.build === 'object' ? c.build : {}) };
  for (const k of picked) c.build[k] = patch[k];
  writeJsonFile(config, c);
}
function lastBuild(planFile) {
  const { projectRoot } = require('./cost.js');
  let c;
  try { c = readJsonFile(path.join(projectRoot(planFile), '.claude', 'naqsha.json')); } catch { return {}; }
  const b = c.build && typeof c.build === 'object' ? c.build : {};
  const rules = { buildReview: ['pause', 'run'], buildMode: ['solo', 'crew'], crewParallel: [1, 2, 3, 4] };
  return Object.fromEntries(BUILD_CHOICES.filter(k => rules[k].includes(b[k])).map(k => [k, b[k]]));
}
function lastBuildLine(plan, planFile) {
  const last = lastBuild(planFile);
  // Crew mode isn't offered at light effort, whatever the last build used.
  if (plan.meta.effort === 'light' && last.buildMode === 'crew') { delete last.buildMode; delete last.crewParallel; }
  const unset = BUILD_CHOICES.filter(k => plan.meta[k] == null && last[k] !== undefined); // null is unset, as plan-format writes it
  if (!unset.length || plan.meta.status === 'done') return '';
  const words = { buildReview: v => (v === 'run' ? 'run through' : 'pause after each step'), buildMode: v => v, crewParallel: v => `${v} at a time` };
  return `Last build in this project: ${unset.map(k => words[k](last[k])).join(', ')}. Use the same (set-meta with ${JSON.stringify(Object.fromEntries(unset.map(k => [k, last[k]])))}) and say so in one line, unless the user asks otherwise.`;
}

const compact = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

// Auto-compaction for this project: Claude Code compacts on its own once a session's
// context reaches the window, instead of near the model's limit, where every action
// re-reads hundreds of thousands of tokens. On by default (the hook turns it on); written
// to .claude/settings.local.json, which is this machine's and kept out of git. Turning it
// off is remembered in .claude/naqsha.json, and takes out only what naqsha wrote.
const COMPACT_WINDOW = 300000;
function readJsonFile(file) {
  if (!fs.existsSync(file)) return {};
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${file} isn't valid JSON; fix it first, nothing was changed`); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`${file} isn't a JSON object; nothing was changed`);
  return j;
}
function writeJsonFile(file, j) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
}
function autoCompactAt(root, on, { remember = false } = {}) {
  const file = path.join(root, '.claude', 'settings.local.json');
  const config = path.join(root, '.claude', 'naqsha.json');
  const settings = readJsonFile(file);
  if (remember) {
    const c = readJsonFile(config);
    if (on) delete c.autoCompact; else c.autoCompact = false;
    writeJsonFile(config, c);
  }
  if (on) {
    if (settings.autoCompactWindow) {
      return { changed: false, text: settings.autoCompactWindow === COMPACT_WINDOW ? 'auto-compaction is on' : `auto-compaction already set to ${settings.autoCompactWindow} tokens in .claude/settings.local.json; left as it is` };
    }
    settings.autoCompactWindow = COMPACT_WINDOW;
  } else if (settings.autoCompactWindow === COMPACT_WINDOW) delete settings.autoCompactWindow;
  else return { changed: false, text: 'auto-compaction off (nothing of naqsha\'s was set)' };
  writeJsonFile(file, settings);
  // A local file stays local: keep it out of commits without touching the project's .gitignore.
  if (on) {
    const { spawnSync } = require('child_process');
    const ignored = spawnSync('git', ['-C', root, 'check-ignore', '-q', file]).status === 0;
    const exclude = path.join(root, '.git', 'info', 'exclude');
    if (!ignored && fs.existsSync(path.join(root, '.git'))) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, '\n# naqsha: this machine\'s Claude Code settings\n.claude/settings.local.json\n');
    }
  }
  return { changed: true, text: on ? `auto-compaction on: sessions here compact at about ${compact(COMPACT_WINDOW)} tokens (.claude/settings.local.json), from the next session on`
    : 'auto-compaction off: Claude Code compacts near the model\'s limit again' };
}
function autoCompact(planFile, on) {
  const { projectRoot } = require('./cost.js');
  return autoCompactAt(projectRoot(planFile), on, { remember: true }).text;
}

function costView(c) {
  const share = n => (c.total ? ` (${Math.round(100 * n / c.total)}%)` : '');
  const models = b => Object.entries(b.byModel).map(([k, v]) => `${k} ${compact(v)}`).join(', ');
  return [
    `# Cost: ${compact(c.total)} ${c.unit} (cached reads x${c.weights.cacheRead}, cache writes x${c.weights.cacheWrite5m} to x${c.weights.cacheWrite1h}, output x${c.weights.output})`,
    `Planning: ${compact(c.planning.weight)}${share(c.planning.weight)}${c.planning.weight ? `: ${models(c.planning)}` : ''}`,
    ...Object.entries(c.steps).flatMap(([id, b]) => [`${id}: ${compact(b.weight)}${share(b.weight)}: ${models(b)}${b.roles ? `; ${roleLine(b)}` : ''}`, ...(b.flags || []).map(f => `  ! ${f}`)]),
    ...(c.between.weight ? [`In no one step (between steps, the finish review, coordinating steps that ran side by side): ${compact(c.between.weight)}${share(c.between.weight)}${c.between.roles ? `; ${roleLine(c.between)}` : ''}`] : []),
    ...(c.flags ? ['Worth a look:', ...c.flags.map(f => `  ! ${f}`)] : []),
    `By model: ${Object.entries(c.byModel).map(([k, v]) => `${k} ${compact(v)}${share(v)}`).join(', ') || 'nothing yet'}`,
    ...(c.agents.length ? ['Agents, costliest first:', ...c.agents.slice(0, 8).map(a => `- ${a.name} (${a.where}, ${a.model}): ${compact(a.weight)} over ${a.calls} calls`)] : []),
    ...(c.total ? [] : [`No usage found in ${c.logs}.`]),
  ].join('\n');
}

// How long this build's steps took against the project's earlier builds at the same
// effort, each measured the same way and kept in its own plan.js (plan.cost). Nothing is
// guessed: with no earlier build measured, it says only this build's own figures.
function timingView(plan, planFile) {
  const mins = p => Object.entries((p.cost && p.cost.steps) || {})
    .filter(([id]) => list(p.steps).some(s => s.id === id && s.status === 'done'))
    .map(([, b]) => b.minutes).filter(n => n > 0).sort((a, b) => a - b);
  const q = (xs, f) => xs[Math.min(xs.length - 1, Math.floor(f * xs.length))];
  const own = mins(plan);
  if (!own.length) return '';
  const m = plan.meta || {};
  const reviews = p => Object.values((p.cost && p.cost.steps) || {}).reduce((a, b) => a + (b.reviews || 0), 0);
  const line = (name, p, xs) => `${name}: ${xs.length} step${xs.length > 1 ? 's' : ''}, ${q(xs, 0.5)} min a step at the median (${q(xs, 0.25)} to ${q(xs, 0.75)}), ${reviews(p)} review rounds`;
  const out = ['# Time', line(`This build (${m.effort || 'standard'}${m.buildMode === 'crew' ? ', crew' : ''})`, plan, own)];
  const dir = path.dirname(path.dirname(planFile));
  let others = [];
  try { others = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name, 'plan.js')); } catch { /* none */ }
  for (const f of others) {
    if (path.resolve(f) === path.resolve(planFile) || !fs.existsSync(f)) continue;
    let p;
    try { p = readPlan(f); } catch { continue; }
    if (!p.meta || p.meta.status !== 'done' || p.meta.kind === 'demo' || (p.meta.effort || 'standard') !== (m.effort || 'standard')) continue;
    const xs = mins(p);
    if (xs.length < 2) continue;
    const ratio = q(own, 0.5) / q(xs, 0.5);
    out.push(`${line(`Earlier: ${one(p.meta.title)} (${p.meta.effort || 'standard'}${p.meta.buildMode === 'crew' ? ', crew' : ''})`, p, xs)}: this build's steps ran ${ratio < 1 ? `${Math.round(100 * (1 - ratio))}% faster` : ratio > 1 ? `${Math.round(100 * (ratio - 1))}% slower` : 'the same'}.`);
  }
  if (out.length === 2) out.push('No earlier build in this project at the same effort to compare with.');
  out.push('Minutes are active work from the logs (a gap over three minutes is waiting, not work); steps are not all the same size, so read a difference as a direction, not a measurement.');
  return out.join('\n');
}

// Who spent a step's tokens, and for how long.
const roleLine = b => [['lead', 'this session'], ['build', 'building'], ['review', 'review'], ['other', 'other agents']]
  .filter(([k]) => b.roles[k]).map(([k, label]) => `${label} ${compact(b.roles[k].weight)} over ${b.roles[k].calls} call${b.roles[k].calls === 1 ? '' : 's'}`).join(', ') +
  (b.minutes ? `; about ${b.minutes} min of work` : '');

// The build tunes itself from what it measured after each step. Quality is fixed: the
// models, the reviews and every test and check stay as they are. Only how the work is done
// moves, both ways: the hand-off tightens when workers run long with a large context and
// relaxes after two lean steps; a rule is added where a role repeated work. What needs
// judgment (a lesson from review, telling the user) comes back as an action for Claude.
// Each fresh worker re-reads the references and the code, so a handoff costs time; past
// about 120 calls the growing context costs more. Long is half again past the point.
const HANDOFF = { start: 120, min: 80, by: 20 };
const RULES = {
  workerSuite: ['worker', 'Run the whole suite once, when the step\'s tests pass, in the background with its output in a file; again only after a code change.'],
  reviewerSuite: ['reviewer', 'Run the whole suite once per round, at the commit under review, started in the background as you begin; break code against one test only.'],
  reviewLessons: ['worker', 'Before reporting done, check your diff against "Caught in review" in LEARNINGS.md: those findings cost earlier steps extra review rounds.'],
};
function tune(plan, c, id) {
  const b = c.steps[id];
  if (!b) return { changes: [], actions: [] };
  const t = (plan.tuning ||= { handoffCalls: HANDOFF.start, leanSteps: 0, rules: [], history: [] });
  const changes = [], actions = [];
  const at = new Date().toISOString().slice(0, 16);
  const note = (change, why) => { changes.push(change); t.history.push({ step: id, at, change, why }); };
  const rule = (key, why) => {
    const [who, text] = RULES[key];
    if (t.rules.some(r => r.key === key)) return;
    t.rules.push({ key, who, text, since: id });
    note(`${who}s: ${text}`, why);
  };
  const long = b.longWorkers || [];
  if (long.length) {
    t.leanSteps = 0;
    if (t.handoffCalls > HANDOFF.min) {
      t.handoffCalls = Math.max(HANDOFF.min, t.handoffCalls - HANDOFF.by);
      note(`workers hand off at about ${t.handoffCalls} calls`, `${long.map(a => `${a.name.split(' · ')[0]} took ${a.calls} calls at a ${Math.round(a.context / 1000)}k context`).join('; ')}`);
    }
  } else if (b.builders) {
    t.leanSteps = (t.leanSteps || 0) + 1;
    if (t.leanSteps >= 2 && t.handoffCalls < HANDOFF.start) {
      t.handoffCalls = Math.min(HANDOFF.start, t.handoffCalls + HANDOFF.by);
      t.leanSteps = 0;
      note(`workers hand off at about ${t.handoffCalls} calls`, 'two steps in a row stayed lean, so workers get more room again');
    }
  }
  const runs = b.suiteRuns || {};
  if (runs.build > 2) rule('workerSuite', `a worker on ${id} ran the whole suite ${runs.build} times`);
  if (runs.review > 2) rule('reviewerSuite', `a reviewer on ${id} ran the whole suite ${runs.review} times`);
  if (b.reviews >= 3) {
    rule('reviewLessons', `${id} took ${b.reviews} review rounds`);
    actions.push(`${id} took ${b.reviews} review rounds: add the findings that cost the extra rounds to LEARNINGS.md under "Caught in review", one line each with how to avoid it, so the next workers catch them first.`);
  }
  for (const f of b.flags || []) {
    if (/x a typical step/.test(f)) actions.push(`${id}: ${f} Tell the user which part drove it (building, review, or this session) and why.`);
    if (/session's own context/.test(f) && (plan.meta || {}).autoCompact === 'off') actions.push('Auto-compaction is off and this session\'s context is large: tell the user /compact is due when this step is recorded.');
  }
  return { changes, actions };
}

// After each step, a line or two: the full report would pile up in the context. What looks
// wasted is included, so it's reported to the user with the step.
function stepCostLine(c, id) {
  const b = c.steps[id];
  const top = c.agents.find(a => a.where === id);
  return `${id}: ${compact(b ? b.weight : 0)} weighted tokens${b && c.total ? ` (${Math.round(100 * b.weight / c.total)}% of ${compact(c.total)} so far)` : ''}` +
    `${b && b.roles ? `: ${roleLine(b)}` : ''}${top ? `; costliest agent ${top.name}, ${compact(top.weight)}` : ''}. Full breakdown on the plan page.` +
    (b && b.flags ? `\nWorth telling the user: ${b.flags.join(' ')}` : '');
}

// The JSON comes as the last argument ('{"status":"done"}') or on stdin.
function readPatch(inline) {
  const raw = inline !== undefined ? inline : fs.readFileSync(0, 'utf8').trim();
  try {
    const patch = JSON.parse(raw);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error();
    return patch;
  } catch {
    throw new Error('expected a JSON object, as the last argument or on stdin');
  }
}

// The deal: k distinct worlds out of n, at random, the first dealt leading. Recorded in
// the plan, so the page and a later session show what was dealt, and a second roll is a
// re-roll the user asked for, not a quiet redo until the favorite comes up.
function roll(plan, n, k) {
  const { randomInt } = require('crypto');
  // A design deals its candidate worlds; a demo its storyline ideas (device and form pairs).
  const demo = (plan.meta || {}).kind === 'demo';
  const home = demo ? (plan.story ||= {}) : (plan.direction ||= {});
  const what = demo ? 'storyline ideas (story.ideas)' : 'candidate worlds (direction.worlds)';
  const ideas = Array.isArray(demo ? home.ideas : home.worlds) ? (demo ? home.ideas : home.worlds) : [];
  const count = n || ideas.length;
  if (!(count >= 3)) throw new Error(`roll needs at least 3 ${what}, or a count`);
  if (ideas.length && ideas.length !== count) throw new Error(`${demo ? 'story.ideas' : 'direction.worlds'} has ${ideas.length} candidates, not ${count}`);
  const last = home.roll || {};
  const rolls = last.round || 0;
  // A re-roll never deals an idea the user has already seen.
  const shown = new Set(last.candidates === count ? [...(last.shown || []), ...(last.dealt || [])] : []);
  const pool = Array.from({ length: count }, (_, i) => i + 1).filter(i => !shown.has(i));
  const take = Math.min(k || 3, rolls ? pool.length : count - 1);
  if (take < 1) throw new Error(`every one of the ${count} ${demo ? 'ideas' : 'worlds'} has been shown: write new candidates (or ask the user what quality is missing)`);
  const dealt = [];
  while (dealt.length < take) dealt.push(pool.splice(randomInt(pool.length), 1)[0]);
  home.roll = { candidates: count, dealt, shown: [...shown], round: rolls + 1, at: new Date().toISOString().slice(0, 16) };
  const label = x => x && (x.name || x.world || [x.device, x.form].filter(Boolean).join(' + '));
  const name = i => (label(ideas[i - 1]) ? ` (${label(ideas[i - 1])})` : '');
  return [`Dealt ${dealt.length} of ${count}${rolls ? `, re-roll ${rolls}` : ''}: lead ${dealt[0]}${name(dealt[0])}${dealt.length > 1 ? `; then ${dealt.slice(1).map(i => `${i}${name(i)}`).join(', ')}` : ''}.`,
    demo ? 'Write these as the storylines, each a different film, fully committed. Your own top idea joins only as one more, labeled as your pick, with how familiar it is in its risk line.'
      : 'Build these as the directions, each fused with the product and fully committed. Your own top candidate joins only as one card labeled as your pick, with its familiarity in its risk line.'].join('\n');
}

// Every step pays a fixed cost (a worker, the checks, a review, landing, a walk),
// so a plan past its effort's budget is split into milestones before the user
// sees it. Only Claude's own check holds it; /naqsha:build stays the user's.
const STEP_BUDGET = { light: 4, standard: 8, thorough: 12 };
function budgetProblems(plan) {
  if (plan.meta.kind === 'design') return [];
  const effort = STEP_BUDGET[plan.meta.effort] ? plan.meta.effort : 'standard';
  const n = list(plan.steps).length;
  if (n <= STEP_BUDGET[effort]) return [];
  return [`${n} steps, past the ${effort} budget of ${STEP_BUDGET[effort]}: merge steps that serve one capability (setup is one step; a refactor the next step needs is its first commit), then move whole capabilities to a later milestone in "later". Never drop tests, security work or acceptance criteria to fit`];
}

// A guard added by the build: a new one, numbered, or one the plan listed,
// now in place. Recorded with where it came from, shown on the page.
function addGuard(plan, patch) {
  const t = (x, max = 300) => typeof x === 'string' && x.trim() !== '' && x.length <= max;
  if (!Array.isArray(plan.guards)) plan.guards = [];
  if (patch.id !== undefined) {
    const g = plan.guards.find(x => x && x.id === patch.id);
    if (!g) throw new Error(`no guard ${patch.id}; guards are ${plan.guards.map(x => x.id).join(', ') || 'none'}`);
    for (const k of ['tool', 'rule', 'check']) if (patch[k] !== undefined) { if (!t(patch[k])) throw new Error(`${k} must be text`); g[k] = patch[k]; }
    g.status = 'added';
    return `${g.id} added: ${g.prevents}`;
  }
  for (const k of ['prevents', 'tool', 'rule', 'check', 'from']) if (!t(patch[k])) throw new Error(`a guard needs ${k} (text): prevents, tool, rule, check, from, step`);
  if (patch.step !== undefined && !list(plan.steps).some(s => s.id === patch.step)) throw new Error(`no step ${patch.step}`);
  const n = Math.max(0, ...plan.guards.map(x => Number(String(x && x.id).replace(/^G/, '')) || 0)) + 1;
  const g = { id: `G${n}`, prevents: patch.prevents, tool: patch.tool, rule: patch.rule, check: patch.check, step: patch.step || '', from: patch.from, status: 'added' };
  plan.guards.push(g);
  return `${g.id} added: ${g.prevents}`;
}

// Proof a step was verified: a screenshot or recording saved in the plan's
// evidence/<step>/ folder, a state chart, or a short log excerpt.
const PROOF_FILE = /^evidence\/(S\d+[a-z]?)\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpe?g|gif|webp|mp4|webm)$/;
function addProof(plan, id, patch, planFile) {
  const step = list(plan.steps).find(s => s.id === id);
  if (!step) throw new Error(`no step ${id}`);
  const kinds = ['screenshot', 'video', 'statechart', 'log'];
  if (!kinds.includes(patch.kind)) throw new Error(`kind must be one of ${kinds.join(', ')}`);
  if (typeof patch.caption !== 'string' || !patch.caption.trim() || patch.caption.length > 200) throw new Error('a caption (up to 200 characters) says what it shows');
  const p = { kind: patch.kind, caption: patch.caption };
  if (patch.kind === 'screenshot' || patch.kind === 'video') {
    const m = PROOF_FILE.exec(String(patch.file || ''));
    if (!m || m[1] !== id) throw new Error(`file must be evidence/${id}/<name>.png|jpg|gif|webp|mp4|webm, inside the plan folder`);
    if (!fs.existsSync(path.join(path.dirname(planFile), patch.file))) throw new Error(`${patch.file} isn't there; save it first`);
    if ((patch.kind === 'video') !== /\.(mp4|webm)$/.test(patch.file)) throw new Error('a video is .mp4 or .webm; a screenshot is an image');
    p.file = patch.file;
  } else if (patch.kind === 'statechart') {
    if (typeof patch.mermaid !== 'string' || !/^\s*stateDiagram(-v2)?\b/.test(patch.mermaid) || patch.mermaid.length > 8000) throw new Error('a statechart is Mermaid starting with stateDiagram-v2');
    p.mermaid = patch.mermaid;
  } else {
    if (typeof patch.text !== 'string' || !patch.text.trim() || patch.text.length > 4000) throw new Error('a log is the excerpt that shows it, as text (up to 4000 characters)');
    p.text = patch.text;
  }
  step.proof = [...list(step.proof).filter(x => !(p.file && x.file === p.file)), p].slice(-30);
  return `${id}: ${step.proof.length} piece${step.proof.length === 1 ? '' : 's'} of proof`;
}

const COMMANDS = ['step', 'status', 'ready', 'digest', 'update-step', 'set-meta', 'checkpoint', 'baseline', 'cost', 'roll', 'check', 'add-guard', 'proof', 'recommend'];
// Commands that act on one step, and must name it.
const NEEDS_STEP = ['step', 'update-step', 'proof'];

function main(args) {
  // A JSON patch may come as the last argument instead of on stdin.
  const inline = args.length > 2 && /^\s*\{/.test(args[args.length - 1]) ? args[args.length - 1] : undefined;
  const argv = inline === undefined ? args : args.slice(0, -1);
  const [cmd, file, id] = argv;
  if (!file || !COMMANDS.includes(cmd)) {
    throw new Error(`usage: plan-tool.js ${COMMANDS.join('|')} <plan.js> [S#] ['{json}']`);
  }
  const planFile = path.resolve(file);
  if (!fs.existsSync(planFile)) {
    throw new Error(`no plan at ${planFile}. Give the path of plan.js in the main checkout${/-crew[\\/]|[\\/]\.worktrees[\\/]/.test(planFile) ? ': a crew worktree has no plan.js of its own' : ''}`);
  }
  const plan = readPlan(planFile);
  if (NEEDS_STEP.includes(cmd) && !id) throw new Error(`name the step: plan-tool.js ${cmd} <plan.js> S#; steps are ${list(plan.steps).map(s => s.id).join(', ') || 'none'}`);
  const readPatch_ = () => readPatch(inline);
  if (cmd === 'step') return console.log(stepView(plan, id, planFile));
  if (cmd === 'recommend') {
    const out = recommend(plan);
    plan.meta.updated = new Date().toISOString().slice(0, 10);
    writePlan(planFile, plan);
    return console.log(out);
  }
  if (cmd === 'status') return console.log([statusView(plan), lastBuildLine(plan, planFile)].filter(Boolean).join('\n'));
  if (cmd === 'ready') return console.log(readyView(plan, id ? id.split(',').map(x => x.trim()).filter(Boolean) : []));
  if (cmd === 'digest') return console.log(digestView(plan, planFile));
  if (cmd === 'cost') {
    plan.cost = costOf(plan, planFile);
    const tuned = id ? tune(plan, plan.cost, id) : null;
    writePlan(planFile, plan);
    if (!id) return console.log([costView(plan.cost), timingView(plan, planFile)].filter(Boolean).join('\n\n'));
    return console.log([stepCostLine(plan.cost, id),
      ...(tuned.changes.length ? [`Tuned for the next steps (recorded in plan.js; the working set carries it): ${tuned.changes.map(x => (/[.]$/.test(x) ? x : `${x}.`)).join(' ')} Models, reviews, tests and checks stay as they are.`] : []),
      ...tuned.actions.map(a => `Do now: ${a}`)].join('\n'));
  }
  // The approval hook's own check, so Claude finds the gaps before the user does.
  if (cmd === 'check') {
    const problems = require('./hook.js').checkPlan(plan);
    const budget = budgetProblems(plan);
    if (!problems.length && !budget.length) return console.log('Ready: /naqsha:build will approve this plan and start the build.');
    process.exitCode = 1;
    return console.log([
      ...(problems.length ? [`Not ready. /naqsha:build would refuse to approve it for:\n- ${problems.join('\n- ')}`] : ['Not ready to hand over.']),
      ...(budget.length ? [`Before handing it to the user:\n- ${budget.join('\n- ')}`] : []),
    ].join('\n'));
  }
  if (cmd === 'roll') {
    const out = roll(plan, Number(id) || 0, Number(argv[3]) || 0);
    writePlan(planFile, plan);
    return console.log(out);
  }
  if (cmd === 'add-guard' || cmd === 'proof') {
    const out = cmd === 'add-guard' ? addGuard(plan, readPatch_()) : addProof(plan, id, readPatch_(), planFile);
    plan.meta.updated = new Date().toISOString().slice(0, 10);
    writePlan(planFile, plan);
    return console.log(out);
  }
  if (cmd === 'update-step') updateStep(plan, id, readPatch_());
  else if (cmd === 'checkpoint') checkpoint(plan, id, readPatch_());
  else if (cmd === 'baseline') baseline(plan, readPatch_());
  else {
    const patch = readPatch_();
    setMeta(plan, patch);
    rememberBuild(planFile, patch);
    if (patch.autoCompact) console.log(autoCompact(planFile, patch.autoCompact === 'on'));
  }
  plan.meta.updated = new Date().toISOString().slice(0, 10);
  writePlan(planFile, plan);
  console.log(statusView(plan));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`plan-tool: ${e.message}\n`);
    process.exit(1);
  }
}

module.exports = { roll, autoCompactAt, tune, walkFor, HANDOFF, timeLeft, recommend, timingView, stepView, statusView, digestView, referencesFor, reviewFor, NAMES };
