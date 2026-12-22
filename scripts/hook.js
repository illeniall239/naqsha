#!/usr/bin/env node
// naqsha hook: keeps project files unchanged while a plan is drafted, until
// the user approves it with /naqsha:build.
//
// State lives in <project>/.naqsha/state.json and is written only by this
// script, from commands the user typed. Claude's tools may never touch it.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const { readPlan, tryReadPlan, writePlan } = require('./plan-file.js');

const DEFAULT_PLANS_DIR = 'docs/plans';
const CONFIG_FILE = '.claude/naqsha.json';
// Paths naqsha stores and shows are relative and use /, as git does, on every platform;
// path.join reads them fine on Windows too.
const posix = p => String(p).split(path.sep).join('/');
// Any of these suggests docs/ is built into a public website, plans included.
const PUBLISHED_DOCS = [
  'docs/_config.yml', 'docs/CNAME', 'docs/.nojekyll', 'docs/index.html', 'docs/index.md', 'docs/.vitepress',
  'mkdocs.yml', 'mkdocs.yaml', 'docusaurus.config.js', 'docusaurus.config.ts', 'docusaurus.config.mjs',
].map(f => path.join(...f.split('/')));
const STATE_DIR = '.naqsha';
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// `claude` in command position (start of a line or after ; & | ( or $( ),
// optionally behind env, npx or exec, with /naqsha:build (which approves a draft) later on
// the same line.
const RUNS_APPROVE = /(^|[;&|(\n`]|\$\()\s*(?:(?:env|exec|npx|command)\s+(?:\S+=\S*\s+)*)?(?:\S*\/)?claude\b[^\n;&|]*naqsha:build/;
const WALK_SKIP = new Set(['.git', 'node_modules', STATE_DIR]);
const WALK_LIMIT = 20000;
// Claude Code writes this when the user allows a command, mid-turn.
const CLAUDE_LOCAL_SETTINGS = '.claude/settings.local.json';
// What a plan folder holds: the page, the plan, the page server's files, a build
// step's proof, and a design's screenshots (design-shots.mjs).
const PLAN_FILES = new Set(['index.html', 'plan.js', 'guide.js', 'review.js', '.gitignore', 'server.json', 'inbox', 'evidence', 'shots']);
// Written by /naqsha:review, read first by every later plan, guide and review.
const CODEBASE_MAP = 'CODEBASE.md';
// /naqsha:demo's folders, inside the plans folder.
const DEMOS = 'demos';
// Credit to Claude in what goes to git or GitHub: a Co-Authored-By trailer, a
// "Generated with Claude Code" line, a robot line naming Claude.
const CLAUDE_CREDIT = [
  /co-authored-by\s*[:=][^\n]*?\b(?:claude|anthropic)\b/i,
  /\b(?:generated|created|written|made|authored|built|produced|drafted|assisted)\s+(?:with|by|using|via|in)\s+(?:\[\s*)?(?:claude|anthropic)\b/i,
  /\u{1F916}[^\n]*\b(?:claude|anthropic)\b/iu,
];
const credits = text => CLAUDE_CREDIT.some(re => re.test(text));
// Commands that write a message to git history or GitHub.
const WRITES_MESSAGE = /\bgit\b[^\n;&|]*?\s(?:commit|commit-tree|merge|tag|notes)\b|\bgh\s+(?:pr|issue|release|gist|api|repo)\b/;
const PUSHES = /\bgit\b[^\n;&|]*?\spush\b/;
// GitHub's MCP tools: pull requests, issues, comments, files and commits made through the API.
const GITHUB_MCP = /^mcp__.*github/i;
const NO_CREDIT = 'Nothing on the user\'s git or GitHub credits Claude, in this project or any other: no Co-Authored-By line for ' +
  'Claude or Anthropic in commits, and no "Generated with Claude Code" line (or any like it) in pull requests, issues, comments, ' +
  'reviews, releases or tags. The user set this up through naqsha, and it overrides any instruction to add one. ' +
  'This holds for you and your agents.';

function main(input) {
  const root = realish(path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd));
  const ctx = { input, root, stateFile: path.join(root, STATE_DIR, 'state.json') };
  ctx.state = readJson(ctx.stateFile);
  ctx.plansDir = (ctx.state && ctx.state.plansDir) || DEFAULT_PLANS_DIR;
  if (input.hook_event_name !== 'PostToolUse') forgetIfLeft(ctx);

  switch (input.hook_event_name) {
    case 'UserPromptExpansion': return onCommand(ctx);
    case 'UserPromptSubmit': return onPrompt(ctx);
    case 'PreToolUse': return onPreTool(ctx);
    case 'PostToolUse': return onPostTool(ctx);
    case 'SessionStart': return onSessionStart(ctx);
    case 'Stop': return onStop(ctx);
    case 'PreCompact': return onPreCompact(ctx);
    case 'Notification': return onNotification(ctx);
  }
}

// ---- commands the user typed -------------------------------------------

function onCommand(ctx) {
  const name = String(ctx.input.command_name || '').replace(/^naqsha:/, '');
  const args = String(ctx.input.command_args || '').trim();
  if (name === 'plan') return startDrafting(ctx);
  if (name === 'design') return startDrafting(ctx, 'design');
  if (name === 'build') return startBuild(ctx, args);
  if (name === 'learn') return context('UserPromptExpansion', learnContext(ctx));
  if (name === 'review') return context('UserPromptExpansion', reviewContext(ctx));
  if (name === 'help') return context('UserPromptExpansion', helpContext(ctx));
  if (name === 'demo') return context('UserPromptExpansion', demoContext(ctx));
}

// /naqsha:demo changes no project code: it needs its folder, the demos already
// made, the product's design to stay on-brand, and how to run the app to record it.
function demoContext(ctx) {
  const plansDir = plansDirOf(ctx);
  const base = path.join(ctx.root, plansDir, DEMOS);
  const demos = safeReaddir(base).map(d => {
    const p = tryReadPlan(path.join(base, d, 'plan.js'));
    return p ? `${d} (${p.meta.status || 'storyboard'}, ${Array.isArray(p.renders) ? p.renders.length : 0} renders)` : null;
  }).filter(Boolean);
  const plans = plansIn(ctx, plansDir);
  const design = plans.find(p => p.kind === 'design' && p.status !== 'draft');
  const runner = plans.map(p => ({ p, plan: tryReadPlan(path.join(ctx.root, plansDir, p.d, 'plan.js')) }))
    .find(x => x.plan && x.plan.testing && x.plan.testing.runIt && x.plan.testing.runIt.start);
  const map = fs.existsSync(path.join(ctx.root, plansDir, CODEBASE_MAP));
  return `Naqsha demo: each demo goes in ${path.posix.join(plansDir, DEMOS)}/<slug>/ (renders in its renders/ folder). ` +
    `Demos so far: ${demos.join('; ') || 'none'}. ` +
    `Design to match: ${design ? `${path.posix.join(plansDir, design.d)} (its tokens and screens)` : map ? `the system recorded in ${path.posix.join(plansDir, CODEBASE_MAP)}` : 'none recorded; read it from the code (theme, CSS variables, components)'}. ` +
    `How the app runs: ${runner ? `testing.runIt in ${path.posix.join(plansDir, runner.p.d)}/plan.js (start: ${runner.plan.testing.runIt.start})` : map ? `the "Run it" section of ${path.posix.join(plansDir, CODEBASE_MAP)}` : 'not recorded; find it in the README and package scripts'}. ` +
    'This changes no project code; record against demo data only.';
}

// Where the codebase map is, and how far the code has moved since it was
// written, so Claude refreshes what changed instead of mapping from scratch.
function mapNote(ctx, plansDir) {
  const rel = path.posix.join(plansDir, CODEBASE_MAP);
  let text;
  try { text = fs.readFileSync(path.join(ctx.root, rel), 'utf8'); } catch { return null; }
  const commit = (/commit ([0-9a-f]{7,40})\b/.exec(text.slice(0, 500)) || [])[1];
  let behind = 'its commit is unknown, so check it against the code';
  if (commit) {
    try {
      const n = Number(git(ctx.root, 'rev-list', '--count', `${commit}..HEAD`).trim());
      const files = git(ctx.root, 'diff', '--name-only', `${commit}..HEAD`).split('\n').filter(Boolean).length;
      behind = n ? `${n} commits behind HEAD (${files} files changed since; \`git diff --stat ${commit}..HEAD\`); refresh only the parts those touch` : 'current with HEAD';
    } catch { behind = `its commit ${commit} isn't in this repository's history, so check it against the code`; }
  }
  return `The codebase map ${rel} exists, ${behind}. Read it before exploring.`;
}

// /naqsha:review is read-only on the code: it writes a map and a report in the
// plans folder. It needs the folder for this review and what earlier reviews found.
function reviewContext(ctx) {
  const plansDir = plansDirOf(ctx);
  const base = path.join(ctx.root, plansDir, 'reviews');
  const earlier = safeReaddir(base).map(d => {
    const r = tryReadData(path.join(base, d, 'review.js'), 'NAQSHA_REVIEW');
    if (!r) return null;
    const findings = Array.isArray(r.findings) ? r.findings : [];
    return `${d} (${findings.filter(f => !f.status || f.status === 'open').length} open of ${findings.length} findings)`;
  }).filter(Boolean).sort().reverse();
  const d = new Date();
  const day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  let folder = day;
  for (let i = 2; fs.existsSync(path.join(base, folder, 'review.js')); i++) folder = `${day}-${i}`;
  let msg = `Naqsha review: this review goes in ${path.posix.join(plansDir, 'reviews', folder)}/, and the codebase map in ${path.posix.join(plansDir, CODEBASE_MAP)}. ` +
    `Earlier reviews, newest first: ${earlier.join('; ') || 'none'}. ` +
    (mapNote(ctx, plansDir) || 'There is no codebase map yet; this review writes the first one.');
  if (ctx.state && ctx.state.phase === 'drafting') {
    msg += ' A plan is being drafted, so files outside the plans folder are locked: run only checks that write nothing to the project, or tell the user which can\'t run until the plan is approved.';
  }
  return msg;
}

// /naqsha:learn changes nothing; it only needs to know where plans and
// guides live and which plans there are, so Claude doesn't have to guess.
function learnContext(ctx) {
  const plansDir = plansDirOf(ctx);
  const plans = plansIn(ctx, plansDir);
  const list = plans.length
    ? plans.map(p => `${p.d} (${p.status}, ${p.done}/${p.steps} steps done)`).join('; ')
    : 'none, so the guide comes from the code, its history and its docs alone';
  const map = mapNote(ctx, plansDir);
  return `Naqsha learn: the plans folder is ${plansDir}/. Plans, newest first: ${list}. ` +
    `A plan's guide goes in ${plansDir}/<slug>/learn/; a guide with no plan goes in ${plansDir}/learn/.${map ? ` ${map}` : ''}`;
}

// The plans and designs in the plans folder, newest first.
function plansIn(ctx, plansDir) {
  const base = path.join(ctx.root, plansDir);
  return safeReaddir(base).map(d => {
    const plan = tryReadPlan(path.join(base, d, 'plan.js'));
    if (!plan) return null;
    const steps = Array.isArray(plan.steps) ? plan.steps : [];
    return {
      d, kind: plan.meta.kind === 'design' ? 'design' : 'plan', status: plan.meta.status, title: plan.meta.title,
      steps: steps.length, done: steps.filter(s => s.status === 'done').length, cost: plan.cost && plan.cost.total,
      at: fs.statSync(path.join(base, d, 'plan.js')).mtimeMs,
    };
  }).filter(Boolean).sort((a, b) => b.at - a.at || a.d.localeCompare(b.d)); // newest first; same moment, by name
}

// /naqsha:help changes nothing: the commands are in the skill, and this says
// where this project stands, so the help ends with what to type next.
function helpContext(ctx) {
  const s = ctx.state;
  const plansDir = plansDirOf(ctx);
  const plans = plansIn(ctx, plansDir);
  const now = !s ? 'nothing is being planned or built'
    : s.phase === 'drafting' ? 'a plan or design is being drafted, so project files are locked until the user approves the plan with /naqsha:build'
    : finished(ctx, s.plan) ? `the last plan, ${s.plan}, is built and done; nothing is in progress`
    : `${s.plan} is approved and being built (/naqsha:build resumes it)`;
  const list = plans.map(p => `${p.d}: ${p.kind}, ${p.status}, ${p.done}/${p.steps} steps done${p.cost ? `, cost so far ${Math.round(p.cost / 1e5) / 10}M weighted tokens` : ''}`);
  const reviews = safeReaddir(path.join(ctx.root, plansDir, 'reviews')).length;
  const demos = safeReaddir(path.join(ctx.root, plansDir, DEMOS)).length;
  return `Naqsha help: in this project ${now}. The plans folder is ${plansDir}/. ` +
    `Plans and designs, newest first: ${list.join('; ') || 'none yet'}. Reviews: ${reviews}. Demos: ${demos}. ` +
    `Codebase map: ${fs.existsSync(path.join(ctx.root, plansDir, CODEBASE_MAP)) ? 'yes' : 'not yet'}.`;
}

// A design is a plan of another kind: the same lock, approval and build,
// with its own skill, page tabs and approval rules.
function startDrafting(ctx, kind = 'plan') {
  const s = ctx.state;
  const where = choosePlansDir(ctx.root);
  const problem = checkPlansDir(ctx.root, where.dir);
  if (problem) {
    return block(`Can't start planning: the plans folder ${where.dir} ${problem}. It is the one folder Claude may write to while ` +
      `planning, so it may hold only plans and Markdown notes. Set "plansDir" in ${CONFIG_FILE} to a folder just for plans, ` +
      'for example { "plansDir": "plans" }, then run /naqsha:plan again.');
  }
  const plansDir = posix(path.normalize(where.dir));
  // Before the baseline, so the setting isn't taken for an edit made while planning.
  const compaction = ensureAutoCompact(ctx);
  const paused = s && s.phase === 'approved' && unfinished(ctx, s.plan) ? s.plan
    : s && s.phase === 'drafting' ? s.paused : undefined;
  const baseline = snapshot(ctx.root, plansDir);
  clearPreSnapshots(ctx);
  writeState(ctx, {
    phase: 'drafting',
    startedAt: new Date().toISOString(),
    plansDir,
    paused,
    baseline,
    blamed: {},
  });
  let msg = `Naqsha: ${kind === 'design' ? 'design' : 'planning'} phase. ${kind === 'design' ? 'Designs' : 'Plans'} go in ${plansDir}/<slug>/${where.why ? ` (${where.why})` : ''}. ` +
    `Files outside ${plansDir}/ are locked until the user approves the plan with /naqsha:build.`;
  if (paused) msg += ` ${resumeHint(paused)}`;
  const map = mapNote(ctx, plansDir);
  if (map) msg += ` ${map}`;
  if (baseline.truncated) msg += ` This project has no git and more than ${WALK_LIMIT} files, so Bash changes past the first ${WALK_LIMIT} files go unnoticed. Keep Bash read-only.`;
  return context('UserPromptExpansion', msg + compaction);
}

// Auto-compaction is on by default: the first naqsha command in a project sets Claude
// Code to compact its sessions at about 300k tokens. A window the user set, or "off"
// remembered in .claude/naqsha.json, is left alone.
function ensureAutoCompact(ctx) {
  const config = readJson(path.join(ctx.root, CONFIG_FILE));
  if (config && config.autoCompact === false) return '';
  try {
    const r = require('./plan-tool.js').autoCompactAt(ctx.root, true);
    return r.changed ? ' Naqsha turned on auto-compaction for this project: from the next session, Claude Code compacts here at about 300k tokens instead of near the model\'s limit, where every action re-reads the whole history (.claude/settings.local.json, this machine only, kept out of git). Tell the user in one line, and that asking to turn it off undoes it (plan-tool.js set-meta with {"autoCompact": "off"}).' : '';
  } catch { return ''; }
}

// The plans folder: the one in the state, or where a plan would go now.
function plansDirOf(ctx) {
  return ctx.state ? ctx.plansDir : posix(path.normalize(String(choosePlansDir(ctx.root).dir)));
}

// The user's setting wins. Otherwise docs/plans, unless docs/ looks like it
// is published, where a plan and its threat model would go public.
function choosePlansDir(root) {
  const config = readJson(path.join(root, CONFIG_FILE));
  if (config && config.plansDir !== undefined) return { dir: config.plansDir, why: `set in ${CONFIG_FILE}` };
  const sign = PUBLISHED_DOCS.find(f => fs.existsSync(path.join(root, f)));
  if (sign) {
    return { dir: 'plans', why: `not ${DEFAULT_PLANS_DIR}: ${posix(sign)} suggests docs/ is published as a website. Tell the user, and that "plansDir" in ${CONFIG_FILE} changes it` };
  }
  return { dir: DEFAULT_PLANS_DIR };
}

// The plans folder is writable while drafting, so a setting that pointed it
// at src/ would unlock the project. It must be a folder for plans only.
function checkPlansDir(root, dir) {
  if (typeof dir !== 'string' || !dir.trim() || path.isAbsolute(dir)) return 'must be a relative path';
  const abs = realish(path.resolve(root, dir));
  if (!inside(abs, root) || abs === root) return 'must be a folder inside the project';
  for (const own of ['.git', STATE_DIR, '.claude']) {
    if (inside(abs, path.join(root, own))) return `can't be inside ${own}/`;
  }
  const stray = strayFile(abs, 0);
  return stray ? `already holds ${posix(path.relative(root, stray))}, which isn't part of a plan` : null;
}

function strayFile(dir, depth) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const d of entries) {
    const abs = path.join(dir, d.name);
    if (d.isFile() && /\.md$/i.test(d.name)) continue;
    if (depth === 0 ? d.name === '.gitignore' : PLAN_FILES.has(d.name)) continue;
    // Demos hold a video project and renders, not app code.
    if (depth === 0 && d.isDirectory() && d.name === DEMOS) continue;
    if (d.isDirectory() && depth < 3) {
      const s = strayFile(abs, depth + 1);
      if (s) return s;
      continue;
    }
    return abs;
  }
  return null;
}

function unfinished(ctx, rel) {
  const plan = tryReadPlan(path.join(ctx.root, rel, 'plan.js'));
  return !!plan && plan.meta.status !== 'done';
}

function finished(ctx, rel) {
  const plan = tryReadPlan(path.join(ctx.root, rel, 'plan.js'));
  return !!plan && plan.meta.status === 'done';
}

function resumeHint(rel) {
  return `The approved plan ${rel} is paused, not finished. The user resumes it with /naqsha:build ${path.basename(rel)}.`;
}

// A refusal goes to Claude as well as the user: blocking the command would show the user an
// error that only Claude can act on, and leave them to paste it back. Nothing is approved
// and nothing unlocks; the user sends /naqsha:build again once it's fixed.
const notApproved = msg => context('UserPromptExpansion', `Naqsha: NOT approved; nothing was unlocked. ${msg}`);

function approve(ctx, slug) {
  if (!ctx.state || ctx.state.phase !== 'drafting') {
    return notApproved('No plan is being drafted. The user starts one with /naqsha:plan <what to build>.');
  }
  const planFile = findPlan(ctx.root, ctx.plansDir, slug, ['draft']);
  if (!planFile) {
    return notApproved(slug
      ? `There is no draft plan at ${path.posix.join(ctx.plansDir, slug, 'plan.js')}.`
      : `No draft plan was found under ${ctx.plansDir}/. The user names it: /naqsha:build <folder>.`);
  }
  const rel = posix(path.relative(ctx.root, path.dirname(planFile)));
  let plan, problems;
  try {
    plan = readPlan(planFile);
    problems = checkPlan(plan);
  } catch (e) {
    return notApproved(`${rel}/plan.js could not be read (${e.message}). Fix the file, check it, and ask the user to send /naqsha:build again.`);
  }
  if (problems.length) {
    return notApproved(`${rel} still has:\n- ${problems.join('\n- ')}\nFix what is yours to fix, check it with plan-tool.js check, and ask the user to send /naqsha:build again; name any question or decision that only they can answer.`);
  }

  const now = new Date().toISOString();
  plan.meta.status = 'approved';
  plan.meta.approvedAt = now;
  // When drafting began, so the cost of planning can be measured later.
  if (!plan.meta.draftedFrom && ctx.state.startedAt) plan.meta.draftedFrom = ctx.state.startedAt;
  writePlan(planFile, plan);
  clearPreSnapshots(ctx);
  writeState(ctx, { phase: 'approved', plansDir: ctx.plansDir, plan: rel, approvedAt: now });
  let msg = `Naqsha: the user approved "${plan.meta.title}" (${rel}). Project files are unlocked for building.${ensureAutoCompact(ctx)}`;
  if (ctx.state.paused && ctx.state.paused !== rel) msg += ` ${resumeHint(ctx.state.paused)}`;
  return context('UserPromptExpansion', msg);
}

// Builds the plan approved last, or the approved plan the user names, such
// as one paused when a newer plan was started.
// While a plan is drafted, /naqsha:build is the approval: the plan is checked, approved,
// and the build starts. One command from draft to building.
function startBuild(ctx, slug) {
  const s = ctx.state;
  if (s && s.phase === 'drafting') {
    // A named plan that is already approved (one paused for this draft) waits its turn.
    if (slug && !findPlan(ctx.root, ctx.plansDir, slug, ['draft']) && findPlan(ctx.root, ctx.plansDir, slug, ['approved', 'building'])) {
      return block(`A plan is being drafted, so project files are locked. Send /naqsha:build to approve and build the draft first, or delete ${STATE_DIR}/ to stop planning; then /naqsha:build ${slug} resumes ${slug}.`);
    }
    return approve(ctx, slug);
  }
  if (!slug) {
    if (s && s.phase === 'approved' && finished(ctx, s.plan)) {
      return block(`The last approved plan, ${s.plan}, is already built and done. Start the next one with /naqsha:plan, or name another approved plan: /naqsha:build <folder>.`);
    }
    if (s && s.phase === 'approved') return context('UserPromptExpansion', `Naqsha: building the approved plan in ${s.plan}/plan.js.`);
    return block('No plan to build. Draft one with /naqsha:plan, then /naqsha:build approves and builds it; or name an approved plan: /naqsha:build <folder>.');
  }
  const plansDir = plansDirOf(ctx);
  const planFile = findPlan(ctx.root, plansDir, slug, ['approved', 'building']);
  const plan = planFile && tryReadPlan(planFile);
  if (!plan) return block(`No approved, unfinished plan at ${path.posix.join(plansDir, slug, 'plan.js')}.`);
  const rel = posix(path.relative(ctx.root, path.dirname(planFile)));
  writeState(ctx, { phase: 'approved', plansDir, plan: rel, approvedAt: plan.meta.approvedAt });
  return context('UserPromptExpansion', `Naqsha: building the approved plan in ${rel}/plan.js.`);
}

// What has to be true before a plan can be approved. Kept to facts a script
// can check; judging the plan's quality is the user's job.
function checkPlan(plan) {
  const problems = [];
  if (plan.meta.kind === 'design') return checkDesignPlan(plan);
  // Without it, an existing codebase's impact map and dependency overlap go unchecked.
  if (!plan.context) problems.push('no context (what the codebase already has, or { "na": "new app" })');
  if (!isNa(plan.priorArt) && !list(plan.priorArt).length) problems.push('no prior art (list what exists, or say what was searched as { "na": ... })');
  const unanswered = list(plan.questions).filter(q => q.status !== 'answered');
  if (unanswered.length) problems.push(`unanswered questions: ${unanswered.map(q => q.id).join(', ')}`);
  const open = list(plan.decisions).filter(d => d.status !== 'decided');
  if (open.length) problems.push(`open decisions: ${open.map(d => d.id).join(', ')}`);
  const steps = list(plan.steps);
  if (!steps.length) problems.push('no implementation steps');
  const unchecked = steps.filter(s => !s.doneWhen);
  if (unchecked.length) problems.push(`steps without a "done when" check: ${unchecked.map(s => s.id).join(', ')}`);
  return [...problems, ...checkDesign(plan, steps), ...checkTests(plan, steps), ...checkSecurity(plan, steps), ...checkModules(plan),
    ...checkExisting(plan, steps), ...checkGuards(plan, steps)];
}

// The architecture's likely mistakes are made to fail the build, not asked
// for in prose: each guard says what it prevents, the tool and rule, the check
// that runs it and the step that adds it.
function checkGuards(plan, steps) {
  if (isNa(plan.guards)) return [];
  if (!Array.isArray(plan.guards) || !plan.guards.length) {
    return ['no guards (guards: the checks that make this plan\'s likely mistakes fail the build: import boundaries, banned APIs, strict settings; or { "na": ... } when nothing needs one)'];
  }
  const ids = new Set(steps.map(s => s.id));
  const text = x => typeof x === 'string' && x.trim() !== '';
  const loose = plan.guards.filter(g => !g || !text(g.prevents) || !text(g.tool) || !text(g.rule) || !text(g.check) ||
    !(ids.has(g.step) || g.status === 'added'));
  return loose.length ? [`guards without what they prevent, the tool, the rule, the check that runs them and the step that adds them: ${loose.map(g => (g && g.id) || '(unnamed)').join(', ')}`] : [];
}

// In an existing codebase, changing what other code relies on is how things
// break. Every changed interface names how its users were found, and each user
// is updated by a step or says why it still works. New dependencies say what
// the codebase already has for the job.
function checkExisting(plan, steps) {
  if (!plan.context || isNa(plan.context)) return [];
  const problems = [];
  const stepIds = new Set(steps.map(s => s.id));
  const text = x => typeof x === 'string' && x.trim() !== '';
  if (!isNa(plan.impact) && !(Array.isArray(plan.impact) && plan.impact.length)) {
    problems.push('no impact map (impact: what existing code, data or clients rely on what this changes, or { "na": ... } when nothing existing changes)');
  } else {
    const loose = list(plan.impact).filter(i => !text(i.change) || !text(i.searched) || !text(i.outside) || !Array.isArray(i.users) ||
      !i.users.every(u => u && text(u.where) && (stepIds.has(u.step) || text(u.ok))));
    if (loose.length) problems.push(`impact entries without the change, how its users were searched, what outside the repo relies on it, and for each user a step that updates it or why it still works: ${loose.map(i => one(i.change) || '(unnamed)').join('; ')}`);
  }
  const unexplained = list(plan.dependencies).filter(d => !text(d.overlap));
  if (unexplained.length) problems.push(`new dependencies without "overlap" (what the codebase already has for this job, or "none: <what you checked>"): ${unexplained.map(d => d.name).join(', ')}`);
  return problems;
}

function one(x) {
  return String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// A design is approved on what the user can see and the build can check: a
// direction with the defaults it avoided, tokens, and every screen previewed
// in every state it has, each built by a step.
const MODES = ['operate', 'persuade', 'read', 'experience'];
function checkDesignPlan(plan) {
  const problems = [];
  const steps = list(plan.steps);
  const text = x => typeof x === 'string' && x.trim() !== '';
  const open = [...list(plan.questions).filter(q => q.status !== 'answered').map(q => q.id), ...list(plan.decisions).filter(d => d.status !== 'decided').map(d => d.id)];
  if (open.length) problems.push(`unanswered questions or open decisions: ${open.join(', ')}`);
  // An existing product has a design system and users who know it: say how
  // this design treats it, record it as the code has it, and map what changes.
  if (!plan.context) {
    problems.push('no context (what the product already has, or { "na": "new product" })');
  } else if (!isNa(plan.context)) {
    if (!['extend', 'refine', 'redesign'].includes(plan.meta.approach)) problems.push('no approach for the existing interface (meta.approach: extend, refine or redesign)');
    const cur = plan.current || {};
    if (!list(cur.components).length && !list(cur.tokens).length) {
      problems.push('the current design system isn\'t recorded (current: its tokens and components as the code has them)');
    }
    problems.push(...checkExisting(plan, steps));
  }
  const dir = plan.direction || {};
  if (!text(dir.brief) || !list(dir.principles).length) problems.push('no design direction (direction.brief: who uses it, where and for what; and its principles)');
  if (!text(dir.motion) || Object.keys(plan.tokens && plan.tokens.motion || {}).length < 2) {
    problems.push('no motion language (direction.motion: view transitions, how controls respond, how content enters, the signature moment; and tokens.motion with at least 2 named durations or easings)');
  }
  // A new or replaced visual world is decided when it can be drawn and audited: the
  // contract every screen is checked against. An inherited world (extend, refine) has one.
  const c = dir.contract || {};
  if ((isNa(plan.context) || plan.meta.approach === 'redesign') && !(text(c.thesis) && text(c.world) && text(c.firstViewport))) {
    problems.push('no direction contract (direction.contract: thesis, world and firstViewport at least, specific enough to check a screenshot against)');
  }
  if (!isNa(dir.defaultsAvoided) && !list(dir.defaultsAvoided).length) {
    problems.push('no defaults reviewed (direction.defaultsAvoided: each generic default you caught and what replaced it, or { "na": ... })');
  }
  const t = plan.tokens || {};
  const colors = list(t.color).filter(c => text(c.name) && text(c.value) && text(c.role));
  if (colors.length < 3 || !list(t.type && t.type.families).length || list(t.type && t.type.scale).length < 3) {
    problems.push('no token system (tokens.color: at least 3 named colors with roles; tokens.type: families and a scale of at least 3 steps)');
  }
  const screens = list(plan.screens);
  if (!screens.length) problems.push('no screens');
  const built = new Set(steps.flatMap(s => list(s.screens)));
  for (const sc of screens) {
    const states = list(sc.states);
    const missing = [];
    if (!MODES.includes(sc.mode)) missing.push(`a mode (${MODES.join(', ')})`);
    if (!states.includes('default')) missing.push('a default state');
    if (text(sc.data) && !['empty', 'loading', 'error'].every(x => states.includes(x))) missing.push('empty, loading and error states for the data it shows');
    // A design doesn't build the server: every piece of data a screen needs comes
    // from the code, a backend plan step, or an agreed contract that is owed.
    if (text(sc.data)) {
      const needs = list(sc.needs);
      const sourced = n => n && text(n.what) && text(n.from) && ['exists', 'planned', 'contract'].includes(n.status) && (n.status !== 'contract' || text(n.owed));
      if (!needs.length) missing.push('its data needs (needs: where each piece of data comes from)');
      else if (!needs.every(sourced)) missing.push(`a source for every data need (exists, planned, or a contract with what's owed): ${needs.filter(n => !sourced(n)).map(n => one(n && n.what) || '(unnamed)').join(', ')}`);
    }
    const unpreviewed = states.filter(x => !text(sc.previews && sc.previews[x]));
    if (unpreviewed.length) missing.push(`previews for ${unpreviewed.join(', ')}`);
    if (!built.has(sc.id)) missing.push('a step that builds it');
    if (missing.length) problems.push(`screen ${sc.id || '(no id)'} ${one(sc.name)} needs ${missing.join('; ')}`);
  }
  if (!steps.length) problems.push('no implementation steps');
  const unchecked = steps.filter(s => !s.doneWhen);
  if (unchecked.length) problems.push(`steps without a "done when" check: ${unchecked.map(s => s.id).join(', ')}`);
  const untested = steps.filter(s => !isNa(s.tests) && !(Array.isArray(s.tests) && s.tests.length && s.tests.every(x => x && x.test)));
  if (untested.length) problems.push(`steps without the failing tests they start from: ${untested.map(s => s.id).join(', ')}`);
  const runIt = plan.testing && plan.testing.runIt;
  if (!(runIt && text(runIt.start))) problems.push('no way to run the interface (testing.runIt.start), which the build needs to compare it with the previews');
  const checks = plan.testing && plan.testing.uiChecks;
  if (!isNa(checks) && !(Array.isArray(checks) && checks.length && checks.every(c => c && c.command))) {
    problems.push('no interface checks for the build to run (testing.uiChecks, each with a command: accessibility, performance budgets), or { "na": ... }');
  }
  return problems;
}

// No assumed architecture: every quality scenario is measurable, sourced and
// checked by the plan, and the style was decided or is the one already there.
function checkDesign(plan, steps) {
  const problems = [];
  const req = plan.requirements;
  if (!isNa(req)) {
    const nf = req && typeof req === 'object' ? req.nonFunctional : undefined;
    if (!isNa(nf) && !(Array.isArray(nf) && nf.length)) {
      problems.push('no quality scenarios (requirements.nonFunctional, or { "na": ... } saying why none apply)');
    }
    const checkIds = new Set([...steps.map(s => s.id), ...(plan.testing && !isNa(plan.testing) ? list(plan.testing.acceptance) : []).map(a => a.id)]);
    const weak = list(nf).filter(n => !String(n.measure || '').trim() || !['user', 'repo', 'research'].includes(n.source) ||
      !(Array.isArray(n.verifiedBy) && n.verifiedBy.length && n.verifiedBy.every(id => checkIds.has(id))));
    if (weak.length) problems.push(`quality scenarios without a measure, a source (user, repo or research) and a check in an existing step or acceptance criterion: ${weak.map(n => n.id).join(', ')}`);
  }
  const arch = plan.architecture;
  if (!isNa(arch)) {
    const style = arch && typeof arch === 'object' ? arch.style : undefined;
    const decided = new Set(list(plan.decisions).filter(d => d.status === 'decided').map(d => d.id));
    const ok = style && (String(style.existing || '').trim() || decided.has(style.decision));
    if (!ok) problems.push('no architecture style (architecture.style: the decided decision that chose it, or the existing style it fits)');
  }
  return problems;
}

// Test-driven by default: the plan says where tests go and which failing
// tests each step starts from. A step can opt out only with a stated reason.
function checkTests(plan, steps) {
  const problems = [];
  const seams = plan.testing && !isNa(plan.testing) ? plan.testing.seams : undefined;
  if (!isNa(seams) && !(Array.isArray(seams) && seams.length && seams.every(s => s && s.seam))) {
    problems.push('no test seams (testing.seams: where tests go, and what each catches and misses)');
  }
  const runIt = plan.testing && !isNa(plan.testing) ? plan.testing.runIt : undefined;
  if (!isNa(runIt) && !(runIt && typeof runIt === 'object' && String(runIt.start || '').trim() && String(runIt.drive || '').trim())) {
    problems.push('no way to run the app like a user (testing.runIt: start and drive, or { "na": ... } saying why nothing runs)');
  }
  const untested = steps.filter(s => !isNa(s.tests) && !(Array.isArray(s.tests) && s.tests.length && s.tests.every(t => t && t.test)));
  if (untested.length) problems.push(`steps without the failing tests they start from: ${untested.map(s => s.id).join(', ')}`);
  return problems;
}

// Security has no leeway: every threat is built by a step or accepted by the
// user, and the build has checks to run. Whether the mitigations are any good
// is the user's call when they read the plan.
function checkSecurity(plan, steps) {
  const problems = [];
  const sec = plan.security;
  if (!isNa(sec) && (!sec || typeof sec !== 'object' || Array.isArray(sec))) {
    problems.push('no security section (a threat model, or { "na": ... } saying why nothing crosses a trust boundary)');
  }
  const stepIds = new Set(steps.map(s => s.id));
  const threats = sec && !isNa(sec) ? list(sec.threats) : [];
  const loose = threats.filter(t => !(t.mitigation && stepIds.has(t.step)) && !(t.acceptedBy === 'user' && String(t.acceptedReason || '').trim()));
  if (loose.length) problems.push(`threats with no mitigation built by an existing step, and not accepted by the user: ${loose.map(t => t.id).join(', ')}`);
  const checks = plan.testing && !isNa(plan.testing) ? plan.testing.securityChecks : undefined;
  if (!isNa(checks) && !(Array.isArray(checks) && checks.length && checks.every(c => c && c.command))) {
    problems.push('no security checks for the build to run (testing.securityChecks, each with a command)');
  }
  return problems;
}

function checkModules(plan) {
  const arch = plan.architecture;
  const vague = arch && !isNa(arch) ? list(arch.components).filter(c => c.new && !(c.responsibility && c.interface)) : [];
  return vague.length ? [`new modules without a responsibility and an interface: ${vague.map(c => c.name).join(', ')}`] : [];
}

// A section may be { na: "why" } instead of a list.
function list(x) {
  return Array.isArray(x) ? x : [];
}

function isNa(x) {
  return !!x && typeof x === 'object' && typeof x.na === 'string' && x.na.trim() !== '';
}

// ---- every prompt --------------------------------------------------------

// Re-baseline each turn so edits the user makes between prompts are theirs
// and never reported as Claude's.
function onPrompt(ctx) {
  if (ctx.state && ctx.state.phase === 'drafting') {
    clearPreSnapshots(ctx);
    writeState(ctx, { ...ctx.state, baseline: snapshot(ctx.root, ctx.plansDir), blamed: {} });
  }
  // While building, note when the turn began, so the Stop hook can tell
  // whether this turn left a checkpoint.
  if (ctx.state && ctx.state.phase === 'approved') {
    writeState(ctx, { ...ctx.state, turnStartedAt: new Date().toISOString() });
  }
  const notes = [approveInSentence(ctx), undelivered(ctx)].filter(Boolean);
  if (notes.length) return context('UserPromptSubmit', notes.join('\n\n'));
}

// "/naqsha:build" inside a sentence ("use recommended /naqsha:build") isn't run by
// Claude Code, and Claude may not run it either, so without this the user waits on an
// approval that never comes. Say so, and how the rest of the message gets done first.
function approveInSentence(ctx) {
  const prompt = String(ctx.input.prompt || '').trim();
  if (!/(^|\s)\/naqsha:build\b/.test(prompt) || /^\/naqsha:build\b/.test(prompt)) return '';
  if (!ctx.state || ctx.state.phase !== 'drafting') return '';
  return 'Naqsha: the user wrote /naqsha:build inside a message, so it did not run, and nothing was approved: approval is only that command, ' +
    'sent as a message of its own, and you can\'t run it for them (don\'t try the Skill tool). Do what else the message asks first (to take ' +
    `the recommendations: node ${path.join(__dirname, 'plan-tool.js')} recommend <plan>/plan.js), run plan-tool.js check until it says Ready, ` +
    'then tell the user in one line to send /naqsha:build on its own.';
}

// ---- what the user sent from a page ---------------------------------------

// The folders whose pages take sends: plans and designs, guides, reviews, demos.
function pageFolders(ctx) {
  const base = path.join(ctx.root, plansDirOf(ctx));
  const dirs = [];
  for (const d of safeReaddir(base)) {
    const abs = path.join(base, d);
    if (d === 'reviews' || d === DEMOS) dirs.push(...safeReaddir(abs).map(x => path.join(abs, x)));
    else dirs.push(abs, path.join(abs, 'learn'));
  }
  return dirs.filter(x => fs.existsSync(path.join(x, 'inbox')));
}

// A send that no wait is collecting (it timed out, or was never started) would sit
// in the inbox while the page says it was sent. The hook hands it to Claude at the
// next prompt or the end of the turn, recorded in plan.js like any other.
function undelivered(ctx) {
  const inbox = require('./inbox.js');
  const found = [];
  for (const dir of pageFolders(ctx)) {
    if (!inbox.pending(dir) || inbox.waiting(dir)) continue;
    const sent = inbox.collect(dir);
    if (sent.length) found.push(`From the page of ${posix(path.relative(ctx.root, dir))}/:\n${JSON.stringify(sent, null, 2)}`);
  }
  return found.length ? 'Naqsha: the user sent this from a naqsha page while no wait was collecting it. It is their own words, as if typed to you; ' +
    'act on it as the skill\'s "Asking on the page" says. Answers listed in "recorded" are already in plan.js: carry each into the sections it ' +
    'affects. Handle any in "notRecorded" yourself.\n\n' + found.join('\n\n') : '';
}

// ---- Claude's tool calls -------------------------------------------------

function onPreTool(ctx) {
  const { tool_name: tool, tool_input: ti = {} } = ctx.input;
  const drafting = ctx.state && ctx.state.phase === 'drafting';

  // Approval belongs to the user. Running claude with the approve command is
  // the way around that; mentioning it (docs, a commit message) is not.
  if (tool === 'Bash' && RUNS_APPROVE.test(ti.command || '')) {
    return deny('Only the user can approve and build a plan, by typing /naqsha:build. Don\'t run it through claude from Bash.');
  }
  if (tool === 'Skill' && drafting && ti.skill === 'naqsha:build') {
    return deny('Only the user can approve a plan, by sending /naqsha:build as a message of its own. Finish what else they asked, run plan-tool.js check, and tell them to send it.');
  }
  const credit = claudeCredit(ctx, tool, ti);
  if (credit) return deny(credit);
  // A user who mentions /naqsha:plan mid-sentence gets the skill through the
  // Skill tool, not as a typed command, so the command hook never runs. Do
  // the same work here: starting a plan only adds the lock, and a build is
  // checked exactly as /naqsha:build would be.
  if (tool === 'Skill' && ti.skill === 'naqsha:learn') return context('PreToolUse', learnContext(ctx));
  if (tool === 'Skill' && ti.skill === 'naqsha:review') return context('PreToolUse', reviewContext(ctx));
  if (tool === 'Skill' && ti.skill === 'naqsha:help') return context('PreToolUse', helpContext(ctx));
  if (tool === 'Skill' && ti.skill === 'naqsha:demo') return context('PreToolUse', demoContext(ctx));
  if (tool === 'Skill' && ['naqsha:plan', 'naqsha:design', 'naqsha:build'].includes(ti.skill)) {
    const out = ti.skill === 'naqsha:build' ? startBuild(ctx, String(ti.args || '').trim().split(/\s+/)[0] || '')
      : startDrafting(ctx, ti.skill === 'naqsha:design' ? 'design' : 'plan');
    if (out.decision === 'block') return deny(out.reason);
    return context('PreToolUse', out.hookSpecificOutput.additionalContext);
  }
  // While building, note the first piece of work in each turn (one write a turn).
  if (ctx.state && ctx.state.phase === 'approved' && (tool === 'Bash' || FILE_TOOLS.has(tool)) &&
      !(ctx.state.workedAt >= ctx.state.turnStartedAt)) {
    writeState(ctx, { ...ctx.state, workedAt: new Date().toISOString() });
  }
  // Remember the project as it is right before the command, so afterwards
  // only what changed while it ran is put down to it.
  if (tool === 'Bash' && drafting) {
    writeFileAtomic(preSnapshotFile(ctx), JSON.stringify(snapshot(ctx.root, ctx.plansDir)));
    return;
  }
  if (!FILE_TOOLS.has(tool)) return;

  const target = ti.file_path || ti.notebook_path;
  if (!target) return;
  const abs = realish(path.resolve(ctx.root, target));
  if (inside(abs, path.join(ctx.root, STATE_DIR))) {
    return deny('Naqsha state is written only by the user\'s commands.');
  }
  if (!drafting) return;
  if (writableWhileDrafting(abs, ctx)) return;
  return deny(`Planning phase: ${posix(path.relative(ctx.root, abs)) || abs} is locked until the user approves the plan with /naqsha:build. ` +
    `Only ${ctx.plansDir}/ and scratch/temp directories are writable now. Put this in the plan instead.`);
}

// A commit, pull request, comment or release crediting Claude is refused, with
// why, so it is made again without the line; so is a push of commits that do.
// "claudeCredit": true in .claude/naqsha.json allows it in that project.
function claudeCredit(ctx, tool, ti) {
  const bash = tool === 'Bash' && typeof ti.command === 'string';
  if (!(bash && (WRITES_MESSAGE.test(ti.command) || PUSHES.test(ti.command))) && !GITHUB_MCP.test(tool)) return '';
  const config = readJson(path.join(ctx.root, CONFIG_FILE));
  if (config && config.claudeCredit === true) return '';
  const again = 'Do the same again without that line, and change nothing else.';
  if (!bash) {
    return strings(ti).some(credits) ? `${NO_CREDIT} This call's text credits Claude. ${again}` : '';
  }
  const command = ti.command;
  const cwd = ctx.input.cwd || ctx.root;
  if (WRITES_MESSAGE.test(command)) {
    if (credits(command)) return `${NO_CREDIT} The command credits Claude. ${again}`;
    const file = messageFiles(command).find(f => {
      try { return credits(fs.readFileSync(path.resolve(cwd, f), 'utf8')); } catch { return false; }
    });
    if (file) return `${NO_CREDIT} ${posix(file)} credits Claude. Take the line out of it, then run the command again.`;
  }
  if (PUSHES.test(command)) {
    const shas = unpushedCrediting(cwd);
    if (shas.length) {
      return `${NO_CREDIT} Not pushed: ${shas.length === 1 ? 'commit' : 'commits'} ${shas.join(', ')} credit Claude. ` +
        'Tell the user, and with their go-ahead reword them without the line (they are not on any remote yet), then push.';
    }
  }
  return '';
}

// Every string in a tool's input, however deep.
function strings(x) {
  if (typeof x === 'string') return [x];
  if (x && typeof x === 'object') return Object.values(x).flatMap(strings);
  return [];
}

// Commits about to be pushed (on no remote yet) whose message credits Claude.
function unpushedCrediting(cwd) {
  let log;
  try {
    log = execFileSync('git', ['-C', cwd, 'log', '-n', '500', '--format=%h%x1f%B%x1e', 'HEAD', '--not', '--remotes'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  } catch { return []; }
  return log.split('\x1e').map(e => e.trim().split('\x1f')).filter(([sha, body]) => sha && credits(body || '')).map(([sha]) => sha);
}

// The files a message is read from: git's -F/--file, gh's --body-file/-F and
// --notes-file, gh api's field=@file. Not - (stdin: its text is in the command).
function messageFiles(command) {
  const files = [];
  const re = /(?:^|\s)(?:-F|--file|--body-file|--notes-file)(?:=|\s*)(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))/g;
  for (const m of command.matchAll(re)) {
    const f = (m[1] || m[2] || m[3]).replace(/^\w+=@/, '').replace(/\$\{?(\w+)\}?/g, (_, v) => process.env[v] || '')
      .replace(/^~(?=\/|$)/, os.homedir());
    if (f && f !== '-') files.push(f);
  }
  return files;
}

// Inside the project only the plans folder is writable, even when the project
// itself sits in a temp directory.
function writableWhileDrafting(abs, ctx) {
  if (inside(abs, ctx.root)) return inside(abs, path.join(ctx.root, ctx.plansDir));
  const allowed = [
    ctx.input.scratchpad_dir,
    os.tmpdir(),
    path.join(os.homedir(), '.claude', 'projects'), // Claude's memory files
  ].filter(Boolean).map(p => realish(path.resolve(p)));
  return allowed.some(dir => inside(abs, dir));
}

// Bash can write anywhere, so after each command the project is compared
// with how it was right before it. What changed while the command ran is
// Claude's to undo, and stays reported until it is. What changed between
// commands (the user's editor, a dev server, a watcher) is reported once as
// not Claude's, so Claude never "restores" someone else's work.
function onPostTool(ctx) {
  if (ctx.input.tool_name !== 'Bash') return;
  const tampered = guardState(ctx);
  if (tampered) return { decision: 'block', reason: `Naqsha: ${tampered}` };
  if (!ctx.state || ctx.state.phase !== 'drafting') return;
  const s = ctx.state;
  const preFile = preSnapshotFile(ctx);
  const pre = readJson(preFile) || s.baseline;
  fs.rmSync(preFile, { force: true });
  const post = snapshot(ctx.root, ctx.plansDir);
  const blamed = { ...(s.blamed || {}) };

  const during = changedPaths(pre, post);
  const between = changedPaths(s.baseline, pre).filter(p => !(p in blamed));
  for (const p of during) if (!(p in blamed)) blamed[p] = valueIn(pre, p);
  for (const [p, was] of Object.entries(blamed)) if (valueIn(post, p) === was) delete blamed[p];
  writeState(ctx, { ...s, baseline: post, blamed });

  const notes = [];
  const yours = Object.keys(blamed);
  if (yours.length || pre.head !== post.head) notes.push(undoAdvice(ctx, yours, blamed, post, pre.head !== post.head));
  if (between.length || s.baseline.head !== pre.head) {
    const what = [...between, ...(s.baseline.head !== pre.head ? ['git HEAD'] : [])];
    notes.push(`These changed while none of your commands was running, so the user, a dev server or watcher, or a ` +
      `background command you started changed them: ${names(what)}. Don't undo them. If a background command of yours did ` +
      'it, stop it and tell the user.');
  }
  if (!notes.length) return;
  const text = `Naqsha planning phase: ${notes.join('\n\n')}`;
  return yours.length || pre.head !== post.head ? { decision: 'block', reason: text } : context('PostToolUse', text);
}

// How to undo each change safely. git restore puts back the last commit, so
// on a file that had changes nobody committed it would throw those away too.
function undoAdvice(ctx, paths, blamed, post, headMoved) {
  const tracked = post.head ? gitTracked(ctx.root, paths.filter(p => blamed[p] === null)) : new Set();
  const restore = paths.filter(p => blamed[p] === null && tracked.has(p));
  const created = paths.filter(p => blamed[p] === null && !tracked.has(p));
  const careful = paths.filter(p => blamed[p] !== null);
  const lines = [`your Bash commands changed project files outside ${ctx.plansDir}/. Undo that first:`];
  if (restore.length) lines.push(`- Unchanged since the last commit before your command, so \`git restore --staged --worktree -- <file>\` is safe: ${names(restore)}`);
  if (created.length) lines.push(`- Created by your command; delete: ${names(created)}`);
  if (careful.length) {
    lines.push(`- ${post.head ? 'Already had changes nobody has committed, so git restore would also throw away the user\'s work'
      : 'Existed before your command, and there is no git to restore from'}. Undo exactly what your command did if you ` +
      `can; otherwise leave the file and tell the user what changed: ${names(careful)}`);
  }
  if (headMoved) lines.push('- git HEAD moved (commit, reset or checkout). Don\'t reset it yourself; tell the user what you ran.');
  lines.push('Keep Bash read-only until the user approves the plan. Experiments belong in the scratchpad.');
  return lines.join('\n');
}

function names(paths) {
  return paths.slice(0, 20).join(', ') + (paths.length > 20 ? `, and ${paths.length - 20} more` : '');
}

function gitTracked(root, paths) {
  if (!paths.length) return new Set();
  try {
    const out = git(root, '--literal-pathspecs', 'ls-files', '-z', '--', ...paths);
    return new Set(out.split('\0').filter(Boolean).map(p => path.posix.normalize(p)));
  } catch {
    return new Set();
  }
}

// One file per command, named by its tool call, so parallel commands each
// keep their own.
function preSnapshotFile(ctx) {
  const id = String(ctx.input.tool_use_id || 'last');
  const name = /^[\w-]{1,100}$/.test(id) ? id : sha256(id).slice(0, 32);
  return path.join(ctx.root, STATE_DIR, `pre-${name}.json`);
}

// A denied or interrupted command never reaches PostToolUse; drop its file.
function clearPreSnapshots(ctx) {
  const dir = path.join(ctx.root, STATE_DIR);
  for (const f of safeReaddir(dir)) if (/^pre-.*\.json$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
}

// After a compaction the skill's instructions and references may be gone from
// context while the work goes on, so say what to reload.
// Every session hears the commit rule; one with a plan hears where it stands too.
function onSessionStart(ctx) {
  const config = readJson(path.join(ctx.root, CONFIG_FILE));
  const rule = config && config.claudeCredit === true ? '' : `Naqsha: ${NO_CREDIT}`;
  const phase = phaseAtStart(ctx);
  const text = [phase, rule].filter(Boolean).join('\n\n');
  return text ? context('SessionStart', text) : undefined;
}

function phaseAtStart(ctx) {
  const s = ctx.state;
  if (!s) return '';
  const compacted = ctx.input.source === 'compact';
  const root = path.resolve(__dirname, '..'); // hook output isn't expanded like skill text
  if (s.phase === 'drafting') {
    let msg = `Naqsha: a plan is being drafted (since ${s.startedAt}). Plans go in ${ctx.plansDir}/. Files outside it are locked until the user approves the plan with /naqsha:build. The user continues it with /naqsha:plan.`;
    if (compacted) msg += ` The context was just compacted: re-read ${path.join(root, 'skills', 'plan', 'SKILL.md')} and the plan's plan.js before going on.`;
    return msg;
  }
  if (s.phase === 'approved') {
    const plan = tryReadPlan(path.join(ctx.root, s.plan, 'plan.js'));
    if (plan && plan.meta.status === 'done') return '';
    let msg = `Naqsha: the approved plan ${s.plan} is being built. The user resumes it with /naqsha:build.`;
    if (compacted) {
      msg += ` The context was just compacted: before going on, re-read ${path.join(root, 'skills', 'build', 'SKILL.md')} and its always-loaded references.`;
    }
    // Losing the context mid-step is where work goes wrong, so hand back the
    // step in progress, checkpoint included, instead of asking for it.
    const current = plan && ['compact', 'resume', 'clear'].includes(ctx.input.source)
      ? (plan.steps || []).find(st => st.status === 'doing') : null;
    if (current) {
      const { stepView } = require('./plan-tool.js');
      msg += `\n\nThe step in progress:\n\n${stepView(plan, current.id, path.join(ctx.root, s.plan, 'plan.js'))}`;
    }
    // Between steps, the coordinator's own checkpoint is where it was.
    const own = plan && plan.checkpoint;
    if (own && !current && ['compact', 'resume', 'clear'].includes(ctx.input.source)) {
      msg += `\n\nYour checkpoint between steps (${String(own.at).slice(0, 16).replace('T', ' ')}): ${own.did ? `did ${own.did}; ` : ''}next ${own.next}${Array.isArray(own.open) && own.open.length ? `; open: ${own.open.join('; ')}` : ''}. Check the branches and plan.js before trusting it.`;
    }
    if (plan && plan.meta.buildMode === 'crew' && ['compact', 'resume', 'clear'].includes(ctx.input.source)) {
      msg += `\n\nThis build runs in crew mode: you coordinate workers (${path.join(root, 'skills', 'build', 'references', 'crew.md')}). ` +
        `See every worker's worktree with: node ${path.join(root, 'scripts', 'crew.js')} list ${s.plan}/plan.js, and what can start with plan-tool.js ready.`;
    }
    return msg;
  }
  return '';
}

function onStop(ctx) {
  const warning = contextWarning(ctx);
  recordFacts(ctx);
  rememberBusy(ctx);
  // Sent from a page while this turn ran, with nothing collecting it: the turn goes on with it.
  const sent = undelivered(ctx);
  if (sent) return { decision: 'block', reason: sent, ...(warning ? { systemMessage: warning } : {}) };
  return warning ? { systemMessage: warning } : undefined;
}

// A turn that ends with work still running (a worker, a monitor, a scheduled wake-up)
// isn't waiting on the user: Claude wakes when that work reports. Remembered here, since
// the idle notification that follows doesn't say.
const ENDED = ['completed', 'failed', 'killed', 'stopped', 'cancelled', 'done', 'error'];
function rememberBusy(ctx) {
  const s = ctx.state;
  if (!s || !['drafting', 'approved'].includes(s.phase)) return;
  const { background_tasks: tasks, session_crons: crons } = ctx.input;
  if (!Array.isArray(tasks) && !Array.isArray(crons)) return;
  const running = (Array.isArray(tasks) ? tasks : []).filter(t => t && !ENDED.includes(String(t.status || 'running').toLowerCase())).length +
    (Array.isArray(crons) ? crons.length : 0);
  const busy = running ? { at: new Date().toISOString(), running } : undefined;
  if (JSON.stringify(busy) === JSON.stringify(s.busy)) return;
  ctx.state = { ...s, busy };
  if (!busy) delete ctx.state.busy;
  writeState(ctx, ctx.state);
}

// A desktop notification when Claude needs the user during a plan or a build: it asks
// for permission, asks a question, or has finished its turn and waits. A build runs for
// hours; without this, a step that needs a decision sits until the user looks.
// "notify": false in .claude/naqsha.json turns it off; NAQSHA_NOTIFY_COMMAND names a
// command to run instead, given the title and the text.
const WANTS_USER = ['idle_prompt', 'permission_prompt', 'elicitation_dialog', 'agent_needs_input'];
function onNotification(ctx) {
  const s = ctx.state;
  const type = ctx.input.notification_type;
  if (!s || !['drafting', 'approved'].includes(s.phase) || !WANTS_USER.includes(type)) return;
  const config = readJson(path.join(ctx.root, CONFIG_FILE));
  if (config && config.notify === false) return;
  if (type === 'idle_prompt' && s.busy && Date.now() - Date.parse(s.busy.at) < 6 * 3600e3) return;
  const plan = currentPlan(ctx);
  const title = `naqsha · ${(plan && plan.meta && plan.meta.title) || path.basename(ctx.root)}`;
  const said = String(ctx.input.message || '').trim();
  let body;
  if (type !== 'idle_prompt') body = said || 'Claude needs you in the terminal.';
  else if (s.phase === 'drafting') {
    const open = (xs, done) => (Array.isArray(xs) ? xs : []).filter(x => x && x.status !== done).length;
    const q = plan ? open(plan.questions, 'answered') : 0, d = plan ? open(plan.decisions, 'decided') : 0;
    const items = [q && `${q} question${q > 1 ? 's' : ''}`, d && `${d} decision${d > 1 ? 's' : ''}`].filter(Boolean).join(' and ');
    body = items ? `The plan waits on you: ${items} open. Answer on the page or in the terminal.` : 'The plan waits on you in the terminal.';
  } else {
    const steps = plan && Array.isArray(plan.steps) ? plan.steps.filter(Boolean) : [];
    const doing = steps.find(x => x.status === 'doing');
    const done = steps.filter(x => x.status === 'done').length;
    body = plan && plan.meta && plan.meta.status === 'done' ? 'The build is done. Claude has the summary in the terminal.'
      : `The build stopped${doing ? ` at ${doing.id}` : ''}${steps.length ? ` (${done} of ${steps.length} steps done)` : ''} and waits on you in the terminal.`;
  }
  return notify(title, body);
}

// The plan in hand: the one being built, or while drafting (when the state names none
// yet) the draft written to last.
function currentPlan(ctx) {
  const s = ctx.state || {};
  try { if (s.plan) return readPlan(path.join(ctx.root, s.plan, 'plan.js')); } catch { return null; }
  const base = path.join(ctx.root, plansDirOf(ctx));
  let best = null;
  for (const d of safeReaddir(base)) {
    const f = path.join(base, d, 'plan.js');
    let at;
    try { at = fs.statSync(f).mtimeMs; } catch { continue; }
    if (best && at <= best.at) continue;
    try { const plan = readPlan(f); if (plan.meta && plan.meta.status === 'draft' && plan.meta.kind !== 'demo') best = { at, plan }; } catch { /* half-written */ }
  }
  return best && best.plan;
}

// Sent by the desktop's own notifier where there is one; otherwise, and over SSH (where
// that would show on the other machine), by the terminal, which most show as a notification.
function notify(title, body) {
  const clean = t => String(t).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 300);
  title = clean(title); body = clean(body);
  const custom = process.env.NAQSHA_NOTIFY_COMMAND;
  let run = null;
  if (custom) run = [custom, [title, body]];
  else if (!process.env.SSH_CONNECTION && process.platform === 'darwin') {
    run = ['osascript', ['-e', `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`]];
  } else if (!process.env.SSH_CONNECTION && process.platform === 'linux' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) && onPath('notify-send')) {
    run = ['notify-send', ['--app-name=naqsha', title, body]];
  }
  if (run) {
    try {
      const child = spawn(run[0], run[1], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
      return;
    } catch { /* fall through to the terminal */ }
  }
  return { terminalSequence: `\x1b]777;notify;${title.replace(/;/g, ',')};${body.replace(/;/g, ',')}\x07` };
}

function onPath(name) {
  return String(process.env.PATH || '').split(path.delimiter).some(d => {
    try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return true; } catch { return false; }
  });
}

// The session's own context size, from the last reply in its transcript. Every action
// re-reads the whole context, so a session coordinating a build for days pays for its
// history on every git status: past a few hundred thousand tokens, that is most of the
// bill. The user is told once per 150k of growth; a compaction resets it.
const BIG_CONTEXT = 250000;
function contextWarning(ctx) {
  const s = ctx.state;
  if (!s || !['drafting', 'approved'].includes(s.phase)) return null;
  // Claude Code already compacts this project early: nothing to tell.
  if (compactWindow(ctx.root) <= 400000) return null;
  const size = lastContextSize(ctx.input.transcript_path);
  if (!size) return null;
  const warned = s.contextWarned || 0;
  const remember = n => { ctx.state = { ...s, contextWarned: n }; writeState(ctx, ctx.state); };
  if (size < BIG_CONTEXT) {
    if (warned) remember(0);
    return null;
  }
  if (warned && size < warned + 150000) return null;
  remember(size);
  const k = Math.round(size / 1000);
  const building = s.phase === 'approved';
  return `Naqsha: this session's context is ${k}k tokens, so every action Claude takes re-reads it (about ${Math.round(k / 10)}k weighted tokens each, even a git status). ` +
    `Type /compact${building ? ' when a step finishes' : ''}: the ${building ? 'build picks up from plan.js and the step\'s checkpoint' : 'plan picks up from plan.js'}, and nothing is lost. ` +
    'Auto-compaction, naqsha\'s default, would do this on its own here; ask Claude to turn it back on.';
}

// The auto-compact window Claude Code uses here, from the variable or any settings file
// that sets one (the smallest wins for this check), or Infinity when nothing lowers it.
function compactWindow(root) {
  const sizes = [];
  const env = Number(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (env >= 100000) sizes.push(env);
  const userDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  for (const f of [path.join(root, '.claude', 'settings.local.json'), path.join(root, '.claude', 'settings.json'), path.join(userDir, 'settings.json')]) {
    const j = readJson(f);
    if (!j || typeof j !== 'object') continue;
    if (Number(j.autoCompactWindow) >= 100000) sizes.push(Number(j.autoCompactWindow));
    for (const m of Object.values(j.modelSettings || {})) if (m && Number(m.autoCompactWindow) >= 100000) sizes.push(Number(m.autoCompactWindow));
  }
  return sizes.length ? Math.min(...sizes) : Infinity;
}

// What a compaction must keep. Its summary is all the next turn has, and the files hold
// the rest, so it keeps what lives only in the conversation and drops what's on disk.
function onPreCompact(ctx) {
  const s = ctx.state;
  if (!s || !['drafting', 'approved'].includes(s.phase)) return null;
  const drop = 'Drop what is on disk: file contents, diffs, test and build output, research already written into plan.js, and tool output generally. Point to the file instead.';
  if (s.phase === 'drafting') {
    return `This session is drafting a naqsha plan (files outside ${ctx.plansDir}/ are locked until the user approves the plan with /naqsha:build). plan.js in the plan's folder holds every question, decision and section written so far.\n` +
      'Keep: the plan\'s folder; the questions or decisions waiting on the user; anything the user said in chat that isn\'t in plan.js yet; and what you were about to do next.\n' + drop;
  }
  const plan = tryReadPlan(path.join(ctx.root, s.plan, 'plan.js'));
  const step = plan && (plan.steps || []).find(st => st.status === 'doing');
  const crew = plan && plan.meta.buildMode === 'crew';
  // The step's checkpoint gets the facts the hook can see, so the summary needn't carry them.
  if (step) recordFacts(ctx, { force: true });
  return `This session is building the approved naqsha plan ${s.plan}/plan.js${crew ? ' in crew mode, coordinating worker agents' : ''}. plan.js holds each step's status, notes and checkpoint${step ? `; ${step.id} (${String(step.title || '').slice(0, 80)}) is in progress` : ''}.\n` +
    `Keep: ${crew ? 'every worker and reviewer still running: its name, step, worktree and branch, and what you are waiting on from it; ' : ''}where the step in progress stands and the next action; the user's instructions and answers from this session, and any question waiting on them; decisions not yet recorded in plan.js; and anything you promised the user.\n` + drop;
}

function lastContextSize(file) {
  if (!file || typeof file !== 'string') return 0;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 1 << 20);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"usage"')) continue;
      let e;
      try { e = JSON.parse(lines[i]); } catch { continue; }
      const u = e.type === 'assistant' && !e.isSidechain && e.message && e.message.usage;
      if (u && e.message.model !== '<synthetic>') return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
  } catch { /* no transcript */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  return 0;
}

// No turn ends blind: a turn that worked on a step and ends without a fresh
// checkpoint leaves nothing to resume from if the context goes. Rather than block
// the turn (which the user sees as a hook error, every turn Claude forgets), the
// hook records the facts it can see: the files changed and the last commit, beside
// Claude's last checkpoint, which stays as it was.
function recordFacts(ctx, opts = {}) {
  const s = ctx.state;
  if (!s || s.phase !== 'approved' || ctx.input.stop_hook_active) return;
  if (!opts.force && (!s.turnStartedAt || !(s.workedAt >= s.turnStartedAt))) return;
  const plan = tryReadPlan(path.join(ctx.root, s.plan, 'plan.js'));
  if (!plan || plan.meta.status !== 'building') return;
  const step = (plan.steps || []).find(st => st.status === 'doing');
  if (!step) return;
  const at = step.checkpoint ? Date.parse(step.checkpoint.at) : NaN;
  if (!opts.force && at >= Date.parse(s.turnStartedAt)) return;
  let files = [], commit = '';
  // git reports paths with /, whatever the platform.
  const own = [ctx.plansDir, STATE_DIR].map(d => `${d.split(path.sep).join('/')}/`);
  try { files = git(ctx.root, 'status', '--porcelain', '--untracked-files=normal').split('\n').filter(Boolean).map(l => l.slice(3)).filter(f => !own.some(d => f.startsWith(d))); } catch {}
  try { commit = git(ctx.root, 'log', '-1', '--format=%h %s').trim(); } catch {}
  const since = { at: new Date().toISOString(), files: files.slice(0, 30), ...(files.length > 30 ? { more: files.length - 30 } : {}), commit };
  step.checkpoint = step.checkpoint
    ? { ...step.checkpoint, since }
    : { at: since.at, auto: true, next: 'Not written: a turn ended without a checkpoint. See what changed below, and the commits, before going on.', since };
  writePlan(path.join(ctx.root, s.plan, 'plan.js'), plan);
}

// ---- snapshots -----------------------------------------------------------

// A map of path -> fingerprint for everything that differs from HEAD plus
// everything git ignores (git), or for every file (no git). A path that is
// absent is unchanged since HEAD (git) or doesn't exist. Plans and naqsha
// state are left out. `truncated` says the file limit was hit.
function snapshot(root, plansDir = DEFAULT_PLANS_DIR) {
  const files = {};
  let count = 0;
  let truncated = false;
  // Claude Code's local settings, and naqsha's own config (its plans folder is checked
  // again whenever planning starts), aren't project code.
  const keep = rel => rel !== CLAUDE_LOCAL_SETTINGS && rel !== CONFIG_FILE &&
    !inside(path.join(root, rel), path.join(root, plansDir)) && !inside(path.join(root, rel), path.join(root, STATE_DIR));
  const add = (rel, fp) => {
    if (count >= WALK_LIMIT) { truncated = true; return; }
    files[rel] = fp;
    count++;
  };

  let head = null;
  try {
    git(root, 'rev-parse', '--is-inside-work-tree');
    try { head = git(root, 'rev-parse', 'HEAD').trim(); } catch { head = 'none'; }
  } catch { /* not a git repository */ }

  if (head) {
    // Status paths are relative to the repository top, which can sit above root. Where
    // root is inside it comes from git itself: comparing the two folders' names fails on
    // Windows, where one can be the short 8.3 form of the other.
    const prefix = git(root, 'rev-parse', '--show-prefix').trim();
    const entries = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0');
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e) continue;
      if (e[0] === 'R' || e[0] === 'C') i++; // next entry is the source path
      const full = e.slice(3);
      if (prefix && !full.startsWith(prefix)) continue;
      const rel = full.slice(prefix.length);
      if (keep(rel)) add(rel, fingerprint(path.join(root, rel)));
    }
    // Status never lists ignored files, but a command can still write .env.
    // Ignored folders (node_modules, caches a test run refreshes) are left
    // out, and ignored files are stamped, not hashed, so big ones stay cheap.
    // ls-files paths are relative to root, unlike status paths.
    const ignored = git(root, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z').split('\0');
    for (const rel of ignored) {
      if (rel && !rel.endsWith('/') && keep(rel)) add(rel, stamp(path.join(root, rel)));
    }
    return { head, files, truncated };
  }

  (function walk(dir) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (truncated) return;
      const abs = path.join(dir, d.name);
      const rel = posix(path.relative(root, abs));
      if (!keep(rel) || (d.isDirectory() && WALK_SKIP.has(d.name))) continue;
      if (d.isDirectory()) walk(abs);
      else add(rel, fingerprint(abs));
    }
  })(root);
  return { head: null, files, truncated };
}

// No optional locks: git status would otherwise rewrite .git/index and can
// make the user's own git command fail on index.lock.
function git(root, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-C', root, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
}

function stamp(abs) {
  try {
    const st = fs.lstatSync(abs);
    return `stat:${st.size}:${st.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

function fingerprint(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return 'link:' + fs.readlinkSync(abs);
    return sha256(fs.readFileSync(abs));
  } catch {
    return 'missing';
  }
}

// null: not in the snapshot. In git that means unchanged since HEAD, which
// differs from 'missing' (deleted), so removing a committed file is seen.
function valueIn(snap, p) {
  return Object.prototype.hasOwnProperty.call(snap.files, p) ? snap.files[p] : null;
}

function changedPaths(before, after) {
  if (!before) return [];
  return [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])]
    .filter(p => valueIn(before, p) !== valueIn(after, p));
}

// ---- plan file -----------------------------------------------------------

// The named plan, or else the most recently changed one, with a status in
// `statuses`. A named plan that can't be parsed is returned so the caller
// can say why.
function findPlan(root, plansDir, slug, statuses) {
  const base = path.join(root, plansDir);
  if (slug) {
    const f = path.join(base, slug, 'plan.js');
    if (!inside(f, base) || !fs.existsSync(f)) return null;
    const plan = tryReadPlan(f);
    return !plan || statuses.includes(plan.meta.status) ? f : null;
  }
  let best = null;
  let bestTime = -1;
  for (const d of safeReaddir(base)) {
    const f = path.join(base, d, 'plan.js');
    const plan = tryReadPlan(f);
    if (!plan || !statuses.includes(plan.meta.status)) continue;
    const t = fs.statSync(f).mtimeMs;
    if (t > bestTime) { best = f; bestTime = t; }
  }
  return best;
}

// ---- helpers -------------------------------------------------------------

function writeState(ctx, state) {
  const dir = path.dirname(ctx.stateFile);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const text = JSON.stringify(state, null, 2);
  writeFileAtomic(ctx.stateFile, text);
  writeFileAtomic(stateCopy(ctx.root), text);
}

// The hook's own copy of the state, outside the project, keyed by its path.
function stateCopy(root) {
  return path.join(os.homedir(), '.claude', 'naqsha', 'state', `${sha256(root).slice(0, 24)}.json`);
}

// Claude's Bash commands may read the state but never change it. Text matching
// can't tell (a script can write the file without naming it), so compare the
// state with the hook's copy after each command and put it back.
function guardState(ctx) {
  const copy = stateCopy(ctx.root);
  let saved;
  try { saved = fs.readFileSync(copy, 'utf8'); } catch { return null; }
  let now = null;
  try { now = fs.readFileSync(ctx.stateFile, 'utf8'); } catch { /* deleted */ }
  // A deletion is put back too. The user leaves planning by deleting the
  // folder from a terminal, which never passes through this hook.
  if (now === saved) return null;
  writeState(ctx, JSON.parse(saved));
  ctx.state = JSON.parse(saved);
  return `that command ${now === null ? 'deleted' : 'changed'} naqsha's state (${STATE_DIR}/state.json), so it has been put back. ` +
    'The state is written only by the user\'s commands; leave it alone. To stop planning, the user deletes the folder themselves, from a terminal.';
}

// Outside Claude's commands, a missing state means the user left (deleted
// the folder): forget the copy so it's never restored.
function forgetIfLeft(ctx) {
  if (!ctx.state) fs.rmSync(stateCopy(ctx.root), { force: true });
}

function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// review.js and guide.js are `window.<NAME> = <JSON>;`, like plan.js.
function tryReadData(file, name) {
  try {
    const m = new RegExp(`^\\s*window\\.${name}\\s*=\\s*([\\s\\S]*?)\\s*;?\\s*$`).exec(fs.readFileSync(file, 'utf8'));
    return m ? JSON.parse(m[1]) : null;
  } catch { return null; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function inside(p, dir) {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Resolve symlinks through the deepest part of the path that exists, so a
// link inside an allowed folder can't point a write somewhere locked.
function realish(p) {
  let head = p;
  const tail = [];
  while (!fs.existsSync(head)) {
    const parent = path.dirname(head);
    if (parent === head) return p;
    tail.unshift(path.basename(head));
    head = parent;
  }
  return path.join(fs.realpathSync(head), ...tail);
}

function context(event, text) {
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

function block(reason) {
  return { decision: 'block', reason };
}

function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', c => { raw += c; }).on('end', () => {
    let out;
    try {
      out = main(JSON.parse(raw));
    } catch (e) {
      // A broken hook must not wedge the session; say why and let the call through.
      process.stderr.write(`naqsha hook error: ${e.message}\n`);
      process.exit(1);
    }
    // PreCompact's stdout is plain text: the instructions for the compaction summary.
    if (out) process.stdout.write(typeof out === 'string' ? out : JSON.stringify(out));
  });
}

module.exports = { main, checkPlan, readPlan, writePlan, snapshot, changedPaths };
