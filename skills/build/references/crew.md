# Crew mode

In crew mode you stop building and start coordinating. Each step is built by a fresh worker
agent in its own git worktree, a separate reviewer checks it, and you land it. Why: your
context stays small however long the plan is, every step starts with a clean head, and
steps that don't touch the same files can run at the same time.

## Rules

- **You are the only one who talks to the user.** Workers report to you. Bring the user
  outcomes and real decisions, not progress chatter.
- **You are the only one who writes `plan.js`,** through the plan tool. Workers never touch
  it, so parallel workers can't overwrite each other.
- **Workers are supervised, not trusted.** A step lands only after the independent review
  passes and its checks pass on the build branch.
- **Unlanded work is never discarded without the user's word.** `crew.js drop` refuses
  without `--force`, and you pass `--force` only when the user said so.
- **Mechanics are scripts:** `C` below is `node "${CLAUDE_PLUGIN_ROOT}/scripts/crew.js"`, and
  `T` is the plan tool.

## Starting

1. The main checkout must be on a build branch of its own, because steps land as merge
   commits. If it's on `main` or similar, ask the user before creating one (for example
   `git switch -c build/<slug>`).
2. In an existing codebase, take the checks' baseline yourself before starting any worker,
   as the build skill describes (`T baseline`). Every worker's working set then carries it.
3. Two steps run at once unless `crewParallel` says otherwise: the build then takes about
   as long as its longest chain of steps. Parallel runs need tests that don't share state:
   no common database, ports or files between two test runs. Check the test setup; if two
   runs would collide, set `crewParallel` to 1 and tell the user why in one line.

## The loop

1. `T ready <plan>/plan.js` lists the steps to start now: dependencies done, no file shared
   with another step in flight, and within `crewParallel`.
2. For each of them:
   - `T update-step ... {"status": "doing"}`
   - `C open <plan>/plan.js S#`, which gives the worktree path and branch
   - `T step <plan>/plan.js S#`, which gives the working set
3. Start one worker per step with the Agent tool (general-purpose). Don't set `model`: the
   worker writes the code, so it runs on the session's model. Name it as the working set's
   "Names" section says: the description starts with the name ("Orion · build S5"), and the
   user hears "Orion is building S5". Give it the worker brief below with the brackets
   filled in. Run them in the background when there's more
   than one. Keep each agent's description exactly "<Name> · build S#" or "<Name> · review
   S#" (a fix or a resume is still "build S#"): the progress row times each step by it.
   Then write your checkpoint, `T checkpoint <plan>/plan.js` with no step: what landed, the
   workers and reviewers running, what you wait on. End your turn; you're woken when one
   reports, or by the user's answer to the step limit (the build skill's "When a step
   passes its limit").
4. When a worker reports:
   - **done:** if the step's working set says it needs an independent review, run it
     (`independent-review.md`) on the branch: the change under review is
     `git -C <worktree> diff <base>..HEAD`. Send blocking findings back to that worker
     (SendMessage, so it keeps its context; never a fresh worker for fixes) to fix
     test-first and commit, then check the fixes at the depth the working set gives. With
     each blocking finding, ask the worker for the guard that stops its class
     (`guards.md`), committed with the fix, and record it with `T add-guard`. If it
     doesn't need one, read the worker's report and diff yourself against the step before
     landing; the checks after landing still apply.
     While a review runs, the next step needn't wait for it: `T ready <plan>/plan.js S#`
     (the steps in review, comma-separated) lists what can start now, never a step that
     needs the one in review or shares its files. Start those workers as in 2 and 3, and
     land each step only once its own review has passed.
   - **deviation:** the step can't be built as planned. Bring it to the user as the build
     skill describes, record the decision, and tell the worker what to do.
   - **blocked:** it needs something only the user can give. Ask, then pass it on.
   - **handoff:** its context grew long before the step was done. Write a checkpoint from
     its report, then start a fresh worker under the same name on the same worktree with
     the same brief, plus
     "resume from the commits already on your branch" and the report's next action. A
     fresh context costs far less than one that keeps growing.
5. Land it: `C land <plan>/plan.js S#`.
   - **On a conflict** (exit 2), nothing was merged. Ask the worker to merge the build
     branch into its branch, resolve, rerun its checks and commit, then land again.
6. On the build branch, after landing, check it, according to what `C land` reports:
   - **`recheck: false`:** nothing else landed since the worker branched and the step
     changed nothing about the environment, so the merged code is exactly what the worker
     and the reviewer tested. Their results at that commit stand: record them, and don't
     rerun the suites.
   - **`recheck: true`:** other work landed in between, or the step changed a lockfile or
     environment config. Run the project's whole test suite and the security checks,
     judged against the baseline as the build skill describes.

   Either way, when the step's working set says to walk the app after it, walk it in the
   running app (`run-like-a-user.md`) through the project's `verify` command, run in the
   background while you record the step and start the next workers, and save the proof as
   the build skill's step 7 says. You do this, one step at a time, never the workers: one app,
   one database, no collisions. Keep the app, emulators and devices running between steps
   rather than starting them again each time, and run slow suites (device, emulator,
   browser end-to-end) as the build skill's "Keeping it quick" says for the plan's effort.
   Workers and reviewers never wait for an emulator: they don't use one.
7. Record it. Use `T update-step` with `notesAppend` for the worker's evidence (its red-run
   lines and check results), the review's verdict, the landing commit and your own checks.
   Then set the status to `done` and run `T cost <plan>/plan.js S#`, which counts the worker and reviewer by
   the step named in their descriptions. Add the worker's verified learnings to
   `<plans>/LEARNINGS.md`. With `buildReview: "pause"`, report to the user, with the step's
   cost, and wait.
8. Back to 1 until `T ready` says all steps are done; then the build skill's finish.

## Keeping the coordinator lean

You are the costliest part of a crew build: every action you take re-reads your whole
context, so at 450k tokens even a `git status` costs about 45k weighted tokens. In a
measured build the coordinator spent more than all its workers together, mostly
re-reading itself. So:

- **Read summaries, not output.** Checks and logs go to a file; read the result line and
  the failures. Don't read a worker's whole diff or test log: the reviewer reads the diff,
  the worker reports the results.
- **Never poll in the foreground.** No `sleep` loops for CI, a server or a process: one
  background command that exits when the condition is true (`until <check>; do sleep 10;
  done`, run in the background), then end your turn; you're woken when it exits.
- **One check per landing,** as step 6 says, not again before and after recording it.
- **Hand off a worker that runs long.** The brief tells each worker to hand off at about
  120 calls, or where "How this build is tuned" says. If one reports done well past that,
  `T cost` flags it and tightens the hand-off for the next workers; nothing to do yourself.
- **Compact at a step boundary when the hook says the context is large.** Tell the user in
  one line that `/compact` is due; after it, the hook hands back the step in progress and
  the crew. A new session per plan does the same.
- **The build tunes itself.** `T cost <plan>/plan.js S#` after each step measures it and
  adjusts how the next steps run ("Tuned for the next steps"): the workers' hand-off point,
  and a rule for a role that repeated work. The working set carries it to every worker
  and reviewer. Do each "Do now" line it prints yourself (a lesson from review goes into
  LEARNINGS.md under "Caught in review"). Tell the user in one line what was tuned and why,
  with the step's cost and anything "Worth telling the user". Tuning never touches the
  models, the reviews, or a test or check; neither do you on its account.

## When something goes wrong

- **A worker stops without reporting, or its agent is gone:** its commits are on its branch
  (`C list` shows them). Start a new worker on the same worktree with the same brief and
  "resume from the commits already on your branch".
- **After a compaction or restart:** the hook hands you the step in progress. Run `C list`
  and `T ready` to see the whole crew again.
- **After a restart or a plugin update, the earlier session's agents are gone,** and
  SendMessage can't reach them, whatever the checkpoint says to send. Start fresh ones
  under the same names. A worker resumes on the same worktree from the commits on its
  branch, keeping any uncommitted changes there (`git -C <worktree> status`), with the
  checkpoint's next action in its brief. A reviewer gets the same brief plus the findings
  already raised and which of them were fixed, so it re-checks those instead of starting
  over.
- **A step goes wrong for good:** stop and bring it to the user. Discarding its branch is
  their decision.

## Worker brief

```
You are [name], building one step of an approved plan, as a crew worker. You report to the
coordinator, not to the user, and you can't ask the user anything.

Your worktree: [path]. Your branch: [branch]. Work only there: run every command inside
it. Never touch the main checkout, and never edit plan.js; the coordinator records
everything.

Your step:
[the output of plan-tool.js step for this step]

How to build it: read [plugin root]/skills/build/SKILL.md, sections "Keeping the context
lean" and "Each step" items 2 to 5, and every reference your step lists under "References
to read" except independent-review.md; they're in [plugin root]/skills/build/references/.
Follow them exactly: test-first with each red run seen and noted, the security rules,
modules, and every check the step names. Don't run the app or an emulator; the coordinator
does that after landing.

Keep it quick: put independent reads, searches and read-only commands in one message as
parallel tool calls, don't re-read what you just wrote, and run slow commands in the
background while you write the next test. Keep your context small: build, test and lint output goes to a file, and you read the
summary and the failures. Inside the test-first loop, run only the test you're working on
and its module's tests (tdd.md shows how per runner); run the whole suite once, before you
report done or hand off. Report the whole-suite result with the commit it ran on, since
the coordinator may rely on it instead of rerunning. If you pass the hand-off point your working set gives ("How this build
is tuned"; about 120 tool calls when it doesn't say) and the step isn't done, stop at the
next green: commit, and report a handoff with what's done, the next action, and the files
in progress. Follow that section's rules for your role too. A fresh worker continues from your commits.

Commit to your branch after each green and when you finish (git add, then git commit with a
message starting "[S#]"). Your commits are your checkpoints: if you're stopped, the next
worker resumes from them. Leave nothing uncommitted when you report.

Don't change the plan. If the step can't be built as written (a decision, an interface,
the data model, a dependency, the scope, a security control, a module boundary, or a step
much bigger than it lists), stop and report a deviation with the evidence, the options and
your recommendation.

Report, in this order:
- Status: done, handoff, deviation or blocked.
- What you built, in a few lines.
- Each check with pass, fail, unavailable or blocked, and its result line.
- The red runs: each test's failing line before its code existed.
- Problems that were already there in code you touched, as `found:` with file:line, if any.
- Verified learnings for the project's LEARNINGS.md (facts that cost time to find), if any.
- What you did not verify.
```
