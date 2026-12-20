#!/usr/bin/env bash
# Shot: run Moonlighter live on one issue (dry run, fresh video state) while watch_log.sh shows each step.
# Record with: asciinema rec --headless --window-size 120x30 -c "bash video/record/agents-live.sh" video/assets/recordings/agents-live.cast
set -uo pipefail
cd "$(dirname "$0")/../.."
rm -f state/video.db*; rm -rf runs/video; mkdir -p runs/video video/build
clear
echo "$ node dist/cli.js run --max-fixes 1 --dry-run     # Scout → Fixer (Tirion) → Verifier (tests + SonarQube) → PR step"
echo
node dist/cli.js run --config state/video.config.json --max-fixes 1 --dry-run > video/build/agents-run.out 2>&1 &
RUN=$!
bash scripts/watch_log.sh runs/video 2>/dev/null &
WATCH=$!
wait $RUN
sleep 2
kill $WATCH 2>/dev/null; wait $WATCH 2>/dev/null
echo
grep -v -i "experimental\|trace-warn" video/build/agents-run.out
