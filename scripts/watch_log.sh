#!/usr/bin/env bash
# Live, readable view of the newest Moonlighter run log. Usage: scripts/watch_log.sh [log-dir]
set -euo pipefail

dir="${1:-runs}"
newest() { ls -t "$dir"/*.jsonl 2>/dev/null | head -n 1 || true; }

file=""
for _ in $(seq 30); do
  file="$(newest)"
  [ -n "$file" ] && break
  sleep 1
done
[ -n "$file" ] || { echo "no *.jsonl in $dir after 30s" >&2; exit 1; }
echo "watching $file" >&2

tail -n 50 -F "$file" | jq -R -r --unbuffered '
  def esc: "\u001b[";
  def c($n): esc + $n + "m";
  def col: {scout:"36", fixer:"33", verifier:"35", reporter:"32", runner:"2"};
  fromjson? // empty
  | (.ts | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 | localtime | strftime("%H:%M:%S")) as $t
  | if .outcome == "heartbeat" or .step == "heartbeat" then c("2") + $t + " ♥" + c("0")
    else
      (.agent // "?") as $a
      | ((col[$a] // "0")) as $ac
      | (if .outcome == "ok" then "32"
         elif (.outcome == "error" or .outcome == "failed") then "31"
         elif .outcome == "rejected" then "33" else "0" end) as $oc
      | (if .detail == null then "" else (.detail | if type == "string" then . else tojson end) | .[0:80] end) as $d
      | $t + " " + c($ac) + ($a + "         " | .[0:9]) + c("0") + " "
        + (if .jobId == null then "-" else "job \(.jobId)" end) + " "
        + (.step // "") + " " + c($oc) + (.outcome // "") + c("0")
        + (if .durationMs != null then " " + ((.durationMs / 1000 * 100 | round / 100) | tostring) + "s" else "" end)
        + (if $d != "" then " " + c("2") + $d + c("0") else "" end)
    end'
