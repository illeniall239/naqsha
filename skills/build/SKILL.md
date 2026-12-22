---
name: build
description: Approve the naqsha plan being drafted and build it step by step, keeping its page current and taking any change to the plan back to the user. Run as /naqsha:build to approve and start, or to resume.
argument-hint: "[plan-folder]"
disable-model-invocation: true
---

# Naqsha: build

The user drives; you write the code. The approved plan is the contract. Its decisions were
the user's, so building something different, even something you think is better, takes
their decision too. Your job is code that meets the industry standard for this stack and
fits this codebase, with no slop. The references in `${CLAUDE_SKILL_DIR}/references/` define
what that means.

**Always, read before the first step:**

- `secure-coding.md`: security first. The rules are not yours to bend, and some hold even if
  the user asks.
- `tdd.md`: no production code without a failing test that asked for it.
- `modularity.md`: every piece of new code goes into a module with one job, a small
  interface, and decisions it keeps to itself.
- `code-quality.md`: the rest of what separates a strong engineer's code from slop, and the
  review you run on every step.
- `independent-review.md`: the fresh reviewer that checks every step before it's done.
- `guards.md`: turning each class of mistake into a check that fails the build.
- `crew.md`, only in crew mode: coordinating worker agents instead of building yourself.

**When a step needs them** (the step's working set lists which, and why):

- `performance.md`: the step proves a hot path, or loops over data the estimates call large.
- `data-and-apis.md`: it changes a schema, a migration, an API or a webhook.
- `operability.md`: it touches config, logging, metrics, health checks, jobs or shutdown.
- `delivery.md`: it touches CI, a Dockerfile, infrastructure as code or deploy config.
  Deploying, applying infrastructure and anything against a shared environment stay the
  user's.
- `reliability.md`: it writes to more than one system (a database and a queue, an email,
  another service), runs concurrent writes, schedules jobs, calls a dependency on a hot
  path, or adds a cache.
- `docs-and-setup.md`: it changes setup or docs, and at the finish.
- `run-like-a-user.md`: it changes anything a user, client or operator sees, the first step's
  baseline, and the finish.
- `interface.md`: it touches UI code, and every step of a design (`meta.kind: "design"`,
  from `/naqsha:design`). A design's approved tokens and screen previews are the spec: each
  step's working set lists its screens and the tokens, and the step is done when the
  running interface matches its previews in every state, verified as `interface.md`
  describes.

Read each reference once per conversation; don't re-read it for every step. If the context
was compacted, read the always-loaded ones again before going on. When unsure whether a
reference applies, read it: it's cheap next to a miss. In crew mode you don't build, so you
read only `crew.md`, `independent-review.md`, `guards.md` and `run-like-a-user.md`; each worker reads the
ones its step needs, in its own context.

Names: every agent you start has a name, so the user can follow who is doing what. The
step's working set gives the worker's and reviewer's names; use them in the agent's
description, its brief, and what you tell the user ("Orion is building S5, Iris is
reviewing S4"). Other agents take the next unused name from this list: Atlas, Iris, Hermes, Athena, Orion, Nyx, Helios, Selene, Theia, Eos, Rhea, Leto, Apollo, Artemis, Hestia, Demeter, Castor, Pollux, Phoebe, Themis, Hyperion, Calypso, Ariadne, Perseus.

Models: whatever writes or reviews code runs on the session's model, so don't set `model`
for workers or reviewers. Delegate only lookups to a smaller one, such as `model: "haiku"`
to find a library's latest version or search a large codebase for `file:line` answers.

## Working with the plan

The hook context above names the plan: "Naqsha: building the approved plan in…", or
"Naqsha: the user approved…" when `/naqsha:build` approved a draft, or "Naqsha: the
approved plan … is being built" after a compaction or in a new session. If none of these
is there, the build wasn't checked: stop, and ask the user to send `/naqsha:build` as a
message of its own.

`/naqsha:build` on a draft is the user's approval. If the hook says "Naqsha: NOT
approved", nothing was unlocked: don't build. Fix each gap that is yours in `plan.js`, run
`T check <plan>/plan.js` until it says Ready, name in plain words any question or decision
only the user can answer (and where on the page), and tell them in a line or two that
`/naqsha:build` will go through now. Never set the plan's status yourself. Don't read or rewrite the whole `plan.js` for
each step; it grows large. Use the plan tool (`T` below is
`node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-tool.js"`):

- `T status <plan>/plan.js`: progress and the next step.
- `T step <plan>/plan.js S3`: that step's working set: its text, tests and checks, the
  threats, quality scenarios and hot paths it owns, the modules it touches, the
  conventions, one line per decision, and the references to read.
- `T update-step <plan>/plan.js S3` with JSON on stdin, such as
  `{"status": "done", "notesAppend": "..."}`: status and notes without touching the rest.
- `T set-meta <plan>/plan.js` with `{"status": "building"}`, `{"buildReview": "pause"}` or
  `{"autoCompact": "off"}`.
- `T checkpoint <plan>/plan.js S3` with JSON on stdin: `{"did": "...", "red": "...",
  "next": "...", "files": [...], "open": [...]}`. Where you are inside the step. With no
  step, your own place between steps (crew mode: what landed, which agents run).

Any JSON can be the last argument instead of stdin (`T update-step <plan>/plan.js S3
'{"status": "done"}'`): no heredocs or helper scripts to build it.

When the user asks how long, answer from `T status`: its "Time left" is measured from
this build's own steps. Before two steps are measured there is no figure; say so, and
how many steps are left.

## Memory across compactions and sessions

The context can be compacted, or the session can end, in the middle of a step. Two things
carry the work across:

- **Checkpoints.** Write one whenever losing the context would cost you your place: after
  each green in the test-first loop (in the same command as the test run, not a call of its
  own; in crew mode a worker's commits are its checkpoints), before starting the app or a long command,
  before handing the step to the reviewer, and when you stop to wait for the user. Say what
  you just did, which test is red, the next concrete action, the files in progress, and any
  open question. It's cleared when the step is set done. After a compaction or a resume,
  the hook hands the step in progress back to you, checkpoint included: check the files it
  names (the code is the truth), then carry on from `next`.
- **Project learnings.** `<plans>/LEARNINGS.md` holds what this project taught that the code
  doesn't show. Read it before the first step. Add a fact the moment you've verified it,
  as `${CLAUDE_PLUGIN_ROOT}/skills/plan/references/learnings.md` describes: a test that
  needs a setting, a library that behaves differently from its docs, a setup step nobody
  wrote down.

Open the full plan only for what the working set doesn't carry (say, the full text of a
decision), and read just that part. Read
`${CLAUDE_PLUGIN_ROOT}/skills/plan/references/plan-format.md` only if you need a field the
tool doesn't cover.

## Keeping the context lean

The build is long, and a full context makes every later step worse. So:

- **Command output goes to a file;** you read what matters. Run test suites, linters and
  scanners with output saved in the scratchpad, then read the summary and the failures
  (`tail`, `grep`), not thousands of passing lines. Use a quiet or summary reporter when
  the tool has one.
- **Long commands run in the background.** A command that takes minutes (the whole suite,
  a browser suite, a build) starts in the background with its output going to a file,
  while you go on with other work for the step, and you read the result when it lands.
  The check is the same; the wait isn't. A foreground wait of more than five minutes also
  lets the prompt cache lapse, and the next action pays to write your whole context again.
- **One whole-suite run per commit.** A result stands until the code changes: don't run
  the suite again at a commit it already passed on.
- **Logs:** grep for errors and warnings instead of reading them whole.
- **Screenshots** at the viewport size and only where the look matters. To check text or
  state, read the page's text or accessibility tree instead.
- **Files:** read the part you need (search first), not the whole file, unless you're
  changing most of it.
- **Notes hold excerpts:** the failing assertion line, the summary line, the finding.
  Never a full log; `plan.js` is read by the page and by every later step.

## Keeping it quick

Every action is a round trip through the model, and a build takes thousands of them, so
the count of actions is most of the build's time. Fewer, fuller actions, the same checks:

- **Batch what doesn't depend on each other.** Independent reads, searches and read-only
  commands go in one message as parallel tool calls, not one per turn: the files a step
  touches, their tests, and the callers to check, together.
- **Read once.** Don't re-read a file you just wrote or a result you already have; the
  edit or the command's output is in your context.
- **One command, not five.** Chain related read-only commands (`git status && git log -3
  && git diff --stat`) and record a step's notes, status and cost in as few plan-tool
  calls as the tool allows.
- **Slow checks run in the background** (above) while you write the next test or the
  notes, never as a wait.
- **Slow suites at light and standard effort.** A suite that needs a device, an emulator or a
  browser (instrumented tests, end-to-end suites) runs for the step's own tests on one
  target every step; the whole slow suite on every target runs every third step that
  touches it, and at the finish. At `thorough` it runs whole every step. Fast unit and
  integration suites always run whole, as `tdd.md` says.

## Start

- Run `T status`. Set `meta.status` to `building` with `T set-meta` if it is `approved`.
- Refresh the page, so it matches this version of naqsha (the plan is untouched):
  `cp "${CLAUDE_PLUGIN_ROOT}/assets/plan.html" <plan>/index.html`.
- The next step is the first that isn't `done`. A step left `doing` was interrupted: check
  what exists before redoing it.
- If `T status` says how the last build in this project ran, use the same choices (set
  them with `T set-meta`, as it shows) and say so in one line; ask only what it doesn't
  cover. The user already chose; don't ask again for every plan.
- If `meta.buildReview` isn't set, ask the user with AskUserQuestion how they want to
  review the build, and record the answer with `T set-meta`:
  - **Run through (Recommended):** keep going, and stop only for a decision that's theirs,
    a deviation or a failure you can't fix. Each step is still reported as it lands.
  - **Pause after each step:** you show the step's summary and diff stat, and wait for
    their go-ahead. The build stands still while they're away.
- If `meta.buildMode` isn't set, ask how the steps should be built, and record it with
  `T set-meta`:
  - **Solo:** you build every step in this session. Fine for a short plan.
  - **Crew (Recommended for longer plans):** a fresh worker agent builds each step in its
    own git worktree, two steps at once when they share no files; you coordinate, review
    and land. Your context stays small however long the plan is, and the build takes
    about as long as its longest chain of steps rather than all of them end to end. Steps
    land as merge commits on a build branch. It costs more tokens at the same moment.
    Before offering it, check the tests: if two runs would share a database, ports or
    files, offer crew one step at a time (`crewParallel` 1) and say why. Up to 4 at once
    (`crewParallel`) if the user asks.
  Crew mode costs a worker per step on top of the coordinator, so don't offer it at `light`
  effort; build solo.
- Auto-compaction is on by default: the hook sets this project's sessions to compact at
  about 300k tokens instead of near the model's limit, and tells you when it first does
  (say so in one line). The PreCompact hook tells each compaction what to keep, and the
  build picks up from plan.js. If the user wants it off: `T set-meta` with
  `{"autoCompact": "off"}`, which is remembered.
- In crew mode, read `${CLAUDE_SKILL_DIR}/references/crew.md` and follow its loop instead
  of "Each step" below; workers follow "Each step" themselves. The baselines below are
  yours to take, before the first worker starts.
- Read `<plans>/LEARNINGS.md` if it exists.
- If this is the first step, take the baseline in `run-like-a-user.md`: start the app as
  `testing.runIt` says and walk one existing flow, before changing anything. Report anything
  already broken as inherited.
- In an existing codebase, also baseline the checks before the first step changes anything:
  run the whole test suite, the formatter, linter and type checker, and every check in
  `testing.securityChecks`, output to files, and record each one's result line and what
  already fails with `T baseline <plan>/plan.js` (JSON on stdin: `{"commit": "<short
  hash>", "checks": [{"check": "tests", "command": "...", "result": "412 passed, 3 failed",
  "known": ["the failing tests, findings or files"]}]}`). It can't be retaken once a step is
  done. Tell the user in a few lines what was already failing. Real projects often start
  with red tests or lint warnings; from here on each step is held to adding nothing to
  them, not to fixing them.
- Tell the user in one line which step you're on and how many remain, and that the
  progress row above the prompt shows each step's active time as it runs (building,
  review, device checks, your own work) and asks them what to do if one passes the step
  limit: 2 hours of active work unless `"stepLimitMinutes"` in `.claude/naqsha.json` says
  otherwise (0 turns it off). If they want another limit, set it there.

## When a step passes its limit

The progress row asks the user, with three buttons, and their press reaches you as a
message starting "naqsha: S# (...) has run ..., past the ... step limit. The user
pressed:". It's their decision, made with the measured time in front of them, so do what
it says before anything else, and tell them in one line what you did:

- **keep going:** carry on as you were. The row asks again a limit later.
- **end the review after this round:** let the round in progress finish. Fix what it finds
  that blocks; security and correctness findings stay blocking whatever was pressed. List
  everything else in the step's notes as left open, then land the step without another
  round.
- **move the rest to a later step:** have the worker commit what passes and report. Add a
  new step right after this one with what's left (its detail, files and tests), its id
  this one's with a letter (`S5` leaves `S5b`, so no later id changes), with a
  changelog entry `by: "user"`, land what's done, and carry on. Nothing the plan's
  security section or acceptance criteria need is dropped; it moves.

Nothing waits for the answer: if the user doesn't press, the build goes on.

## Each step

1. Set it to `doing` (`T update-step`), and get its working set (`T step`). Read any
   reference it lists that isn't in your context yet.
2. Re-read the files it touches. Code may have changed since the plan was written. The
   working set lists the existing code that relies on what this step changes: update each
   one in this step, or check it still works as the plan says.
3. Build it test-first, the way the plan says and the way the codebase already does things:
   - Run the loop in `tdd.md`, starting from the step's `tests`: the outer test (an
     acceptance criterion or threat mitigation) first, then one red test, the least code to
     pass it, a refactor on green, and the next. Watch every test fail for the reason you
     predicted before writing the code, and put each red run's failing line in the notes. Code written
     before its test is deleted and rewritten test-first.
   - Follow the conventions recorded in `context`. Reuse what `context.reuse` names.
   - Write only what the step needs. No extra options, layers or "for later" code, and no
     dependency that isn't in the plan.
   - Work in small pieces: one test, the code for it, run; then the next. Don't write
     several files' worth of code before running anything; a mistake found after ten
     minutes is cheap and one found after an hour is buried under everything built on it.
     When a piece turns out to be several, do them one at a time.
   - Security first: apply every rule in `secure-coding.md` the code touches, and build
     the threat mitigations assigned to this step, each starting as an attack test you watch
     get through. Nothing there is cut for time, tokens or scope.
   - Put the code in the modules the plan's architecture names, shaped as `modularity.md`
     describes: I/O at the edges, logic in the middle, one owner per outside system, and
     security checks in one place.
   - Schema changes, migrations and API changes follow `data-and-apis.md`; config, logs,
     metrics, health checks and shutdown follow `operability.md`.
   - Docs change in the same step as the behavior they describe (`docs-and-setup.md`).
   - Never cut the rest of the safety work either: error handling and accessibility.
   - **Bug fix:** reproduce the failure first as a regression test that fails. Trace it to
     the code that's actually responsible and fix it there. Don't patch the symptom.
   - **Refactor:** if the code has no tests, write characterization tests first and break
     the code on purpose to see each one fail. Run the checks before you change anything and
     again after; the results must match. Don't mix behavior changes into a refactor step.
   - A step whose `tests` is `na` uses the replacement check its `doneWhen` names. Deciding
     mid-build that a step can't be tested first is a deviation, not your call.
   - Leave alone code the step doesn't need. That includes the user's uncommitted changes,
     plus unrelated cleanup, renames and reformatting.
   - **Code that looks wrong may be there on purpose.** Before you change or delete code
     whose reason you can't see (an odd check, a sleep, a special case, a pinned version, a
     disabled test), read its history: `git log -L <start>,<end>:<file>` or `git blame`, then
     the commit message and any issue it links. If it guards against something real, keep
     the guard. Say what you found in the notes.
   - **Before asking the user to do something** (run a migration, start a service, create
     a test account), check whether you can do it yourself with what the project already
     has: its scripts, a local stand-in, the CLI and credentials it uses. Ask only for what
     needs them: an account, a real device, a payment, a key you don't have.
   - **Problems that were already there:** a bug, a vulnerability or a smell in code the step
     touches but doesn't need to change is reported, not fixed on the side. Add it to the
     notes as `found:` with `file:line` and why it matters, and tell the user when you report
     the step. If the step can't be built safely without fixing it (say, the new code would
     call a function that's open to injection), that's a deviation: bring it to the user.
4. Prove `doneWhen`. Run the tests and commands it names, the project's whole test suite
   (the run that closes the step in `tdd.md` is this run, if no code changed after it),
   formatter, linter and type checker, and every check in `testing.securityChecks`, and
   read the output. With a baseline, a check passes when it adds nothing to the baseline:
   no failing test, finding or warning that wasn't already there, and no new warning in a
   file the step touched. Compare by name, not by count, so a new failure can't hide behind
   an old one that went away. When the working set's "Walk the app" says so, run the app
   and walk the flows changed since the last walk, unhappy paths included, through the
   verify command, as `run-like-a-user.md` says. A user-facing step it doesn't walk still
   adds its flows to the verify command, so the next walk covers them. In crew mode the
   worker only adds the flows: the coordinator runs the app, the walk and the device or
   emulator suites after landing (`crew.md`). A
   security finding is fixed, or shown to be a false positive with a concrete reason; it is
   never left open, and never silenced without the user's say-so. Put the evidence in the step's `notes`
   with `T update-step` and `notesAppend`: commands, result lines, commit if any. Record each check as exactly one of these:
   - **pass**
   - **fail**
   - **unavailable**: the tool or service isn't there.
   - **blocked**: it needs something only the user can provide.

   Never report "should work" as a pass. If a check fails, debug it one piece at a time:
   - **Reproduce it** with the smallest thing that fails: one test, one input, one command.
   - **Narrow it down** before changing anything: halve the input, the code path or the
     history (`git bisect` for something that used to work), and read the actual error and
     values, not what you expect them to be.
   - **One guess at a time.** Say what you think is wrong and what would prove it, make
     one change to test it, and run. If it was wrong, undo that change before trying the
     next guess. Never stack fixes on top of each other.
   - **After three wrong guesses,** stop: write a checkpoint, re-read the code and the
     plan from the start, and if it's still unclear, bring it to the user with what you
     ruled out.

   Once you know the cause, fix the code. Don't move on with
   a failing check, and don't weaken the check to make it pass. Once every check passes,
   stop: no extra polish or tests beyond the step.
5. Review your own diff against the checklist at the end of `code-quality.md`, and fix what
   it finds. Add the guards the plan assigns to this step (`guards.md`), each with its test
   and inside the lint or check command.
6. If the working set says the step needs an independent review, get it as
   `independent-review.md` describes, at the depth the working set gives: a fresh
   reviewer, and its blocking findings fixed (test-first) or rebutted with evidence. At
   light and standard that is one round: you check each fix yourself (it comes with a test
   that fails without it), and only a security fix goes back to the reviewer, once. At
   thorough, rounds until it passes, up to three. Anything still disputed goes to the user.
   If it doesn't need one, your own review in 5 is
   the check. Either way, record which in the notes. For each blocking finding, and each
   correction the user made, add a guard if a check could catch that whole class
   (`guards.md`), and record it with `T add-guard`; only what no check can catch goes in
   `<plans>/LEARNINGS.md`.
7. Save the proof. For a step whose app walk ran, keep what you verified with
   in `<plan>/evidence/<step id>/`: a screenshot of each state you walked (empty, loading,
   error, done), a short screen recording of the main flow when it moves, and for a flow
   with real states (a sync, a checkout, a download that resumes) a state chart. Record
   each with `T proof <plan>/plan.js S#` (JSON on stdin: `{"kind": "screenshot", "file":
   "evidence/S3/empty.png", "caption": "No reminders yet"}`, or `{"kind": "statechart",
   "mermaid": "stateDiagram-v2 ...", "caption": "..."}`). The page shows them under the
   step, so the user reviews proof, not diffs. Name screens and features as
   `<plans>/FEATURES.md` does, and add any new feature there.
8. Set the step to `done` (`T update-step`), then run `T cost <plan>/plan.js S3` (with the step's id), which measures
   what planning, each step and each agent cost from Claude Code's logs and puts it on the
   page, and tunes the next steps from it ("Tuned for the next steps"; never the models,
   reviews, tests or checks). Do each "Do now" line it prints. Report the step to the user
   in a few lines: what changed, the check results, what it cost, and what you did *not*
   verify or any risk they should know about. If the cost line says where it looked wasted
   ("Worth telling the user") or what was tuned, pass that on in plain words.
   If there's nothing to flag, say so. With
   `buildReview: "pause"`, wait for their go-ahead before the next step. Treat their review
   comments as decisions: apply them, and log any that change the plan.

## When reality differs from the plan

Smaller choices that don't change the plan's decisions, interfaces, dependencies, scope or
security are yours to make. Name them in the step's notes.

Stop and ask with AskUserQuestion when you'd change any of these:

- a decision, an interface or the data model
- adding or swapping a dependency
- dropping or adding scope
- a threat mitigation, or any security control (never weaken one on your own; the hard
  floor in `secure-coding.md` holds even if the user asks)
- where a module's responsibility or interface sits, beyond what the plan's architecture says
- testing at a seam the plan didn't agree, or building a step without its tests first
- a step that turns out bigger than planned: more files, modules or behaviors than it
  lists. Propose splitting it rather than pushing through

Bring the evidence, the options and your recommendation, as in planning. Record the outcome
in `changelog` with `by: "user"`, update the affected sections, and continue. If the right
fix is a bigger re-plan, say so. Don't route around the problem with a workaround.

## Finish

When every step is done:

- Run every check in `testing.securityChecks` across the whole change since the plan was
  approved, not just the last step: static analysis, dependency audit, secret scan.
- Check each threat mitigation against the built code and its test, and each
  `testing.acceptance` criterion.
- Start the app and walk every acceptance criterion end to end, as
  `run-like-a-user.md` describes for the finish, through the project's `verify` command.
- Follow the README from a fresh clone, exactly as written, as `docs-and-setup.md`
  describes, and fix whatever doesn't work.
- Get the finish review in `independent-review.md`: a new reviewer, over the whole change,
  against the whole plan. Fix what blocks, as for a step.
- Prune `<plans>/LEARNINGS.md`: correct or delete what no longer holds, and move anything
  that belongs in the README or a config comment there.
- Record the results in the last step's notes. Set `meta.status` to `done` with
  `T set-meta`, and add a changelog entry.
- Run `T cost <plan>/plan.js` with no step: the whole build's cost, and under "# Time"
  how long its steps took against the project's earlier builds at the same effort.

Then give the user a short summary: what was built, anything that differed from the plan
and who decided it, the time line from "# Time" as it reads, any risk they accepted, what was never verified (with each check's
final status, security checks first), and anything left for them to do (deploys, keys,
manual checks).
