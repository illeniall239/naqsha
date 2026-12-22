'use strict';
// The progress row's output reader (hooks/progress-read.mjs). The row itself is
// tested against Claude Code's engine in progress-row.test.tsx (claude plugin test .).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'hooks', 'progress-read.mjs')).href);

test('reads naqsha\'s own progress lines', async () => {
  const { readProgress } = await load();
  assert.deepEqual(
    readProgress('Rehearsing\n@naqsha-progress {"done":3,"total":12,"unit":"steps","stage":"Recording"}\n'),
    { done: 3, total: 12, stage: 'Recording', unit: 'steps' });
});

test('reads the video renderer\'s progress, newest line first', async () => {
  const { readProgress } = await load();
  const log = [
    '  ██████░░░░░░░░░░░░░░░░░░░  25%  Starting frame capture',
    '@hf-progress {"code":"start_browsers","done":1,"total":5,"pct":25}',
    '\r  █████████░░░░░░░░░░░░░░░░  38%  Capturing frames',
    '@hf-progress {"code":"capture","done":52,"total":177,"pct":38}',
    '',
  ].join('\n');
  assert.deepEqual(readProgress(log), { pct: 38, done: 52, total: 177, stage: 'capture' });
  assert.deepEqual(readProgress('  \x1b[32m███░░\x1b[0m  45%  Extracting frames\n'), { pct: 45, stage: 'Extracting frames' });
});

test('reads counts with units, and ignores dates, paths and versions', async () => {
  const { readProgress } = await load();
  assert.deepEqual(readProgress('Downloading torch ━━━━━━ 2.1/5.0 MB 3.2 MB/s'), { done: 2.1, total: 5, unit: 'MB', stage: 'Downloading torch' });
  assert.deepEqual(readProgress('step 3 of 12 done'), { done: 3, total: 12, unit: 'done', stage: 'step' });
  assert.equal(readProgress('Built on 2026/11/13 at /srv/app/1/2'), null);
  assert.equal(readProgress('node v22.1/24'), null);
  assert.equal(readProgress('12/11 tests'), null);
  assert.equal(readProgress('done 140%'), null);
  assert.equal(readProgress(''), null);
});

test('finds the ended tasks in a notification', async () => {
  const { endedTasks } = await load();
  const text = 'x <task-notification>\n<task-id>bz1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n</task-notification>' +
    '<task-notification><task-id>bz2</task-id><status>running</status></task-notification>';
  assert.deepEqual(endedTasks(text), [{ taskId: 'bz1', toolUseId: 'toolu_1', status: 'completed', output: '' }]);
  assert.deepEqual(endedTasks('no notification here'), []);
});

test('finds where a background command writes, on every platform', async () => {
  const { outputPathOf } = await load();
  assert.equal(outputPathOf('Command running in background with ID: b1. Output is being written to: /tmp/claude-1000/p/s/tasks/b1.output. You will be notified'), '/tmp/claude-1000/p/s/tasks/b1.output');
  assert.equal(outputPathOf('Output is being written to: C:\\Users\\Jo Smith\\AppData\\Local\\Temp\\tasks\\b1.output'), 'C:\\Users\\Jo Smith\\AppData\\Local\\Temp\\tasks\\b1.output');
  assert.equal(outputPathOf(undefined), '');
});

test('says the figure a person reads beside the bar', async () => {
  const { figure, fill, clock } = await load();
  assert.equal(clock(75_000), '1:15');
  assert.equal(clock(3_725_000), '1:02:05');
  assert.equal(figure({ pct: 38, done: 412, total: 1200, stage: 'capture' }, 40_000), '38% · 412 of 1,200 · capture · 0:40');
  assert.equal(figure({ pct: 90, done: 0, total: 5.9, stage: 'assemble' }, 5_000), '90% · assemble · 0:05');
  assert.equal(figure(null, 9_000), '0:09');
  assert.deepEqual(fill({ done: 3, total: 12 }), { value: 3, max: 12 });
  assert.deepEqual(fill({ pct: 38, done: 1, total: 5 }), { value: 38, max: 100 });
  assert.equal(fill(null), null);
});

test('finds the build\'s step in its plan', async () => {
  const { buildStep, parsePlan } = await load();
  const plan = parsePlan('window.NAQSHA = ' + JSON.stringify({
    meta: { title: 'Ledgerly', status: 'building' },
    steps: [{ id: 'S1', status: 'done' }, { id: 'S2', status: 'doing', title: 'Send job' }, { id: 'S3', status: 'todo' }],
  }) + ';\n');
  assert.deepEqual(buildStep(plan), { title: 'Ledgerly', done: 1, total: 3, step: 'S2 Send job', left: '' }, 'no time left until two steps are measured');
  assert.equal(buildStep({ meta: { status: 'approved' }, steps: [{}] }), null);
  assert.equal(parsePlan('not a plan'), null);
});

test('takes a percent or a count only from a line about progress', async () => {
  const { readProgress } = await load();
  assert.equal(readProgress('All files | 87% coverage'), null);
  assert.equal(readProgress('Coverage: 87.5%'), null);
  assert.equal(readProgress('3 of 12 files skipped'), null);
  assert.equal(readProgress('CPU 45% · memory 2/16'), null);
  assert.deepEqual(readProgress('Receiving objects:  45% (450/1000), 1.2 MiB'), { pct: 45, stage: 'Receiving objects' });
  assert.deepEqual(readProgress('[3/12] Compiling src/app.ts'), { done: 3, total: 12 });
  assert.deepEqual(readProgress('  62%'), { pct: 62 });
});

test('says what a command printed last, without bars or progress lines', async () => {
  const { lastLine } = await load();
  assert.equal(lastLine('Installing deps\nCompiling src/app.ts\n@naqsha-progress {"done":1,"total":2}\n'), 'Compiling src/app.ts');
  assert.equal(lastLine('Building\n███████░░░\n\n'), 'Building');
  assert.equal(lastLine('x'.repeat(80)).length, 60);
  assert.equal(lastLine(''), '');
});

test('says the rate and the time left once a bar has moved for 4 seconds', async () => {
  const { paceOf, sampleOf, figure } = await load();
  let first = sampleOf(null, 10, 100, 0);
  assert.equal(paceOf(first, 20, 100, 2000), null);
  first = sampleOf(first, 60, 100, 5000);
  assert.deepEqual(first, { value: 10, max: 100, at: 0 });
  assert.deepEqual(paceOf(first, 60, 100, 5000), { rate: 10, leftMs: 4000 });
  // A new stage (another total) or a bar going back starts again.
  assert.deepEqual(sampleOf(first, 5, 100, 6000), { value: 5, max: 100, at: 6000 });
  assert.deepEqual(sampleOf(first, 70, 200, 6000), { value: 70, max: 200, at: 6000 });
  assert.equal(figure({ done: 1.2, total: 5, unit: 'MB' }, 3000, { rate: 0.4, leftMs: 9500 }), '1.2 of 5 MB · 0.40 MB/s · ~0:09 left · 0:03');
  assert.equal(figure({ done: 3, total: 12, unit: 'steps' }, 3000, { rate: 1, leftMs: 9000 }), '3 of 12 steps · ~0:09 left · 0:03');
});

test('counts a checklist that refreshes, like a CI run being watched', async () => {
  const { readProgress } = await load();
  const board = jobs => ['Refreshing run status every 3 seconds. Press Ctrl+C to quit.', '', '* main test · 43475251148', '', 'JOBS', ...jobs, ''];
  const log = [
    ...board(['* test (windows-latest, 22) (ID 1)', '* test (ubuntu-latest, 22) (ID 2)', '* test (ubuntu-latest, 20) (ID 3)', '* test (macos-latest, 22) (ID 4)']),
    ...board([
      '✓ test (windows-latest, 22) in 1m23s (ID 1)', '  ✓ Set up job', '  ✓ Run npm test',
      '✓ test (ubuntu-latest, 22) in 58s (ID 2)', 'X test (ubuntu-latest, 20) in 40s (ID 3)', '* test (macos-latest, 22) (ID 4)',
    ]),
  ].join('\n');
  assert.deepEqual(readProgress(log), { done: 3, total: 4, unit: 'jobs', stage: '1 failed' });
  assert.deepEqual(readProgress(log.replace('X test', '✗ test')), { done: 3, total: 4, unit: 'jobs', stage: '1 failed' });
  // Finished and printed again: all done.
  const finished = log + '\n' + board(['✓ a (ID 1)', '✓ b (ID 2)', '✓ c (ID 3)', '✓ d (ID 4)']).join('\n') + '\n' + board(['✓ a (ID 1)', '✓ b (ID 2)', '✓ c (ID 3)', '✓ d (ID 4)']).join('\n');
  assert.deepEqual(readProgress(finished), { done: 4, total: 4, unit: 'jobs' });
});

test('counts a task list with boxes, and ignores a stream of passed tests', async () => {
  const { readProgress } = await load();
  assert.deepEqual(readProgress('Plan\n[x] migrate\n[x] seed\n[ ] build\n[ ] deploy\n'), { done: 2, total: 4, unit: 'items' });
  assert.equal(readProgress('✔ reads lines (1.6ms)\n✔ counts (0.4ms)\n✔ finds tasks (0.3ms)\n'), null);
  // A newer progress line wins over an older list, and the other way round.
  assert.deepEqual(readProgress('[ ] a\n[x] b\nDownloading 45%\n'), { pct: 45, stage: 'Downloading' });
  assert.deepEqual(readProgress('Downloading 45%\n[ ] a\n[x] b\n'), { done: 1, total: 2, unit: 'items' });
});

test('reads a monitor\'s events and where task output goes', async () => {
  const { monitorEvents, endedTasks } = await load();
  // As Claude Code sends them: one notification per event, then an end notice.
  const event = n => `<task-notification>\n<task-id>bdegi5lkh</task-id>\n<summary>Monitor event: "inbox"</summary>\n<event>read message ${n} of 40</event>\nIf this event is something the user would act on now, send a PushNotification.\n</task-notification>`;
  assert.deepEqual(monitorEvents(event(3)), [{ taskId: 'bdegi5lkh', event: 'read message 3 of 40' }]);
  assert.deepEqual(endedTasks(event(3)), []);
  const end = '<task-notification>\n<task-id>bdegi5lkh</task-id>\n<tool-use-id>toolu_01</tool-use-id>\n<output-file>/tmp/claude-1000/p/s/tasks/bdegi5lkh.output</output-file>\n<status>completed</status>\n<summary>Monitor "inbox" stream ended</summary>\n</task-notification>';
  assert.deepEqual(endedTasks(end), [{ taskId: 'bdegi5lkh', toolUseId: 'toolu_01', status: 'completed', output: '/tmp/claude-1000/p/s/tasks/bdegi5lkh.output' }]);
  assert.deepEqual(monitorEvents(end), []);
});

test('reads a wait with a deadline', async () => {
  const { readProgress, fill } = await load();
  const p = readProgress('@naqsha-progress {"stage":"Waiting for your answers on the page","deadline":1800000000000}\n');
  assert.deepEqual(p, { stage: 'Waiting for your answers on the page', deadline: 1800000000000 });
  assert.equal(fill(p), null);
});

test('counts a plan\'s answers, a task list and tokens', async () => {
  const { planProgress, taskFigure, tokens } = await load();
  assert.deepEqual(planProgress({
    meta: { title: 'Ledgerly', status: 'draft' },
    questions: [{ status: 'answered' }, { status: 'open' }, { status: 'answered' }],
    decisions: [{ status: 'decided' }, { status: 'open' }],
  }), { title: 'Ledgerly', answered: 2, questions: 3, decided: 1, decisions: 2 });
  assert.equal(planProgress({ meta: { status: 'approved' } }), null);
  assert.equal(planProgress({ meta: { kind: 'demo', status: 'draft' } }), null);
  const list = [
    { id: '1', subject: 'Write tests', status: 'completed' },
    { id: '2', subject: 'Build the job', status: 'in_progress', activeForm: 'Building the job' },
    { id: '3', subject: 'Old', status: 'deleted' },
    { id: '4', subject: 'Review', status: 'pending' },
  ];
  assert.deepEqual(taskFigure(list), { done: 1, total: 3, now: 'Building the job' });
  assert.equal(taskFigure([{ id: '1', subject: 'a', status: 'completed' }]), null);
  assert.equal(taskFigure([]), null);
  assert.equal(tokens(182_400), '182k');
  assert.equal(tokens(1_000_000), '1M');
  assert.equal(tokens(1_250_000), '1.3M');
  assert.equal(tokens(900), '900');
});

test('a build agent is put to its step and role, from its description', async () => {
  const { agentStep } = await import('../hooks/progress-read.mjs');
  assert.deepEqual(agentStep('Orion · build S5'), { step: 'S5', role: 'build' });
  assert.deepEqual(agentStep('Iris · review S14 (part 2)'), { step: 'S14', role: 'review' });
  assert.deepEqual(agentStep('Theia · build S9 (review fixes)'), { step: 'S9', role: 'build' }, 'fixes are building');
  assert.deepEqual(agentStep('Vega · S20 rename, continue'), { step: 'S20', role: 'build' });
  assert.equal(agentStep('Selene · finish review'), null, 'the finish belongs to no step');
  assert.equal(agentStep('Explore the S3 folder'), null, 'not one of naqsha\'s agents');
});

test('device, emulator and browser commands are told apart from the rest', async () => {
  const { isDevice } = await import('../hooks/progress-read.mjs');
  for (const c of ['./gradlew connectedDebugAndroidTest', 'adb -s emulator-5554 install app.apk', 'maestro test flows/', 'npx playwright test', 'xcrun simctl boot X'])
    assert.ok(isDevice(c), c);
  for (const c of ['./gradlew test', 'npm test', 'git status', 'grep -r adbc src']) assert.ok(!isDevice(c), c);
});

test("a step's meter adds active time once, and each kind on its own", async () => {
  const { meterAdd, meterText, limitLevel, minutes } = await import('../hooks/progress-read.mjs');
  let m = meterAdd(null, ['build', 'device'], 30 * 60000);
  m = meterAdd(m, ['review'], 14 * 60000);
  m = meterAdd(m, [], 99 * 60000);
  assert.equal(m.active, 44 * 60000, 'build and device at once count once');
  assert.equal(meterText(m), '44m active · build 30m · review 14m · device 30m');
  assert.equal(minutes(125 * 60000), '2h 05m');
  assert.equal(limitLevel(119 * 60000, 120), 0);
  assert.equal(limitLevel(125 * 60000, 120), 1);
  assert.equal(limitLevel(250 * 60000, 120), 2, 'keep going asks again a limit later');
  assert.equal(limitLevel(999 * 60000, 0), 0, 'a limit of 0 is off');
});

test('the answer Claude gets names the step, the time and what to do', async () => {
  const { limitAnswer, meterAdd } = await import('../hooks/progress-read.mjs');
  const m = meterAdd(null, ['build'], 125 * 60000);
  assert.match(limitAnswer('keep', 'S14', 'On-phone reading', m, 120), /^naqsha: S14 \(On-phone reading\) has run 2h 05m active · build 2h 05m, past the 2h 00m step limit\. The user pressed: keep going/);
  assert.match(limitAnswer('review', 'S14', 'x', m, 120), /end this step's review after the round in progress.*security and correctness stay blocking/);
  assert.match(limitAnswer('split', 'S14', 'x', m, 120), /move the rest of the step to a later step.*changelog as the user's decision/);
});

test("the time left comes from the build's own measured steps", async () => {
  const { timeLeft } = await load();
  const steps = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map((id, i) => ({ id, status: i < 4 ? 'done' : 'todo' }));
  const cost = { steps: { S1: { minutes: 40 }, S2: { minutes: 60 }, S3: { minutes: 90 }, S4: { minutes: 120 } } };
  assert.equal(timeLeft({ steps, cost }), '2–4 h left', 'two steps at 60 to 120 min');
  assert.equal(timeLeft({ steps, cost: { steps: { S1: { minutes: 20 }, S2: { minutes: 30 } } } }), '40–60 min left');
  assert.equal(timeLeft({ steps, cost: { steps: { S1: { minutes: 30 }, S2: { minutes: 75 } } } }), '60 min–2.5 h left');
  assert.equal(timeLeft({ steps, cost: { steps: { S1: { minutes: 20 } } } }), '', 'one measured step says nothing');
});
