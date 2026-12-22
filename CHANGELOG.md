# Changelog

Each release is one commit, `naqsha X.Y.Z: ...`, with the version in
`.claude-plugin/plugin.json`. Update with `claude plugin update naqsha@naqsha`.

## 0.22.1 (2026-12-22)

- **Delivery rules.** A new build reference, `delivery.md`, for CI pipelines, containers,
  infrastructure as code, deploys and backups: least-privilege workflow permissions, pinned
  actions, no pull-request text run as shell, no secrets for fork code, OIDC instead of
  stored keys, protected production deploys; multi-stage, pinned, non-root images with no
  secrets in their layers; remote, locked state and plan-then-apply for infrastructure; one
  artifact promoted through the environments, a smoke check and a tested rollback after
  each deploy; and backups that count only once a restore has worked. Claude writes and
  checks all of it locally, and never deploys, applies infrastructure or touches a shared
  environment on its own. It loads for a step that touches workflows, Dockerfiles,
  Terraform, Kubernetes or a deploy config (Vercel, Netlify, Fly, Render and more); such a
  step gets an independent review at standard effort; and its guards (actionlint, zizmor,
  hadolint, tflint, Checkov, kubeconform) are listed for planning.
- **The progress-row tests pass on Windows.** Their fake file system now matches the paths
  Claude Code passes on Windows, with backslashes and a drive letter.

## 0.22.0 (2026-12-22)

One command from plan to build, answers from the page that always reach Claude, and a
build that says how long is left and calls you when it needs you.

- **`/naqsha:build` approves.** On a draft it runs the approval checks, unlocks the
  project and starts the build; typed again later, it resumes. `/naqsha:approve` is gone.
  Only you can approve: Claude can't run `/naqsha:build` through the Skill tool while a
  plan is drafted, or through `claude` from Bash, and the command written inside a
  sentence approves nothing (Claude is told, and says to send it on its own).
- **Page answers always arrive.** A send with no `wait` collecting it used to sit in the
  plan's inbox while the page said it was sent. Now the hook hands it to Claude with your
  next message, or at the end of the turn, and the page says when nobody is waiting.
  Answers are recorded in `plan.js` as they're collected (questions answered, decisions
  decided, with a changelog entry), not left to Claude to copy. Options written as objects
  no longer send "[object Object]", decision options written as text no longer send an
  empty choice, unsent answers aren't dropped while Claude rewrites the plan, and two plans
  with the same name keep their drafts apart.
- **"Use the recommendations".** `plan-tool.js recommend` takes the recommendation for each
  open question and decision that has one, when you say so, and names what's still open.
- **Faster builds, same checks.** Crew mode builds two steps at once by default. At light
  and standard, review is one round: the reviewer takes the worker's results at the same
  commit, and only a security fix goes back to it. The app is walked every third
  user-facing step at standard (every one at thorough, the finish always), and slow device
  suites run whole every third step that touches them. Workers hand off at about 120
  calls.
- **Time left, measured.** Once two steps are done, the progress row shows the time left
  ("~2–4 h left"), from this build's own step times, and `plan-tool.js status` explains it.
  At the finish, `plan-tool.js cost` compares the build's step times with your earlier
  builds in the project at the same effort.
- **Notifications.** A desktop notification when Claude needs you during a plan or a build:
  a permission, a question, or a turn that ended waiting on you. Not while a worker, monitor
  or wake-up still runs. Over SSH it goes through the terminal. `"notify": false` in
  `.claude/naqsha.json` turns it off; `NAQSHA_NOTIFY_COMMAND` sends it to a command of yours.
- **Only the code a step needs.** Each step's working set says it: what isn't needed is left
  out, what exists is reused, and what is written stays plain, complete and modular, with
  the tests and safety work never cut. Review flags unneeded code as non-blocking.
- **Clearer for Claude.** The build no longer stops itself after an approval or a
  compaction (it now knows each message the hook starts a build with). Crew workers aren't
  told to run the app their brief forbids; review, walk and naming lines say whose job they
  are; scope findings say which block; and `wait`, the plan, review and learn skills agree
  that later sends arrive through the hook.
- **Smaller fixes.** A design's `shots/` no longer blocks `/naqsha:plan`; a plan without
  `context` is refused at approval; the hook says when the last plan is already built;
  JSON can be `plan-tool.js`'s last argument instead of stdin; a missing step or a plan path
  inside a crew worktree gets a plain error; the coordinator can checkpoint between steps,
  and gets that back after a compaction; cost reads only the plan's own logs, counts split
  steps (`S5b`), and resolves relative paths.
- **CI runs the progress-row tests** (`claude plugin test .`) on Ubuntu and Windows.
- The README's credits section and the source credits in the build and design references
  are removed.

## 0.21.0 (2026-11-26)

Mistakes are made impossible instead of written down, and steps are reviewed by their
proof. After Lauren Tan's "All Code Is Slop (Except Mine)": the codebase and its checks
come first, prose last.

- **Guards.** A plan lists the checks that make its likely mistakes fail the build:
  module boundaries as import rules, the stack's easy-to-misuse APIs banned in product
  code, strict settings, a reason on every disable. Each says what it prevents, its tool,
  rule and check, and the step that adds it; approval needs them (or an explained `na`).
  The Architecture tab lists them.
- **Every blocking finding becomes a guard where a check can catch its class.** Reviewers
  name the guard with each finding; the build adds it with its own test and records it
  with `plan-tool.js add-guard`. Only what no check can hold goes in LEARNINGS.md. Each
  step's working set lists the guards it adds and the ones in place, and a guard is never
  loosened to get a step through.
- **The codebase review finds the patterns agents would copy** (workarounds, deprecated
  APIs, two ways of doing one job, comments that excuse a hack) and says, for each, fix it
  or fence it: a guard for new code, with today's instances in a baseline that only
  shrinks. It also writes `FEATURES.md`, the app's features and screens as its users name
  them, which plans and builds use.
- **No rationalization comments.** A comment that excuses a workaround ("hacky",
  "temporary", a TODO with no issue) is out; a workaround that stays is a deviation or a
  rule exception with its reason, which review reads.
- **Proof, not diffs.** A user-facing step saves screenshots of each state, a recording of
  the flow and a state chart where the flow has real states, in the plan's `evidence/`
  folder (`plan-tool.js proof`). The page shows them under the step. The walks become one
  `verify` command the project keeps and each step extends.

## 0.20.0 (2026-11-22)

Builds take less time, measured on a real 20-step build where half the agents' time was
waiting. Standard effort is now the balance of quality and time; thorough is unchanged.

- **Fewer, fuller steps.** Plans had 13 to 22 steps, and every step pays the same fixed
  cost (a worker, the checks, a review, landing, a walk of the app). A plan now stays
  within its effort's budget (light 4, standard 8, thorough 12 steps), and past it is
  split into milestones, each its own plan. A step is one capability with everything it
  needs, setup is one step, and a refactor the next step needs is that step's first
  commit. `plan-tool.js check` holds a plan over budget before you see it; `/naqsha:approve`
  never refuses for it.
- **Runs through by default.** The build stops only for a decision that's yours, a
  deviation or a failure it can't fix. How you chose to build in a project (run through or
  pause, solo or crew) is remembered in `.claude/naqsha.json`, and the next plan uses it
  without asking again.
- **The next step starts while the last is in review.** `plan-tool.js ready <plan>
  S#` lists what can build now beside the steps in review, never a step that needs them
  or shares their files.
- **Reviews at standard:** at most two rounds; the reviewer reruns the step's own checks
  (the whole suite only without a passing run at that commit) and never the app or an
  emulator; a re-check reads only the fix. Thorough keeps three rounds and full reruns.
- **Slow suites at standard:** device, emulator and browser end-to-end suites run the
  step's own tests on one target every step, and in full on every target every third step
  and at the finish. Emulators stay running between steps.
- **Fewer round trips:** independent reads and commands go out together as parallel calls.
- **Each step's time, live in the terminal.** The progress row shows every step in
  progress with its active time so far, split into building, review, device checks and
  Claude's own work, measured from the turns and commands that ran for it (time spent
  answering a question isn't counted). No estimates: they were wrong for most steps.
  When a step finishes, its total shows for a while.
- **A step limit you set, asked in the terminal.** Past 2 hours of active work (or
  `"stepLimitMinutes"` in `.claude/naqsha.json`; 0 is off), the row asks what to do, with
  buttons (ctrl+x tab, then 1, 2 or 3): keep going, end the review after this round, or
  move the rest to a later step. The press goes to Claude; nothing waits for it.
- **The page's answer count is right.** An answer written only in the notes box wasn't
  counted ("19 of 20 answered") and was never sent; now it counts and goes to Claude. A
  question Claude reopened after you answered it showed as unanswered, with your answer
  gone: follow-ups are now new questions that name the one they follow (`followUpOf`), and
  the page shows them beside your earlier answer. An id like `Q12b` no longer makes the
  page server refuse the whole send.

## 0.19.1 (2026-11-19)

- **No repeated progress bars.** With two copies of naqsha loaded at once (the installed
  one and a local or preview copy), each drew the whole set of bars, so some showed
  twice. Now only the first copy's are drawn.

## 0.19.0 (2026-11-19)

- **No credit to Claude on your git or GitHub.** Every session starts with the rule, and
  anything crediting Claude or Anthropic is refused before it runs, with why, so it is
  done again without the line: a `Co-Authored-By` trailer, or a "Generated with Claude
  Code" style line. It checks git commit, merge, commit-tree, tag and notes messages
  (`-m`, heredocs, `--trailer`, `-F`/`--file`), `gh` pull requests, issues, comments,
  reviews, releases and `gh api` (bodies and `--body-file`/`--notes-file`), GitHub's MCP
  tools, and a `git push` of commits not yet on a remote that credit Claude. It holds for
  subagents too. Text that only mentions Claude goes through. `"claudeCredit": true` in
  `.claude/naqsha.json` allows the credit in that project.

## 0.18.2 (2026-11-17)

The progress row shows more of what's going on, with real numbers where they exist:

- **Monitors**: their events so far and the last one, a real bar when the events count
  ("read 20 of 40 messages"), and otherwise a bar to the monitor's time limit.
- **Workflows**, until their end notice.
- **Claude's task list**: how many are done and what it's on now.
- **Scheduled wake-ups and cron jobs**: a countdown to the next one, even while idle.
- **Compaction**, while it runs.
- **The context window**, and any usage limit past half used, with when it resets.
- **A foreground command**: a bar to the point where Claude Code moves it to the
  background.
- **naqsha's own work**: the plan's answered questions and decisions while drafting,
  and a bar to when the wait for answers on the page gives up.

## 0.18.1 (2026-11-13)

The progress row counts checklists: a list of items marked done (✓, [x]) and still to
come (*, [ ]), like `gh run watch` printing a CI run's jobs, shows as "3 of 4 jobs", with
any that failed. A stream of passed tests with no total still shows no number.

## 0.18.0 (2026-11-13)

A progress row above the prompt shows everything Claude and its agents are doing: every
tool call that runs past two seconds (commands, web fetches, searches, MCP tools), with a
real bar, the rate and the time left when its output says how far it has got (renders,
downloads, recordings) and its latest output line otherwise; each subagent with what it's
doing now and how many tools it has used; and the build's step. Background commands come
back after a reload, and a percent or count is only read from a line about progress. The demo's recordings and sound download print their progress for it,
and the demo runs its long jobs in the background so the row can show them.

## 0.17.2 (2026-11-09)

Windows works. The tests now run on Linux, macOS and Windows, and Windows turned up:

- **The lock missed Bash edits on Windows.** The snapshot matched git's paths to the
  project by comparing folder names, which fails when one is the short 8.3 form of the
  other, so every change looked like it was outside the project. It now asks git where
  the project sits. Crew mode finds the plans folder the same way.
- Paths naqsha stores and shows use `/` on every platform.
- A build's checkpoint no longer lists plan files as changed project files.

## 0.17.1 (2026-11-09)

- Tests run on Linux, macOS and Windows in CI.
- Plans with the same timestamp always sort the same way.
- A plugin icon, and documentation for contributors, security reports and this changelog.

## 0.17.0 (2026-11-08)

`/naqsha:demo` films are carried by the product, not slides: storylines come from a roll
of seven or more ideas, a `callout` scene puts a line in the real product, recordings
punch in only on named actions, the composer notes where a film reads as slides, and a
fresh reviewer sees the film before the user does.

## 0.16.0 (2026-11-08)

The build tunes itself after each step from its own measurements: the workers' hand-off
point, one whole-suite run per commit, and lessons from long reviews. The models, the
reviews and every test and check are never changed by it.

## 0.15.0 (2026-11-08)

See where the tokens go: each step's cost by role, with what looked wasted. Auto-compaction
is on by default, with a PreCompact hook that says what to keep. Every check still runs,
once.

## 0.14.1 (2026-11-08)

`/naqsha:approve` goes through the first time: `plan-tool.js check` runs the hook's own
check before Claude asks for approval, and a refusal reaches Claude too. A build turn
without a checkpoint is no longer blocked.

## 0.14.0 (2026-10-26)

`/naqsha:design` finds directions that aren't the default: seven worlds from the audience's
life, a roll that picks which become options, a direction contract, and screenshots of
every preview judged by a fresh reviewer.

## 0.13.0 (2026-10-26)

`/naqsha:demo` directs the film: storylines with rendered openings, the product's own look,
transitions with a cause, kinetic type, hand-made scenes and UI sound.

## 0.12.0 (2026-10-26)

The plan, learn and review pages get a real design.

## 0.11.0 (2026-10-25)

`/naqsha:demo`: demo videos of the app, recorded from the real app and rendered to MP4.

## 0.10.1 (2026-10-25)

Design choices are shown as options that fit the product.

## 0.10.0 (2026-10-25)

Faster steps, designs that check their data, leaner cost reports.

## 0.9.0 (2026-10-25)

A cost meter, `/naqsha:help`, and an up-to-date listing.

## 0.8.1 (2026-10-24)

Interface rules for a new app without a design.

## 0.8.0 (2026-10-24)

`/naqsha:design`: creative by default, motion and 3D, existing products.

## 0.7.0 (2026-10-24)

Reliability rules for the backend, tenant isolation, an audit trail.

## 0.6.1 (2026-10-24)

A crew build resumes cleanly after a restart or update.

## 0.6.0 (2026-10-24)

`/naqsha:review` and `/naqsha:learn`, safety for existing codebases, cheaper runs.

## 0.5.0 (2026-10-24)

No hour estimates, and a gate for skills started by mention.

## 0.4.0 (2026-10-24)

Effort levels, risk-based review, a precise state guard.

## 0.3.0 (2026-10-24)

Memory across compactions, crew mode.

## 0.2.0 (2026-10-24)

Answer on the page, stricter standards, a safer lock.

## 0.1.0 (2026-10-21)

Plan before code, with a user approval gate.
