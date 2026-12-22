'use strict';
// The build's view of one step, and safe updates to plan.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readPlan, writePlan } = require('../scripts/hook.js');

const TOOL = path.join(__dirname, '..', 'scripts', 'plan-tool.js');

function planFile(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-tool-'));
  const step = (id, extra) => ({ id, title: `Do ${id}`, doneWhen: 'tests pass', status: 'todo', tests: [{ test: `${id} works`, kind: 'unit' }], ...extra });
  const plan = {
    meta: { title: 'Export', slug: 'export', status: 'approved' },
    architecture: {
      hotPaths: [{ flow: 'Monthly export', size: '20,000 rows', budget: '5 s', approach: 'cursor', provedBy: 'S2' }],
      components: [{ name: 'export module', location: 'src/export/', responsibility: 'Build CSV exports', interface: 'exportMonth(store, month)' },
        { name: 'mailer', location: 'src/mail/', responsibility: 'Send email', interface: 'send()' }],
    },
    security: { threats: [{ id: 'T1', threat: 'Another store reads exports', mitigation: 'Scope by store', step: 'S2' }, { id: 'T2', threat: 'x', mitigation: 'y', step: 'S3' }] },
    requirements: { nonFunctional: [{ id: 'N1', text: 'Export at peak', measure: 'within 5 s', verifiedBy: ['S2'] }] },
    decisions: [{ id: 'D1', question: 'Stream or job?', status: 'decided', choice: 'Stream' }],
    testing: { runIt: { start: 'npm run dev', drive: 'browser' }, securityChecks: [{ check: 'Semgrep', command: 'semgrep scan' }], acceptance: [{ id: 'A1', text: 'Manager downloads a month' }] },
    steps: [
      step('S1', { files: ['db/migrations/0003_orders_index.sql'] }),
      step('S2', { files: ['src/export/stream.ts'], standards: [] }),
      step('S3', { files: ['README.md'] }),
    ],
    ...overrides,
  };
  const file = path.join(dir, 'plan.js');
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan, null, 2)};\n`);
  return file;
}

const tool = (args, input) => spawnSync('node', [TOOL, ...args], { input, encoding: 'utf8' });

test("a step's view holds what it touches and nothing it doesn't", () => {
  const file = planFile();
  const r = tool(['step', file, 'S2']);
  assert.equal(r.status, 0, r.stderr);
  const v = r.stdout;
  assert.match(v, /S2 of 3/);
  assert.match(v, /T1: Another store reads exports → Scope by store/);
  assert.doesNotMatch(v, /T2/, "another step's threat");
  assert.match(v, /N1: Export at peak; measure: within 5 s/);
  assert.match(v, /Monthly export: size 20,000 rows, budget 5 s/);
  assert.match(v, /## Modules it touches\n- export module/);
  assert.doesNotMatch(v, /mailer/, 'only the module whose folder it touches');
  assert.match(v, /D1: Stream or job\? → Stream/);
  assert.match(v, /performance\.md: this step proves a hot path/);
  assert.doesNotMatch(v, /data-and-apis/, 'an explicit standards list turns off file guessing');
  assert.doesNotMatch(v, /Acceptance criteria/, 'only the last step carries the finish');
});

test('references follow the plan, then file patterns, then the step\'s place', () => {
  const file = planFile();
  const s1 = tool(['step', file, 'S1']).stdout;
  assert.match(s1, /data-and-apis\.md: touches db\/migrations/);
  assert.match(s1, /run-like-a-user\.md: first step: take the baseline/);
  assert.match(s1, /Run it: .*start `npm run dev`/);
  for (const always of ['secure-coding', 'tdd', 'modularity', 'code-quality', 'independent-review']) assert.match(s1, new RegExp(`${always}\\.md: always`));
  const s3 = tool(['step', file, 'S3']).stdout;
  assert.match(s3, /docs-and-setup\.md: touches README\.md/);
  assert.match(s3, /Acceptance criteria \(finish\)\n- A1: Manager downloads a month/);
  const jobs = tool(['step', planFile({ steps: [{ id: 'S1', files: ['src/jobs/nightly-export.ts', 'src/cache/reports.ts'] }] }), 'S1']).stdout;
  assert.match(jobs, /reliability\.md: touches src\/jobs\/nightly-export\.ts/);
  assert.match(jobs, /## Independent review\nRequired: it writes to several systems, runs concurrently or caches\./, 'races and caches get a second pair of eyes at standard');
  const named = tool(['step', planFile({ steps: [{ id: 'S1', files: ['x.ts'], standards: ['operability', 'reliability', 'not-a-reference'] }] }), 'S1']).stdout;
  assert.match(named, /reliability\.md: the plan says so/);
  assert.match(named, /operability\.md: the plan says so/);
  assert.doesNotMatch(named, /not-a-reference/);
});

test('steps are updated in place, and approval can never be set', () => {
  const file = planFile();
  assert.equal(tool(['set-meta', file], '{"status":"building","buildReview":"pause"}').status, 0);
  let r = tool(['update-step', file, 'S1'], '{"status":"doing"}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /S1 \[doing\]/);
  tool(['update-step', file, 'S1'], JSON.stringify({ notesAppend: 'red: expected 1 got 0' }));
  tool(['update-step', file, 'S1'], JSON.stringify({ status: 'done', notesAppend: 'green: 4 passed' }));
  const plan = readPlan(file);
  assert.equal(plan.meta.status, 'building');
  assert.equal(plan.steps[0].status, 'done');
  assert.equal(plan.steps[0].notes, 'red: expected 1 got 0\ngreen: 4 passed');
  assert.match(plan.meta.updated, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(fs.readFileSync(file, 'utf8'), /^window\.NAQSHA = \{\n {2}"meta"/, 'the format the page and hook read');

  for (const [args, input, why] of [
    [['set-meta', file], '{"status":"approved"}', /must be one of building, done/],
    [['update-step', file, 'S1'], '{"status":"finished"}', /todo, doing, done, blocked/],
    [['update-step', file, 'S1'], '{"title":"renamed"}', /can't set "title"/],
    [['update-step', file, 'S9'], '{"status":"done"}', /no step S9/],
    [['update-step', file, 'S1'], 'not json', /JSON object/],
  ]) {
    r = tool(args, input);
    assert.equal(r.status, 1, input);
    assert.match(r.stderr, why);
  }
  const draft = planFile({ meta: { title: 'x', status: 'draft' } });
  assert.match(tool(['set-meta', draft], '{"status":"building"}').stderr, /only an approved plan/);
});

test('a checkpoint keeps your place inside a step until it is done', () => {
  const file = planFile();
  fs.writeFileSync(path.join(path.dirname(path.dirname(file)), 'LEARNINGS.md'), '# Learnings\n');
  tool(['update-step', file, 'S2'], '{"status":"doing"}');
  let r = tool(['checkpoint', file, 'S2'], JSON.stringify({ did: 'wrote the attack test', red: 'store B reads store A export', next: 'scope the query by store', files: ['src/export/stream.ts'], open: ['Should admins see all stores?'] }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /S2 \[doing\] .*\(checkpoint .*: next scope the query by store\)/);

  const v = tool(['step', file, 'S2']).stdout;
  assert.match(v, /## Where you left off \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}\); check the files before trusting this/);
  assert.match(v, /Did: wrote the attack test\nRed: store B reads store A export\nNext: scope the query by store\nFiles in progress: src\/export\/stream\.ts\nOpen: Should admins see all stores\?/);
  assert.match(v, /## Project learnings\n- \S+LEARNINGS\.md: read once/);

  // A newer checkpoint replaces the old one; done clears it.
  tool(['checkpoint', file, 'S2'], '{"next":"run the suite"}');
  assert.doesNotMatch(tool(['step', file, 'S2']).stdout, /Did: wrote the attack test/);
  tool(['update-step', file, 'S2'], '{"status":"done"}');
  assert.equal(readPlan(file).steps[1].checkpoint, undefined);
  assert.doesNotMatch(tool(['step', file, 'S2']).stdout, /Where you left off/);

  for (const [id, input, why] of [
    ['S2', '{"next":"x"}', /S2 is done/],
    ['S3', '{"did":"x"}', /needs "next"/],
    ['S3', '{"next":"x","mood":"good"}', /not "mood"/],
    ['S3', '{"next":"x","files":"a.ts"}', /files is a short list/],
  ]) {
    r = tool(['checkpoint', file, id], input);
    assert.equal(r.status, 1, input);
    assert.match(r.stderr, why);
  }
});

test('the independent review goes where the risk is, scaled by effort', () => {
  // S1 touches a migration (data), S2 builds threat T1 and proves a hot path, S3 is docs.
  const file = planFile({ security: { threats: [{ id: 'T1', threat: 'x', mitigation: 'y', step: 'S2' }] } });
  const review = id => /## Independent review\n(.*)/.exec(tool(['step', file, id]).stdout)[1];

  assert.match(review('S1'), /^Required: it changes data or an API\. Depth: /, 'standard is the default');
  assert.match(review('S2'), /^Required: it builds a threat mitigation; it proves a hot path\. Depth: /);
  assert.match(review('S3'), /^Not needed for this step \(effort standard: no threat mitigation, data or API change, concurrency or caching, CI or deploy change, or hot path\)\. .*finish review covers it/);

  tool(['set-meta', file], '{"effort":"light"}');
  assert.match(review('S1'), /^Not needed .*effort light: no threat mitigation\)/, 'light reviews only security work');
  assert.match(review('S2'), /^Required: it builds a threat mitigation\. Depth: /, 'security is never scaled down');

  tool(['set-meta', file], '{"effort":"thorough"}');
  for (const id of ['S1', 'S2', 'S3']) assert.match(review(id), /^Required: effort is thorough: every step\. Depth: /);

  assert.match(tool(['set-meta', file], '{"effort":"extreme"}').stderr, /light, standard, thorough/);
});

test("the digest carries the plan's whys with the ids a guide cites", () => {
  const file = planFile({
    questions: [{ id: 'Q1', question: 'Where may data go?', status: 'answered', answer: { choice: ['Nowhere'], text: '', note: 'privacy first' } },
      { id: 'Q2', question: 'Still open?', status: 'open' }],
    decisions: [{ id: 'D1', question: 'Stream or job?', status: 'decided', choice: 'Stream', decidedBy: 'user', note: 'keep it simple',
      why: 'Fits the 5 s budget', options: [{ name: 'Stream' }, { name: 'Background job' }] }],
    research: [{ topic: 'Cursors', finding: 'Server-side cursors keep memory flat', sources: [{ url: 'https://example.org/cursors', accessed: '2026-10-24' }] }],
    rejected: [{ option: 'Kafka', why: 'No driver needs it' }],
    later: [{ title: 'Yearly export', adds: 'A 12-month CSV', why: 'needs the monthly one in use first' }],
  });
  const d = tool(['digest', file]).stdout;
  assert.match(d, /- Q1: Where may data go\? → Nowhere · \(privacy first\)/);
  assert.doesNotMatch(d, /Q2/, 'unanswered questions are not reasons');
  assert.match(d, /- D1: Stream or job\? → Stream \(user\)\n {2}why recommended: Fits the 5 s budget\n {2}the user's note: keep it simple\n {2}passed over: Background job/);
  assert.match(d, /- Cursors: Server-side cursors keep memory flat \[https:\/\/example\.org\/cursors 2026-10-24\]/);
  assert.match(d, /- T1: Another store reads exports → Scope by store \(built in S2\)/);
  assert.match(d, /- module export module \(src\/export\/\): Build CSV exports; interface: exportMonth\(store, month\)/);
  assert.match(d, /- Kafka: No driver needs it/);
  assert.match(d, /## Later milestones \(planned separately\)\n- Yearly export: A 12-month CSV \(later because needs the monthly one in use first\)/);
});

test('the baseline is taken once, before any step is done, and every step sees it', () => {
  const file = planFile({ context: { stack: ['Express'] },
    impact: [{ change: 'exportMonth gains a format argument', searched: 'grep -rn exportMonth', outside: 'none',
      users: [{ where: 'src/reports/monthly.ts:42', step: 'S2', what: 'passes two arguments' }, { where: 'src/cli.ts:9', ok: 'uses the default' }] }] });
  assert.match(tool(['step', file, 'S1']).stdout, /## Baseline\nNot taken yet\. .*plan-tool\.js baseline/, 'an existing codebase is reminded');
  assert.doesNotMatch(tool(['step', planFile(), 'S1']).stdout, /Baseline/, 'a new app has nothing to baseline');

  const taken = { commit: 'abc1234', checks: [
    { check: 'tests', command: 'npm test', result: '412 passed, 2 failed', known: ['auth > refresh keeps the session', 'mail > retries'] },
    { check: 'lint', command: 'npm run lint', result: '37 warnings, 0 errors' }] };
  for (const [input, why] of [
    [{ checks: [] }, /checks is a list/],
    [{ checks: [{ check: 'tests', result: '' }] }, /checks is a list/],
    [{ ...taken, mood: 'ok' }, /not "mood"/],
  ]) {
    const r = tool(['baseline', file], JSON.stringify(input));
    assert.equal(r.status, 1, JSON.stringify(input));
    assert.match(r.stderr, why);
  }
  assert.equal(tool(['baseline', file], JSON.stringify(taken)).status, 0);
  const v = tool(['step', file, 'S2']).stdout;
  assert.match(v, /## Baseline before the build \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}, abc1234\): .*Don't fix it here and don't add to it\n- tests: 412 passed, 2 failed \(`npm test`\)\n {2}- auth > refresh keeps the session\n {2}- mail > retries\n- lint: 37 warnings, 0 errors/);
  assert.match(v, /## Existing code that relies on what this step changes \(update each\)\n- src\/reports\/monthly\.ts:42: exportMonth gains a format argument \(passes two arguments\)\n\n/);
  assert.doesNotMatch(tool(['step', file, 'S1']).stdout, /relies on what this step changes/, "another step's callers");
  assert.match(tool(['digest', file]).stdout, /- exportMonth gains a format argument: src\/reports\/monthly\.ts:42, src\/cli\.ts:9; outside the repo: none/);

  tool(['update-step', file, 'S1'], '{"status":"done"}');
  const late = tool(['baseline', file], JSON.stringify({ checks: [{ check: 'tests', result: '412 passed, 3 failed' }] }));
  assert.equal(late.status, 1);
  assert.match(late.stderr, /a step is already done/, 'a new failure cannot be folded into the baseline');
  assert.match(tool(['baseline', planFile({ meta: { title: 'x', status: 'draft' } })], JSON.stringify(taken)).stderr, /taken when the build starts/);
});

test('every agent has a name: fixed per step, distinct side by side, and the same list everywhere', () => {
  const { NAMES } = require('../scripts/plan-tool.js');
  const file = planFile();
  tool(['set-meta', file], '{"buildMode":"crew"}');
  const names = id => /## Names\n(.*)\n(.*)/.exec(tool(['step', file, id]).stdout);
  assert.match(names('S1')[1], /^Worker: Atlas\. Reviewer: Apollo\.$/);
  assert.match(names('S2')[1], /^Worker: Iris\. Reviewer: Artemis\.$/);
  assert.match(names('S2')[2], /"Iris · build S2".*"You are Iris"/);
  assert.match(names('S3')[1], /^Worker: Hermes\. Reviewer: Hestia\. Finish reviewer: Demeter\.$/, 'the last step names the finish reviewer');
  assert.doesNotMatch(names('S2')[1], /Finish/);
  tool(['set-meta', file], '{"buildMode":"solo"}');
  assert.match(names('S1')[1], /^Reviewer: Apollo\.$/, 'a solo build has no worker to name');
  assert.match(names('S1')[2], /"Apollo · review S1"/);
  assert.equal(new Set(NAMES).size, NAMES.length);
  assert.equal(NAMES.length % 2, 0, 'a reviewer is half the list away from its worker, so never the same name');
  const listed = NAMES.join(', ');
  for (const skill of ['plan', 'build', 'review']) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'skills', skill, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
    assert.ok(text.includes(listed), `skills/${skill}/SKILL.md names agents from the same list`);
  }
});

test("a design step's view carries its screens and tokens, and UI work loads the interface rules", () => {
  const file = planFile({
    meta: { title: 'Admin design', slug: 'x', kind: 'design', status: 'approved' },
    direction: { signature: 'a green rail', motion: 'rows expand in place' },
    tokens: { motion: { fast: '120ms' }, color: [{ name: 'bg', value: '#f7f6f2', role: 'background' }], type: { families: [{ name: 'IBM Plex Sans', role: 'body' }], scale: [{ name: 'body', size: '15px' }] }, space: ['4px', '8px'] },
    screens: [{ id: 'SC1', name: 'Orders', mode: 'operate', purpose: 'Act on orders', states: ['default', 'empty'],
      needs: [{ what: 'open orders', status: 'exists', from: 'GET /api/orders' }, { what: 'timeline', status: 'contract', from: 'GET /api/orders/:id/events', owed: 'no backend yet' }] }, { id: 'SC2', name: 'Settings', mode: 'operate', purpose: 'x', states: ['default'] }],
    testing: { uiChecks: [{ check: 'Accessibility', command: 'npx playwright test a11y' }] },
    steps: [{ id: 'S1', title: 'Orders', screens: ['SC1'], files: ['src/ui/Orders.tsx'], tests: [{ test: 't' }], doneWhen: 'd' }],
  });
  const v = tool(['step', file, 'S1']).stdout;
  assert.match(v, /## Screens this step builds \(match the approved preview in each state\)\n- SC1 Orders \[operate\]: Act on orders; states: default, empty/);
  assert.match(v, /\n {2}needs open orders: exists, GET \/api\/orders\n {2}needs timeline: contract GET \/api\/orders\/:id\/events, faked behind its adapter \(owed: no backend yet\)/);
  assert.doesNotMatch(v, /SC2/, "another step's screen");
  assert.match(v, /## Design tokens \(use these, never raw values\)\nColor: bg #f7f6f2 \(background\)\nType: IBM Plex Sans for body; scale body 15px\nSpace: 4px, 8px\nMotion tokens: fast 120ms\nMotion language: rows expand in place\nSignature: a green rail/);
  assert.match(v, /interface\.md: a design build/);
  assert.match(v, /- Accessibility: `npx playwright test a11y`/);
  assert.match(tool(['digest', file]).stdout, /## Screens \(cite as SC#\)\n- SC1 Orders \[operate\]/);

  const ui = tool(['step', planFile({ steps: [{ id: 'S1', files: ['src/components/Button.tsx'] }] }), 'S1']).stdout;
  assert.match(ui, /interface\.md: touches src\/components\/Button\.tsx/, 'a plan step that touches UI code gets the interface rules too');
  assert.doesNotMatch(tool(['step', planFile(), 'S1']).stdout, /interface\.md/, 'backend steps do not');
});

test('cost is measured from the session logs: planning, each step and each agent', () => {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-logs-'));
  const reply = (id, at, model, usage) => JSON.stringify({ type: 'assistant', timestamp: at, message: { id, model, usage } });
  const u = (input, read, write, output) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output });
  // Main session: a reply during planning (logged twice, as Claude Code does), one during S1, one before planning began.
  fs.writeFileSync(path.join(logs, 'main.jsonl'), [
    reply('m0', '2026-10-24T08:00:00Z', 'claude-opus-5-5', u(1000, 0, 0, 0)),
    reply('m1', '2026-10-24T10:00:00Z', 'claude-opus-5-5', u(100, 1000, 100, 10)),
    reply('m1', '2026-10-24T10:00:00Z', 'claude-opus-5-5', u(100, 1000, 100, 10)),
    reply('m2', '2026-10-24T12:30:00Z', 'claude-opus-5-5', u(0, 10000, 0, 100)),
    '{"type":"user","message":{"content":"hi"}}',
  ].join('\n'));
  // A research agent during planning, and S2's worker named in its description.
  fs.mkdirSync(path.join(logs, 'main', 'subagents'), { recursive: true });
  const agent = (name, description, lines) => {
    fs.writeFileSync(path.join(logs, 'main', 'subagents', `${name}.jsonl`), lines.join('\n'));
    fs.writeFileSync(path.join(logs, 'main', 'subagents', `${name}.meta.json`), JSON.stringify({ description }));
  };
  agent('agent-a', 'Hermes · research runtimes', [reply('a1', '2026-10-24T10:30:00Z', 'claude-sonnet-5-5', u(500, 0, 0, 100))]);
  agent('agent-b', 'Iris · build S2', [reply('b1', '2026-10-24T12:40:00Z', 'claude-opus-5-5', u(0, 0, 2000, 200))]);

  const file = planFile({ meta: { title: 'Export', slug: 'export', status: 'building', draftedFrom: '2026-10-24T09:00:00Z', approvedAt: '2026-10-24T11:00:00Z' } });
  tool(['update-step', file, 'S1'], '{"status":"doing"}');
  const plan = readPlan(file);
  plan.steps[0].startedAt = '2026-10-24T12:00:00Z';
  plan.steps[0].doneAt = '2026-10-24T13:00:00Z';
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan)};\n`);

  const r = spawnSync('node', [TOOL, 'cost', file], { encoding: 'utf8', env: { ...process.env, NAQSHA_TRANSCRIPTS: logs } });
  assert.equal(r.status, 0, r.stderr);
  const c = readPlan(file).cost;
  // m1 once: 100 + 1000*0.1 + 100*1.25 + 10*5 = 375; Hermes: 500 + 100*5 = 1000.
  assert.equal(c.planning.weight, 1375, 'planning counts each reply once, and nothing from before drafting began');
  assert.deepEqual(c.planning.byModel, { 'claude-opus-5-5': 375, 'claude-sonnet-5-5': 1000 });
  assert.equal(c.steps.S1.weight, 1500, 'the main session during S1: 10000*0.1 + 100*5');
  assert.equal(c.steps.S2.weight, 3500, 'a worker counts for the step its description names: 2000*1.25 + 200*5');
  assert.equal(c.total, 6375);
  assert.deepEqual(c.agents.map(a => `${a.name}:${a.where}`), ['Iris · build S2:S2', 'Hermes · research runtimes:planning']);
  assert.match(r.stdout, /^# Cost: 6k weighted tokens/);
  assert.match(r.stdout, /Planning: 1k \(22%\)/);
  assert.match(r.stdout, /- Iris · build S2 \(S2, claude-opus-5-5\): 4k over 1 calls/);
  assert.match(readPlan(file).steps[0].startedAt, /^2026/, 'starting a step records when');
  const line = spawnSync('node', [TOOL, 'cost', file, 'S2'], { encoding: 'utf8', env: { ...process.env, NAQSHA_TRANSCRIPTS: logs } }).stdout.trim();
  assert.equal(line, 'S2: 4k weighted tokens (55% of 6k so far): building 4k over 1 call; costliest agent Iris · build S2, 4k. Full breakdown on the plan page.', 'after a step, one line');
});

test('status shows progress and the next step', () => {
  const file = planFile();
  tool(['update-step', file, 'S1'], '{"status":"done"}');
  const out = tool(['status', file]).stdout;
  assert.match(out, /1\/3 steps done/);
  assert.match(out, /Next: S2/);
});

test('the roll deals which worlds become directions, records it, and a re-roll never repeats one', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-roll-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'plan.js');
  const worlds = Array.from({ length: 7 }, (_, i) => ({ name: `World ${i + 1}`, why: 'w', looks: 'l' }));
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify({ meta: { kind: 'design', status: 'draft' }, direction: { worlds } })};\n`);
  const roll = () => spawnSync('node', [TOOL, 'roll', file], { encoding: 'utf8' });
  const first = roll();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^Dealt 3 of 7: lead \d \(World \d\); then \d \(World \d\), \d \(World \d\)\./);
  const a = readPlan(file).direction.roll;
  assert.equal(new Set(a.dealt).size, 3);
  assert.ok(a.dealt.every(i => i >= 1 && i <= 7));
  const again = roll();
  assert.match(again.stdout, /re-roll 1/);
  const b = readPlan(file).direction.roll;
  assert.ok(b.dealt.every(i => !a.dealt.includes(i)), 'a re-roll deals only worlds not yet shown');
  roll();
  const out = roll();
  assert.equal(out.status, 1);
  assert.match(out.stderr, /every one of the 7 worlds has been shown/);
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify({ meta: { kind: 'design' }, direction: { worlds: worlds.slice(0, 2) } })};\n`);
  assert.match(roll().stderr, /at least 3 candidate worlds/);
});

test('check says what /naqsha:build would say, before the user runs it', t => {
  const { checkPlan } = require('../scripts/hook.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'plan.js');
  const plan = { meta: { title: 'X', kind: 'feature', status: 'draft' }, questions: [{ id: 'Q1', status: 'open' }], steps: [] };
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan)};\n`);
  const r = spawnSync('node', [TOOL, 'check', file], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^Not ready\. \/naqsha:build would refuse to approve it for:/);
  for (const problem of checkPlan(plan)) assert.ok(r.stdout.includes(problem), `the hook's own list: ${problem}`);
  assert.match(r.stdout, /unanswered questions or open decisions: Q1|unanswered questions: Q1/);
});

test('the cost report says where a step looks wasted, with the numbers', () => {
  const { flagsFor, activeMinutes } = require('../scripts/cost.js');
  const step = { weight: 10e6, roles: { lead: { weight: 4e6, calls: 50 }, build: { weight: 6e6, calls: 300 } }, leadContext: 450000 };
  const agents = [{ name: 'Hermes · build S3', where: 'S3', calls: 281, context: 210000 }, { name: 'Orion · build S3, fix', where: 'S3', calls: 120, context: 60000 }, { name: 'Hestia · review S3', where: 'S3', calls: 40 },
    { name: 'Pollux · review S3', where: 'S3', calls: 30 }, { name: 'Castor · review S3', where: 'S3', calls: 20 }, { name: 'Atlas · build S4', where: 'S4', calls: 300, context: 300000 }];
  const flags = flagsFor('S3', step, agents, 3e6);
  assert.match(flags.join('\n'), /The session's own context was 450k tokens, so each of its 50 actions re-read it: 4\.0M of this step's 10\.0M\. \/compact/);
  assert.match(flags.join('\n'), /Hermes took 281 calls with a context of 210k at the median; a worker hands off at about 120/);
  assert.doesNotMatch(flags.join('\n'), /Orion/, 'a long worker that stayed lean is not flagged');
  assert.doesNotMatch(flags.join('\n'), /Atlas/, 'only this step\'s agents');
  assert.match(flags.join('\n'), /3 review rounds/);
  assert.match(flags.join('\n'), /3\.3x a typical step/);
  assert.deepEqual(flagsFor('S3', { weight: 2e6, roles: { lead: { weight: 1e6, calls: 9 } }, leadContext: 90000 }, [], 2e6), [], 'a lean step says nothing');
  const t = s => ({ at: Date.parse(`2026-10-24T10:${s}Z`) });
  assert.equal(activeMinutes([t('00:00'), t('02:00'), t('30:00'), t('31:00')]), 6, 'a gap over three minutes counts as three');
});

test('auto-compaction is this machine\'s setting: written, kept out of git, and taken out only as written', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-compact-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  spawnSync('git', ['-C', root, 'init', '-q']);
  fs.mkdirSync(path.join(root, 'docs', 'plans', 'x'), { recursive: true });
  const file = path.join(root, 'docs', 'plans', 'x', 'plan.js');
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify({ meta: { title: 'X', status: 'building' }, steps: [] })};\n`);
  const settings = path.join(root, '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(settings));
  fs.writeFileSync(settings, JSON.stringify({ permissions: { allow: ['Bash(npm test)'] } }));
  // Git without the machine's own config, whose global ignore may already cover the file.
  const emptyConfig = path.join(root, 'empty.gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: root, HOME: root };
  const set = v => spawnSync('node', [TOOL, 'set-meta', file], { input: JSON.stringify({ autoCompact: v }), encoding: 'utf8', env });
  let r = set('on');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /auto-compaction on: sessions here compact at about 300k tokens \(\.claude\/settings\.local\.json\), from the next session on/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { permissions: { allow: ['Bash(npm test)'] }, autoCompactWindow: 300000 }, 'other settings stay');
  assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.claude\/settings\.local\.json$/m);
  assert.equal(spawnSync('git', ['-C', root, 'check-ignore', '-q', settings], { env }).status, 0, 'kept out of commits');
  assert.equal(readPlan(file).meta.autoCompact, 'on');
  r = set('off');
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { permissions: { allow: ['Bash(npm test)'] } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'naqsha.json'), 'utf8')), { autoCompact: false }, 'off is remembered, so the hook won\'t turn it back on');
  set('on');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'naqsha.json'), 'utf8')), {});
  set('off');
  fs.writeFileSync(settings, JSON.stringify({ autoCompactWindow: 500000 }));
  assert.match(set('on').stdout, /already set to 500000 tokens.*left as it is/, 'the user\'s own window wins');
  assert.match(set('off').stdout, /auto-compaction off \(nothing of naqsha's was set\)/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { autoCompactWindow: 500000 });
  fs.writeFileSync(settings, '{ broken');
  r = set('on');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /isn't valid JSON; fix it first, nothing was changed/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ broken');
});

test('the build tunes itself from each step\'s measurements, both ways, and never touches quality', () => {
  const { tune } = require('../scripts/plan-tool.js');
  const { isWholeSuite } = require('../scripts/cost.js');
  const forms = ['make check', 'uv run pytest'];
  assert.ok(isWholeSuite('cd x; make check > out.txt 2>&1', forms));
  assert.ok(isWholeSuite('uv run pytest -q', forms));
  assert.ok(!isWholeSuite('uv run pytest tests/test_leads.py::test_one', forms), 'one test is not the suite');
  assert.ok(!isWholeSuite('uv run pytest -k reminders', forms));
  const plan = { meta: {} };
  const step = extra => ({ steps: { S1: { weight: 1, builders: 1, reviews: 1, suiteRuns: { build: 1, review: 1 }, ...extra } }, agents: [] });
  let r = tune(plan, step({ longWorkers: [{ name: 'Hermes · build S1', calls: 281, context: 144000 }], suiteRuns: { build: 7, review: 4 } }), 'S1');
  assert.equal(plan.tuning.handoffCalls, 100);
  assert.match(r.changes.join('\n'), /workers hand off at about 100 calls/);
  assert.match(r.changes.join('\n'), /workers: Run the whole suite once/);
  assert.match(r.changes.join('\n'), /reviewers: Run the whole suite once per round/);
  assert.match(plan.tuning.history[0].why, /Hermes took 281 calls at a 144k context/);
  tune(plan, step({ longWorkers: [{ name: 'Orion · build S2', calls: 120, context: 200000 }] }), 'S1');
  tune(plan, step({ longWorkers: [{ name: 'Orion · build S3', calls: 120, context: 200000 }] }), 'S1');
  assert.equal(plan.tuning.handoffCalls, 80, 'never below 80');
  assert.equal(tune(plan, step({ suiteRuns: { build: 9, review: 9 } }), 'S1').changes.length, 0, 'a rule is added once (and that step was lean)');
  assert.equal(plan.tuning.handoffCalls, 80);
  r = tune(plan, step(), 'S1');
  assert.equal(plan.tuning.handoffCalls, 100, 'two lean steps give workers room again');
  assert.match(plan.tuning.history[plan.tuning.history.length - 1].why, /two steps in a row stayed lean/);
  r = tune(plan, step({ reviews: 3, flags: ['2.9x a typical step of this plan.'] }), 'S1');
  assert.match(r.actions.join('\n'), /add the findings that cost the extra rounds to LEARNINGS\.md under "Caught in review"/);
  assert.match(r.actions.join('\n'), /Tell the user which part drove it/);
  assert.ok(plan.tuning.rules.some(x => x.key === 'reviewLessons'));
  assert.ok(plan.tuning.rules.every(x => !/model|skip|review less|fewer tests/i.test(x.text)), 'no rule touches the model, the reviews or the checks');
});

test('a demo rolls its storyline ideas the way a design rolls its worlds', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-sroll-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'plan.js');
  const ideas = Array.from({ length: 7 }, (_, i) => ({ device: `Device ${i + 1}`, form: `Form ${i + 1}` }));
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify({ meta: { kind: 'demo' }, story: { ideas } })};\n`);
  const r = spawnSync('node', [TOOL, 'roll', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Dealt 3 of 7: lead \d \(Device \d \+ Form \d\)/);
  assert.match(r.stdout, /Write these as the storylines/);
  assert.equal(readPlan(file).story.roll.dealt.length, 3);
});

test('the next step builds while one is in review, never on its files or after it', () => {
  const file = planFile();
  const plan = readPlan(file);
  plan.meta.crewParallel = 1;
  plan.steps[0].status = 'doing';
  plan.steps[2].dependsOn = ['S1'];
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan)};\n`);
  assert.match(tool(['ready', file]).stdout, /Start now: nothing/, 'S1 building holds the one slot');
  const r = tool(['ready', file, 'S1']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /0 building, 1 in review \(S1\)/);
  assert.match(r.stdout, /Start now: S2$/m, 'S2 shares nothing with S1 and needs nothing from it');
  assert.match(r.stdout, /S3 \(after S1\)/, 'a step that needs S1 waits for it to land');
  plan.steps[1].files = plan.steps[0].files;
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan)};\n`);
  assert.match(tool(['ready', file, 'S1']).stdout, /S2 \(shares db\/migrations/, 'nor one on its files');
  assert.match(tool(['ready', file, 'S2']).stderr, /must be steps in progress; S2 isn't/);
});

test('a project remembers how its last build ran, and the next plan is told', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-proj-')));
  fs.mkdirSync(path.join(root, '.git'));
  const dir = path.join(root, 'docs', 'plans');
  fs.mkdirSync(dir, { recursive: true });
  const write = (slug) => {
    const f = path.join(dir, slug, 'plan.js');
    fs.mkdirSync(path.dirname(f));
    fs.writeFileSync(f, `window.NAQSHA = ${JSON.stringify({ meta: { title: slug, status: 'approved' }, steps: [{ id: 'S1', title: 'x', status: 'todo' }] })};\n`);
    return f;
  };
  const first = write('one');
  assert.doesNotMatch(tool(['status', first]).stdout, /Last build/);
  assert.equal(tool(['set-meta', first], '{"status":"building","buildReview":"run","buildMode":"crew"}').status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'naqsha.json'), 'utf8')), { build: { buildReview: 'run', buildMode: 'crew' } });
  const second = write('two');
  assert.match(tool(['status', second]).stdout, /Last build in this project: run through, crew\. Use the same \(set-meta with \{"buildReview":"run","buildMode":"crew"\}\)/);
  tool(['set-meta', second], '{"buildReview":"pause"}');
  assert.match(tool(['status', second]).stdout, /Last build in this project: crew\./, 'what this plan has set is its own');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'naqsha.json'), 'utf8')).build.buildReview, 'pause');
});

test('the review depth follows the effort', () => {
  const file = planFile();
  const standard = tool(['step', file, 'S2']).stdout;
  assert.match(standard, /Depth: standard \(one round;[^\n]*takes the worker's suite, lint and security-check results where they ran at the commit under review/);
  assert.match(standard, /never the app, an emulator or a device suite[^\n]*Only a security fix goes back to the reviewer, once/);
  tool(['set-meta', file], '{"effort":"thorough"}');
  assert.match(tool(['step', file, 'S2']).stdout, /Depth: thorough \(up to three rounds/);
});

test('a plan past its effort\'s step budget is held back before the user sees it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'plan.js');
  const steps = n => Array.from({ length: n }, (_, i) => ({ id: `S${i + 1}`, title: 'x', status: 'todo' }));
  const check = (meta, n) => {
    fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify({ meta: { title: 'X', kind: 'feature', status: 'draft', ...meta }, steps: steps(n) })};\n`);
    return spawnSync('node', [TOOL, 'check', file], { encoding: 'utf8' }).stdout;
  };
  assert.doesNotMatch(check({}, 8), /budget/, 'standard holds 8');
  assert.match(check({}, 9), /Before handing it to the user:\n- 9 steps, past the standard budget of 8: merge steps/);
  assert.match(check({ effort: 'light' }, 5), /past the light budget of 4/);
  assert.doesNotMatch(check({ effort: 'thorough' }, 12), /budget/);
  assert.match(check({ effort: 'thorough' }, 13), /past the thorough budget of 12/);
  assert.doesNotMatch(check({ kind: 'design' }, 20), /steps, past the/, 'a design\'s steps are its screens');
  // The budget is Claude's to meet; it never becomes a reason /naqsha:build refuses.
  const { checkPlan } = require('../scripts/hook.js');
  assert.ok(!checkPlan({ meta: { kind: 'feature' }, steps: steps(30) }).some(p => /budget/.test(p)));
});

test('the build records guards it adds, and each step works inside them', () => {
  const file = planFile({ guards: [{ id: 'G1', prevents: 'UI importing the database', tool: 'dependency-cruiser', rule: 'no-ui-to-db', check: 'npm run lint', step: 'S1', from: 'plan', status: 'planned' }] });
  assert.match(tool(['step', file, 'S1']).stdout, /## Guards \(guards\.md\)\n- Add in this step: G1 UI importing the database \(dependency-cruiser: no-ui-to-db; runs in npm run lint\)/);
  assert.equal(tool(['add-guard', file], '{"id":"G1"}').stdout.trim(), 'G1 added: UI importing the database');
  const r = tool(['add-guard', file], JSON.stringify({ prevents: 'A disable comment with no reason', tool: 'eslint', rule: 'eslint-comments/require-description', check: 'npm run lint', from: 'S2 review', step: 'S2' }));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'G2 added: A disable comment with no reason');
  const step = tool(['step', file, 'S3']).stdout;
  assert.match(step, /- In place: G1 UI importing the database/);
  assert.match(step, /- In place: G2 A disable comment with no reason/);
  assert.match(step, /Never loosen, baseline or disable one/);
  assert.deepEqual(readPlan(file).guards.map(g => [g.id, g.status, g.from]), [['G1', 'added', 'plan'], ['G2', 'added', 'S2 review']]);
  assert.match(tool(['add-guard', file], '{"prevents":"x"}').stderr, /a guard needs tool/);
  assert.match(tool(['add-guard', file], '{"id":"G9"}').stderr, /no guard G9/);
});

test('proof is a file saved in the step\'s evidence folder, a state chart or a log', () => {
  const file = planFile();
  const dir = path.dirname(file);
  const proof = (id, p) => tool(['proof', file, id], JSON.stringify(p));
  assert.match(proof('S1', { kind: 'screenshot', file: 'evidence/S1/empty.png', caption: 'Empty' }).stderr, /isn't there; save it first/);
  fs.mkdirSync(path.join(dir, 'evidence', 'S1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'evidence', 'S1', 'empty.png'), 'png');
  fs.writeFileSync(path.join(dir, 'evidence', 'S1', 'walk.webm'), 'webm');
  assert.equal(proof('S1', { kind: 'screenshot', file: 'evidence/S1/empty.png', caption: 'No exports yet' }).status, 0);
  assert.equal(proof('S1', { kind: 'video', file: 'evidence/S1/walk.webm', caption: 'The export flow' }).status, 0);
  assert.equal(proof('S1', { kind: 'statechart', mermaid: 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Exporting', caption: 'Export states' }).status, 0);
  assert.equal(proof('S1', { kind: 'screenshot', file: 'evidence/S1/empty.png', caption: 'No exports yet, again' }).status, 0, 'the same file is replaced, not repeated');
  assert.deepEqual(readPlan(file).steps[0].proof.map(p => p.kind), ['video', 'statechart', 'screenshot']);
  assert.match(proof('S1', { kind: 'screenshot', file: 'evidence/S2/empty.png', caption: 'x' }).stderr, /file must be evidence\/S1\//, 'a step\'s proof is in its own folder');
  assert.match(proof('S1', { kind: 'screenshot', file: '../../etc/passwd', caption: 'x' }).stderr, /file must be evidence\/S1\//);
  assert.match(proof('S1', { kind: 'video', file: 'evidence/S1/empty.png', caption: 'x' }).stderr, /a video is \.mp4 or \.webm/);
  assert.match(proof('S1', { kind: 'statechart', mermaid: 'graph TD; A-->B', caption: 'x' }).stderr, /stateDiagram/);
  assert.match(proof('S1', { kind: 'screenshot', file: 'evidence/S1/empty.png' }).stderr, /a caption/);
  assert.match(proof('S1', { kind: 'gif' , caption: 'x' }).stderr, /kind must be one of/);
});

test('a build choice left null is unset, and crew mode never carries into a light plan', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-proj-')));
  fs.mkdirSync(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude', 'naqsha.json'), JSON.stringify({ build: { buildReview: 'run', buildMode: 'crew', crewParallel: 2 } }));
  const write = (slug, meta) => {
    const f = path.join(root, 'docs', 'plans', slug, 'plan.js');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `window.NAQSHA = ${JSON.stringify({ meta: { title: slug, status: 'approved', ...meta }, steps: [{ id: 'S1', title: 'x' }] })};\n`);
    return f;
  };
  assert.match(tool(['status', write('nulls', { buildReview: null, buildMode: null, crewParallel: null })]).stdout,
    /Last build in this project: run through, crew, 2 at a time\./);
  const light = tool(['status', write('small', { effort: 'light', buildMode: null })]).stdout;
  assert.match(light, /Last build in this project: run through\. Use the same \(set-meta with \{"buildReview":"run"\}\)/);
});

test('cost reads only the logs written since the plan began, and counts a split step', () => {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-logs-'));
  const reply = (id, at, usage) => JSON.stringify({ type: 'assistant', timestamp: at, message: { id, model: 'claude-opus-5-5', usage } });
  // An old session's log, last written long before this plan: its records would count if read.
  const old = path.join(logs, 'old.jsonl');
  fs.writeFileSync(old, reply('o1', '2026-10-25T10:00:00Z', { input_tokens: 999 }));
  fs.utimesSync(old, new Date('2026-10-01'), new Date('2026-10-01'));
  fs.mkdirSync(path.join(logs, 'main', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(logs, 'main.jsonl'), '');
  fs.writeFileSync(path.join(logs, 'main', 'subagents', 'a.jsonl'), reply('a1', '2026-10-25T10:00:00Z', { input_tokens: 100 }));
  fs.writeFileSync(path.join(logs, 'main', 'subagents', 'a.meta.json'), JSON.stringify({ description: 'Orion · build S2b' }));
  const file = planFile({ meta: { title: 'X', slug: 'x', status: 'building', draftedFrom: '2026-10-24T09:00:00Z', approvedAt: '2026-10-24T11:00:00Z' } });
  const plan = readPlan(file);
  plan.steps.push({ id: 'S2b', title: 'the rest of S2', status: 'todo' });
  fs.writeFileSync(file, `window.NAQSHA = ${JSON.stringify(plan)};\n`);
  const r = spawnSync('node', [TOOL, 'cost', file], { encoding: 'utf8', env: { ...process.env, NAQSHA_TRANSCRIPTS: logs } });
  assert.equal(r.status, 0, r.stderr);
  const c = readPlan(file).cost;
  assert.equal(c.total, 100, 'the old log was skipped');
  assert.equal(c.steps.S2b.weight, 100, 'an agent named for S2b counts for S2b');
});

test('the app is walked every third user-facing step at standard, every one at thorough, and always at the finish', () => {
  const { walkFor, stepView } = require('../scripts/plan-tool.js');
  const steps = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'].map((id, i) =>
    ({ id, title: id, files: i === 3 ? ['src/core/money.ts'] : [`src/pages/p${i}.tsx`] }));
  const walked = meta => steps.filter(s => walkFor({ meta, steps }, s).walk).map(s => s.id).join(',');
  // S4 changes nothing users see, so the third user-facing step is S3 and the sixth is S7.
  assert.equal(walked({ effort: 'standard' }), 'S3,S7,S8');
  assert.equal(walked({}), 'S3,S7,S8', 'standard is the default');
  assert.equal(walked({ effort: 'light' }), 'S8');
  assert.equal(walked({ effort: 'thorough' }), 'S1,S2,S3,S5,S6,S7,S8');
  assert.equal(walked({ effort: 'standard', kind: 'design' }), 'S1,S2,S3,S5,S6,S7,S8', 'a design is checked against its previews each step');
  const view = stepView({ meta: { effort: 'standard' }, steps }, 'S2');
  assert.match(view, /## Walk the app[^\n]*\nNot after this step \(user-facing step 2: every third one is walked, and that walk covers this one\)\. Add this step's flows to the verify command, so the next walk covers them/);
  assert.match(stepView({ meta: { effort: 'standard' }, steps }, 'S3'), /After this step: yes \(user-facing step 3/);
});

test('JSON can be the last argument, a missing step or plan says what to give, and the coordinator keeps its place between steps', () => {
  const file = planFile();
  assert.equal(tool(['update-step', file, 'S1', '{"status":"doing"}']).status, 0);
  assert.equal(readPlan(file).steps[0].status, 'doing');
  assert.match(tool(['step', file]).stderr, /name the step: plan-tool\.js step <plan\.js> S#; steps are S1/);
  const crewPath = path.join(os.tmpdir(), 'app-crew', 'export-S2', 'docs', 'plans', 'export', 'plan.js');
  assert.match(tool(['step', crewPath, 'S2']).stderr, /no plan at .*main checkout: a crew worktree has no plan\.js of its own/);

  tool(['update-step', file, 'S1', '{"status":"done"}']);
  assert.match(tool(['checkpoint', file, 'S1', '{"next":"x"}']).stderr, /checkpoint the plan: checkpoint <plan\.js> with no step/);
  assert.equal(tool(['checkpoint', file, '{"did":"S1 landed","next":"start Orion on S2","open":["Iris still reviewing"]}']).status, 0);
  assert.match(tool(['status', file]).stdout, /Coordinator's checkpoint \([^)]+\): did S1 landed; next start Orion on S2; open: Iris still reviewing/);
});

test('the time left is measured from the steps done, and "use the recommendations" takes them', () => {
  const { timeLeft } = require('../scripts/plan-tool.js');
  const steps = ['S1', 'S2', 'S3', 'S4'].map((id, i) => ({ id, status: i < 2 ? 'done' : 'todo' }));
  assert.equal(timeLeft({ meta: {}, steps }), null, 'nothing measured, nothing said');
  const t = timeLeft({ meta: {}, steps, cost: { steps: { S1: { minutes: 50 }, S2: { minutes: 70 } } } });
  assert.match(t.text, /^about 1\.7 h to 2\.3 h of active work, for 2 steps at 50 min to 70 min each \(the middle of the 2 measured so far\)/);

  const file = planFile({ meta: { title: 'X', slug: 'x', status: 'draft' }, changelog: [],
    questions: [{ id: 'Q1', status: 'open', options: ['a', 'b'], recommendation: 'b' }, { id: 'Q2', status: 'open' }],
    decisions: [{ id: 'D1', status: 'open', recommendation: 'Postmark' }, { id: 'D2', status: 'decided', choice: 'x' }] });
  const out = tool(['recommend', file]).stdout;
  assert.match(out, /Took the recommendation for: Q1, D1\. Still open, with no recommendation: Q2; ask the user\./);
  const p = readPlan(file);
  assert.deepEqual(p.questions[0].answer.choice, ['b']);
  assert.deepEqual([p.decisions[0].status, p.decisions[0].decidedBy, p.decisions[1].choice], ['decided', 'user accepted recommendation', 'x']);
});

test("a build's step times are compared with the project's earlier builds at the same effort, and no others", () => {
  const { timingView } = require('../scripts/plan-tool.js');
  const plans = fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-plans-'));
  const put = (slug, meta, minutes) => {
    const steps = minutes.map((m, i) => ({ id: `S${i + 1}`, status: 'done' }));
    const cost = { steps: Object.fromEntries(minutes.map((m, i) => [`S${i + 1}`, { minutes: m, reviews: 1 }])) };
    fs.mkdirSync(path.join(plans, slug));
    const f = path.join(plans, slug, 'plan.js');
    writePlan(f, { meta: { title: slug, slug, ...meta }, steps, cost });
    return f;
  };
  put('old', { status: 'done', effort: 'standard', buildMode: 'crew' }, [30, 40, 50, 60]);
  put('thorough-one', { status: 'done', effort: 'thorough' }, [100, 120]);
  const now = put('new', { status: 'done', effort: 'standard' }, [20, 30, 35]);
  const out = timingView(readPlan(now), now);
  assert.match(out, /This build \(standard\): 3 steps, 30 min a step at the median \(20 to 35\), 3 review rounds/);
  assert.match(out, /Earlier: old \(standard, crew\): 4 steps, 50 min a step at the median \(40 to 60\), 4 review rounds: this build's steps ran 40% faster\./);
  assert.doesNotMatch(out, /thorough-one/, 'a different effort is not compared');
});

test('every working set says to write only the code the step needs, and never to cut the safety work for it', () => {
  const file = planFile();
  const v = tool(['step', file, 'S1']).stdout;
  assert.match(v, /## Write only the code this step needs\n.*the codebase already has it \(call it\)/);
  assert.match(v, /never worse code: no packing logic into clever one-liners, no skipped edge cases/);
  assert.match(v, /Never cut: the tests, input validation at trust boundaries/);
});

test('writing less code never undoes the modules the plan designed', () => {
  const v = tool(['step', planFile(), 'S1']).stdout;
  assert.match(v, /Fewer pieces, still modular \(modularity\.md\): each line goes in the module whose job it is, behind its interface/);
  assert.match(v, /the modules the plan designed are built even if one place calls them today/);
});

test('a step that touches CI, a container, infrastructure or a deploy loads delivery.md and gets a review at standard', () => {
  const { stepView } = require('../scripts/plan-tool.js');
  for (const f of ['.github/workflows/ci.yml', 'Dockerfile', 'infra/main.tf', 'k8s/api.yaml', 'fly.toml', 'apps/web/vercel.json']) {
    const v = stepView({ meta: { effort: 'standard' }, steps: [{ id: 'S1', title: 'x', files: [f] }, { id: 'S2', title: 'y', files: ['src/a.ts'] }] }, 'S1');
    assert.match(v, new RegExp(`- delivery\\.md: touches ${f.replace(/[.]/g, '\\.')}`), f);
    assert.match(v, /Required: it changes CI, a container, infrastructure or a deploy/, f);
  }
  const plain = stepView({ meta: { effort: 'standard' }, steps: [{ id: 'S1', title: 'x', files: ['src/deployer.ts', 'src/app.yaml.ts'] }, { id: 'S2', title: 'y' }] }, 'S1');
  assert.doesNotMatch(plain, /delivery\.md/, 'only real CI, container, infrastructure or deploy files');
});
