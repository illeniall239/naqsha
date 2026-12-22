# Guards: make a mistake impossible, not just fixed

Agents copy what the codebase already does, and a sentence in a rules file is the weakest
thing that can stop them. A guard is a check that makes a whole class of mistake fail the
build, with a message that tells the next agent what to do instead. Prose (LEARNINGS.md, a
comment, a note) is for what genuinely needs judgment, and nothing else.

## When

- **Every blocking review finding,** and every time the user corrects the work: once it's
  fixed, ask whether a check could have caught the whole class, not just this instance.
- **The plan's guards** (`guards` in plan.js), added by the step it names.
- **Patterns the codebase review fenced** (`/naqsha:review`): the anti-patterns agents
  would copy.

## Where it goes, most deterministic first

1. **The code's own shape.** An API that can't be misused: a type that can't hold the bad
   state, one module owning a side effect so nothing else can reach it, private by default.
2. **A static check.**
   - Compiler and type settings (`strict`, `noUncheckedIndexedAccess`, `-Werror`).
   - The linter's built-in restrictions first: `no-restricted-imports`,
     `no-restricted-syntax`, `no-restricted-properties`; ruff `banned-api`; Go `forbidigo`;
     clippy `disallowed-methods`; detekt `ForbiddenMethodCall`.
   - Then a custom rule: ast-grep, semgrep, or a small ESLint plugin.
   - Import boundaries: dependency-cruiser, eslint-plugin-boundaries, import-linter,
     ArchUnit or Konsist, Go `internal/`.
3. **A test that fails on the class:** an architecture test, a property test.
4. **Only then prose:** a line in `<plans>/LEARNINGS.md`.

## What a guard needs

- **A message that teaches.** One or two sentences: what's banned, why, and what to use
  instead. The next agent reads only that, so it carries the reason a comment would have.
- **Its own test:** a sample it must flag and one it must pass, in the tool's rule-test
  format (ESLint `RuleTester`, `semgrep --test`, ast-grep `test`), or a fixture the suite
  checks.
- **It runs inside the project's lint or check command,** so every step's checks enforce
  it. Never a separate command someone has to remember.
- **Existing code:** fix the instances when they're few and inside the step's files.
  Otherwise fence them: the rule holds for new and changed code, and the existing
  violations go in the tool's baseline (ESLint suppressions, semgrep `--baseline-commit`,
  detekt or ktlint baselines, a checked-in list for a custom check), which may only shrink.
- **Exceptions are visible.** Turning a rule off in place takes the tool's own disable
  comment with a reason (`// eslint-disable-next-line no-x -- the SDK hands us a raw
  socket`), and a guard requires the reason (`eslint-comments/require-description`, or a
  check that greps for a bare disable). Review reads every one.

## Record it

`node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-tool.js" add-guard <plan>/plan.js` with JSON on
stdin: `{"prevents": "...", "tool": "...", "rule": "...", "check": "npm run lint", "from":
"S4 review", "step": "S4"}`. It's numbered G1, G2… and shown on the page, with where it
came from. A guard the plan already lists is marked added by passing its `id`.

Never loosen, baseline or delete a guard to get a step through. That's a deviation: bring
it to the user.

## Guards worth planning for a new project

Pick what the stack and the architecture call for; don't install a list for its own sake.

- Strict compiler and type settings; no silent `any`, ignore or force-unwrap.
- A disable needs a reason.
- The architecture's layers as import boundaries: domain logic can't import I/O, a UI
  layer can't import server or main-process code, only the repository module touches the
  database, only the config module reads the environment, only the API client calls
  `fetch`.
- The stack's easy-to-misuse APIs banned in product code, where a safer one exists: React's
  `useEffect` for data loading or derived state, bare timers for UI work, string-built SQL,
  `innerHTML`, `eval`.
- No floating promises; no unhandled results where the language has them.
- Where the project has CI, containers or infrastructure code: actionlint and zizmor on the
  workflows, hadolint on Dockerfiles, tflint and Checkov on Terraform, kubeconform on
  manifests (`delivery.md`).
