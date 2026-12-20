# Build journal

A running log of how Moonlighter was built: decisions, surprises, and feedback on Tirion, Omega and SonarQube Cloud. Newest entries at the bottom of each day.

**Who does what**
- **Tirion** (Claude plan, Claude Sonnet 5.5, medium effort, Workspace access) writes the code.
- **Claude Code** plans each task, writes the prompts for Tirion, reviews diffs, runs tests and commits.
- **The human** decides and approves each phase.

## 2026-12-20

### Phase 1: reading the docs

- **Omega is a TypeScript framework.** Agents, tools and workflows need Node.js ≥ 22.18. Python only gets `omega-client` for calling a served agent. The original brief assumed Python, so Moonlighter is TypeScript and only the demo target is Python.
- **The SonarQube Cloud Free plan analyzes only the main branch**, plus PRs whose target is main. The brief said "run a SonarQube scan on the branch", which isn't possible on the free plan. The proposal works around it by scanning each fix into a scratch project as that project's main branch (see `ARCHITECTURE.md` §4).
- **Some SonarQube docs are blocked for automated clients.** `sonarcloud.io/web_api` and `/api/webservices/list` return HTTP 403 to automated fetches. The API reference at `api-docs.sonarsource.com` works. Per-issue response fields are still unverified and need checking in the OpenAPI JSON before phase 3.
- **Older Sonar Web API names are deprecated** but still documented side by side with the new ones:
  - `statuses` → `issueStatuses`
  - `severities` → `impactSeverities`
  - `types` is deprecated
  - `hotspots/search` and `qualitygates/project_status` are also marked deprecated, with no replacement named on those pages.
- **Omega's crash-safety recipe (cookbook 39) warns** that a tool step that was mid-flight when the process died **runs again on resume** (`OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`). So every side effect in Moonlighter has to be idempotent on its own: look up a PR before creating one, use deterministic branch names.
- **The hackathon page puts both tools at the centre.** It describes the "Best" integration as "Omega agents hand every change to Tirion, and nothing merges until SonarQube passes it", and it requires Tirion to be the main build tool. That's why Tirion writes the code here and Claude Code only directs and reviews.

### Setup

- **Installs:**
  - Node 22.24.0 via `brew install node@22`. It's keg-only, so it had to be added to the PATH in `~/.zshrc`.
  - Tirion 0.5.0.983 via the official installer with `--no-app`. The installer checked the download's SHA-256 and SonarSource's Developer ID signature.
- **`tirion auth login --setup` fails under Claude Code's `!` prefix** with "choosing a provider and a model needs a terminal". It has to run in a real terminal window.
- **No API keys available, and only a 16 GB Mac** (about 8–10 GB free for a model). So Tirion signs in with the existing Claude Pro plan; Tirion offers Claude plan, ChatGPT and Copilot sign-ins. The overnight run will use a free Gemini key, with Ollama as the documented fallback.

### Tirion feedback / weird things

- **Bug: one prompt kills the Claude plan provider every time.** `tirion --mode ask --prompt "List the top-level files in this folder in one line."` fails with `provider stream failed: Claude Code stopped before it answered · try again; gave up after 5 reconnect attempts`.
  - It reproduces in a plain terminal, so it isn't caused by running Tirion from inside Claude Code.
  - Each attempt is about 16.7k input and 16 output tokens, and the request is marked `failure_kind: validation`, `retryable`. Tirion retries it 5 times, so a failed one-line question is billed as about 100k input tokens.
  - **What works:** "Say OK." (no tools), "Read LICENSE and tell me its first line" (1 tool call), and "create a file, then cat it" (2 tool calls) all succeed on Sonnet 5.5, Haiku 5.5 and Opus 5.5.
  - Our guess: one tool, maybe the directory listing or code-index tool, produces a call that the Claude Code bridge rejects. To report via `/report`.
- **The error message points the wrong way.** "Claude Code stopped before it answered" suggests the subscription or the CLI is broken. Effort level and nesting were both red herrings.
- **Doctor doesn't catch it.** `tirion doctor` is thorough (sandbox, git, TLS, idle sleep) and reported everything OK while every tool-using prompt of this kind failed.
- **Two different default models.** Setup saved `default_build_base_model = "claude-opus-5-5"` on the provider profile even though Sonnet 5.5 was chosen as the build model. The role mapping correctly uses Sonnet, but having two defaults is confusing.
- **Headless mode is good for scripting.** `--format result-json` gives the session ID, outcome, exit code and detailed per-request token usage, including retries and the "subscription covered" cost.

### Phase 2: state store, run log, resume

**How each task ran:** Claude Code wrote a spec, Tirion built it headless (`tirion --allow-network --prompt @spec.md --format result-json`), and Claude Code reviewed the diff and reran the tests. Any problem went back to the same Tirion session (`--resume <id>`) as review feedback. Claude Code never edited the code directly.

| Task | Tirion session | Review rounds | Tokens in / out | Est. cost (covered by Claude Pro) |
| --- | --- | --- | --- | --- |
| Scaffold (TS, vitest, node:sqlite) | `sess_880749ad076823db` | 1 (network) | 224k / 4k | $0.23 |
| SQLite state store + queue | `sess_e6621032b035e780` | 1 | 391k / 17k | $0.44 |
| JSONL run log + heartbeat | `sess_eb072c5f18a49113` | 1 | 371k / 9k | $0.29 |
| Job runner + resume + SIGKILL test | `sess_c4f6acd5332dff96` | 1 | 716k / 15k | $0.53 |

Result: 42 tests, about 99% line coverage on `src/`. They passed three runs in a row, including two real SIGKILL tests.

**Review catches (bugs Tirion's first version had, found in review and fixed by Tirion):**
- **SQL that SonarQube would flag.** Tirion built SQL with template strings (`${column}`, `${conflictSet}`). The values were constants, so it was safe, but SonarQube rule S2077 flags any formatted SQL as a security hotspot, and the default quality gate requires hotspots to be reviewed. Tirion replaced it with static statements and `COALESCE(?, col)`.
- **A torn last log line swallowed the next entry.** After a SIGKILL mid-write, the next line was appended onto the fragment, and the reader dropped both. The first line after a restart is the "resumed" entry, so the pull-the-plug proof would have lost exactly the line it needs. Now the log seals a torn tail with a newline when it reopens, and there's a regression test for it.
- **Run ids with one-second resolution.** A finish followed by a new start in the same second crashed on `UNIQUE runs.id`. Tirion first worked around it *in the tests* with a ticking clock; review moved the fix to the source (millisecond ids plus a `-2` suffix on collision).

**Weird things / feedback:**
- **Network has to be allowed up front.** Headless Tirion refused `npm install` with "no up-front headless network posture was stated". The run needs `--allow-network`, or `[permissions] unattended_network_consent = "allow"`. The refusal message named both fixes, which helped.
- **A trailing wait.** Each headless run ends with "Waiting for the memory pass to end; ctrl+c stops waiting", which adds a few seconds after the answer.
- **Our own `.gitignore` bug, not a tool bug.** The pattern `state/` also matched `src/state/` and `test/state/`, so git showed a "clean" tree while the state store was untracked. Anchored to `/state/`.
- **Node's type stripping rejects TS parameter properties** (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`). Tirion found this when the kill tests spawned a child Node process on the `.ts` sources, and wrote the class without them.
- **`node:sqlite` works under vitest 5 with no config,** but prints Node's ExperimentalWarning.
- **A missing row in the coverage table.** `vitest --coverage` left `src/log` out of the text table once, though `lcov.info` had it. Not seen again.
- **Claude plan quota.** Phase 2 used about 1.7M input tokens, mostly cached. Tirion re-sends a ~16k-token system prompt with every request, and a resumed session carries the whole conversation.

### Phase 3 prep

- **Decision:** the Verifier uses **A, the scratch-project scan**. Each fix is analyzed as the main branch of `<projectKey>-moonlighter-verify`. This works on the Free plan and in dry-run mode, and only verified fixes become PRs.
- **The OpenAPI spec has examples, not schemas.** Sonar's official file (`api-docs.sonarsource.com/_bundle/content/cloud/v1/openapi.json`, 658 KB) gives response shapes only as examples. The issue fields we depend on are in `docs/SONAR_API.md`.
- **Two surprises in the issue data:**
  - `effort` is a string like `"2h1min"`, not a number.
  - The old `type` field shows `RELIABILITY` in the example, a software-quality value, not `BUG` or `CODE_SMELL`. It's deprecated anyway; rank by `impacts` instead.
- **No Java on this Mac** (`Unable to locate a Java Runtime`). The SonarScanner needs one, so it has to be solved in phase 4.

### Phase 3: Scout and the SonarQube client

| Task | Tirion session | Review rounds | Notes |
| --- | --- | --- | --- |
| Demo target app (`tidepool`, about 39 planted issues) | `sess_b26118919658c287` | 0 | 38 tests, 46% coverage, `PLANTED_ISSUES.md` |
| Config, retry, Sonar client, Scout, CLI | `sess_fdc81b9268164b87` | 1 | 100 tests. 2 earlier attempts crashed, see below. |

**Review catch:** `AbortSignal.timeout()` rejects with a `DOMException` named `TimeoutError`, not `AbortError`, so timed-out Sonar calls were never retried. Tirion fixed it and added a test.

**Tirion feedback / weird things:**
- **Root cause of the "Claude Code stopped before it answered" crash.** We traced it through the session's `events.jsonl`:
  1. The model ran a shell command that touched `.env.example`.
  2. Tirion treats any `.env*` path as a credential path (`hazard: sensitive_path`), and in headless mode raised a permission card that was "allowed once and recorded".
  3. The command then ran as a background job waiting on a "permission continuation".
  4. The **next** request to the Claude plan provider failed validation five times, and the session died.
  
  The earlier "list the files in this folder" crash is very likely the same thing. **Workaround:** tell Tirion in the prompt never to read `.env*` files, and give it their contents inline. With that, the same spec completed on the first try. To report.
- **Secret masking reaches Tirion's own summary.** While building the demo, Tirion's secret masking redacted the planted dummy password in its tool output, so its summary couldn't say what was in the file. The file itself was correct.
- **The sandbox blocks Homebrew Python's `__pycache__` writes.** This is harmless.
- **`moonlighter-ci` was the token's name, not an organization.** `GET /api/organizations/search?member=true` showed the real organization key, `lozsku`, the personal GitHub-linked org.

### Phase 3: going live

- **CI on both repos:** `SonarSource/sonarqube-scan-action@v9.0.0` (released 2026-12-16), with `actions/*@v7`. Tirion wrote both workflows, `sess_6127e3d55220bbab` and `sess_125a7a6b5cf5c619`.
- **Pushing workflows needs the `workflow` scope.** GitHub refused the push until the `gh` login had it (`gh auth refresh -s workflow`).
- **Moonlighter's quality gate passes on its first analysis:** coverage 94.7%, 0 bugs, 0 vulnerabilities, 0 hotspots, 0% duplication.
- **Big SonarQube Cloud surprise: the default Python profile is now "Sonar way core"** (314 rules). It doesn't turn on most maintainability rules: S1481 unused locals, S3776 cognitive complexity, S1192 duplicated literals, S125 commented-out code, S1066, S5754, S117, S1542, S1172, S107 and S1135. The first scan of the demo found **2 issues instead of about 39**.
  - The built-in alternatives are "Sonar way extended" (350 rules), "Sonar way comprehensive" (497) and "Sonar agentic AI" (388).
  - `api/qualityprofiles/add_project` (one project) is refused on the Free plan: "Organization … is not allowed to perform this action".
  - `api/qualityprofiles/set_default` (the org default) works, so the org's **Python** default is now "Sonar way comprehensive". Moonlighter is TypeScript, so its profile is unchanged, and the quality gate wasn't touched.
  - After a rerun the demo shows **30 issues**.
- **Planted issues that SonarQube didn't report:**
  - **Unused imports:** no Python profile contains `python:S1128`.
  - **"Too many parameters" (S107):** Python's default threshold is 13, and 8 were planted.
  - **The two security hotspots** (a hardcoded dummy password and `random` used for a coupon code): 0 hotspots were reported.
- **First live `moonlighter scout`:** 30 issues found, 27 queued and ranked, 3 skipped with reasons (2 TODOs on the deny list, and one 32-minute complexity refactor over the 30-minute limit). A second run left the same 30 rows. The one bug, `openDb` not creating `state/`, was fixed by Tirion in `sess_81832a18e329bdbf`.

### Phase 4: Fixer, Verifier, PRs

| Task | Tirion session | Notes |
| --- | --- | --- |
| Fixer: git, Omega model helper, Tirion through Omega's subagent runner | `sess_68ef5d605d9d41f3` | 123 tests |
| Verifier, `decide()`, PR step, `moonlighter run` | `sess_c47c81cfea5eed9f` | 172 tests |
| Fixes from the first live run (below) | `sess_dc9dcfc8897d6a06` | 181 tests |

**Facts checked before building:**
- **⚠️ An npm name trap in the Omega docs.** The code samples import `@omega/core`, which is the monorepo alias. On npm, `@omega/core` is an **unrelated third-party alpha package**. The real package is `@future-agi/omega-core@1.7.0`. Installing it in a scratch folder confirmed every API we use: `runAgent`, `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox`, and `scriptedModel` (from `/testing`).
- **Gemini through Omega has no built-in price,** so the spend cap uses `maxRunTokens`. A probe call with the free AI Studio key: 113 tokens, `costUsd: 0`.
- **`CommandSubagentRunner` returns only bounded stdout previews,** so the runner is built with `previewChars: 200000` to hold Tirion's whole JSON result.
- **`@sonar/scan@5.1.0` downloads its own JRE** (OpenJDK 21), so no Java install was needed.
  - A local scan of the demo took 51 s on the first run.
  - The scratch verify project shows the same 30 issues, and each issue carries a stable line `hash`.
  - The scanner's "QUALITY GATE STATUS: FAILED" on a fresh project is misleading: the API says `NONE`. So the Verifier ignores the scanner's exit code and polls `/api/ce/task` instead.
  - The scanner also leaves `.scannerwork/` in the scanned repo, so its working directory is moved outside the clone.
- **GitHub REST, checked against GitHub's own OpenAPI description:** `GET /repos/{o}/{r}/pulls?head=owner:branch&state=all` (lookup before create), and `POST …/pulls` with `{title, head, base, body, draft}`.

**First live end-to-end dry run** (`moonlighter run --max-fixes 1 --dry-run`) failed, though all 172 unit tests had passed:
1. **Every Tirion call inside Omega's sandbox failed** with "This Claude plan is unavailable".
   - Bisected by hand: `env -i PATH HOME TMPDIR tirion …` fails, and adding `USER`, `LOGNAME` and `SHELL` works. The Claude plan sign-in reads the macOS Keychain.
   - Omega's `LocalSandbox({ inheritEnv: false })` strips those along with the secrets. **Omega feedback:** maybe keep `USER` and `LOGNAME` in the minimal env, or document them.
2. **`git add -A -N -- . ':(exclude).venv'` errors** when the repo already gitignores `.venv`: Git refuses a pathspec that names an ignored path. The tests' temp repos had no `.gitignore`, so they never hit it.
3. **Design flaw: no circuit breaker.** One systemic error marked **all 27 jobs "failed" in 44 seconds**. A team could not leave that running. Fix: stop after 3 consecutive failures.
4. **"Tirion couldn't run" was being recorded as "needs human".** It's an infrastructure failure, not a property of the issue.
5. **Failed jobs were terminal forever.** Fix: requeue failed jobs at the start of each fresh (not resumed) run.

**Lesson:** fakes passed while real-world details broke. The env needed by the Keychain, Git's pathspec rules and a cascade of failures only showed up against the real repo, the real Tirion and the real SonarQube.

**Second live end-to-end dry run: the first complete fix.** Issue `python:S5754` (bare `except:`) in `tidepool/cli.py:36`, about 39 s end to end:

| Step | Time | Result |
| --- | --- | --- |
| fix (Omega → Tirion `sess_d6ef6d3721b943c6`) | 12.6 s | `except:` became `except (ValueError, TypeError):`, 2 lines, 79k Tirion tokens |
| test (`pytest -q` in the clone) | 0.7 s | passed |
| scan (local `@sonar/scan` into the verify project, then CE task wait) | 23.2 s | 30 issues became 29, target gone, 0 new |
| decide | 7 ms | accepted: "tests passed / SonarQube no longer reports python:S5754 / 0 new issues / diff: 2 lines" |
| open_pr (dry run) | 9 ms | would open `moonlighter/python-s5754-aakqkudo` |

- **The fresh run requeued the 27 jobs failed by the first run,** as designed.
- **Bug: the explanation used the fallback text.** `loadDotEnv` fed `.env` into the config only, while Omega's `google:` route reads `process.env.GEMINI_API_KEY`. The fix copies only model-provider keys into `process.env`; Sonar and GitHub tokens stay out of it, so child processes never see them.

### Phase 5 and 6: Reporter, guardrails, pull-the-plug

| Task | Tirion session | Notes |
| --- | --- | --- |
| Reporter + provider-key fix | `sess_587c99ec4b213334` | 213 tests |
| Guardrails, idle polling, simulation, `pull_the_plug.sh`, Makefile, usage-attribution fix | `sess_452f7f638e1c6c70` | 240 tests, `make plug` PASS (verified by Claude Code, not just Tirion's report) |

- **Review catch: usage went to the wrong run.** The fixer credited tokens to `job.runId`, the run that first *queued* the job, so a fix done tonight was billed to an old scout run. The live report said "tokens: not recorded". Fix: the run claims a job when it picks it up.
- **Verified after the fix:** a live dry run recorded 60,196 tokens (≈ $0.04). Gemini wrote the explanation ("Replace bare except clause with KeyError to avoid catching SystemExit."), and gate-after was recorded.
- **Plan-limit handling** matches substrings in Tirion's error text, since Tirion doesn't document its wording for usage-limit errors. Unknown systemic failures still trip the circuit breaker, which now pauses (up to 6 times) instead of ending the night.
- **Omega's role is narrower than the phase 1 diagram claimed.** It runs the model agents (`runAgent` with a spend budget) and runs Tirion as a sandboxed subagent. Per-job checkpoints are Moonlighter's own SQLite runner: Omega's workflow resume re-runs a tool step that was in flight (cookbook 39), which we need anyway. The README describes it as built.

### The real runs

| Run | Window | Result |
| --- | --- | --- |
| First real run (`docs/evidence/first-real-run/`) | 04:28 → 04:38 IST, **10 min** | 10 verified PRs (#1–#10), 755k tokens, ≈ $0.46 |
| Six-hour run (`docs/evidence/six-hour-run/`) | 11:19 → 17:49 IST, **6h 29m** | 17 verified PRs (#11–#27), 0 rejected, 0 failed, 194 heartbeats, longest gap 2 min, 1.24M tokens, ≈ $0.71 |

**Mistake: the first "overnight" run ended after 10 minutes.**
- `maxFixesPerNight: 10` was reached at about one fix per minute, and the fix limit beat `--until`.
- The fix (`sess_60e68a08c6c1e292`):
  - pace fixes with `minMinutesBetweenFixes` (20). PRs trickle in rather than landing all at once, which also keeps Tirion under the plan's rolling limit.
  - with a deadline, hitting the fix limit idles instead of exiting.
- The six-hour run then paced 17 fixes until 15:11, and idle-polled SonarQube every 20 min until the deadline.

**Review catch from the real PR list: branch-name collisions.**
- Three branches ended in `aakqkudt`: SonarQube issue keys share long prefixes, and the branch used the first 8 characters. Two same-rule issues could have shared a branch and "reused" each other's PR.
- Fix: hash the full key into the branch name.

**Report polish (`sess_0b143d8b5206201c`), from reading the real report:**
- The counts didn't add up across runs, so it now shows "fixed earlier".
- The wording was "stopped early: deadline reached", which isn't early.
- Fallback explanations were repetitive.
- It now flags API-visible fixes: PR #20 renames a public function, and PR #14 removes a parameter.

**Gemini free tier:** 4 of 17 explanations fell back to the deterministic text, probably rate limits. The fallback did its job.

**Fix quality, spot-checked:**
- The fixes are minimal and idiomatic: `except (ValueError, TypeError)`, merged `if`s, extracted constants, and helper functions for S3776.
- Several PRs touch the same file, so they conflict with each other once one is merged. A future version could rebase the remaining open PRs after a merge.
