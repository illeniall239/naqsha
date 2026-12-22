'use strict';
// Runs the hook as Claude Code does: JSON on stdin, decision on stdout.
const { test } = require('node:test');
const assert = require('node:assert/strict');

// Approval answers through Claude either way: approved, or NOT approved with what's missing.
const approvalText = out => (out && out.hookSpecificOutput && out.hookSpecificOutput.additionalContext) || '';
function refusal(out, why) {
  assert.match(approvalText(out), /^Naqsha: NOT approved; nothing was unlocked\./, why);
  return approvalText(out);
}
function approved(out, why) {
  assert.match(approvalText(out), /^Naqsha: the user approved /, why);
}
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'scripts', 'hook.js');

function project({ git = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-test-')));
  // The hook keeps a copy of its state under the home folder; never the real one.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-home-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'app.js'), 'console.log(1);\n');
  if (git) {
    const g = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore' });
    g('init', '-q');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  }
  const run = (input) => {
    const r = spawnSync('node', [HOOK], {
      input: JSON.stringify({ cwd: root, ...input }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CLAUDE_CODE_AUTO_COMPACT_WINDOW: '' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    // PreCompact answers in plain text: the instructions for the compaction summary.
    if (input.hook_event_name === 'PreCompact') return r.stdout || null;
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  const cmd = (name, args = '') => run({ hook_event_name: 'UserPromptExpansion', command_name: `naqsha:${name}`, command_args: args });
  const write = (file) => run({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.resolve(root, file), content: 'x' } });
  const bash = (command) => run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const afterBash = () => run({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'x' } });
  // A whole Bash call: the hook before it, what it does, the hook after it.
  let calls = 0;
  const command = (does = () => {}) => {
    const tool_use_id = `toolu_${++calls}`;
    run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id, tool_input: { command: 'x' } });
    does();
    return run({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id, tool_input: { command: 'x' } });
  };
  const prompt = () => run({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  const state = () => JSON.parse(fs.readFileSync(path.join(root, '.naqsha', 'state.json'), 'utf8'));
  return { root, home, run, cmd, write, bash, afterBash, command, prompt, state };
}

const denied = out => out && out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision === 'deny';

function writePlan(root, slug, overrides = {}, plansDir = path.join('docs', 'plans')) {
  const plan = {
    meta: { title: 'Test plan', slug, kind: 'feature', status: 'draft' },
    context: { na: 'new app' },
    priorArt: [{ name: 'Django password reset', verdict: 'learn from' }],
    decisions: [{ id: 'D1', question: 'Q?', status: 'decided', choice: 'A' }],
    steps: [{ id: 'S1', title: 'Do it', tests: [{ test: 'Unknown email gets the same response' }], doneWhen: 'tests pass' }],
    requirements: { nonFunctional: [{ id: 'N1', measure: '95% within 60 s', source: 'user', verifiedBy: ['S1'] }] },
    architecture: {
      style: { existing: 'One Express app and Postgres' },
      components: [{ name: 'reset module', responsibility: 'Issue reset tokens', interface: 'requestReset(email)', new: true }],
    },
    security: { threats: [{ id: 'T1', threat: 'Email enumeration', mitigation: 'Same response either way', step: 'S1' }] },
    testing: { seams: [{ seam: 'reset module' }], runIt: { start: 'npm start', drive: 'http' }, securityChecks: [{ check: 'Secret scan', command: 'gitleaks git' }] },
    guards: [{ id: 'G1', prevents: 'Routes reading the users table directly', tool: 'dependency-cruiser', rule: 'no-routes-to-db', check: 'npm run lint', step: 'S1', from: 'plan', status: 'planned' }],
    ...overrides,
  };
  fs.mkdirSync(path.join(root, plansDir, slug), { recursive: true });
  fs.writeFileSync(path.join(root, plansDir, slug, 'plan.js'), `window.NAQSHA = ${JSON.stringify(plan, null, 2)};\n`);
}

test('without a plan in progress nothing is blocked', () => {
  const p = project();
  assert.equal(p.write('src/app.js'), null);
  assert.equal(p.afterBash(), null);
});

test('drafting locks project files but not the plans folder or scratch space', () => {
  const p = project();
  const out = p.cmd('plan', 'add login');
  assert.match(out.hookSpecificOutput.additionalContext, /planning phase/);
  assert.equal(p.state().phase, 'drafting');
  assert.equal(fs.readFileSync(path.join(p.root, '.naqsha', '.gitignore'), 'utf8'), '*\n');

  assert.ok(denied(p.write('src/app.js')));
  assert.ok(denied(p.write('package.json')));
  assert.ok(denied(p.write('.claude/settings.json')));
  assert.equal(p.write('docs/plans/login/plan.js'), null);
  assert.equal(p.write(path.join(os.tmpdir(), 'scratch.txt')), null);
});

test('a symlink inside the plans folder cannot reach locked files', () => {
  const p = project();
  p.cmd('plan');
  fs.mkdirSync(path.join(p.root, 'docs', 'plans'), { recursive: true });
  fs.symlinkSync(path.join(p.root, 'src'), path.join(p.root, 'docs', 'plans', 'src'));
  assert.ok(denied(p.write('docs/plans/src/app.js')));
});

test('Claude cannot touch the gate state or approve', () => {
  const p = project();
  p.cmd('plan');
  assert.ok(denied(p.write('.naqsha/state.json')));
  for (const run of ['claude -p "/naqsha:build"', 'cd app && claude --print /naqsha:build', 'env A=1 claude -p "/naqsha:build x"',
    'echo ok; /usr/local/bin/claude -p /naqsha:build', 'x=$(claude -p "/naqsha:build")']) {
    assert.ok(denied(p.bash(run)), run);
  }
  // Mentioning them is not touching them.
  for (const mention of ['cat .naqsha/state.json', 'git commit -m "docs: delete .naqsha to leave; approve with /naqsha:build"',
    "python3 - <<'EOF'\ntext = 'type /naqsha:build, or delete the .naqsha folder'\nEOF", 'grep -rn "naqsha:build" skills/',
    'claude plugin validate . && echo "/naqsha:build is user-only" > /dev/null']) {
    assert.equal(p.bash(mention), null, mention);
  }
  assert.ok(denied(p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'naqsha:build' } })));
  assert.equal(p.bash('git log --oneline'), null);
});

test('a skill started by mention gets the same gate as a typed command', () => {
  // "…let's build it, use /naqsha:plan": Claude Code hands Claude the skill
  // through the Skill tool, and the typed-command hook never runs.
  const p = project();
  const skill = (name, args = '') => p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: name, args } });

  const planning = skill('naqsha:plan', 'an AI therapist app');
  assert.equal(planning.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(planning.hookSpecificOutput.additionalContext, /planning phase\. Plans go in docs\/plans/);
  assert.equal(planning.hookSpecificOutput.permissionDecision, undefined, 'no say over the permission prompt');
  assert.equal(p.state().phase, 'drafting');
  assert.ok(denied(p.write('src/app.js')), 'the lock is on');

  assert.match(skill('naqsha:build').hookSpecificOutput.permissionDecisionReason, /Only the user can approve a plan, by sending \/naqsha:build/, 'building a draft approves it, so it stays typed-only');
  assert.ok(denied(skill('naqsha:build')), 'approval stays typed-only');

  writePlan(p.root, 'login');
  p.cmd('build');
  assert.match(skill('naqsha:build').hookSpecificOutput.additionalContext, /building the approved plan in docs\/plans\/login/);
  assert.match(skill('naqsha:build', 'nope please').hookSpecificOutput.permissionDecisionReason, /No approved, unfinished plan at docs\/plans\/nope/);
});

test('/naqsha:learn says where guides go and which plans exist, and changes nothing', () => {
  const p = project();
  let out = p.cmd('learn');
  assert.match(out.hookSpecificOutput.additionalContext, /plans folder is docs\/plans\/\. Plans, newest first: none, so the guide comes from the code/);
  assert.equal(fs.existsSync(path.join(p.root, '.naqsha')), false, 'no state, no lock');

  writePlan(p.root, 'login', { meta: { title: 't', slug: 'login', status: 'done' }, steps: [{ id: 'S1', status: 'done' }, { id: 'S2', status: 'done' }] });
  out = p.cmd('learn', 'login');
  assert.match(out.hookSpecificOutput.additionalContext, /login \(done, 2\/2 steps done\)/);
  assert.match(out.hookSpecificOutput.additionalContext, /guide goes in docs\/plans\/<slug>\/learn\//);
  const viaMention = p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'naqsha:learn' } });
  assert.match(viaMention.hookSpecificOutput.additionalContext, /Naqsha learn:/);
  assert.equal(viaMention.hookSpecificOutput.permissionDecision, undefined);

  // A guide in the plans folder doesn't make it look like it holds code.
  fs.mkdirSync(path.join(p.root, 'docs', 'plans', 'login', 'learn'));
  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'login', 'learn', 'guide.js'), 'window.NAQSHA_GUIDE = {};\n');
  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'login', 'learn', 'index.html'), '<!doctype html>');
  assert.equal(p.cmd('plan').decision, undefined);
});

test('/naqsha:help says where the project stands, and changes nothing', () => {
  const p = project();
  const ctx = out => out.hookSpecificOutput.additionalContext;
  assert.match(ctx(p.cmd('help')), /^Naqsha help: in this project nothing is being planned or built\. The plans folder is docs\/plans\/\. Plans and designs, newest first: none yet\. Reviews: 0\. Demos: 0\. Codebase map: not yet\./);
  assert.equal(fs.existsSync(path.join(p.root, '.naqsha')), false, 'no state, no lock');

  p.cmd('plan');
  writePlan(p.root, 'login', { steps: [{ id: 'S1', status: 'done' }, { id: 'S2' }], cost: { total: 2400000 } });
  assert.match(ctx(p.cmd('help')), /a plan or design is being drafted, so project files are locked.*login: plan, draft, 1\/2 steps done, cost so far 2\.4M weighted tokens/);
  const viaMention = p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'naqsha:help' } });
  assert.match(viaMention.hookSpecificOutput.additionalContext, /^Naqsha help:/);
});

test('/naqsha:demo knows its folder, the design to match and how the app runs, and changes nothing', () => {
  const p = project();
  const ctx = out => out.hookSpecificOutput.additionalContext;
  assert.match(ctx(p.cmd('demo', 'launch video')), /^Naqsha demo: each demo goes in docs\/plans\/demos\/<slug>\/.*Demos so far: none\. Design to match: none recorded.*How the app runs: not recorded/);
  assert.equal(fs.existsSync(path.join(p.root, '.naqsha')), false, 'no state, no lock');

  writePlan(p.root, 'admin', { testing: { runIt: { start: 'npm run dev', drive: 'browser' } } });
  writePlan(p.root, 'admin-design', { meta: { title: 'Design', slug: 'admin-design', kind: 'design', status: 'approved' } });
  // The plan with the run instructions is the newer one; written in the same millisecond,
  // which came first would be chance.
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(p.root, 'docs', 'plans', 'admin', 'plan.js'), later, later);
  const demo = path.join(p.root, 'docs', 'plans', 'demos', 'launch');
  fs.mkdirSync(path.join(demo, 'renders'), { recursive: true });
  fs.mkdirSync(path.join(demo, 'video', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(demo, 'plan.js'), `window.NAQSHA = ${JSON.stringify({ meta: { title: 'Launch', kind: 'demo', status: 'rendered' }, renders: [{ file: 'renders/a.mp4' }] })};\n`);
  fs.writeFileSync(path.join(demo, 'renders', 'a.mp4'), 'x');
  fs.writeFileSync(path.join(demo, 'video', 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(demo, 'video', 'assets', 'naqsha-demo.js'), '//');
  const out = ctx(p.cmd('demo'));
  assert.match(out, /Demos so far: launch \(rendered, 1 renders\)/);
  assert.match(out, /Design to match: docs\/plans\/admin-design \(its tokens and screens\)/);
  assert.match(out, /How the app runs: testing\.runIt in docs\/plans\/admin\/plan\.js \(start: npm run dev\)/);
  assert.equal(p.cmd('plan').decision, undefined, 'a demo\'s video project and renders don\'t make the plans folder look like code');
  const viaMention = p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'naqsha:demo' } });
  assert.match(viaMention.hookSpecificOutput.additionalContext, /^Naqsha demo:/);
});

test('/naqsha:review gets a folder of its own, earlier findings, and how stale the map is', () => {
  const p = project();
  const g = (...a) => execFileSync('git', ['-C', p.root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
  const ctx = out => out.hookSpecificOutput.additionalContext;
  const today = (d => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'))(new Date());
  let out = p.cmd('review');
  assert.match(ctx(out), new RegExp(`this review goes in docs/plans/reviews/${today}/, and the codebase map in docs/plans/CODEBASE\\.md`));
  assert.match(ctx(out), /Earlier reviews, newest first: none\. There is no codebase map yet/);
  assert.equal(fs.existsSync(path.join(p.root, '.naqsha')), false, 'no state, no lock');

  // A map at this commit is current; two commits later it says what moved.
  const head = g('rev-parse', '--short', 'HEAD').trim();
  const plans = path.join(p.root, 'docs', 'plans');
  fs.mkdirSync(path.join(plans, 'reviews', today), { recursive: true });
  fs.writeFileSync(path.join(plans, 'CODEBASE.md'), `# Codebase map\n<!-- naqsha codebase map · commit ${head} · ${today} -->\n`);
  fs.writeFileSync(path.join(plans, 'reviews', today, 'review.js'),
    `window.NAQSHA_REVIEW = ${JSON.stringify({ meta: {}, findings: [{ id: 'F1' }, { id: 'F2', status: 'dismissed' }, { id: 'F3', status: 'open' }] })};\n`);
  assert.match(ctx(p.cmd('review')), /CODEBASE\.md exists, current with HEAD/);
  fs.writeFileSync(path.join(p.root, 'src', 'app.js'), 'console.log(2);\n');
  g('commit', '-qam', 'two');
  fs.writeFileSync(path.join(p.root, 'src', 'b.js'), '1;\n');
  g('add', 'src/b.js'); g('commit', '-qm', 'three');
  out = p.cmd('review');
  assert.match(ctx(out), new RegExp(`2 commits behind HEAD \\(2 files changed since; \`git diff --stat ${head}\\.\\.HEAD\`\\); refresh only the parts those touch`));
  assert.match(ctx(out), new RegExp(`Earlier reviews, newest first: ${today} \\(2 open of 3 findings\\)`));
  assert.match(ctx(out), new RegExp(`reviews/${today}-2/`), 'a second review the same day gets its own folder');

  // Plans and guides start from the map; a review page doesn't make the plans folder look like code.
  fs.writeFileSync(path.join(plans, 'reviews', today, 'index.html'), '<!doctype html>');
  assert.match(ctx(p.cmd('learn')), /CODEBASE\.md exists, 2 commits behind/);
  out = p.cmd('plan');
  assert.equal(out.decision, undefined);
  assert.match(ctx(out), /Naqsha: planning phase\..*CODEBASE\.md exists, 2 commits behind HEAD/);
  assert.match(ctx(p.cmd('review')), /A plan is being drafted, so files outside the plans folder are locked/);
  const viaMention = p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'naqsha:review' } });
  assert.match(viaMention.hookSpecificOutput.additionalContext, /^Naqsha review:/);
  assert.equal(viaMention.hookSpecificOutput.permissionDecision, undefined);
});

test("a command that changes or deletes the gate's state gets it put back", () => {
  const p = project();
  p.cmd('plan');
  const stateFile = path.join(p.root, '.naqsha', 'state.json');
  const before = fs.readFileSync(stateFile, 'utf8');

  fs.writeFileSync(stateFile, JSON.stringify({ phase: 'approved', plan: 'docs/plans/x' }));
  let out = p.afterBash();
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /changed naqsha's state.*put back/);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), before);
  assert.ok(denied(p.write('src/app.js')), 'still locked');

  fs.rmSync(path.join(p.root, '.naqsha'), { recursive: true });
  out = p.afterBash();
  assert.match(out.reason, /deleted naqsha's state.*from a terminal/);
  assert.equal(p.state().phase, 'drafting');

  // The user leaving between prompts is not undone.
  fs.rmSync(path.join(p.root, '.naqsha'), { recursive: true });
  p.prompt();
  assert.equal(p.afterBash(), null);
  assert.equal(fs.existsSync(stateFile), false);
  assert.equal(p.write('src/app.js'), null, 'unlocked');
});

test('Bash changes to project files during drafting are caught', () => {
  const p = project();
  p.cmd('plan');
  p.prompt();
  assert.equal(p.afterBash(), null);

  fs.mkdirSync(path.join(p.root, 'docs', 'plans', 'x'), { recursive: true });
  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'x', 'index.html'), '<p>');
  assert.equal(p.afterBash(), null, 'writes to the plans folder are fine');

  fs.writeFileSync(path.join(p.root, 'src', 'app.js'), 'changed\n');
  fs.writeFileSync(path.join(p.root, 'src', 'new.js'), 'new\n');
  const out = p.afterBash();
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /src\/app\.js/);
  assert.match(out.reason, /src\/new\.js/);

  // Restoring the files clears it.
  execFileSync('git', ['-C', p.root, 'checkout', '--', 'src/app.js']);
  fs.rmSync(path.join(p.root, 'src', 'new.js'));
  assert.equal(p.afterBash(), null);
});

test('a commit during drafting is caught', () => {
  const p = project();
  p.cmd('plan');
  p.prompt();
  execFileSync('git', ['-C', p.root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'sneaky']);
  assert.match(p.afterBash().reason, /HEAD/);
});

test("the user's own edits between prompts are not reported", () => {
  const p = project();
  p.cmd('plan');
  fs.writeFileSync(path.join(p.root, 'src', 'app.js'), 'user edit\n');
  p.prompt();
  assert.equal(p.afterBash(), null);
});

test('only what changed while a command ran is put down to it', () => {
  const p = project();
  p.cmd('plan');
  p.prompt();
  assert.equal(p.command(), null);

  // The user edits a file between two of Claude's commands.
  fs.writeFileSync(path.join(p.root, 'src', 'app.js'), 'user is typing\n');
  const out = p.command();
  assert.equal(out.decision, undefined, 'not blocked: it is not Claude\'s change');
  assert.match(out.hookSpecificOutput.additionalContext, /none of your commands was running.*src\/app\.js.*Don't undo/s);
  assert.equal(p.command(), null, 'reported once');
});

test('undo advice never sends git restore at a file with uncommitted work', () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, 'src', 'other.js'), 'committed\n');
  execFileSync('git', ['-C', p.root, 'add', '.']);
  execFileSync('git', ['-C', p.root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'two']);
  fs.writeFileSync(path.join(p.root, 'src', 'app.js'), 'the user\'s uncommitted work\n');
  p.cmd('plan');
  p.prompt();

  const out = p.command(() => {
    fs.appendFileSync(path.join(p.root, 'src', 'app.js'), 'claude\n');
    fs.rmSync(path.join(p.root, 'src', 'other.js'));
    fs.writeFileSync(path.join(p.root, 'src', 'new.js'), 'new\n');
  });
  assert.equal(out.decision, 'block');
  const [restore] = out.reason.match(/git restore --staged --worktree.*$/m);
  assert.match(restore, /src\/other\.js/, 'a deleted committed file is caught and safe to restore');
  assert.doesNotMatch(restore, /src\/app\.js/);
  assert.match(out.reason, /Created by your command; delete: src\/new\.js/);
  assert.match(out.reason, /throw away the user's work.*: src\/app\.js/);

  // It stays reported until undone, then goes quiet.
  assert.match(p.command().reason, /src\/other\.js/);
  const reason = p.command(() => {
    execFileSync('git', ['-C', p.root, 'restore', '--staged', '--worktree', '--', 'src/other.js']);
    fs.rmSync(path.join(p.root, 'src', 'new.js'));
  }).reason;
  assert.doesNotMatch(reason, /other\.js|new\.js/);
  assert.match(reason, /src\/app\.js/);
  p.command(() => fs.writeFileSync(path.join(p.root, 'src', 'app.js'), 'the user\'s uncommitted work\n'));
  assert.equal(p.command(), null);
});

test("the hook's git calls never rewrite the user's git index", () => {
  const p = project();
  p.cmd('plan');
  const index = path.join(p.root, '.git', 'index');
  const before = fs.statSync(index).mtimeMs;
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(p.root, 'src', 'app.js'), later, later); // makes git want to refresh the index
  p.prompt();
  p.command();
  assert.equal(fs.statSync(index).mtimeMs, before);
});

test('plans stay out of a docs folder that is published', () => {
  const p = project();
  fs.mkdirSync(path.join(p.root, 'docs'));
  fs.writeFileSync(path.join(p.root, 'docs', '_config.yml'), 'theme: minima\n');
  assert.match(p.cmd('plan').hookSpecificOutput.additionalContext, /Plans go in plans\/<slug>\/.*docs\/_config\.yml/);
  assert.equal(p.write('plans/login/plan.js'), null);
  assert.ok(denied(p.write('docs/plans/login/plan.js')));
  writePlan(p.root, 'login', {}, 'plans');
  assert.match(p.cmd('build').hookSpecificOutput.additionalContext, /plans\/login/);
});

test('the plans folder can be set, but never to a folder with code in it', () => {
  const p = project();
  fs.mkdirSync(path.join(p.root, '.claude'));
  const setDir = dir => fs.writeFileSync(path.join(p.root, '.claude', 'naqsha.json'), JSON.stringify({ plansDir: dir }));

  setDir('design');
  assert.match(p.cmd('plan').hookSpecificOutput.additionalContext, /Plans go in design\/<slug>\/ \(set in \.claude\/naqsha\.json\)/);
  assert.equal(p.write('design/x/plan.js'), null);

  for (const [dir, why] of [['src', /holds src\/app\.js/], ['.', /inside the project/], ['../elsewhere', /inside the project/], ['/tmp/x', /relative/], ['.git/plans', /\.git/]]) {
    fs.rmSync(path.join(p.root, '.naqsha'), { recursive: true, force: true });
    setDir(dir);
    const out = p.cmd('plan');
    assert.equal(out.decision, 'block', dir);
    assert.match(out.reason, why);
  }
  // Notes and existing plans are fine.
  setDir('docs/plans');
  fs.mkdirSync(path.join(p.root, 'docs', 'plans', 'old', 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'README.md'), '# Plans\n');
  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'old', 'plan.js'), 'window.NAQSHA = {};\n');
  assert.equal(p.cmd('plan').decision, undefined);
});

test('Bash changes to git-ignored files are caught, ignored folders are not', () => {
  const p = project();
  fs.writeFileSync(path.join(p.root, '.gitignore'), '.env\ncache/\n.claude/\n');
  fs.writeFileSync(path.join(p.root, '.env'), 'KEY=1\n');
  execFileSync('git', ['-C', p.root, 'add', '.gitignore']);
  execFileSync('git', ['-C', p.root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'ignore']);
  p.cmd('plan');
  p.prompt();

  // Caches a test run refreshes, and Claude Code's own settings, aren't reported.
  fs.mkdirSync(path.join(p.root, 'cache'));
  fs.writeFileSync(path.join(p.root, 'cache', 'x'), 'x');
  fs.mkdirSync(path.join(p.root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), '{}');
  fs.writeFileSync(path.join(p.root, '.claude', 'naqsha.json'), '{"autoCompact":false}');
  assert.equal(p.afterBash(), null);

  fs.writeFileSync(path.join(p.root, '.env'), 'KEY=2, longer\n');
  assert.match(p.afterBash().reason, /\.env/);
});

test('a paused build can be resumed by name', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login');
  p.cmd('build');
  assert.match(p.cmd('build', 'login').hookSpecificOutput.additionalContext, /building the approved plan in docs\/plans\/login/, 'an approved plan resumes, never approved again');

  const drafting = p.cmd('plan', 'next thing').hookSpecificOutput.additionalContext;
  assert.match(drafting, /docs\/plans\/login is paused/);
  assert.match(drafting, /\/naqsha:build login/);
  assert.match(p.cmd('build', 'login').reason, /being drafted/, 'no build while files are locked');
  p.prompt();
  assert.equal(p.state().paused, 'docs/plans/login', 'kept across prompts');

  writePlan(p.root, 'search');
  assert.match(p.cmd('build').hookSpecificOutput.additionalContext, /approved "Test plan" \(docs\/plans\/search\).*\/naqsha:build login/);
  assert.match(p.cmd('build').hookSpecificOutput.additionalContext, /docs\/plans\/search/);

  assert.match(p.cmd('build', 'login').hookSpecificOutput.additionalContext, /docs\/plans\/login/);
  assert.equal(p.state().plan, 'docs/plans/login');
  assert.match(p.cmd('build', 'nope').reason, /No approved, unfinished plan/);
  assert.match(p.cmd('build', '../../etc').reason, /No approved, unfinished plan/);

  // Deleting the state forgets which plan was last, so it must be named.
  fs.rmSync(path.join(p.root, '.naqsha'), { recursive: true });
  assert.match(p.cmd('build').reason, /name an approved plan/);
  assert.match(p.cmd('build', 'search').hookSpecificOutput.additionalContext, /docs\/plans\/search/);
});

test('a finished build is not reported as paused', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login');
  p.cmd('build');
  writePlan(p.root, 'login', { meta: { title: 'Test plan', slug: 'login', status: 'done' } });
  assert.doesNotMatch(p.cmd('plan', 'next').hookSpecificOutput.additionalContext, /paused/);
});

test('a project too big to walk says so', () => {
  const p = project({ git: false });
  const dir = path.join(p.root, 'many');
  fs.mkdirSync(dir);
  for (let i = 0; i < 20001; i++) fs.writeFileSync(path.join(dir, String(i)), '');
  assert.match(p.cmd('plan').hookSpecificOutput.additionalContext, /more than 20000 files/);
});

test('Bash changes are caught outside git too', () => {
  const p = project({ git: false });
  p.cmd('plan');
  p.prompt();
  fs.writeFileSync(path.join(p.root, 'src', 'other.js'), 'x');
  assert.match(p.afterBash().reason, /src\/other\.js/);
});

test('approval is refused while the plan is incomplete', () => {
  const p = project();
  assert.match(p.cmd('build').reason, /No plan to build\. Draft one with \/naqsha:plan/, 'nothing drafted yet');
  p.cmd('plan');
  assert.match(refusal(p.cmd('build')), /No draft plan/);

  writePlan(p.root, 'login', {
    questions: [{ id: 'Q1', status: 'answered' }, { id: 'Q2', status: 'open' }],
    decisions: [{ id: 'D1', status: 'open' }, { id: 'D2', status: 'decided' }],
    steps: [{ id: 'S1' }],
  });
  const out = p.cmd('build');
  refusal(out);
  assert.match(refusal(out), /unanswered questions: Q2\b/);
  assert.match(refusal(out), /open decisions: D1\b/);
  assert.doesNotMatch(refusal(out), /estimate/, 'steps carry no time estimates');
  assert.match(refusal(out), /"done when" check: S1/);
  assert.equal(p.state().phase, 'drafting');

  writePlan(p.root, 'empty', { decisions: { na: 'nothing to decide' }, steps: [] });
  assert.match(refusal(p.cmd('build', 'empty')), /no implementation steps/);

  writePlan(p.root, 'noprior', { priorArt: [] });
  assert.match(refusal(p.cmd('build', 'noprior')), /no prior art/);
  writePlan(p.root, 'blankna', { priorArt: { na: ' ' } });
  assert.match(refusal(p.cmd('build', 'blankna')), /no prior art/);

  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'login', 'plan.js'), 'window.NAQSHA = {oops};');
  assert.match(refusal(p.cmd('build', 'login')), /could not be read/);

  // An explicit "searched, found nothing" is accepted (this one approves).
  writePlan(p.root, 'searched', { priorArt: { na: 'Searched GitHub, npm and vendor docs for X; nothing comparable' } });
  approved(p.cmd('build', 'searched'));
});

test('approval is refused until security and modules are pinned down', () => {
  const p = project();
  p.cmd('plan');
  const refused = (overrides, why) => {
    writePlan(p.root, 'x', overrides);
    const out = p.cmd('build', 'x');
    refusal(out, String(why));
    assert.match(refusal(out), why);
  };
  refused({ security: undefined }, /no security section/);
  refused({ security: [] }, /no security section/);
  refused({ security: { threats: [{ id: 'T1', mitigation: 'x', step: 'S9' }] } }, /threats with no mitigation.*: T1/);
  refused({ security: { threats: [{ id: 'T2', step: 'S1' }] } }, /: T2/);
  refused({ security: { threats: [{ id: 'T3', acceptedBy: 'user', acceptedReason: ' ' }] } }, /: T3/);
  refused({ security: { threats: [{ id: 'T4', acceptedBy: 'claude', acceptedReason: 'fine' }] } }, /: T4/);
  refused({ testing: { seams: [{ seam: 'x' }], securityChecks: [] } }, /no security checks/);
  refused({ testing: { seams: [{ seam: 'x' }], securityChecks: [{ check: 'audit' }] } }, /no security checks/);
  refused({ testing: { na: 'no tests' } }, /no security checks/);
  refused({ architecture: { style: { existing: 'x' }, components: [{ name: 'billing', responsibility: 'Charge cards', new: true }] } }, /new modules without.*billing/);

  // What does pass: a risk the user accepted, a design with no trust boundary,
  // and existing modules described loosely.
  writePlan(p.root, 'ok', {
    security: { threats: [{ id: 'T1', acceptedBy: 'user', acceptedReason: 'Internal tool behind VPN; revisit before launch' }] },
    architecture: { style: { existing: 'x' }, components: [{ name: 'existing router' }] },
  });
  approved(p.cmd('build', 'ok'));
  p.cmd('plan');
  writePlan(p.root, 'local', { security: { na: 'Renames a CLI flag; no new data flows' } });
  approved(p.cmd('build', 'local'));
});

test('approval is refused until every step says which failing tests it starts from', () => {
  const p = project();
  p.cmd('plan');
  const step = extra => ({ id: 'S1', title: 't', doneWhen: 'd', ...extra });
  const checks = [{ check: 'Secret scan', command: 'gitleaks git' }];
  const refused = (overrides, why) => {
    writePlan(p.root, 'x', overrides);
    const out = p.cmd('build', 'x');
    refusal(out, String(why));
    assert.match(refusal(out), why);
  };
  refused({ steps: [step({})] }, /steps without the failing tests they start from: S1/);
  refused({ steps: [step({ tests: [] })] }, /: S1/);
  refused({ steps: [step({ tests: [{ kind: 'unit' }] })] }, /: S1/);
  refused({ steps: [step({ tests: { na: '' } })] }, /: S1/);
  refused({ testing: { securityChecks: checks } }, /no test seams/);
  refused({ testing: { seams: [{ seam: 'api' }], securityChecks: checks } }, /no way to run the app like a user/);
  refused({ testing: { seams: [{ seam: 'api' }], runIt: { start: 'npm start' }, securityChecks: checks } }, /no way to run the app/);
  refused({ testing: { seams: [{ seam: 'api' }], runIt: { na: ' ' }, securityChecks: checks } }, /no way to run the app/);
  refused({ testing: { seams: [{ catches: 'x' }], securityChecks: checks } }, /no test seams/);

  // A step with nothing a test can state first says why.
  writePlan(p.root, 'ok', { steps: [step({ tests: { na: 'Adds the CI workflow; proven by its first run' } })] });
  approved(p.cmd('build', 'ok'));
  p.cmd('plan');
  writePlan(p.root, 'lib', { testing: { seams: [{ seam: 'parse()' }], runIt: { na: 'A library: its examples run in CI' }, securityChecks: checks } });
  approved(p.cmd('build', 'lib'));
  p.cmd('plan');
  writePlan(p.root, 'ok', { steps: [step({ tests: { na: 'Adds the CI workflow; proven by its first run' } })] });
  approved(p.cmd('build', 'ok'));
});

test('approval is refused while the design rests on assumptions', () => {
  const p = project();
  p.cmd('plan');
  const refused = (overrides, why) => {
    writePlan(p.root, 'x', overrides);
    const out = p.cmd('build', 'x');
    refusal(out, String(why));
    assert.match(refusal(out), why);
  };
  const nf = extra => ({ requirements: { nonFunctional: [{ id: 'N1', measure: 'p95 < 300 ms', source: 'user', verifiedBy: ['S1'], ...extra }] } });
  refused({ requirements: {} }, /no quality scenarios/);
  refused({ requirements: { nonFunctional: [] } }, /no quality scenarios/);
  refused(nf({ measure: '' }), /quality scenarios without.*: N1/);
  refused(nf({ source: 'assumed' }), /: N1/);
  refused(nf({ source: undefined }), /: N1/);
  refused(nf({ verifiedBy: [] }), /: N1/);
  refused(nf({ verifiedBy: ['S9'] }), /: N1/);
  refused({ architecture: { components: [] } }, /no architecture style/);
  refused({ architecture: { style: { decision: 'D7' } } }, /no architecture style/);
  refused({ architecture: { style: { decision: 'D2' } }, decisions: [{ id: 'D1', status: 'decided' }, { id: 'D2', status: 'open' }] }, /no architecture style/);

  // A decided style, a check in an acceptance criterion, and a change with no
  // quality scenario that says why all pass.
  writePlan(p.root, 'ok', {
    ...nf({ verifiedBy: ['A1'], source: 'research' }),
    testing: { seams: [{ seam: 'api' }], runIt: { start: 'npm start', drive: 'http' }, acceptance: [{ id: 'A1', text: 'x' }], securityChecks: [{ check: 'c', command: 'c' }] },
    architecture: { style: { decision: 'D1' } },
  });
  approved(p.cmd('build', 'ok'));
  p.cmd('plan');
  writePlan(p.root, 'small', { requirements: { nonFunctional: { na: 'Copy change on one page; no quality affected' } }, architecture: { na: 'No structural change' } });
  approved(p.cmd('build', 'small'));
});

test('in an existing codebase, approval needs who relies on what changes', () => {
  const p = project();
  p.cmd('plan');
  const context = { stack: ['Express'], conventions: [] };
  const change = extra => ({ change: 'requestReset(email) returns a promise', searched: 'grep -rn requestReset src test', outside: 'none: not exported', users: [{ where: 'src/routes/auth.js:40', step: 'S1' }], ...extra });
  const refused = (overrides, why) => {
    writePlan(p.root, 'x', { context, impact: [change()], dependencies: [], ...overrides });
    const out = p.cmd('build', 'x');
    refusal(out, String(why));
    assert.match(refusal(out), why);
  };
  refused({ impact: undefined }, /no impact map/);
  refused({ impact: { na: ' ' } }, /no impact map/);
  refused({ impact: [] }, /no impact map/, 'nothing found is said with na and a reason');
  refused({ impact: [change({ searched: '' })] }, /impact entries without .*requestReset/);
  refused({ impact: [change({ outside: undefined })] }, /impact entries without/);
  refused({ impact: [change({ users: [{ where: 'src/jobs/remind.js:12' }] })] }, /impact entries without/, 'a user nobody updates or vouches for');
  refused({ impact: [change({ users: [{ where: 'src/jobs/remind.js:12', step: 'S9' }] })] }, /impact entries without/);
  refused({ dependencies: [{ name: 'dayjs', version: '1.11.13' }] }, /new dependencies without "overlap".*dayjs/);

  writePlan(p.root, 'ok', { context, dependencies: [{ name: 'dayjs', version: '1.11.13', overlap: 'none: package.json has no date library' }],
    impact: [change({ users: [{ where: 'src/routes/auth.js:40', step: 'S1' }, { where: 'src/jobs/remind.js:12', ok: 'awaits already' }] })] });
  approved(p.cmd('build', 'ok'));
  p.cmd('plan');
  writePlan(p.root, 'additive', { context, impact: { na: 'Adds a new route and module; changes nothing existing' } });
  approved(p.cmd('build', 'additive'));
  p.cmd('plan');
  writePlan(p.root, 'newapp', { context: { na: 'new app' } });
  approved(p.cmd('build', 'newapp'), 'a new app has nothing to break');
});

test('a design is gated like a plan, and approved on what the user can see', () => {
  const p = project();
  let out = p.cmd('design', 'admin screens');
  assert.match(out.hookSpecificOutput.additionalContext, /^Naqsha: design phase\. Designs go in docs\/plans\/<slug>\//);
  assert.ok(denied(p.write('src/app.js')), 'project files are locked while designing');
  const viaMention = p.run({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'naqsha:design' } });
  assert.match(viaMention.hookSpecificOutput.additionalContext, /^Naqsha: design phase/);

  const screen = extra => ({ id: 'SC1', name: 'Orders', mode: 'operate', purpose: 'Act on orders', data: 'orders',
    needs: [{ what: 'open orders', status: 'exists', from: 'GET /api/orders (src/routes/orders.ts:12)' },
      { what: 'order timeline', status: 'contract', from: 'GET /api/orders/:id/events', owed: 'backend not built yet' }],
    states: ['default', 'empty', 'loading', 'error'], previews: { default: '<main>x</main>', empty: 'e', loading: 'l', error: 'r' }, ...extra });
  const design = extra => ({
    meta: { title: 'Admin design', slug: 'x', kind: 'design', status: 'draft' },
    context: { na: 'new product' },
    direction: { brief: 'Staff process orders fast', principles: ['Keyboard first'], defaultsAvoided: [{ default: 'stat cards', instead: 'a worklist' }],
      motion: 'Rows expand in place; views slide with navigation',
      contract: { thesis: 'Every order is a label read in one glance', world: 'Label stock, black numerals, one orange strip', firstViewport: 'The worklist fills the screen, oldest action first' } },
    tokens: { motion: { fast: '120ms', easing: 'ease-out' }, color: [{ name: 'bg', value: '#fff', role: 'background' }, { name: 'text', value: '#111', role: 'text' }, { name: 'accent', value: '#1f5f4a', role: 'actions' }],
      type: { families: [{ name: 'IBM Plex Sans', role: 'body' }], scale: [{ name: 'a', size: '32px' }, { name: 'b', size: '16px' }, { name: 'c', size: '13px' }] } },
    screens: [screen()],
    testing: { runIt: { start: 'npm run dev' }, uiChecks: [{ check: 'axe', command: 'npx playwright test a11y' }] },
    steps: [{ id: 'S1', title: 'Orders', screens: ['SC1'], tests: [{ test: 'empty state offers a manual order' }], doneWhen: 'matches previews' }],
    ...extra,
  });
  const refused = (overrides, why) => {
    writePlan(p.root, 'x', design(overrides));
    out = p.cmd('build', 'x');
    refusal(out, String(why));
    assert.match(refusal(out), why);
  };
  refused({ direction: { brief: 'x' } }, /no design direction/);
  refused({ direction: { brief: 'x', principles: ['y'], motion: 'm' } }, /no defaults reviewed/);
  refused({ direction: { brief: 'x', principles: ['y'], defaultsAvoided: { na: 'n' } } }, /no motion language/);
  refused({ direction: { ...design().direction, contract: { thesis: 'Clean and modern' } } }, /no direction contract/);
  refused({ tokens: { color: [{ name: 'bg', value: '#fff', role: 'background' }] } }, /no token system/);
  refused({ screens: [] }, /no screens/);
  refused({ screens: [screen({ states: ['default'] })] }, /screen SC1 Orders needs empty, loading and error states/);
  refused({ screens: [screen({ previews: { default: 'x', empty: 'e', loading: 'l' } })] }, /needs previews for error/);
  refused({ screens: [screen({ mode: 'pretty' })] }, /needs a mode/);
  refused({ screens: [screen({ needs: [] })] }, /needs its data needs/);
  refused({ screens: [screen({ needs: [{ what: 'streak count', status: 'missing', from: '?' }] })] }, /a source for every data need.*streak count/);
  refused({ screens: [screen({ needs: [{ what: 'streak count', status: 'contract', from: 'GET /api/streak' }] })] }, /a source for every data need.*streak count/, 'a contract says what is owed');
  refused({ steps: [{ id: 'S1', tests: [{ test: 't' }], doneWhen: 'd', screens: [] }] }, /needs a step that builds it/);
  refused({ testing: { uiChecks: { na: 'none' } } }, /no way to run the interface/);
  refused({ testing: { runIt: { start: 'npm run dev' } } }, /no interface checks/);
  refused({ decisions: [{ id: 'D1', status: 'open' }] }, /open decisions: D1/);
  refused({ context: undefined }, /no context/);

  // An existing product: the approach, the system as it is, and what a change touches.
  const existing = { context: { stack: ['Next.js'] }, meta: { title: 'Admin', slug: 'x', kind: 'design', status: 'draft', approach: 'refine' },
    current: { components: [{ name: 'Button', where: 'src/ui/button.tsx' }] },
    impact: [{ change: 'Button gains a loading state', searched: 'grep -rn "<Button"', outside: 'none', users: [{ where: 'src/app/orders/page.tsx:40', step: 'S1' }] }] };
  refused({ ...existing, meta: { ...existing.meta, approach: undefined } }, /no approach for the existing interface/);
  refused({ ...existing, current: {} }, /current design system isn't recorded/);
  refused({ ...existing, impact: undefined }, /no impact map/);
  writePlan(p.root, 'x', design(existing));
  approved(p.cmd('build', 'x'), 'a complete refine of an existing product is approved');
  p.cmd('design');

  writePlan(p.root, 'x', design({ priorArt: [] }));
  out = p.cmd('build', 'x');
  approved(out, 'a design is not held to the backend plan\'s sections');
  assert.equal(p.write('src/app.js'), null, 'approved: unlocked for building');
});

test('approval unlocks the project and marks the plan', () => {
  const p = project();
  p.cmd('plan');
  assert.match(approvalText(p.cmd('build')), /^Naqsha: NOT approved; nothing was unlocked\. No draft plan was found/, 'no build before there is a plan to approve');
  writePlan(p.root, 'login');

  const out = p.cmd('build');
  assert.match(out.hookSpecificOutput.additionalContext, /approved "Test plan"/);
  const s = p.state();
  assert.equal(s.phase, 'approved');
  assert.equal(s.plan, 'docs/plans/login');
  const plan = require(HOOK).readPlan(path.join(p.root, 'docs', 'plans', 'login', 'plan.js'));
  assert.equal(plan.meta.status, 'approved');
  assert.ok(plan.meta.approvedAt);
  assert.ok(Date.parse(plan.meta.draftedFrom) <= Date.parse(plan.meta.approvedAt), 'when drafting began, for measuring what planning cost');

  assert.equal(p.write('src/app.js'), null);
  assert.ok(denied(p.write('.naqsha/state.json')), 'state stays protected');
  assert.match(p.cmd('build').hookSpecificOutput.additionalContext, /docs\/plans\/login/);

  // A new plan locks the project again.
  p.cmd('plan', 'next thing');
  assert.ok(denied(p.write('src/app.js')));
});

test('after a compaction, Claude is told what to reload', () => {
  const p = project();
  p.cmd('plan');
  const drafting = p.run({ hook_event_name: 'SessionStart', source: 'compact' }).hookSpecificOutput.additionalContext;
  assert.match(drafting, /just compacted: re-read \S+[\\/]skills[\\/]plan[\\/]SKILL\.md/);
  assert.doesNotMatch(p.run({ hook_event_name: 'SessionStart', source: 'resume' }).hookSpecificOutput.additionalContext, /compacted/);
  writePlan(p.root, 'login');
  p.cmd('build');
  const building = p.run({ hook_event_name: 'SessionStart', source: 'compact' }).hookSpecificOutput.additionalContext;
  assert.match(building, /skills[\\/]build[\\/]SKILL\.md and its always-loaded references/);
  assert.ok(!building.includes('${'), 'paths are real, not unexpanded variables');
  assert.doesNotMatch(building, /step in progress/, 'no step started yet');

  // Mid-step, the step and its checkpoint come back without being asked for.
  const file = path.join(p.root, 'docs', 'plans', 'login', 'plan.js');
  const tool = (args, input) => execFileSync('node', [path.join(__dirname, '..', 'scripts', 'plan-tool.js'), ...args, file], { input, encoding: 'utf8' });
  tool(['set-meta'], '{"status":"building"}');
  execFileSync('node', [path.join(__dirname, '..', 'scripts', 'plan-tool.js'), 'update-step', file, 'S1'], { input: '{"status":"doing"}' });
  execFileSync('node', [path.join(__dirname, '..', 'scripts', 'plan-tool.js'), 'checkpoint', file, 'S1'],
    { input: JSON.stringify({ did: 'red test for unknown email', red: 'unknown email gets 202', next: 'make requestReset return 202' }) });
  for (const source of ['compact', 'resume', 'clear']) {
    const back = p.run({ hook_event_name: 'SessionStart', source }).hookSpecificOutput.additionalContext;
    assert.match(back, /The step in progress:[\s\S]*Step S1: Do it \[doing\]/, source);
    assert.match(back, /Where you left off[\s\S]*Red: unknown email gets 202[\s\S]*Next: make requestReset return 202/, source);
  }
  assert.doesNotMatch(p.run({ hook_event_name: 'SessionStart', source: 'startup' }).hookSpecificOutput.additionalContext, /step in progress/,
    'a fresh session starts with /naqsha:build, which reads it then');

  assert.doesNotMatch(p.run({ hook_event_name: 'SessionStart', source: 'compact' }).hookSpecificOutput.additionalContext, /crew mode/);
  tool(['set-meta'], '{"buildMode":"crew"}');
  const crew = p.run({ hook_event_name: 'SessionStart', source: 'compact' }).hookSpecificOutput.additionalContext;
  assert.match(crew, /crew mode: you coordinate workers \(\S+[\\/]skills[\\/]build[\\/]references[\\/]crew\.md\)/);
  assert.match(crew, /crew\.js list docs\/plans\/login\/plan\.js/);
});

test('no turn that worked on a step ends without a checkpoint', () => {
  const p = project();
  const stop = (extra = {}) => p.run({ hook_event_name: 'Stop', ...extra });
  p.cmd('plan');
  p.prompt();
  p.bash('ls');
  assert.equal(stop(), null, 'not while planning');

  writePlan(p.root, 'login');
  p.cmd('build');
  const file = path.join(p.root, 'docs', 'plans', 'login', 'plan.js');
  const tool = (args, input) => execFileSync('node', [path.join(__dirname, '..', 'scripts', 'plan-tool.js'), args[0], file, ...args.slice(1)], { input, encoding: 'utf8' });
  tool(['set-meta'], '{"status":"building"}');

  p.prompt();
  p.bash('npm test');
  assert.equal(stop(), null, 'no step in progress');

  tool(['update-step', 'S1'], '{"status":"doing"}');
  p.prompt();
  assert.equal(stop(), null, 'a turn that did no work, such as a question, may end');
  p.bash('npm test');
  const step = () => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^window\.NAQSHA = /, '').replace(/;\s*$/, '')).steps.find(x => x.id === 'S1');
  fs.mkdirSync(path.join(p.root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(p.root, 'src', 'wip.js'), 'x');
  assert.equal(stop(), null, 'a turn without a checkpoint is never blocked');
  let cp = step().checkpoint;
  assert.equal(cp.auto, true, 'the hook records one itself');
  assert.match(cp.next, /a turn ended without a checkpoint/);
  assert.ok(cp.since.files.includes('src/wip.js'), 'with the files changed');
  assert.ok(!cp.since.files.some(f => f.startsWith('docs/plans/') || f.startsWith('.naqsha/')), 'not the plan or naqsha state');

  tool(['checkpoint', 'S1'], '{"did":"red test","next":"make it pass"}');
  assert.equal(stop(), null, 'a checkpoint from this turn lets it end');
  assert.equal(step().checkpoint.since, undefined);

  p.prompt();
  p.run({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(p.root, 'src', 'app.js') } });
  assert.equal(stop(), null);
  cp = step().checkpoint;
  assert.equal(cp.next, 'make it pass', "Claude's last checkpoint stays");
  assert.ok(cp.since && cp.since.files.includes('src/wip.js'), "and the hook adds what changed since");
  assert.match(execFileSync('node', [path.join(__dirname, '..', 'scripts', 'plan-tool.js'), 'step', file, 'S1'], { encoding: 'utf8' }), /Since then \(.*\), uncommitted: .*src\/wip\.js/);

  tool(['update-step', 'S1'], '{"status":"done"}');
  assert.equal(stop(), null, 'the step is done');
});

test('a session whose context grew large is told, once per 150k, that /compact would save it', () => {
  const p = project();
  const transcript = path.join(p.root, 'transcript.jsonl');
  const at = size => fs.writeFileSync(transcript, [
    JSON.stringify({ type: 'user', message: { content: 'hi' } }),
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 999999 } } }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 1000, cache_read_input_tokens: size - 2000, cache_creation_input_tokens: 1000 } } }),
  ].join('\n'));
  const stop = () => p.run({ hook_event_name: 'Stop', transcript_path: transcript });
  at(400000);
  assert.equal(stop(), null, 'not outside a naqsha phase');
  // Auto-compaction is on by default; this project turned it off.
  fs.mkdirSync(path.join(p.root, '.claude'));
  fs.writeFileSync(path.join(p.root, '.claude', 'naqsha.json'), JSON.stringify({ autoCompact: false }));
  p.cmd('plan');
  assert.equal(fs.existsSync(path.join(p.root, '.claude', 'settings.local.json')), false, 'off stays off');
  let out = stop();
  assert.match(out.systemMessage, /this session's context is 400k tokens, so every action Claude takes re-reads it \(about 40k weighted tokens each/);
  assert.match(out.systemMessage, /Type \/compact: the plan picks up from plan\.js.*ask Claude to turn it back on/);
  assert.equal(stop(), null, 'told once');
  at(500000);
  assert.equal(stop(), null, 'not again for 100k more');
  at(560000);
  assert.match(stop().systemMessage, /560k tokens/, 'again after 150k more');
  at(80000);
  assert.equal(stop(), null);
  at(300000);
  assert.match(stop().systemMessage, /300k tokens/, 'a compaction starts the count over');
});

test('a compaction is told what to keep, and the step in progress gets its facts first', () => {
  const p = project();
  const compactNow = () => p.run({ hook_event_name: 'PreCompact', trigger: 'auto' });
  assert.equal(compactNow(), null, 'nothing outside a naqsha phase');
  p.cmd('plan');
  const drafting = compactNow();
  assert.match(drafting, /drafting a naqsha plan/);
  assert.match(drafting, /Keep: the plan's folder; the questions or decisions waiting on the user/);
  assert.match(drafting, /Drop what is on disk: file contents, diffs, test and build output/);

  writePlan(p.root, 'login');
  p.cmd('build');
  const file = path.join(p.root, 'docs', 'plans', 'login', 'plan.js');
  const tool = (args, input) => execFileSync('node', [path.join(__dirname, '..', 'scripts', 'plan-tool.js'), args[0], file, ...args.slice(1)], { input, encoding: 'utf8' });
  tool(['set-meta'], '{"status":"building","buildMode":"crew"}');
  tool(['update-step', 'S1'], '{"status":"doing"}');
  fs.writeFileSync(path.join(p.root, 'src', 'wip.js'), 'x');
  const building = compactNow();
  assert.match(building, /building the approved naqsha plan docs\/plans\/login\/plan\.js in crew mode/);
  assert.match(building, /S1 \(.*\) is in progress/);
  assert.match(building, /every worker and reviewer still running: its name, step, worktree and branch/);
  const cp = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^window\.NAQSHA = /, '').replace(/;\s*$/, '')).steps[0].checkpoint;
  assert.ok(cp && cp.since.files.includes('src/wip.js'), 'what changed is on disk before the summary is written');
});

test('the context warning stays quiet when the project already compacts early', () => {
  const p = project();
  const transcript = path.join(p.root, 'transcript.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 500000 } } }));
  const out = p.cmd('plan');
  assert.match(out.hookSpecificOutput.additionalContext, /Naqsha turned on auto-compaction for this project: from the next session, Claude Code compacts here at about 300k tokens/, 'on by default, and said once');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.root, '.claude', 'settings.local.json'), 'utf8')), { autoCompactWindow: 300000 });
  assert.equal(p.run({ hook_event_name: 'Stop', transcript_path: transcript }), null);
  assert.doesNotMatch(p.cmd('plan').hookSpecificOutput.additionalContext, /turned on auto-compaction/, 'only the first time');
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ modelSettings: { 'claude-opus-5-5': { autoCompactWindow: 900000 } } }));
  assert.match(p.run({ hook_event_name: 'Stop', transcript_path: transcript }).systemMessage, /500k tokens.*Type \/compact/, 'a window near the limit is no help');
});

test('session start reminds Claude of the phase', () => {
  const p = project();
  assert.doesNotMatch(p.run({ hook_event_name: 'SessionStart' }).hookSpecificOutput.additionalContext, /being drafted|naqsha:build/);
  p.cmd('plan');
  assert.match(p.run({ hook_event_name: 'SessionStart' }).hookSpecificOutput.additionalContext, /being drafted/);
  writePlan(p.root, 'login');
  p.cmd('build');
  assert.match(p.run({ hook_event_name: 'SessionStart' }).hookSpecificOutput.additionalContext, /\/naqsha:build/);
});

const TRAILER = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';
const GENERATED = '\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)';

test('commits, pull requests and comments crediting Claude are refused, the rest run', () => {
  const p = project();
  for (const cmd of [
    `git commit -m "$(cat <<'EOF'\nfix the login\n\n${TRAILER}\nEOF\n)"`,
    `git add . && git commit -m "fix" -m "${TRAILER}"`,
    `git -C ${p.root} commit --amend -m "fix\n\n${TRAILER}"`,
    'git commit --trailer "Co-authored-by: Claude <noreply@anthropic.com>" -m fix',
    'git merge --no-ff topic -m "merge\n\nco-authored-by: claude"',
    'git tag -a v1 -m "v1, written by Claude"',
    `gh pr create --title "Fix login" --body "Fixes it.\n\n${GENERATED}"`,
    'gh pr comment 4 --body "Generated with Claude Code"',
    'gh issue create --title x --body "made with claude"',
    'gh release create v1 --notes "Built using Claude"',
    'gh api repos/o/r/issues/1/comments -f body="\u{1F916} via Claude"',
  ]) {
    const out = p.bash(cmd);
    assert.ok(denied(out), cmd);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /credits Claude/, cmd);
  }
  // From a file, relative to where the command runs.
  fs.writeFileSync(path.join(p.root, 'msg.txt'), `fix\n\n${TRAILER}\n`);
  fs.writeFileSync(path.join(p.root, 'body.md'), `Fixes it.\n\n${GENERATED}\n`);
  for (const cmd of ['git commit -F msg.txt', 'git commit --file=msg.txt', 'gh pr create -t x --body-file body.md',
    'gh pr create -t x -F body.md', 'gh release create v1 --notes-file body.md', 'gh api repos/o/r/pulls -F body=@body.md']) {
    assert.ok(denied(p.bash(cmd)), cmd);
  }
  fs.writeFileSync(path.join(p.root, 'clean.txt'), 'fix\n');
  for (const cmd of [
    'git commit -F clean.txt', 'git commit -m "fix the login"', 'gh pr create --title x --body-file clean.txt',
    'git commit -m "fix" -m "Co-Authored-By: Sam <sam@example.com>"',
    'git commit -m "add a Claude Code plugin"', 'gh pr create --title "Support Claude Code 2.1" --body "Works with Claude."',
    `grep -r "${TRAILER}" .`, 'git log --format=%B -1', 'gh pr view 4',
  ]) assert.ok(!denied(p.bash(cmd)), cmd);
});

test('GitHub MCP tools crediting Claude are refused', () => {
  const p = project();
  const call = (tool_name, tool_input) => p.run({ hook_event_name: 'PreToolUse', tool_name, tool_input });
  assert.ok(denied(call('mcp__github__create_pull_request', { owner: 'o', repo: 'r', title: 'x', body: `Fix.\n\n${GENERATED}` })));
  assert.ok(denied(call('mcp__plugin_github_github__push_files', { files: [{ path: 'a' }], message: `fix\n\n${TRAILER}` })));
  assert.ok(!denied(call('mcp__github__create_pull_request', { owner: 'o', repo: 'r', title: 'x', body: 'Fix.' })));
});

test('a push of commits crediting Claude is refused until they are reworded', () => {
  const p = project();
  const g = (...a) => execFileSync('git', ['-C', p.root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'ignore' });
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-remote-'));
  execFileSync('git', ['init', '-q', '--bare', remote]);
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'clean');
  assert.ok(!denied(p.bash('git push')));
  g('commit', '-q', '--allow-empty', '-m', `fix\n\n${TRAILER}`);
  const out = p.bash('git push origin HEAD');
  assert.ok(denied(out));
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Not pushed: commit [0-9a-f]+ credit Claude/);
  g('commit', '-q', '--amend', '--allow-empty', '-m', 'fix');
  assert.ok(!denied(p.bash('git push origin HEAD')));
});

test('every session hears the rule unless the project allows the credit', () => {
  const p = project();
  assert.match(p.run({ hook_event_name: 'SessionStart', source: 'startup' }).hookSpecificOutput.additionalContext, /credits Claude/);
  p.cmd('plan');
  const both = p.run({ hook_event_name: 'SessionStart', source: 'startup' }).hookSpecificOutput.additionalContext;
  assert.match(both, /being drafted[\s\S]*credits Claude/);
  fs.mkdirSync(path.join(p.root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p.root, '.claude', 'naqsha.json'), JSON.stringify({ claudeCredit: true }));
  assert.doesNotMatch(p.run({ hook_event_name: 'SessionStart', source: 'startup' }).hookSpecificOutput.additionalContext, /Co-Authored-By/);
  assert.ok(!denied(p.bash(`git commit -m "fix" -m "${TRAILER}"`)));
  assert.ok(!denied(p.bash(`gh pr create --title x --body "${GENERATED}"`)));
});

test('approval needs the guards that make the plan\'s likely mistakes fail the build', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login', { guards: undefined });
  assert.match(refusal(p.cmd('build')), /no guards \(guards: the checks that make/);
  writePlan(p.root, 'login', { guards: [{ id: 'G1', prevents: 'x', tool: 'eslint', rule: 'no-restricted-imports', check: 'npm run lint', step: 'S9' }] });
  assert.match(refusal(p.cmd('build')), /guards without what they prevent, the tool, the rule, the check that runs them and the step that adds them: G1/);
  writePlan(p.root, 'login', { guards: { na: 'A copy change: nothing for a check to hold' } });
  approved(p.cmd('build'), 'an explained na is an answer');
});

test("a design's screenshots don't stop the next plan from starting", () => {
  const p = project();
  p.cmd('design');
  writePlan(p.root, 'dash', { meta: { title: 'Dash', slug: 'dash', kind: 'design', status: 'draft' } });
  fs.mkdirSync(path.join(p.root, 'docs', 'plans', 'dash', 'shots'));
  fs.writeFileSync(path.join(p.root, 'docs', 'plans', 'dash', 'shots', 'SC1-default-phone.png'), '');
  assert.match(approvalText(p.cmd('plan', 'the backend')), /planning phase/);
});

test('a plan with no context is refused, so an existing codebase never skips its impact map', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login', { context: undefined });
  assert.match(refusal(p.cmd('build')), /no context/);
});

test('a finished plan is not built again, and help says it is done', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login');
  p.cmd('build');
  const file = path.join(p.root, 'docs', 'plans', 'login', 'plan.js');
  const plan = require(HOOK).readPlan(file);
  plan.meta.status = 'done';
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan)};\n`);
  assert.match(p.cmd('build').reason, /already built and done.*\/naqsha:plan/);
  assert.match(approvalText(p.cmd('help')), /docs\/plans\/login, is built and done; nothing is in progress/);
});

test('what the user sent from the page while no wait was running reaches Claude, recorded', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login', { questions: [{ id: 'Q1', status: 'open' }] });
  const box = path.join(p.root, 'docs', 'plans', 'login', 'inbox');
  const send = (name, answers) => { fs.mkdirSync(box, { recursive: true }); fs.writeFileSync(path.join(box, name), JSON.stringify({ answers, comments: [], message: '' })); };

  // A wait that is running collects it itself.
  send('1-a.json', [{ id: 'Q1', choice: ['Yes'], text: '', note: '' }]);
  fs.writeFileSync(path.join(box, 'wait.pid'), String(process.pid));
  assert.equal(p.prompt(), null);
  fs.rmSync(path.join(box, 'wait.pid'));

  const ctx = approvalText(p.prompt());
  assert.match(ctx, /sent this from a naqsha page while no wait was collecting it/);
  assert.match(ctx, /"recorded": \[\s*"Q1"\s*\]/);
  assert.deepEqual(fs.readdirSync(box), [], 'delivered once');
  assert.equal(require(HOOK).readPlan(path.join(p.root, 'docs', 'plans', 'login', 'plan.js')).questions[0].status, 'answered');

  // Sent while Claude's turn ran: the turn goes on with it.
  send('2-b.json', [{ id: 'Q9', choice: ['x'], text: '', note: '' }]);
  const stop = p.run({ hook_event_name: 'Stop' });
  assert.equal(stop.decision, 'block');
  assert.match(stop.reason, /"notRecorded"/);
  assert.equal(p.run({ hook_event_name: 'Stop' }), null, 'nothing left, so the turn ends');
});

test('/naqsha:build inside a sentence approves nothing, and Claude is told how to get there', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login', { decisions: [{ id: 'D1', status: 'open', recommendation: 'A' }] });
  const ctx = approvalText(p.run({ hook_event_name: 'UserPromptSubmit', prompt: 'use recommended /naqsha:build' }));
  assert.match(ctx, /wrote \/naqsha:build inside a message, so it did not run.*plan-tool\.js recommend.*send \/naqsha:build on its own/);
  assert.equal(p.state().phase, 'drafting');
  assert.equal(p.run({ hook_event_name: 'UserPromptSubmit', prompt: '/naqsha:build' }), null, 'the command itself is handled as a command');
});

function notification(p, input, env = {}) {
  const r = spawnSync('node', [HOOK], {
    input: JSON.stringify({ cwd: p.root, hook_event_name: 'Notification', ...input }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: p.root, HOME: os.tmpdir(), NAQSHA_NOTIFY_COMMAND: '', SSH_CONNECTION: '1', ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

test('the user is notified when a plan or build waits on them, and not while its work runs on', () => {
  const p = project();
  assert.equal(notification(p, { notification_type: 'idle_prompt' }), null, 'no plan, no notification');
  p.cmd('plan');
  writePlan(p.root, 'login', { questions: [{ id: 'Q1', status: 'open' }], decisions: [{ id: 'D1', status: 'open' }, { id: 'D2', status: 'decided' }] });
  p.run({ hook_event_name: 'Stop' });
  const idle = notification(p, { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  assert.match(idle.terminalSequence, /^\x1b\]777;notify;naqsha · Test plan;The plan waits on you: 1 question and 1 decision open\. Answer on the page or in the terminal\.\x07$/);
  assert.match(notification(p, { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }).terminalSequence, /needs your permission to use Bash/);
  assert.equal(notification(p, { notification_type: 'auth_success' }), null);

  // A turn that ended with a worker still running isn't waiting on the user.
  p.run({ hook_event_name: 'Stop', background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }], session_crons: [] });
  assert.equal(notification(p, { notification_type: 'idle_prompt' }), null);
  assert.ok(notification(p, { notification_type: 'permission_prompt', message: 'x' }), 'a permission prompt still calls them');
  p.run({ hook_event_name: 'Stop', background_tasks: [{ id: 'a1', type: 'subagent', status: 'completed' }], session_crons: [] });
  assert.ok(notification(p, { notification_type: 'idle_prompt' }), 'once it finished, it is waiting again');

  fs.mkdirSync(path.join(p.root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p.root, '.claude', 'naqsha.json'), '{"notify": false}');
  assert.equal(notification(p, { notification_type: 'idle_prompt' }), null, 'turned off');
});

test('a notification goes to the command the user named', { skip: process.platform === 'win32' }, () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login', {});
  const log = path.join(p.root, 'notified.txt');
  const cmd = path.join(p.root, 'notify.sh');
  fs.writeFileSync(cmd, `#!/bin/sh\nprintf '%s|%s' "$1" "$2" > "${log}"\n`, { mode: 0o755 });
  assert.equal(notification(p, { notification_type: 'elicitation_dialog', message: 'Claude asks: which one?' }, { NAQSHA_NOTIFY_COMMAND: cmd }), null);
  const until = Date.now() + 5000;
  while (!fs.existsSync(log) && Date.now() < until) spawnSync('sleep', ['0.05']);
  assert.equal(fs.readFileSync(log, 'utf8'), 'naqsha · Test plan|Claude asks: which one?');
});

test('the build skill knows every message the hook starts a build with', () => {
  const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'build', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  const src = fs.readFileSync(HOOK, 'utf8');
  for (const start of ['Naqsha: building the approved plan in', 'Naqsha: the user approved', 'Naqsha: the approved plan']) {
    assert.ok(src.includes(start), `the hook still says "${start}"`);
    assert.ok(skill.includes(`"${start}`), `the build skill names "${start}", or it would stop a build the hook let through`);
  }
});

test('/naqsha:build on a draft approves it with the same checks, so one command goes from draft to building', () => {
  const p = project();
  p.cmd('plan');
  writePlan(p.root, 'login', { decisions: [{ id: 'D1', question: 'Q?', status: 'open' }] });
  assert.match(approvalText(p.cmd('build')), /^Naqsha: NOT approved; nothing was unlocked\.[\s\S]*D1[\s\S]*send \/naqsha:build again/, 'the same gate as approve');
  assert.equal(p.state().phase, 'drafting');
  writePlan(p.root, 'login');
  assert.match(approvalText(p.cmd('build')), /^Naqsha: the user approved "Test plan"/);
  assert.equal(p.state().phase, 'approved');
  assert.equal(p.write('src/app.js'), null, 'unlocked');
  assert.match(p.cmd('build').hookSpecificOutput.additionalContext, /building the approved plan in docs\/plans\/login/, 'and later it resumes');
  assert.ok(p.bash('claude -p "/naqsha:build"').hookSpecificOutput.permissionDecision === 'deny', 'not through claude from Bash');
});
