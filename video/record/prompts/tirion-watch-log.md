Tool notes: never read, cat, grep or list any .env or .env.example file. Open files by exact path.

Add scripts/watch_log.sh: a live, readable view of a Moonlighter run log, for humans watching a night run.
- Usage: scripts/watch_log.sh [log-dir]. The default log dir is runs. It follows the newest *.jsonl in the dir (tail -F), waiting up to 30s for one to appear.
- Uses jq. Each entry is one line: local time HH:MM:SS, then the agent padded to 9 chars with a colour per agent (scout cyan, fixer yellow, verifier magenta, reporter green, runner dim), then "job N" or "-", the step, and the outcome (ok green, error/failed red, rejected yellow, others plain). Show the duration in seconds when present, and a short form of detail when present (at most 80 chars).
- Show heartbeat entries as a dim "♥" line.
- bash, set -euo pipefail, and no secrets ever printed (the log has none).
Make it executable and test it on runs/simulate. Keep it short. Do not commit.
