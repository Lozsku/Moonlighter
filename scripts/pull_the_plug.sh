#!/usr/bin/env bash
# Pull-the-plug test: kill -9 a run in the middle of a step, restart it, and prove from the
# log and SQLite that nothing finished was redone and the interrupted step ran exactly once.
# Usage: scripts/pull_the_plug.sh [--real]
#   default  simulation: fast, no credentials, own state (state/simulate.db, runs/simulate)
#   --real   `run --dry-run --max-fixes 2` against the configured target
set -euo pipefail

cd "$(dirname "$0")/.."
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }

MODE=sim
[ "${1:-}" = "--real" ] && MODE=real
STEPS='["fix","test","scan","decide","open_pr"]'
OUT="$(mktemp)"
trap 'rm -f "$OUT"; [ -z "${PID:-}" ] || kill -9 "$PID" 2>/dev/null || true' EXIT

if [ "$MODE" = sim ]; then
  DB=state/simulate.db
  LOGDIR=runs/simulate
  CMD=(node dist/cli.js run --simulate --step-ms "${STEP_MS:-400}")
else
  DB=$(jq -r '.paths.stateDb // "state/moonlighter.db"' moonlighter.config.json)
  LOGDIR=$(jq -r '.paths.logDir // "runs"' moonlighter.config.json)
  CMD=(node dist/cli.js run --dry-run --max-fixes 2)
fi

sql() { node --no-warnings -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1]);
  for (const r of db.prepare(process.argv[2]).all()) console.log(Object.values(r).join("\t"));
' "$DB" "$1"; }

latest_log() { ls -t "$LOGDIR"/*.jsonl 2>/dev/null | head -n 1 || true; }

build_if_stale() {
  if [ ! -f dist/cli.js ] || [ -n "$(find src -name '*.ts' -newer dist/cli.js | head -n 1)" ]; then
    echo "== building"; npm run build >/dev/null
  fi
}

clear_simulation() {
  [ "$MODE" = sim ] || return 0
  rm -rf "$DB" "$DB-wal" "$DB-shm" "$LOGDIR"
}

start_run() { "${CMD[@]}" >>"$OUT" 2>&1 & PID=$!; }

# The first job/step that started and is a scan or test step: "<job> <step>".
plug_target() {
  local log; log=$(latest_log)
  [ -n "$log" ] || return 0
  jq -r 'select(.jobId != null and .outcome == "started" and (.step | IN("scan","test"))) | "\(.jobId) \(.step)"' "$log" 2>/dev/null | head -n 1 || true
}

wait_for_target() {
  local target=""
  for _ in $(seq 1 6000); do
    target=$(plug_target)
    [ -z "$target" ] || { echo "$target"; return 0; }
    kill -0 "$PID" 2>/dev/null || { echo "run exited before reaching scan/test" >&2; cat "$OUT" >&2; return 1; }
    sleep 0.2
  done
  echo "timed out waiting for a scan/test step" >&2; return 1
}

print_state() {
  echo "-- saved state (job, status, step)"
  sql "SELECT id, status, COALESCE(step,'-') AS step FROM jobs ORDER BY id" | sed 's/^/   /'
}

# jq program: split the log at the last runner "resumed" entry; print "key value" lines.
ANALYSIS='
  def work: select(.jobId != null and (.step | IN($steps[])));
  (to_entries | map(select(.value.step == "run" and .value.outcome == "resumed" and .value.jobId == null) | .key) | last) as $cut
  | if $cut == null then {resumed: false, redone: [], interrupted: null, interruptedRuns: 0, touched: [], dryRunPrs: 0} else
    (.[:$cut] | map(work)) as $before | (.[$cut:] | map(work)) as $after
    | ([.[] | select(.outcome == "rejected") | .jobId] | unique) as $retried
    | ($after | map(select(.outcome == "resumed")) | first // null) as $int
    | {
      resumed: true,
      redone: [ $before[] | select(.outcome == "ok") | {j: .jobId, s: .step} as $k
                | select(($retried | index($k.j)) == null)
                | select([$after[] | select(.outcome == "started" and .jobId == $k.j and .step == $k.s)] | length > 0)
                | "\($k.j):\($k.s)" ] | unique,
      interrupted: (if $int == null then null else "\($int.jobId):\($int.detail.interruptedStep)" end),
      interruptedRuns: (if $int == null then 0 else [ $after[] | select(.outcome == "started" and .jobId == $int.jobId and .step == $int.detail.interruptedStep) ] | length end),
      touched: ([.[] | work | .jobId] | unique),
      dryRunPrs: ([ .[] | select(.step == "open_pr" and .outcome == "dry_run") | .jobId ] | group_by(.) | map(length) | max // 0)
    } end'

RESULTS=()
FAILED=0
check() { # name, ok(0/1), detail
  local mark=PASS; [ "$2" = 0 ] || { mark=FAIL; FAILED=1; }
  RESULTS+=("$(printf '%-6s %-62s %s' "$mark" "$1" "$3")")
}

verify() {
  local log run a restarts redone touched not_done
  log=$(latest_log); run=$(basename "$log" .jsonl)
  a=$(jq -s --argjson steps "$STEPS" "$ANALYSIS" "$log")
  restarts=$(sql "SELECT restarts FROM runs WHERE id = '$run'")
  check "second process logged a runner 'resumed' entry; restarts >= 1" \
    "$([ "$(jq -r .resumed <<<"$a")" = true ] && [ "${restarts:-0}" -ge 1 ]; echo $?)" "restarts=${restarts:-0}"
  redone=$(jq -r '.redone | join(",")' <<<"$a")
  check "no step that logged ok before the kill was started again" "$([ -z "$redone" ]; echo $?)" "${redone:-none redone}"
  check "interrupted step re-run exactly once" \
    "$([ "$(jq -r .interruptedRuns <<<"$a")" = 1 ]; echo $?)" "$(jq -r '"\(.interrupted) ran \(.interruptedRuns)x"' <<<"$a")"
  touched=$(jq -r '.touched | map(tostring) | join(",")' <<<"$a")
  not_done=$(sql "SELECT COUNT(*) FROM jobs WHERE id IN (${touched:-0}) AND status != 'done'")
  check "every job worked on ended done" "$([ "${touched:-}" != "" ] && [ "$not_done" = 0 ]; echo $?)" "jobs ${touched:-none}, not done: $not_done"
  if [ "$MODE" = real ]; then
    check "no branch or PR created twice (dry-run open_pr per job <= 1)" "$([ "$(jq -r .dryRunPrs <<<"$a")" -le 1 ]; echo $?)" "max $(jq -r .dryRunPrs <<<"$a")"
  fi
}

build_if_stale
clear_simulation
echo "== starting ($MODE): ${CMD[*]}"
start_run
TARGET=$(wait_for_target)
kill -9 "$PID"; wait "$PID" 2>/dev/null || true; PID=""
echo "PULLED THE PLUG at ${TARGET#* } of job ${TARGET%% *}"
print_state
echo "== restarting"
start_run
RC=0; wait "$PID" || RC=$?; PID=""
echo "restart exited with code $RC"
print_state
echo "== verification"
verify
check "restarted process exited cleanly" "$([ "$RC" = 0 ]; echo $?)" "exit $RC"
printf '%s\n' "${RESULTS[@]}"
if [ "$FAILED" = 0 ]; then echo "PASS"; else echo "FAIL"; fi
exit "$FAILED"
