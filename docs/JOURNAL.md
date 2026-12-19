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

_(in progress)_
