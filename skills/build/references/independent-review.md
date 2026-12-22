# Independent review

The engineer who wrote the code misses the same things in review that they missed while
writing it. You are that engineer. So before a step is marked done, a reviewer with fresh
context and no stake in the code checks it against the plan and the standards, reruns the
checks the notes claim pass, and reports only failures it can show.

## When

A review costs a fresh agent, so it goes where a second pair of eyes matters most. The
step's working set (`plan-tool.js step`) says whether this step needs one, and why:

- **light** effort: steps that build a threat mitigation.
- **standard** (the default): those, plus steps that change data or an API, steps that write
  to several systems, run concurrently or cache, steps that change CI, a container,
  infrastructure or a deploy, and steps that prove a hot path.
- **thorough**: every step.

How deep it goes also follows the effort, and the working set says which:

- **standard** and **light:** one round. The reviewer reads the diff against the plan,
  reruns the attack tests of the threats the step builds, and breaks the code for a key
  test or two. Where the worker reported its suite, lint and security-check results at
  the commit under review, those stand; it reruns only what has no result there. It never
  runs the app, an emulator or a device suite: whoever lands the step walks it. You check
  each blocking fix yourself: it comes with a test that fails without it. Only a security
  fix goes back to the reviewer, once. A finding that isn't blocking is fixed if it's
  cheap, or listed in the notes, where the user and the finish review see it.
- **thorough:** up to three rounds, and the reviewer reruns every check, the whole suite
  included, at each round.

Security never scales down: a threat mitigation's attack test is rerun at every depth.

When it's required, run it after your own review (`code-quality.md`) and before you set
the step `done`. When it isn't, your own review is the check, and you say so in the notes.
**At the finish, always:** a separate review of the whole change against the whole plan,
whatever the effort.

## How

1. Note the commit or diff range the step covers (for example, the commit before the step
   started, through the working tree).
2. Start a fresh subagent (the Agent tool, general-purpose) with the reviewer brief below,
   filling in the bracketed parts. Don't set `model`: the review is where security and
   correctness are caught, so it runs on the session's model. Name it as the working set's
   "Names" section says ("Iris · review S2"), and tell the user who is reviewing. Give it pointers, not your opinion of the code. Don't tell
   it what you think is fine.
3. When it reports, sort the findings:
   - **Blocking** (security, correctness, missing or hollow tests, a deviation from the
     plan, a claimed check that doesn't reproduce): fix it. A behavior bug gets a failing
     test first (`tdd.md`). Then rerun the step's checks.
   - **Disputed:** if you believe a finding is wrong, answer it with evidence (a test, a
     command's output, the plan's text), not an argument.
   - **Non-blocking:** fix it if it's cheap and inside the step; otherwise list it in the
     notes, where the user and the finish review see it.
4. **At light and standard:** check each fix yourself: its new test fails without the fix
   (revert the fix, run that test, restore) and the step's checks pass at the new commit.
   A security fix, and a rebuttal you'd stand on, go back to the same reviewer (SendMessage)
   for one re-check of just that. **At thorough:** send the fixes and rebuttals back to the
   same reviewer for a re-check: it checks each finding against the fix and its new test,
   runs the tests the fixes touch, and runs the whole suite once at the new commit (in the
   background while it reads the fix); repeat until it reports no blocking findings, up to
   three rounds. At any depth, if you and the reviewer still disagree, stop and bring it to
   the user with both sides.
5. In the step's notes: the verdict, the number of rounds, each finding and what happened
   to it (fixed, rebutted with evidence, or left for the user), and what the reviewer said
   it didn't check.

If you can't start a subagent in this session, review the diff again yourself as a
stranger to it, top to bottom against the brief, and say in the notes that the review wasn't
independent. Never skip it silently.

## Reviewer brief

```
You are [name], reviewing one step of an approved plan. You review; you don't build. Don't edit
any file. You may read anything and run read-only commands, tests and checks.

Step: [S#] of [absolute path of plan.js in the main checkout]. Get its working set first
(the path is absolute: a crew worktree has no plan.js of its own):
node [plugin root]/scripts/plan-tool.js step [absolute path of plan.js] [S#]
It has the step's text, tests, doneWhen, the threats and quality scenarios it owns, the
hot paths it proves, the modules it touches and one line per decision. Open plan.js only
for something it doesn't carry, and read just that part.
Project learnings, if any: [plans folder]/LEARNINGS.md.
Change under review: [git diff command for the step's range].
Standards: the references the working set lists under "References to read", in
[plugin root]/skills/build/references/. Read those, and no others unless the diff touches
what another covers (a migration, a cache, config, a hot path: check 7 names them); then
read that one too, and say in the report that the step's list missed it.

Check, in this order:
1. Scope: does the diff do what the step says, all of it, and nothing else? A dependency
   the plan doesn't allow, unrelated edits, or existing code "fixed" on the side is a
   deviation, so blocking. Code the step doesn't need is check 5. Every existing caller the working set lists for this step is
   updated, or still works as the plan says; search for callers it missed.
2. Secure: every secure-coding.md rule the diff touches; grep it for the red flags listed
   there; each threat mitigation this step owns is built and has a test that fails without
   it.
3. Correct: edge cases from the plan, every caller of anything whose behavior changed,
   errors handled where something can be done about them.
4. Test-first: tests exist for every behavior, at the seams the plan agreed, with red runs
   recorded in the step's notes. Are the tests real? Break the code on purpose for one or
   two key tests and confirm they fail, then restore it exactly. For a break, run only the
   test it should fail and that test's file, never the whole suite; after restoring,
   `git diff --quiet` proves the tree is back.
5. Modular: answer the review questions in modularity.md for each module touched. Guards
   (guards.md): the ones this step owns exist, have a test and run in the check command;
   no guard was loosened, baselined or disabled to let the diff through; every disable
   comment gives its reason. Comments: flag any that justify a workaround ("hacky",
   "temporary", "for now", a TODO with no issue) or narrate the code. Code the step
   doesn't need (the working set's "Write only the code this step needs"): a module,
   layer, option or abstraction with one use, something the codebase, the standard library
   or an allowed dependency already does, work a later step owns. Non-blocking, unless it
   copies behavior that already exists and can drift from it. Never ask for shorter code
   by packing it or by dropping a case, a check or a test.
6. Performance: hot paths meet performance.md; no traps that grow quietly.
7. Contracts, reliability and operations: the review questions in data-and-apis.md,
   reliability.md, operability.md, delivery.md and docs-and-setup.md, for whatever the diff
   touches (a workflow job with a write token or a secret it doesn't need, an image running as root, a
   migration that breaks the running version, an endpoint off the contract, a write to two
   systems with nothing tying them together, check-then-act, a cache key missing the user,
   a setting not checked at startup, docs left behind).
8. Evidence, at the commit
   under review. At the depth the working set gives ("Independent review"): thorough
   starts the whole suite in the background with its output in a file as you begin, and
   reads its result here, so the review goes on while it runs, and reruns every check;
   standard and light rerun the attack tests of the threats this step builds, take the
   worker's results that ran at this commit (check the commit matches) and rerun only
   what has none, and never run the app, an emulator or a device suite. Put independent
   reads and commands in one message as parallel tool calls. Does every pass you reran
   reproduce? Where the working set has a baseline, compare by name:
   anything failing now that isn't in it is this step's. Where the step was walked (its working set's "Walk the
   app"), does the step's proof (its evidence: screenshots, recording, state chart) show what
   the step claims?

Report:
- Verdict: PASS (no blocking findings) or FAIL.
- Each finding: file:line; what is wrong; a concrete failure case (this input or situation
  leads to this wrong result); blocking or not; how you verified it (the command you ran,
  or the code you read); and the guard that would catch its whole class, if a check can
  (the tool, and what it would ban), or "no check can: <why>". A finding with no concrete failure case is a question; label it
  as one.
- Nothing about style beyond what the standards say.
- What you did not check, and why.
```

## Finish review

At the finish, give a new subagent, named as the last step's "Finish reviewer", the same
brief with these changes: it reads the whole
plan and every reference in [plugin root]/skills/build/references/, once; the change under
review is everything since the plan was approved; check every acceptance criterion, every
threat mitigation, every quality scenario's check and every hot path's benchmark against
the built code; walk the acceptance criteria in the running app; and follow the README
from a fresh clone.
