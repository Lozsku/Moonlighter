# Demo video plan (3 minutes or less)

The video must show **Tirion building the project** and **the agents running**. All footage is real terminal or browser capture: terminal footage recorded with `asciinema` and rendered with `agg`, browser footage with macOS screen recording. Long waits are sped up and labelled as such on screen.

| # | Time | Shot | Source | Voiceover |
| --- | --- | --- | --- | --- |
| 1 | 0:00–0:15 | Title card: "Moonlighter: your repo's night shift" over the SonarQube issue list of the demo repo (30 issues) | browser | "Every repo has a backlog of small code-quality issues nobody has time for. Moonlighter fixes them overnight, while you sleep." |
| 2 | 0:15–0:40 | Tirion building a piece of Moonlighter in its interactive UI: prompt, then edits, then tests passing | asciinema | "I built Moonlighter with Tirion, Sonar's coding agent. Claude Code planned each phase and reviewed every change; Tirion wrote the code." |
| 3 | 0:40–0:55 | Mermaid architecture diagram from the README | browser | "Four Omega agents. Scout pulls issues from SonarQube Cloud and skips risky ones. Fixer hands each issue to Tirion. Verifier runs the tests and a fresh SonarQube scan. Reporter writes the morning report." |
| 4 | 0:55–1:35 | `moonlighter run` on one real issue, sped up during the scan: the log scrolls through fix, test, scan, decide and open_pr | asciinema | "Here's one issue, end to end. Tirion makes a two-line fix on its own branch. The tests pass. A real SonarQube scan confirms the issue is gone and nothing new appeared. Only then does it open a PR." |
| 5 | 1:35–1:50 | The PR on GitHub: title, one-line explanation, verification checks | browser | "Every PR says what changed and how it was verified. Nothing is ever pushed to main." |
| 6 | 1:50–2:25 | `make plug`: start, SIGKILL mid-scan, saved state, restart, PASS table | asciinema | "Overnight means things go wrong, so I pull the plug. A kill -9 in the middle of a scan. On restart it resumes the interrupted step, skips all finished work, and creates no duplicate PRs. Every step is checkpointed in SQLite and logged to JSONL." |
| 7 | 2:25–2:50 | MORNING_REPORT.md from the 6-hour run, scrolled | terminal or GitHub | "In the morning: what was fixed, what needs you and why, the quality gate before and after, restarts survived, and the cost. Guardrails capped fixes, attempts and tokens, and it paused itself when the plan's usage limit hit." |
| 8 | 2:50–3:00 | Moonlighter's own SonarQube gate passing, plus the repo URL | browser | "Moonlighter's own code passes the SonarQube quality gate. Link below." |

## Recording checklist
- Terminal at 100×30, large font, dark theme. Clear the screen before each take.
- Install the tools: `brew install asciinema agg ffmpeg`.
- Close anything that could show tokens. Never `cat .env` on camera.
- Record the voiceover separately, one file per shot, then line them up in the final edit.
