# Demo video

The 3-minute demo video for the hackathon. All footage is real: terminal shots are asciinema recordings, the diagram is animated with Manim, and the browser shots are public pages captured with headless Chrome.

```
video/
├── build.sh            builds out/moonlighter-demo.mp4 from everything below
├── scenes/
│   └── architecture.py   Manim scene: the animated "How Moonlighter works" diagram
├── cards/              HTML for the title, outro and caption overlays (rendered to PNG by build.sh)
├── record/             how the terminal shots were recorded
│   ├── agents-live.sh    live dry run on one issue, with scripts/watch_log.sh
│   └── prompts/          the real Tirion tasks recorded on camera
├── assets/             (gitignored) inputs: recordings/*.cast, screenshots/*.png
├── build/              (gitignored) intermediate clips, cards, segments, Manim output
└── out/                (gitignored) moonlighter-demo.mp4
```

## Shots

| # | Time | Source |
| --- | --- | --- |
| 1 | 0:00–0:12 | `cards/title.html` |
| 2 | 0:12–0:37 | `assets/recordings/tirion-builds.cast`: Tirion runs `record/prompts/tirion-make-watch.md` |
| 3 | 0:37–0:52 | `scenes/architecture.py` |
| 4 | 0:52–1:32 | `assets/recordings/agents-live.cast`, from `record/agents-live.sh` |
| 5 | 1:32–1:50 | `assets/screenshots/pr.png`: PR #1 on the demo repo |
| 6 | 1:50–2:20 | `assets/recordings/pull-the-plug.cast`: `STEP_MS=1500 make plug` |
| 7 | 2:20–2:48 | `assets/screenshots/morning-report.png`: the real six-hour report, scrolled |
| 8 | 2:48–3:00 | `cards/outro.html` |

The narration for each shot is in [`docs/VIDEO.md`](../docs/VIDEO.md).

## Rebuild

```bash
python3.12 -m venv video/.venv && video/.venv/bin/pip install manim   # once
brew install asciinema agg ffmpeg                                     # once
bash video/build.sh
```

To re-record a terminal shot:

```bash
asciinema rec --headless --window-size 120x30 -c "<command>" video/assets/recordings/<name>.cast
```
