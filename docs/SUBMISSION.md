# Night Shift submission checklist

Source: the hackathon page and its Rules tab (wemakedevs.org/hackathons/nightshift), read on 2026-12-20. Last updated 2026-12-20.

**Submissions close Wed 23 Dec 2026, 11:59 PM IST.** Submit on the WeMakeDevs project page.

## Required for submission

| # | Requirement | Status | Where / notes |
| --- | --- | --- | --- |
| 1 | Public GitHub repo, started during the hackathon, with a README explaining what the agents do and how to run them | ✅ done | https://github.com/Lozsku/Moonlighter. README covers the problem, a Mermaid diagram, Tirion and Omega usage, setup, the overnight run, the pull-the-plug test, the real morning report, and "AI tools used". |
| 2 | SonarQube Cloud project link, with the **quality gate passing on main** | ✅ passing (coverage 91.1%, 0 bugs, 0 vulnerabilities, 0 hotspots, 0% duplication) | https://sonarcloud.io/project/overview?id=Lozsku_Moonlighter. CI runs the scan on every push. Recheck after the last push. |
| 3 | A run log showing the agents **worked on their own for at least 6 hours** during the hackathon | ✅ 6h 29m | [`docs/evidence/six-hour-run/`](evidence/six-hour-run/): 11:19 → 17:49 IST on 20 Dec, 194 heartbeats, longest gap 2 min, 17 verified PRs, no human input. The earlier 10-minute run is in [`docs/evidence/first-real-run/`](evidence/first-real-run/). |
| 4 | Demo video, **3 minutes or less**, showing **Tirion building the project**, **the agents at work** and **the pull-the-plug test** | 🟡 silent 3:00 cut ready; voiceover to record | Kept locally in `video/` (not committed): `video/out/moonlighter-demo.mp4`, narration in `video/VIDEO.md`, rebuild with `bash video/build.sh`. Upload it (e.g. YouTube, unlisted) and put the link in the README and the submission. |
| 5 | Short feedback form on Tirion and Omega | ⬜ to do | Material in `docs/JOURNAL.md` (see "Feedback for the form" below) |

## Rules to keep

| Rule | Status | Notes |
| --- | --- | --- |
| Built with **Tirion** (main build tool) and agents run on **Omega**. "A project that only uses one of them can't win." | ✅ | Every code commit names its Tirion session, and Tirion is also the Fixer at runtime. Omega (`@future-agi/omega-core`) runs Tirion as a sandboxed subagent (`CommandSubagentRunner`, `LocalSandbox`) and runs the model agents (`runAgent` with a spend budget). |
| Other AI tools allowed, but they must be listed in the README | ✅ | README "AI tools used": Tirion (Claude Sonnet), Claude Code (planning, specs, review, live runs), Gemini via Omega at runtime, SonarQube Cloud |
| Code, agents and SonarQube project created during the hackathon (from 17 Dec 2026) | ✅ | Repos and SonarQube projects were created on 2026-12-20 |
| Open-source license | ✅ | Apache-2.0 (Moonlighter), MIT (demo target) |
| No secrets committed | ✅ / ⬜ | `.env` is gitignored, secrets come only from env, and the evidence logs were scanned before committing. **Still to do: rotate the SonarQube token that was pasted in chat**, then update `.env` and the `SONAR_TOKEN` secrets on both repos. |
| SonarQube quality gate can't be changed or weakened | ✅ | The gate is untouched. Only the org's default **Python profile** was switched to the built-in "Sonar way comprehensive" (stricter), which affects the demo, not Moonlighter (TypeScript). |
| No faked logs, staged demos or recycled projects | ✅ | Both run logs come from real unattended runs. Video footage is real recordings; on-screen captions say where waits were shortened. |
| Pull-the-plug test: stop mid-job, restart, continue from the last saved step without redoing finished work | ✅ | `make plug` (simulation, no credentials) and `make plug-real`. `scripts/pull_the_plug.sh` kills the run with `kill -9` mid-step, restarts it, and checks the log: all PASS. |
| 6-hour run means no touching the agents. Answering an agent's question counts as touching. | ✅ | Started detached (`nohup` + `caffeinate`), ran to its deadline with no input. Tirion runs headless and never asks. |

## Judging (finalists, out of 100), and our evidence

| Points | Criterion | Our evidence |
| --- | --- | --- |
| 25 | Tirion and SonarQube use: "Tirion is central to how the project was built, SonarQube issues are found and fixed where you can see it" | Tirion session ids in every code commit; `docs/JOURNAL.md`; 27 verified PRs on the demo repo, each showing the issue, the change and the SonarQube result |
| 25 | Omega use: agent roles, saved progress, a long unattended run with a readable log | Scout, Fixer, Verifier and Reporter; SQLite checkpoints; JSONL log with heartbeats; the 6h 29m run; `make watch` for a live view |
| 20 | How well the two work together ("Best: Omega agents hand every change to Tirion, and nothing merges until SonarQube passes it") | The Fixer hands every edit to Tirion through Omega's subagent runner. The Verifier requires passing tests and a fresh SonarQube scan with the issue gone and no new issues. Only verified fixes become PRs, and nothing is merged automatically. |
| 20 | "Would a real team leave this running?" | Guardrails: fix, attempt, token and cost limits; retries with backoff; circuit breaker; plan-limit pause and resume; pacing; dry run. Plus the skip-with-reason list, and a morning report that flags API-visible changes for a human. |
| 10 | Demo video | 3:00 cut covering Tirion building, the animated architecture, a live fix, a real PR, the pull-the-plug test and the real morning report |

The tie-break is the "work together" score. For top finalists, the judges run the pull-the-plug test themselves; `make plug` needs no credentials.

## Before submitting

1. Record the voiceover from `video/VIDEO.md` and add it to `video/out/moonlighter-demo.mp4`.
2. Upload the video and add its link to the README.
3. Rotate the SonarQube token, then check that CI still passes and the quality gate is still OK.
4. Fill in the feedback form.
5. Leave the 27 PRs on the demo repo open until judging is over.
6. Submit on the WeMakeDevs page: repo link, SonarQube project link, video link, and the run log (`docs/evidence/six-hour-run/`).

## Feedback for the form

- **Tirion:**
  - A headless run that touches a `.env*` file raises a permission card that has nowhere to go, and the next request fails with "Claude Code stopped before it answered". This cost the most time.
  - It needs `--allow-network` for `npm install`.
  - The Claude plan sign-in needs `USER` and `LOGNAME` in the environment (Keychain).
  - Model routing sometimes picks Haiku for small tasks.
- **Omega:**
  - The docs import `@omega/core`, but on npm that name is an unrelated package. The real one is `@future-agi/omega-core`.
  - `LocalSandbox({ inheritEnv: false })` strips `USER` and `LOGNAME`, which breaks Keychain-based CLIs.
  - Gemini has no built-in price, so spend budgets need `maxRunTokens`.
  - The subagent runner returns bounded stdout previews, which needs `previewChars`.
- **SonarQube Cloud:**
  - The Free plan only analyses `main`, so the Verifier scans each fix branch into a scratch project.
  - The default Python profile ("Sonar way core") misses most maintainability rules.
  - The scanner prints "QUALITY GATE FAILED" for a fresh project whose status is actually NONE.

## Optional extras

- **Best Morning Report bonus** (AirPods 5): the report is in the README and in `docs/evidence/six-hour-run/`.
- **Social post bonus:** X and LinkedIn posts before the deadline, saying it's for the Night Shift hackathon and tagging Sonar, Future AGI and WeMakeDevs.
- **Draw:** star `future-agi/omega` on GitHub.
