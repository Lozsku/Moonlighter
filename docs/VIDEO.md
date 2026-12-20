# Demo video plan (3 minutes or less)

The video must show **Tirion building the project** and **the agents running**. All footage is real terminal or browser capture: terminal footage recorded with `asciinema` and rendered with `agg`, browser footage with macOS screen recording. Long waits are sped up and labelled as such on screen.

| # | Time | Shot (in the draft) | Voiceover |
| --- | --- | --- | --- |
| 1 | 0:00–0:12 | Title card | "Every repo has a backlog of small code-quality issues nobody has time for. Moonlighter fixes them overnight, while you sleep." |
| 2 | 0:12–0:37 | Tirion adds `make watch` to Moonlighter (real recording) | "I built Moonlighter with Tirion, Sonar's coding agent. Claude Code planned each phase and reviewed every change; Tirion wrote the code. Here it adds a small feature: it reads the files, edits them and checks its work." |
| 3 | 0:37–0:52 | Animated architecture diagram (Manim) | "Four agents on Omega. Scout pulls issues from SonarQube Cloud and skips risky ones. Fixer hands each issue to Tirion. Verifier runs the tests and a fresh SonarQube scan. Reporter writes the morning report." |
| 4 | 0:52–1:32 | Live dry run on one issue, with the log viewer | "Here's one issue, live. Scout finds 30 issues. Tirion makes the fix on its own branch. The tests pass. A real SonarQube scan confirms the issue is gone and nothing new appeared. Only then does the PR step run. This is a dry run, so it only says what it would open." |
| 5 | 1:32–1:50 | PR #1 on GitHub | "Every PR says what changed and how it was verified: tests passed, the issue is gone, no new issues, two lines changed. It never pushes to main, and it never merges." |
| 6 | 1:50–2:20 | `make plug` | "Overnight, things go wrong, so I pull the plug: kill -9 in the middle of a step. On restart it resumes the interrupted step exactly once, skips everything already finished, and creates no duplicates. Every step is checkpointed in SQLite and logged." |
| 7 | 2:20–2:48 | The real morning report, scrolling | "This is the real report from a six-and-a-half-hour unattended run: 17 verified PRs, nothing failed, 194 heartbeats, 71 cents. It even flags the two PRs that change a public interface, because those deserve a human look." |
| 8 | 2:48–3:00 | Outro card | "Moonlighter: your repo's night shift. Code and logs are on GitHub." |

**Draft video:** `video/out/moonlighter-demo.mp4`, 3:00, 1920×1080, silent, built by `video/build.sh` (see [`video/README.md`](../video/README.md)). Every terminal shot is a real asciinema recording. Captions on screen say where waits were shortened.

**To finish it:**
- Record the voiceover to the script above, about 25 seconds of speech per 30 seconds of video. Then add it in iMovie or CapCut, or give me the audio file and I'll mix it in.
- Optional: swap the title card for a 5-second capture of the SonarQube issue list, and the outro for Moonlighter's passing quality gate. SonarQube needs a signed-in browser, so headless capture shows a blank page.

## Recording checklist
- Terminal at 100×30, large font, dark theme. Clear the screen before each take.
- Install the tools: `brew install asciinema agg ffmpeg`.
- Close anything that could show tokens. Never `cat .env` on camera.
- Record the voiceover separately, one file per shot, then line them up in the final edit.
