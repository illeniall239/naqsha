# naqsha

*Naqsha* (نقشہ) is Urdu for map, plan or blueprint.

[![The naqsha demo](media/naqsha-demo.gif)](https://github.com/illeniall239/naqsha/releases/download/v0.13.0/naqsha-demo.mp4)

*The demo you are seeing was made with naqsha itself, using `/naqsha:demo`. Click it for the full video.*

A Claude Code plugin that puts you back in charge of AI coding. Claude plans with you on a
page you can see, you make every decision, and no code is written until you approve.

## How it works

1. **Plan.** `/naqsha:plan <what to build>`. Claude asks you questions, reads your
   codebase, researches how it's usually done, and writes a plan as a local webpage. You
   answer each decision on the page. Your project files stay locked while you plan.
2. **Build.** `/naqsha:build`. Only you can type it. On a draft it is your approval: it
   checks the plan is complete, unlocks the project, and Claude builds the plan step by
   step, tests first, asking you before changing the plan. Typed again later, it resumes.

It works for a new app or for a feature in an existing codebase.

## Commands

| Command | What it does |
|---------|--------------|
| `/naqsha:plan <request>` | Start or resume a plan. Locks project files until approved. |
| `/naqsha:design <what to design>` | Design the interface, with live previews and visual options to choose from. |
| `/naqsha:build` | Approve the draft and build it, or resume building. Only you can run it. |
| `/naqsha:review [area]` | Review an existing codebase: a map of it, and ranked findings that can become plans. |
| `/naqsha:learn [topic]` | Learn what was built and why, on a page and in chat. |
| `/naqsha:demo <what it's for>` | Make a demo video of your app: pick a storyline, Claude records the real app and directs the film. |
| `/naqsha:help` | The commands, where your project stands, and what to type next. |

Send each command as a message of its own. Plans are saved in `docs/plans/` so you can
commit them.

## Install

Requires Claude Code and `node`.

```sh
claude plugin marketplace add illeniall239/naqsha
claude plugin install naqsha@naqsha
```

Or inside Claude Code: `/plugin marketplace add illeniall239/naqsha`, then
`/plugin install naqsha@naqsha`. Start a new session to load it.

To update:

```sh
claude plugin marketplace update naqsha
claude plugin update naqsha@naqsha
```

To leave planning without approving, delete the `.naqsha/` folder in your project.

To uninstall: `claude plugin uninstall naqsha@naqsha`, then delete `.naqsha/` from any
project you used it in.

## Requirements

- **Everything:** Claude Code, `node` 20 or later, and `git`.
- **`/naqsha:design`:** Playwright, to screenshot the previews it judges. Claude asks
  before installing it.
- **`/naqsha:demo`:** `node` 22 or later, FFmpeg and Playwright. It renders with
  [HyperFrames](https://github.com/heygen-com/hyperframes), fetched through `npx`.

## What to expect

Naqsha is thorough on purpose. It researches, asks before it assumes, has a second agent
review every risky step, and runs your checks. That takes more time and tokens than
letting Claude code straight away. Each plan's page shows what it cost, where the tokens
went and what looked wasted, and the build tunes itself from that without lowering the
bar. It works best on Opus.

The effort you pick at the start sets how long the build takes. It caps the steps in one
plan (light 4, standard 8, thorough 12); a bigger request is split into milestones, each
its own plan, the first one usable end to end. **Standard** is the balance: it reviews the
risky steps in one round, reusing the checks the builder already ran at that commit, walks
the running app every third user-facing step, and runs slow device and browser suites in
full every few steps rather than every step. **Thorough** reviews every step, walks the
app after each user-facing one and reruns everything each time. At every effort the
security rules, test-first and the finish review are the same. A build runs through by
default, stopping only for what's yours to decide. In crew mode it builds two steps at
once when they share no files, and starts the next step while the last one is in review.

While it builds, the progress row above the prompt shows each step's active time, split
into building, review, device checks and Claude's own work, as measured, never
estimated. If a step passes the step limit (2 hours of active work; set
`"stepLimitMinutes"` in `.claude/naqsha.json`, 0 for off), the row asks you what to do,
with buttons: keep going, end the review after this round, or move the rest to a later
step. Once two steps are done, the row also shows the time left ("~2–4 h left"), worked
out from how long this build's own steps took. At the end the build compares its step times
with your earlier builds in the project at the same effort.

When Claude needs you during a plan or a build (a question, a permission, or a turn that
ended waiting on you), you get a desktop notification. A turn that ends while a worker
or a monitor still runs doesn't notify you, since Claude goes on when that reports. Over
SSH the notification goes through your terminal instead. Set `"notify": false` in
`.claude/naqsha.json` to turn it off, or `NAQSHA_NOTIFY_COMMAND` to a command of your own
(it gets the title and the text) to send it elsewhere, such as your phone.

## What it does in your project

- **Plans** go in `docs/plans/`, or `plans/` if `docs/` is published as a website. Set
  `"plansDir"` in `.claude/naqsha.json` to choose.
- **Its state** goes in `.naqsha/`, which ignores itself in git.
- **The lock.** While you plan, Claude can't edit files outside the plans folder, and
  changes made through the shell are caught and reported with how to undo them. It keeps
  Claude from coding before you approve. It is a guardrail, not a sandbox: it doesn't
  stop you, or a program that works around it on purpose.
- **Guards, not rules files.** Each plan lists checks that make its likely mistakes fail
  the build (import boundaries, banned easy-to-misuse APIs, strict settings), and every
  mistake a review catches becomes one where a check can catch its whole class. They live
  in your linter and checks, with tests, so they keep working after naqsha is gone.
- **Proof for each step.** Screenshots, recordings and state charts of what was verified
  go in the plan's `evidence/` folder and show on the page under the step. Recordings stay
  out of git.
- **Its hooks** run on every prompt and tool call, in every project, in about 30 ms. They
  only act where a plan is being drafted or built, apart from the commit rule below.
- **No credit to Claude on your git or GitHub.** Every session is told to leave out the
  `Co-Authored-By: Claude` trailer and "Generated with Claude Code" style lines, and
  anything that still has one is stopped before it runs, so Claude does it again without
  the line: commits, merges and tags (`-m`, heredocs, `--trailer`, `-F` files), `gh` pull
  requests, issues, comments, reviews and releases (including `--body-file`), GitHub's MCP
  tools, and a `git push` of commits that already have one. It holds for Claude's agents
  too, and only credit lines count: text that just mentions Claude goes through. To allow
  the credit in a project, set `"claudeCredit": true` in `.claude/naqsha.json`. Claude
  Code's own `"attribution": {"commit": "", "pr": ""}` setting stops it being asked for in
  the first place.
- **Auto-compaction.** The first naqsha command in a project sets Claude Code to compact
  that project's sessions at about 300k tokens, in `.claude/settings.local.json` (this
  machine only, kept out of git). Ask Claude to turn it off.
- **A progress row.** A row above the prompt shows everything Claude and its agents are
  doing, in any project, with real numbers wherever something reports them:
  - each command, web fetch, search, MCP call, monitor or workflow past two seconds,
    with a bar, rate and time left when its output says how far it has got (a
    render's frames, a download's megabytes, a CI run's jobs, a monitor's events), and
    its last line of output otherwise; a foreground command's bar runs to the point
    where Claude Code moves it to the background;
  - each subagent, with what it's doing now and how many tools it has used;
  - Claude's task list, scheduled wake-ups and cron jobs (a countdown), and compaction;
  - the context window, and any usage limit past half used;
  - naqsha's own work: the build's step, the plan's answered questions and decisions,
    and a wait for your answers on the page.

  It only reads: the output of the commands it shows, Claude Code's own figures, and
  the plan.
  It needs a Claude Code recent enough to run plugin hooks modules (checked on 2.1.318
  and later); on an older one the row doesn't appear.

## Privacy

Naqsha has no telemetry and sends nothing anywhere itself. Its pages are served on
`127.0.0.1` behind a random key, and load fonts from Google Fonts and diagrams from
jsDelivr. Cost reports read Claude Code's own logs on your machine. `/naqsha:demo`
fetches HyperFrames from npm (with its telemetry turned off) and its sound effects from
GitHub, and sends a script to a voice provider only if you choose one and say yes.

## Contributing

Issues and pull requests are welcome; [CONTRIBUTING.md](CONTRIBUTING.md) has the setup
and the conventions. Report security issues privately, as [SECURITY.md](SECURITY.md)
says. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE).
