// What the user sends from a page: collected once, recorded in plan.js as they
// chose it, and handed to Claude. Shared by `serve.js wait` and the hook, so a
// send reaches Claude whether or not a wait is running.
'use strict';

const fs = require('fs');
const path = require('path');
const { readPlan, writePlan } = require('./plan-file.js');

const INBOX = 'inbox';
// A running wait leaves its pid here, so the hook knows it will collect.
const WAITING = 'wait.pid';

const list = x => (Array.isArray(x) ? x : []);
const clean = s => (typeof s === 'string' ? s.trim() : '');

// Everything in the inbox, oldest first, each taken once: a file is renamed
// before it's read, so a wait and the hook never both deliver it.
function take(dir) {
  const inbox = path.join(dir, INBOX);
  let files;
  try { files = fs.readdirSync(inbox).filter(f => f.endsWith('.json')).sort(); } catch { return []; }
  const sent = [];
  for (const f of files) {
    const claimed = path.join(inbox, `${f}.${process.pid}.taken`);
    try { fs.renameSync(path.join(inbox, f), claimed); } catch { continue; } // someone else took it
    try { sent.push(JSON.parse(fs.readFileSync(claimed, 'utf8'))); } catch { /* unreadable: dropped */ }
    fs.rmSync(claimed, { force: true });
  }
  return sent;
}

function pending(dir) {
  try { return fs.readdirSync(path.join(dir, INBOX)).some(f => f.endsWith('.json')); } catch { return false; }
}

function markWaiting(dir) {
  fs.mkdirSync(path.join(dir, INBOX), { recursive: true });
  fs.writeFileSync(path.join(dir, INBOX, WAITING), String(process.pid));
}

function unmarkWaiting(dir) {
  try {
    if (fs.readFileSync(path.join(dir, INBOX, WAITING), 'utf8').trim() === String(process.pid)) fs.rmSync(path.join(dir, INBOX, WAITING), { force: true });
  } catch { /* not ours, or gone */ }
}

// Whether a wait is running for this folder now.
function waiting(dir) {
  let pid;
  try { pid = Number(fs.readFileSync(path.join(dir, INBOX, WAITING), 'utf8').trim()); } catch { return false; }
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Each answer goes on its open question or decision, exactly as the user gave it,
// so nothing they picked depends on Claude copying it over. What can't be recorded
// (an id that isn't open, a decision with only a note) is said, for Claude to handle.
function record(dir, sent) {
  const file = path.join(dir, 'plan.js');
  const result = { recorded: [], notRecorded: [] };
  const answers = sent.flatMap(e => list(e.answers));
  if (!answers.length || !fs.existsSync(file)) return result;
  let plan;
  try { plan = readPlan(file); } catch (e) {
    result.notRecorded = answers.map(a => ({ id: a.id, why: `plan.js could not be read (${e.message}); record it yourself` }));
    return result;
  }
  // The latest answer to an id wins: the user changed their mind before Claude read it.
  const last = new Map(answers.map(a => [a.id, a]));
  for (const [id, a] of last) {
    const choice = list(a.choice).map(clean).filter(Boolean);
    const text = clean(a.text);
    const note = clean(a.note);
    const q = list(plan.questions).find(x => x && x.id === id);
    const d = !q && list(plan.decisions).find(x => x && x.id === id);
    if (q && q.status !== 'answered') {
      q.answer = { choice, text, note };
      q.status = 'answered';
      result.recorded.push(id);
    } else if (d && d.status !== 'decided') {
      const pick = text || choice[0];
      if (!pick) { result.notRecorded.push({ id, why: 'only a note, no choice: read it and answer it, or ask a follow-up' }); continue; }
      d.choice = pick;
      d.decidedBy = !text && pick === d.recommendation ? 'user accepted recommendation' : 'user';
      if (note) d.note = note;
      d.status = 'decided';
      result.recorded.push(id);
    } else {
      result.notRecorded.push({ id, why: q || d ? 'already answered: treat this as a change, as a follow-up' : 'no such question or decision in plan.js' });
    }
  }
  if (result.recorded.length) {
    const day = new Date().toISOString().slice(0, 10);
    if (plan.meta) plan.meta.updated = day;
    if (Array.isArray(plan.changelog)) plan.changelog.push({ date: day, change: `Answered on the page: ${result.recorded.join(', ')}`, by: 'user' });
    writePlan(file, plan);
  }
  return result;
}

// Collects and records, and notes on each submission what was recorded.
function collect(dir) {
  const sent = take(dir);
  if (!sent.length) return sent;
  const r = record(dir, sent);
  for (const e of sent) {
    const ids = new Set(list(e.answers).map(a => a.id));
    e.recorded = r.recorded.filter(id => ids.has(id));
    const not = r.notRecorded.filter(n => ids.has(n.id));
    if (not.length) e.notRecorded = not;
  }
  return sent;
}

module.exports = { take, pending, collect, record, waiting, markWaiting, unmarkWaiting, INBOX, WAITING };
