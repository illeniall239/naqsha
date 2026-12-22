'use strict';
// Runs the page server as Claude does: start, the user sends, wait collects.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { checkSubmission } = require('../scripts/serve.js');

const SERVE = path.join(__dirname, '..', 'scripts', 'serve.js');

function planDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'naqsha-serve-')));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>page</title>');
  fs.writeFileSync(path.join(dir, 'plan.js'), 'window.NAQSHA = {"meta":{}};\n');
  t.after(() => execFileSync('node', [SERVE, 'stop', dir]));
  return dir;
}

const start = dir => JSON.parse(execFileSync('node', [SERVE, 'start', dir], { encoding: 'utf8' }));

function post(base, body, headers = {}) {
  return fetch(new URL('submit' + base.search, base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base.origin, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('the page and plan are served only with the key, from localhost', async t => {
  const dir = planDir(t);
  const { url, started } = start(dir);
  assert.equal(started, true);
  const base = new URL(url);
  assert.equal(base.hostname, '127.0.0.1');

  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await (await fetch(new URL('plan.js' + base.search, base))).text(), /NAQSHA/);
  assert.equal((await fetch(new URL('guide.js' + base.search, base))).status, 404, 'a plan folder has no guide yet');
  fs.writeFileSync(path.join(dir, 'guide.js'), 'window.NAQSHA_GUIDE = {};\n');
  assert.match(await (await fetch(new URL('guide.js' + base.search, base))).text(), /NAQSHA_GUIDE/, 'the learn page reads guide.js');
  fs.writeFileSync(path.join(dir, 'review.js'), 'window.NAQSHA_REVIEW = {};\n');
  assert.match(await (await fetch(new URL('review.js' + base.search, base))).text(), /NAQSHA_REVIEW/, 'the review page reads review.js');

  // A demo's renders: video, images and captions from renders/, with ranges for seeking.
  fs.mkdirSync(path.join(dir, 'renders'));
  fs.writeFileSync(path.join(dir, 'renders', 'demo-16x9.mp4'), Buffer.from('0123456789'));
  fs.writeFileSync(path.join(dir, 'renders', 'notes.txt'), 'x');
  const video = await fetch(new URL('renders/demo-16x9.mp4' + base.search, base));
  assert.equal(video.status, 200);
  assert.equal(video.headers.get('content-type'), 'video/mp4');
  assert.equal(video.headers.get('accept-ranges'), 'bytes');
  const part = await fetch(new URL('renders/demo-16x9.mp4' + base.search, base), { headers: { Range: 'bytes=2-5' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(await part.text(), '2345');
  assert.equal((await fetch(new URL('renders/demo-16x9.mp4' + base.search, base), { headers: { Range: 'bytes=20-' } })).status, 416);
  assert.equal((await fetch(new URL('renders/notes.txt' + base.search, base))).status, 404, 'only media types');
  assert.equal((await fetch(new URL('renders/..%2fplan.js' + base.search, base))).status, 404);
  assert.equal((await fetch(base.origin + '/renders/demo-16x9.mp4')).status, 403, 'renders need the key too');
  assert.match((await fetch(url)).headers.get('content-security-policy'), /media-src 'self'/);

  assert.equal((await fetch(base.origin + '/')).status, 403, 'no key');
  assert.equal((await fetch(base.origin + '/?key=wrong')).status, 403, 'wrong key');
  assert.equal((await fetch(new URL('server.json' + base.search, base))).status, 404, 'only the page and plan');
  assert.equal((await fetch(new URL('..%2fetc%2fpasswd' + base.search, base))).status, 404);
  // A rebinding attack arrives with the attacker's host name.
  // (fetch won't send a Host header of our choosing, so Node's http client does.)
  const rebound = await new Promise((resolve, reject) => {
    require('http').get({ host: base.hostname, port: base.port, path: base.pathname + base.search, headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(rebound, 403);
});

test('a restarted server keeps its port and key, so the open tab reconnects', async t => {
  const dir = planDir(t);
  const first = start(dir);
  assert.equal(start(dir).started, false, 'reused while running');
  execFileSync('node', [SERVE, 'stop', dir]);
  await new Promise(r => setTimeout(r, 200));
  const second = start(dir);
  assert.equal(second.started, true);
  assert.equal(second.url, first.url);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /server\.json/);
  // Windows has no permission bits; there the user's profile keeps the folder theirs.
  if (process.platform !== 'win32') assert.equal((fs.statSync(path.join(dir, 'server.json')).mode & 0o077), 0, 'key file is private');
});

test('what the user sends reaches wait, oldest first, once', async t => {
  const dir = planDir(t);
  const base = new URL(start(dir).url);

  const waiter = spawn('node', [SERVE, 'wait', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  waiter.stdout.on('data', c => { out += c; });
  const exited = new Promise(r => waiter.on('exit', r));

  const r = await post(base, {
    answers: [{ id: 'Q1', choice: ['Under 100'], text: '', note: 'mostly at month end' }],
    comments: [{ section: 'architecture', text: 'Why a queue?' }],
    message: 'looks close',
  });
  assert.equal(r.status, 200);
  assert.equal(await exited, 0);
  const sent = JSON.parse(out);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].answers, [{ id: 'Q1', choice: ['Under 100'], text: '', note: 'mostly at month end' }]);
  assert.equal(sent[0].comments[0].text, 'Why a queue?');
  assert.equal(sent[0].message, 'looks close');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'inbox')), [], 'collected once');

  // Sent while nobody waits: kept for the next wait.
  await post(base, { message: 'first' });
  await post(base, { message: 'second' });
  const later = JSON.parse(execFileSync('node', [SERVE, 'wait', dir], { encoding: 'utf8' }));
  assert.deepEqual(later.map(s => s.message), ['first', 'second']);
});

test('wait gives up after its time limit and says so', t => {
  const dir = planDir(t);
  start(dir);
  let err;
  try { execFileSync('node', [SERVE, 'wait', dir, '--minutes', '0.01'], { encoding: 'utf8' }); } catch (e) { err = e; }
  assert.equal(err.status, 2);
  assert.match(err.stdout, /Nothing sent yet/);
});

test('bad submissions are refused', async t => {
  const dir = planDir(t);
  const base = new URL(start(dir).url);
  assert.equal((await post(base, '{nope')).status, 400);
  assert.equal((await post(base, {})).status, 400, 'nothing to send');
  assert.equal((await post(base, { message: 'hi' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(base, { message: 'x'.repeat(600 * 1024) })).status, 413);

  assert.match(checkSubmission([]), /JSON object/);
  assert.match(checkSubmission({ answers: [{ id: 'q1' }] }), /id like Q1/);
  assert.match(checkSubmission({ answers: [{ id: 'Q1', choice: 'A' }] }), /isn't text/);
  assert.match(checkSubmission({ answers: [{ id: 'Q1', note: 'x'.repeat(20001) }] }), /longer than/);
  assert.match(checkSubmission({ comments: [{ section: '../x', text: 'hi' }] }), /section/);
  assert.match(checkSubmission({ comments: [{ section: '1screen', text: 'hi' }] }), /section/);
  assert.equal(checkSubmission({ comments: [{ section: 'screenSC2', text: 'tighter list rows' }] }), null, 'a comment on one screen of a design');
  assert.match(checkSubmission({ comments: [{ section: 'risks', text: '  ' }] }), /some text/);
  assert.equal(checkSubmission({ answers: [{ id: 'D12', choice: ['A'] }] }), null);
  // An id Claude gave a follow-up (Q12b) can't make the page refuse the whole send.
  assert.equal(checkSubmission({ answers: [{ id: 'Q12b', choice: ['Yes'] }] }), null);
  assert.match(checkSubmission({ answers: [{ id: 'Q 1' }] }), /id like Q1/);
  assert.match(checkSubmission({ answers: [{ id: '../Q1' }] }), /id like Q1/);
  // A note alone is an answer the user wrote.
  assert.equal(checkSubmission({ answers: [{ id: 'Q2', choice: [], text: '', note: 'only on weekdays' }] }), null);
  assert.deepEqual(fs.readdirSync(dir).filter(f => f === 'inbox'), [], 'nothing refused was stored');
});

test('a step\'s proof is served from evidence/, and recordings stay out of git', async t => {
  const dir = planDir(t);
  const base = new URL(start(dir).url);
  fs.mkdirSync(path.join(dir, 'evidence', 'S3'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'evidence', 'S3', 'empty.png'), 'png bytes');
  fs.writeFileSync(path.join(dir, 'evidence', 'S3', 'notes.txt'), 'not proof');
  const get = p => fetch(new URL(p + base.search, base));
  const png = await get('evidence/S3/empty.png');
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal((await get('evidence/S3/notes.txt')).status, 404, 'images and video only');
  assert.equal((await get('evidence/S3/missing.png')).status, 404);
  assert.equal((await get('evidence/S3/%2e%2e%2f%2e%2e%2fplan.js')).status, 404, 'no way out of the step\'s folder');
  assert.equal((await fetch(new URL('evidence/S3/empty.png', base))).status, 403, 'not without the key');
  const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  assert.match(ignore, /^evidence\/\*\*\/\*\.mp4$/m);
  assert.match(ignore, /^server\.json$/m);
  assert.match(ignore, /^shots\/$/m, 'a design\'s shots are made again from plan.js');
});

test('wait records each answer in plan.js as the user chose it, and the page hears whether anyone waits', async t => {
  const dir = planDir(t);
  fs.writeFileSync(path.join(dir, 'plan.js'), `window.NAQSHA = ${JSON.stringify({
    meta: { slug: 'x' }, changelog: [],
    questions: [{ id: 'Q1', status: 'open', options: ['One', 'Three'] }, { id: 'Q2', status: 'answered', answer: { choice: ['A'] } }],
    decisions: [{ id: 'D1', status: 'open', recommendation: 'Postmark' }, { id: 'D2', status: 'open' }, { id: 'D3', status: 'open', recommendation: 'X' }],
  })};\n`);
  const base = new URL(start(dir).url);
  assert.equal((await (await post(base, { message: 'nobody is waiting' })).json()).waiting, false);
  fs.rmSync(path.join(dir, 'inbox'), { recursive: true });

  const waiter = spawn('node', [SERVE, 'wait', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  waiter.stdout.on('data', c => { out += c; });
  const exited = new Promise(r => waiter.on('exit', r));
  for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'inbox', 'wait.pid')); i++) await new Promise(r => setTimeout(r, 50));
  const r = await post(base, { answers: [
    { id: 'Q1', choice: ['Three'], text: '', note: '' },
    { id: 'Q2', choice: ['B'], text: '', note: '' },
    { id: 'D1', choice: ['Postmark'], text: '', note: 'cheap enough' },
    { id: 'D2', choice: [], text: '', note: 'which is cheaper?' },
    { id: 'D3', choice: ['X'], text: 'my own way', note: '' },
  ] });
  assert.equal((await r.json()).waiting, true);
  assert.equal(await exited, 0);
  const [sent] = JSON.parse(out);
  assert.deepEqual(sent.recorded, ['Q1', 'D1', 'D3']);
  assert.deepEqual(sent.notRecorded.map(n => n.id), ['Q2', 'D2']);
  assert.match(sent.notRecorded[0].why, /already answered/);
  assert.match(sent.notRecorded[1].why, /only a note/);
  const plan = require('../scripts/plan-file.js').readPlan(path.join(dir, 'plan.js'));
  assert.deepEqual(plan.questions[0], { id: 'Q1', status: 'answered', options: ['One', 'Three'], answer: { choice: ['Three'], text: '', note: '' } });
  assert.deepEqual(plan.questions[1].answer, { choice: ['A'] }, 'an answered question is never changed');
  assert.deepEqual([plan.decisions[0].choice, plan.decisions[0].decidedBy, plan.decisions[0].note], ['Postmark', 'user accepted recommendation', 'cheap enough']);
  assert.equal(plan.decisions[1].status, 'open');
  assert.deepEqual([plan.decisions[2].choice, plan.decisions[2].decidedBy], ['my own way', 'user'], 'their own words win over a picked option');
  assert.match(plan.changelog[0].change, /Answered on the page: Q1, D1, D3/);
  assert.equal(fs.existsSync(path.join(dir, 'inbox', 'wait.pid')), false, 'wait forgets itself when it exits');
});
