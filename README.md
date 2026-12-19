# 🌙 Moonlighter: your repo's night shift

Moonlighter is a team of agents that works on your repository **overnight, unattended**. It pulls code-quality issues from **SonarQube Cloud** and has **Tirion** make the smallest possible fix for each one. It then proves the fix with your tests and a fresh SonarQube scan, and opens a pull request only for fixes that pass. In the morning you get a short `MORNING_REPORT.md`.

It is built to survive the night:
- Every step is checkpointed in SQLite and logged to JSONL.
- A `kill -9` at any moment resumes without redoing work or opening a duplicate PR.
- It pauses itself when it hits a plan usage limit, then carries on.
- Budgets and guardrails stop it cleanly. It never crashes because one issue went wrong.

Built for the WeMakeDevs **Night Shift** hackathon.

## The problem

Every codebase carries a long tail of small, well-understood issues: a bare `except:`, an unused variable, a collapsible `if`, a duplicated string literal. Each one takes five minutes, and nobody ever spends those five minutes, so the backlog grows and the quality gate drifts.

These are exactly the tasks an agent can do safely, **if** someone checks its work. Moonlighter is that someone. It doesn't trust the fix; it verifies it.

## How it works

```mermaid
flowchart LR
  SQ[(SonarQube Cloud)] -->|open issues + rules| S[Scout]
  S -->|"rank, skip risky (hotspots, big refactors, deny list)"| Q[(SQLite queue\njobs + checkpoints)]
  Q -->|next job| F[Fixer]
  F -->|"Omega subagent runner,\nsandboxed env"| T[[Tirion\nheadless]]
  T -->|smallest fix on moonlighter/* branch| F
  F --> V[Verifier]
  V -->|"1. tests\n2. scan branch into\nscratch Sonar project"| SQ
  V -->|"rejected once: retry with reason"| F
  V -->|"rejected twice"| H[needs human]
  V -->|verified| PR[open PR\nnever main]
  PR --> GH[(GitHub)]
  Q --> R[Reporter]
  R --> MR[MORNING_REPORT.md]
  Q -.every action.-> L[runs/*.jsonl]
  HB[heartbeat] -.every 2 min.-> L
```

| Agent | Job |
| --- | --- |
| **Scout** | Pulls open issues and hotspots from the SonarQube Cloud API. It skips security hotspots, issues with more than `maxEffortMinutes` of effort, and deny-listed rules, each with a recorded reason. It ranks the rest by severity and effort and enqueues them. Enqueueing is idempotent, so re-running the Scout never duplicates a job. |
| **Fixer** | Clones the target into its own work folder and creates `moonlighter/<rule>-<key>` from `origin/main`. It hands the issue (rule, description, file and line) to **Tirion** to make the smallest fix, then commits it. An Omega agent writes the one-line explanation that goes in the PR. |
| **Verifier** | Runs the target's tests, then scans the branch into a scratch SonarQube project and compares issues by rule, file and line hash. A fix is rejected if the tests fail, the diff is too big, the issue is still there, or the fix introduced a new issue. The first rejection sends the reason back to the Fixer; the second marks the issue **needs human**. |
| **PR step** | Pushes the branch, looks for an existing PR for that branch, and creates one only if there is none. The title, one-line explanation and verification checks go in the PR body. It never pushes to the base branch. |
| **Reporter** | Writes `MORNING_REPORT.md` from SQLite and the run log alone, so it works even after a crash. |

## Tirion and Omega: who does what

- **[Tirion](https://www.sonarsource.com/), Sonar's coding agent, built Moonlighter.**
  - Claude Code wrote a spec for each phase. Tirion (Claude Sonnet, headless `tirion --prompt @spec --format result-json`) wrote the code and tests.
  - Claude Code reviewed every diff, ran the tests and the live runs itself, and sent problems back to Tirion as new specs.
  - Every commit names the Tirion session that wrote it. [`docs/JOURNAL.md`](docs/JOURNAL.md) logs each session, what the review caught, and the odd things we ran into.
- **Tirion is also the Fixer's hands at runtime.** Moonlighter calls it once per issue.
- **[Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`) is the agent runtime inside Moonlighter:**
  - `CommandSubagentRunner` + `createShellSubagentProfile` + `LocalSandbox` run Tirion as a sandboxed subagent. Tirion gets a minimal environment, so the SonarQube and GitHub tokens never reach it, plus a time limit and its JSON result back.
  - `runAgent` with a `spendBudget` (a per-call token cap) runs the model agents: the Fixer's PR explanation and the Reporter's one-line summary. Both have deterministic fallbacks, so a model outage can't stop the night.
  - The model is configurable: `google:gemini-3.5-flash` (free AI Studio key) by default, or `ollama:<model>` for a fully local setup.
- **Durability is Moonlighter's own,** and deliberately simple. The SQLite queue holds the current step of each job, and every step is safe to run twice:
  - The clone is reused and the branch is recreated from `origin/main`.
  - The commit is skipped if nothing changed, and the scan is pinned to its own SonarQube processing task.
  - The PR step looks up the existing PR before creating one.
  - After a crash, the interrupted step runs again and finished steps are skipped.

## Setup

You need Node ≥ 22.18, git, Python (for the demo target), a SonarQube Cloud token, and Tirion signed in.

```bash
git clone https://github.com/Lozsku/Moonlighter && cd Moonlighter
make setup          # checks Node, installs, builds, creates moonlighter.config.json and .env
```

Fill in `.env`. Secrets only ever come from environment variables, and `.env` is gitignored:

```bash
SONAR_TOKEN=...            # SonarQube Cloud, "Execute Analysis" + "Browse"
SONAR_ORGANIZATION=...
GITHUB_TOKEN=...           # only for real PRs; contents + pull requests write
GEMINI_API_KEY=...         # optional: model for explanations (or use ollama:...)
```

Then edit `moonlighter.config.json`:

| Section | What it sets |
| --- | --- |
| `target` | repo, `githubRepo`, `baseBranch`, `sonarProjectKey`, `setupCommand`, `testCommand` |
| `limits` | `maxFixesPerNight`, `maxAttemptsPerIssue`, `maxDiffLines`, `maxEffortMinutes`, `budgetTokens`, `budgetUsd`, `maxConsecutiveFailures`, `maxCooldowns`, `cooldownMinutes`, `idlePollMinutes` |
| `scout` | `denyRules`, `allowRules`, `skipSecurity` |
| `model` | `id`, e.g. `google:gemini-3.5-flash` or `ollama:qwen3:8b` |
| `tirion` | `command`, `timeoutSeconds`, `limitPatterns` |
| `dryRun` | `true` means no push and no PR, ever |

> **SonarQube Cloud Free plan:** only the main branch is analysed. The Verifier therefore scans each fix branch into a scratch project, `<project>-moonlighter-verify`, as that project's main branch, and compares the results with the real project.

## The overnight run

```bash
make scout                 # look at what it would do
make run                   # one fix, dry run, end to end
make night UNTIL=07:00     # the real thing: real PRs, Mac kept awake with caffeinate
```

`make night` keeps the machine awake, and stops cleanly at the deadline or on Ctrl-C (writing the report either way). Guardrails:

| Guardrail | What it does |
| --- | --- |
| `maxFixesPerNight`, `budgetTokens`, `budgetUsd` | Stop cleanly, then write the report |
| `maxAttemptsPerIssue` | Rejected twice means needs human |
| Retry with backoff | For SonarQube, GitHub and Tirion connection drops (429, 5xx, timeouts) |
| Circuit breaker | 3 failures in a row means something systemic is wrong: **pause** instead of burning the queue |
| Plan-limit pause | Tirion's usage-limit errors pause until the stated reset time, then resume |
| Idle polling | With `--until`, an empty queue re-scouts every 20 minutes for new issues |
| One bad issue | Is marked failed with its reason; the run continues |
| Dry run | `dryRun: true` or `--dry-run`: everything except push and PR |

Every action is a line in `runs/<run-id>.jsonl`: timestamp, agent, job id, step, outcome, duration, and detail. A heartbeat is logged every 2 minutes.

## The pull-the-plug test

```bash
make plug          # simulation: real state, runner, log and reporter; fake steps; no credentials
make plug-real     # against the configured target, dry run, 2 fixes
```

`scripts/pull_the_plug.sh` starts a run and waits until a job is mid-step. Then it pulls the plug:
1. `kill -9`, no cleanup.
2. Prints the saved state, restarts the run, and checks the log with `jq`.

```
PULLED THE PLUG at test of job 1
-- saved state (job, status, step)
   1	in_progress	test
   2	queued	fix
== restarting
== verification
PASS   second process logged a runner 'resumed' entry; restarts >= 1  restarts=1
PASS   no step that logged ok before the kill was started again       none redone
PASS   interrupted step re-run exactly once                           1:test ran 1x
PASS   every job worked on ended done                                 jobs 1,2,3,4,5, not done: 0
PASS   restarted process exited cleanly                               exit 0
PASS
```

The unit tests include a two-process version: a child process is SIGKILLed mid-step and the parent resumes it.

## Sample morning report

From a real dry run against the [demo target](https://github.com/Lozsku/moonlighter-demo-target), a small Python package with about 30 planted SonarQube issues:

```markdown
# 🌙 Moonlighter morning report

_Sunday, 20 December 2026 · run `run-20261219T224526382Z`_

**Fixed 1 of 30 issues while you slept (dry run: no PRs opened).**

> Good morning, we fixed 1 of 30 found issues in a dry run with 25 queued, stopping when the max jobs limit was reached.

## At a glance

| | |
|---|---|
| Window | Sun 20 Dec 04:15 → 04:16 (40s) |
| Restarts survived | 0 |
| Quality gate | ✅ OK → ✅ OK |
| Issues | 30 found · 1 fixed · 0 needs human · 0 failed · 0 skipped · 25 left in queue |
| Tokens and cost | 60,196 tokens · ≈ $0.04 |

## ✅ Fixed (1)

- dry run: branch `moonlighter/python-s5754-aakqkudi`: Replace bare except clause with KeyError to avoid catching SystemExit. · `python:S5754` at `tidepool/invoices.py:41`
```

The verification behind that fix: tests passed; SonarQube no longer reports `python:S5754` (30 issues down to 29); 0 new issues; diff of 2 lines.

## Development

```bash
make test          # vitest with coverage (unit tests for queue, checkpoint/resume, Verifier rules, ...)
npm run typecheck
```

CI (`.github/workflows/ci.yml`) runs typecheck, tests with coverage and the SonarQube Cloud scan on every push. Moonlighter's own `main` passes its SonarQube quality gate.

| Path | Contents |
| --- | --- |
| `src/state` | SQLite runs and job queue, migrations |
| `src/log` | JSONL run log (fsync per line, torn-tail repair), heartbeat |
| `src/runner` | job runner, session (start or resume), cool-down, overnight loop |
| `src/agents` | scout, fixer, verifier (+ pure `decide()`), PR, reporter, simulate |
| `src/sonar` | SonarQube Cloud client, scanner wrapper |
| `src/git` | clone/branch/commit/push guards, GitHub client |
| `src/guardrails` | retry with backoff, HTTP helpers |
| `docs/` | architecture, verified SonarQube API notes, build journal, video plan |

## AI tools used

- **Tirion** (Sonar), using **Claude Sonnet 5.5** through a Claude plan. It wrote Moonlighter's code and tests, and it is the Fixer at runtime.
- **Claude Code**, using **Claude Opus 5.5**. It researched the APIs (official docs and source only), wrote the specs for each phase, and reviewed every change Tirion made. It also ran the live tests and kept the journal.
- **Omega** (`@future-agi/omega-core`) is Moonlighter's agent runtime, with **Gemini 3.5 Flash** (free tier) as the runtime model for PR explanations and the report summary.
- **SonarQube Cloud** finds the issues for Moonlighter to fix, and runs the quality gate on Moonlighter's own code.

## License

Apache-2.0
