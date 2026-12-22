# Delivery: CI, containers, infrastructure and deploys

The plan's system design decides where the app runs and how it deploys and rolls back.
This makes the pipeline, the image, the infrastructure and the deploy do it safely. The
usual slop: a workflow that hands every job a write token and every secret, a pull request
title that runs as shell, an image built as root from `latest`, a secret baked into a
layer, a deploy that rebuilds instead of promoting what was tested, and a backup nobody
has ever restored.

## What is yours and what is the user's

- You write and check pipeline, container, infrastructure and deploy code, and run it
  against local or throwaway targets: `docker build`, a local cluster, `terraform plan`
  against a sandbox, the linters below.
- You never deploy, apply infrastructure, rotate a secret, change branch protection or
  run anything against a shared environment (staging, production, a cloud account) on your
  own. Each of those goes in `needsYou` or comes to the user as a decision, with the exact
  command and what it changes. Production is never a test target (`run-like-a-user.md`).
- A pipeline proves itself only when it runs on the host. Lint it locally; its first real
  run is the user's push, so say what to watch for in it.

## CI pipelines

- **Least privilege.** Set `permissions:` at the top of every workflow to read-only
  (`contents: read`), and grant more per job, only where that job needs it.
- **Pinned.** Third-party actions are pinned to a full commit SHA, with the version in a
  comment; Dependabot or Renovate keeps them current (`secure-coding.md`).
- **No injection.** Never put `${{ github.event.* }}`, branch names, titles or other
  attacker-controlled text inside `run:`. Pass it through `env:` and quote it as a variable.
- **Untrusted code gets no secrets.** `pull_request_target` and `workflow_run` never check
  out and run a pull request's code. Secrets go only to the jobs and steps that use them,
  never to jobs that run a fork's code.
- **Short-lived credentials.** Deploys sign in to the cloud through OIDC (`id-token:
  write` on that job only), not long-lived keys stored as secrets.
- **Production behind an environment.** A deploy job uses a protected environment, with
  required reviewers for production, and a `concurrency` group so two deploys never
  overlap.
- **Bounded.** Every job has `timeout-minutes`. Caches are keyed on the lockfile, and
  dependencies install from it (`npm ci`, `uv sync --locked`, `go mod download`).
- **The same checks as the build.** CI runs the project's check command: the tests, the
  linters with their guards, the type checker and the security checks, so nothing passes
  locally and fails there, or the reverse.

## Containers

- **Multi-stage.** Build in one stage; ship a minimal runtime stage (slim or distroless)
  with only what the app needs to run.
- **Pinned base images**, by digest or an exact version, never `latest`.
- **Not root.** A `USER` with no privileges; a read-only filesystem where the platform
  allows it.
- **No secrets in layers.** Build secrets come through BuildKit secret mounts
  (`--mount=type=secret`), never `ARG`, `ENV` or a copied file; `.dockerignore` keeps out
  `.env`, `.git`, local data and build output.
- **Signals reach the app.** `CMD` and `ENTRYPOINT` use the exec form, so `SIGTERM` reaches
  the process and its graceful shutdown runs (`operability.md`). One process per container.
- **Health** is the app's own liveness and readiness (`operability.md`), wired to the
  platform's probes or `HEALTHCHECK`.
- **Scanned.** The image is scanned for known vulnerabilities (Trivy, Grype) in CI; a high
  or critical finding is a security finding, fixed or shown not to apply.

## Infrastructure as code

- **State is remote, locked and encrypted** (an S3 bucket with locking, Terraform Cloud,
  GCS), and never committed. Provider and module versions are pinned, and
  `.terraform.lock.hcl` is committed.
- **Plan, read, apply that plan.** Every change shows its `terraform plan` (or the tool's
  diff) and applies the saved plan, so what runs is what was read. A plan that replaces or
  destroys a data store is a decision for the user.
- **Data stores can't be destroyed by accident:** `prevent_destroy`, deletion protection
  or the provider's equivalent.
- **No secrets in the code.** Values come from a secret manager or the pipeline, never a
  committed `tfvars` file or a manifest.
- **Kubernetes:** every container has resource requests and limits, liveness and readiness
  probes, `runAsNonRoot` and no privilege escalation, and an image by digest or exact tag.
  Secrets come from a secret manager or an external-secrets operator, not plain manifests
  in the repo. Several replicas get a `PodDisruptionBudget`.

## Deploys and rollback

- **Build once, promote the same artifact.** The image or bundle tested in CI, named by
  digest or commit, is what goes to staging and then to production; environments differ
  only in configuration (`operability.md`).
- **Migrations run before the code that needs them**, as their own step, expand-and-contract
  (`data-and-apis.md`), so the version running during the deploy keeps working.
- **No dropped requests.** A rolling or blue-green deploy, gated on readiness; old
  instances drain before they stop.
- **Checked after.** Each deploy runs a smoke check against the new version (health, and
  the main flow's first request), and rolls back automatically when it fails.
- **Rollback is one command, and tested:** redeploying the previous artifact. Its steps
  are in the runbook (`docs-and-setup.md`).
- **Preview environments** never use production data or production secrets.

## Backups

- Automated, encrypted, kept somewhere a mistake in the main account can't delete them,
  with a retention the plan sets.
- **A backup counts once a restore has worked.** The restore is a runbook step, run on a
  schedule into a scratch environment, timed against the plan's recovery objectives (how
  much data may be lost, how long recovery may take).

## Guards

Most of this is checkable; make the checks guards (`guards.md`), inside the project's
check command:

- **Workflows:** actionlint, and zizmor for their security (unpinned actions, injection,
  excess permissions, `pull_request_target` misuse).
- **Dockerfiles:** hadolint; Trivy or Grype on the image.
- **Infrastructure:** `terraform validate` and `fmt -check`, tflint, and Checkov or Trivy
  config scanning. Kubernetes manifests: kubeconform and kube-linter.

## Review

- Which jobs can write to the repository or read a secret, and does each need to?
- Can any text from a pull request, issue or branch name end up executed?
- Does the image run as root, carry a secret in any layer, or float on a tag?
- Is what reaches production exactly what CI tested? What happens to requests in flight
  during a deploy, and to the running version while its migration runs?
- If this deploy fails its smoke check, what brings back the previous version, and has
  that been run?
- When was a backup last restored, and how long did it take?
