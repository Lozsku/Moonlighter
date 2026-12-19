# Night Shift submission checklist

Source: the hackathon page and its Rules tab (wemakedevs.org/hackathons/nightshift), read on 2026-12-20.

**Submissions close Wed 23 Dec 2026, 11:59 PM IST.** Submit on the WeMakeDevs project page.

## Required for submission

| # | Requirement | Status | Where / notes |
| --- | --- | --- | --- |
| 1 | Public GitHub repo, started during the hackathon, with a README explaining what the agents do and how to run them | ✅ README written (phase 7) | https://github.com/Lozsku/Moonlighter |
| 2 | SonarQube Cloud project link, with the **quality gate passing on main** | ✅ passing (coverage 94.7%, 0 bugs, 0 vulnerabilities, 0 hotspots) | https://sonarcloud.io/project/overview?id=Lozsku_Moonlighter. Recheck after every push. |
| 3 | A run log showing the agents **worked on their own for at least 6 hours** during the hackathon | ⬜ to do (after phase 6) | `runs/<run-id>.jsonl` with heartbeats, to commit under `docs/evidence/` |
| 4 | Demo video, **3 minutes or less**, showing **Tirion building the project**, **the agents at work** and **the pull-the-plug test** | ⬜ to do (shot list ready: docs/VIDEO.md) | Record Tirion building one piece interactively, plus a sped-up overnight log and `scripts/pull_the_plug.sh` |
| 5 | Short feedback form on Tirion and Omega | ⬜ to do | Material in `docs/JOURNAL.md` ("Tirion feedback / weird things") |

## Rules to keep

| Rule | Status | Notes |
| --- | --- | --- |
| Built with **Tirion** (main build tool) and agents run on **Omega**. "A project that only uses one of them can't win." | ✅ in progress | Every code commit names its Tirion session. Omega: `@future-agi/omega-core` (runAgent, CommandSubagentRunner, LocalSandbox). |
| Other AI tools allowed, but they must be listed in the README | ✅ README "AI tools used" | Claude Code (planning, review, specs and commits), and Gemini via Omega at runtime |
| Code, agents and SonarQube project created during the hackathon (from 17 Dec 2026) | ✅ | Repos and SonarQube projects were created on 2026-12-20 |
| Open-source license | ✅ | Apache-2.0 (Moonlighter), MIT (demo target) |
| No secrets committed | ✅ | `.env` is gitignored (mode 600) and secrets come only from env. Before submitting, rotate the SonarQube token, which was pasted in chat. |
| SonarQube quality gate can't be changed or weakened | ✅ | The gate is untouched. Only the org's default **Python profile** was switched to the built-in "Sonar way comprehensive" (stricter), which affects the demo, not Moonlighter (TypeScript). |
| No faked logs, staged demos or recycled projects | ✅ keep it so | The 6-hour log must come from a real unattended run |
| Pull-the-plug test: stop mid-job, restart, continue from the last saved step without redoing finished work | 🟡 engine done and tested | `scripts/pull_the_plug.sh` comes in phase 6 |
| 6-hour run means no touching the agents. Answering an agent's question counts as touching. | ⬜ | Run with no prompts. Tirion runs headless and never asks. |

## Judging (finalists, out of 100), and how we address each

| Points | Criterion | Our evidence |
| --- | --- | --- |
| 25 | Tirion and SonarQube use: "Tirion is central to how the project was built, SonarQube issues are found and fixed where you can see it" | Tirion session ids in every commit, the JOURNAL, PRs in the demo repo, before/after quality gate |
| 25 | Omega use: agent roles, saved progress, a long unattended run with a readable log | Scout, Fixer, Verifier and Reporter on Omega; SQLite checkpoints; JSONL log with heartbeats |
| 20 | How well the two work together ("Best: Omega agents hand every change to Tirion, and nothing merges until SonarQube passes it") | The Fixer hands every edit to Tirion through Omega's subagent runner, the Verifier requires SonarQube to pass, and only verified fixes become PRs |
| 20 | "Would a real team leave this running?" | Guardrails, budgets, dry-run, the skip-with-reason list and the morning report |
| 10 | Demo video | 3 minutes or less, showing both tools and the pull-the-plug test |

The tie-break is the "work together" score. For top finalists, the judges run the pull-the-plug test themselves.

## Optional extras

- **Best Morning Report bonus** (AirPods 5): make `MORNING_REPORT.md` excellent.
- **Social post bonus:** X and LinkedIn posts before the deadline, saying it's for the Night Shift hackathon and tagging Sonar, Future AGI and WeMakeDevs.
- **Draw:** star `future-agi/omega` on GitHub.
