# Moonlighter: architecture proposal (phase 1)

Status: proposal for review. No code yet.

## 1. What the docs changed in the brief

| Finding | Source | Consequence |
| --- | --- | --- |
| Omega agents, tools and workflows are defined in **TypeScript on Node.js ≥ 22.18**. Python only gets a client for a served agent. | Omega `README.md` ("TypeScript framework, Python client") | Moonlighter is written in TypeScript. The demo target stays Python. |
| Omega ships SQLite stores and its own docs write workflow checkpoints with the built-in `node:sqlite` (`DatabaseSync`). | `docs/public-docs/how-to/workflows/save-checkpoints-to-your-own-store.md` | State in one SQLite file, with no native dependency to build. |
| Omega workflows resume after `SIGKILL` from the last checkpoint. A tool step that was running when the process died **runs again** unless there is a durable tool journal. | Cookbook `39-crash-safe-workflow` | Every side-effecting step (push, open PR) must be idempotent in its own right. |
| Omega can run an outside coding CLI as a sandboxed subagent (`createShellSubagentProfile`, `CommandSubagentRunner`, `LocalSandbox` with `inheritEnv: false`). | Cookbook `52-supervise-cli-subagents` | The Fixer hands every edit to **Tirion CLI**. That is the "Best" integration tier on the hackathon page. |
| Omega has a hard spend cap: `spendBudget: { maxRunUsd }`, plus one ledger shared across runs. | Cookbook `09-budget-capped-agent` | The budget guardrail uses Omega's own mechanism, not one we write ourselves. |
| Tirion has a headless mode: `tirion --prompt "…" --format result-json` returns `final_text, outcome, session_id, usage`. Its exit codes include `75` (provider lost, safe to rerun). `--prompt-permission-mode fail-on-ask`, `--cd`, `--timeout`. | tirioncode.com/docs/automation | The Fixer can script Tirion and read its token usage for the report. |
| Tirion **Vortex** checks edits against SonarQube Cloud as it writes them (Guide → Verify → Solve). It is set up with `tirion vortex setup --cloud eu --organization … --project …` or `TIRION_VORTEX_*` env vars. | tirioncode.com/docs/vortex | The Fixer's edits are already checked by Sonar before the Verifier sees them. |
| Both Tirion and Omega support **Ollama**. | Tirion `docs/local-models`, Omega `integrations/models/ollama.md` | Model choice is one config switch: a cloud key or a local model. |
| SonarQube Cloud **Free plan: "Only main branch analysis"**, and PR analysis "only if the target branch is the main branch". Automatic Analysis cannot do branches or coverage. | docs.sonarsource.com subscription plans and automatic analysis | The Verifier **cannot scan an arbitrary branch** on the free plan. See §4. |
| Web API: `GET /api/issues/search` (`componentKeys`, `organization`, `branch`, `pullRequest`, `issueStatuses`, `impactSeverities`, `p`, `ps≤500`), `GET /api/qualitygates/project_status` (`projectKey`, `branch`, `pullRequest`), `GET /api/hotspots/search` (`projectKey`, `status`), `GET /api/rules/show` (`key`, `organization`), `GET /api/ce/task` (`id`). Auth: `Authorization: Bearer <token>`. HTTP 429 means rate limited. | api-docs.sonarsource.com (cloud v1) | The endpoints the Scout and Verifier need. The per-issue response fields are **not yet verified**; I'll read the OpenAPI JSON in phase 3 before using them. |

## 2. Architecture

```mermaid
flowchart LR
  subgraph Night["moonlighter run (one Node process, Omega runtime)"]
    S[Scout agent] -->|enqueue ranked jobs| Q[(SQLite: runs, jobs, steps)]
    Q -->|next job| W{{Omega workflow per job\ncheckpointed in SQLite}}
    W --> F[Fixer agent]
    F -->|delegates edit| T[[Tirion CLI\nheadless + Vortex]]
    F --> V[Verifier agent]
    V -->|reject once with reason| F
    V -->|verified| PR[Open PR]
    V -->|2nd failure| H[needs_human]
    Q --> R[Reporter agent]
  end
  SQ[(SonarQube Cloud API)] --> S
  SQ --> V
  PR --> GH[(GitHub)]
  R --> MR[MORNING_REPORT.md]
  W -.every action.-> L[runs/run.jsonl]
  HB[heartbeat timer] -.every 2 min.-> L
```

**How each agent works.** Each one is an Omega agent with a single job. Its model calls go through Omega's runtime, so token use and the `spendBudget` cap are tracked in one place. Deterministic work (API calls, git, tests) runs as Omega **tool steps**, and judgement (ranking, the one-line explanation, the morning summary) runs as **agent steps**.

- **Scout:** `issues/search` (open, unresolved) and `hotspots/search` → filter → rank → upsert into `jobs`. Hotspots, `VULNERABILITY` issues, rules on a deny list, and issues with `effort` over the limit are recorded as `skipped` with a reason, never silently dropped. Ranking is `impactSeverity` weight ÷ effort, then a rule allow list of mechanical fixes (unused import, duplicated literal, cognitive complexity in small functions, etc.).
- **Fixer:** creates the branch `moonlighter/<issue-key>` from a fresh `main`, then runs Tirion through Omega's `CommandSubagentRunner`. The task contains the issue, the rule description from `rules/show` and "smallest change, don't touch other files", and on a retry also the Verifier's reason. The sandbox has `inheritEnv: false`, so only the variables we list are passed. The Fixer checks the diff is small (`git diff --stat` within limits) and has the model write the one-line explanation.
- **Verifier:** a pure function `decide(evidence) → accept | retry(reason) | needs_human(reason)`. The evidence is: test exit code, whether the original issue is gone, new issues introduced, quality gate status, and diff size. This is the part with the heaviest unit tests. Collecting the evidence is described in §4.
- **Reporter:** reads only SQLite and the JSONL log, so it can run on its own (`moonlighter report`) even after a crash. It writes `MORNING_REPORT.md`.

## 3. Durability

- **SQLite (`state/moonlighter.db`, WAL mode)**
  - `runs(id, started_at, ended_at, status, restarts, gate_before, gate_after, tokens, cost_usd, stop_reason)`
  - `jobs(id, run_id, issue_key UNIQUE, rule, file, line, severity, effort, rank, status, step, attempts, branch, pr_url, pr_number, explanation, last_reason, created_at, updated_at)`
  - `workflow_checkpoints(thread_id = job id, …)` through Omega's checkpoint saver
- **Job state machine:** `queued → fixing → testing → scanning → deciding → opening_pr → done`. The side exits are `retry` (back to `fixing`, at most once), `needs_human` and `skipped`. A step is written **before** its side effect starts and committed **after** it succeeds.
- **Idempotent side effects:**
  - The branch name is deterministic.
  - A push is `--force-with-lease` to our own branch only.
  - **Before opening a PR, look one up by head branch.** If it exists, record its URL and go on, so no duplicate PRs.
  - `main` is never written to: a guard refuses any push whose ref isn't `moonlighter/*`.
- **Resume:** at start, if a run with `status=running` exists, it's adopted, `restarts++` is applied, and one `resume` line is logged. Then each unfinished job continues from its saved step. Omega's `AgentWorkflowRunner` resumes the workflow from its checkpoint.
- **Run log:** each line of `runs/<run-id>.jsonl` is `{ts, agent, job_id, step, outcome, duration_ms, detail}`. Writes are appended and fsynced, and a `heartbeat` line is written every 2 minutes.
- **6-hour run:** the runner has a `--until 07:00` window. Once the queue is empty, the Scout polls SonarQube again every N minutes (new pushes to main can add issues), and the heartbeat continues, so the log shows a genuinely unattended night, not a padded one.
- **`scripts/pull_the_plug.sh`:**
  1. Starts a run in dry-run mode against the demo repo.
  2. Waits for the log to show a job in `testing`.
  3. Sends `kill -9`.
  4. Restarts the run.
  5. Uses `jq` on the log to show the `resume` line, that finished jobs were not redone, and that no PR or branch was created twice.

## 4. Verifying on the free plan (decided: A, scratch project)

The free plan can't analyze arbitrary branches, so the Verifier has two possible routes:

- **A. Scratch project (my recommendation).**
  - The Verifier runs `sonar-scanner` locally on the branch checkout. It publishes to a second SonarQube Cloud project, `<target>-moonlighter-verify`, as that project's **main**, which is allowed on the free plan.
  - It waits with `sonar.qualitygate.wait=true`, then compares that analysis with the baseline: the original issue (same rule + file, near the same line) must be gone, and no new issues are allowed.
  - Works in **dry-run**, needs no CI in the target repo, and only verified fixes ever become PRs.
  - Cost: the scanner needs Java. I'd use the `sonarsource/sonar-scanner-cli` Docker image, or the scanner's bundled JRE.
- **B. Draft PR plus PR analysis.**
  - Push the branch and open a **draft** PR against main. The target repo's GitHub Action scans it, which is allowed on the free plan.
  - The Verifier polls `qualitygates/project_status?pullRequest=N` and `issues/search?pullRequest=N`. If it passes, the PR is marked ready; if not, the draft is closed.
  - Judges see Sonar's PR decoration, but dry-run can't verify, and rejected fixes leave closed drafts behind.

I suggest **A as the gate, with B's PR decoration on top for free**: verified PRs still get scanned by the target's CI, so judges see SonarQube pass them on GitHub.

## 5. File layout

```
Moonlighter/
├── src/
│   ├── cli.ts                 # moonlighter run | resume | status | report | scout --dry-run
│   ├── config.ts              # moonlighter.config.json + env, validated (zod)
│   ├── state/{db,queue,runs}.ts
│   ├── log/runlog.ts          # JSONL append + heartbeat
│   ├── sonar/{client,scanner}.ts
│   ├── git/{repo,github}.ts   # branch guard, PR lookup-before-create
│   ├── agents/{scout,fixer,verifier,reporter}.ts
│   ├── agents/verifier-rules.ts   # pure decide(), heavily tested
│   ├── workflow/job-workflow.ts   # Omega defineWorkflow + SQLite checkpoint saver
│   └── guardrails/{limits,retry}.ts
├── test/                      # vitest: queue, resume, verifier rules, guardrails
├── scripts/pull_the_plug.sh
├── moonlighter.config.example.json   # target repo, limits, model (cloud or ollama)
├── .env.example               # SONAR_TOKEN, GITHUB_TOKEN, model keys
├── sonar-project.properties   # lcov coverage for Moonlighter's own gate
├── Makefile                   # make setup | test | run | night | plug | report
├── .github/workflows/ci.yml   # tests + coverage + SonarQube Cloud scan on every push
└── README.md
```

The demo target is a separate public repo, `moonlighter-demo-target`. It's a small Python app with planted issues (unused imports, duplicated blocks, high cognitive complexity, untested modules), pytest, coverage, and its own CI scan.

## 6. Guardrails

- **Limits:** `maxFixesPerNight`, `maxAttemptsPerIssue` (2), `maxDiffLines`, `budget.maxUsd` and `budget.maxTokens`. Hitting a limit sets `stop_reason`, lets the current job finish its step, and then the Reporter runs.
- **Retries:** API and network calls retry with exponential backoff and jitter, and honour HTTP 429 and Tirion's exit code 75. An exception inside a job marks that job `failed` with its reason, and the loop moves on.
- **Dry run:** `dryRun: true` does everything up to the push. It logs the branch, diff and PR body it *would* open.

## 7. What you need to set up

1. **Node.js 22.18+** (it isn't installed yet: `brew install node@22`).
2. **Tirion:** `curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`, then `tirion doctor`.
3. **SonarQube Cloud:** an account and organization, with both repos imported. Turn Automatic Analysis **off** (it conflicts with CI analysis). Create a token.
4. **Tokens in `.env`:**
   - a GitHub token that can push branches and open PRs on the demo repo
   - `SONAR_TOKEN`
   - a model key, or Ollama running with `qwen3-coder`
