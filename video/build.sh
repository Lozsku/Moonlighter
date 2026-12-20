#!/usr/bin/env bash
# Builds the demo video from the recordings, screenshots, cards and the Manim diagram.
#   video/assets/   inputs: asciinema recordings and screenshots (gitignored, re-record with video/record/)
#   video/build/    intermediates (gitignored)
#   video/out/      the finished video (gitignored)
set -euo pipefail
cd "$(dirname "$0")"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
B=build
mkdir -p $B/cards $B/clips $B/segments out

echo "== cards"
for f in cards/*.html; do
  n=$(basename "$f" .html)
  if [[ $n == caption-* ]]; then size=1920,70; bg=(--default-background-color=00000000); else size=1920,1080; bg=(); fi
  timeout 30 "$CHROME" --headless=new --disable-gpu --hide-scrollbars ${bg[@]+"${bg[@]}"} --window-size=$size \
    --screenshot="$PWD/$B/cards/$n.png" "file://$PWD/$f" >/dev/null 2>&1
done

echo "== terminal clips"
clip() { # name font idle
  agg --font-size "$2" --theme monokai --idle-time-limit "$3" "assets/recordings/$1.cast" "$B/clips/$1.gif" >/dev/null 2>&1
  ffmpeg -y -loglevel error -i "$B/clips/$1.gif" -pix_fmt yuv420p -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" "$B/clips/$1.mp4"
}
clip tirion-builds 20 1.5
clip agents-live 18 2
clip pull-the-plug 18 3

echo "== diagram (Manim)"
.venv/bin/manim -qh --fps 30 --media_dir $B/manim scenes/architecture.py Architecture >/dev/null 2>&1
cp $B/manim/videos/architecture/1080p30/Architecture.mp4 $B/clips/architecture.mp4

echo "== segments"
FIT="scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x272822,setsar=1,fps=30"
ENC=(-c:v libx264 -pix_fmt yuv420p -r 30 -preset medium -crf 20)
still() { # out image seconds [caption]
  if [ $# -ge 4 ]; then
    ffmpeg -y -loglevel error -loop 1 -t "$3" -i "$2" -loop 1 -i "$4" -filter_complex "[0:v]${FIT}[b];[b][1:v]overlay=0:H-110[o]" -map "[o]" -t "$3" "${ENC[@]}" "$B/segments/$1.mp4"
  else
    ffmpeg -y -loglevel error -loop 1 -t "$3" -i "$2" -vf "$FIT" -t "$3" "${ENC[@]}" "$B/segments/$1.mp4"
  fi
}
motion() { # out clip seconds slowdown [caption]
  local hold="tpad=stop_mode=clone:stop_duration=120"
  if [ $# -ge 5 ]; then
    ffmpeg -y -loglevel error -i "$2" -loop 1 -i "$5" -filter_complex "[0:v]setpts=$4*PTS,${hold},${FIT}[b];[b][1:v]overlay=0:H-110[o]" -map "[o]" -t "$3" "${ENC[@]}" "$B/segments/$1.mp4"
  else
    ffmpeg -y -loglevel error -i "$2" -vf "setpts=$4*PTS,${hold},${FIT}" -t "$3" "${ENC[@]}" "$B/segments/$1.mp4"
  fi
}
still  01-title   $B/cards/title.png 12
motion 02-tirion  $B/clips/tirion-builds.mp4 25 1.4 $B/cards/caption-tirion.png
motion 03-diagram $B/clips/architecture.mp4 15 1.0
motion 04-agents  $B/clips/agents-live.mp4 40 2.6 $B/cards/caption-agents.png
still  05-pr      assets/screenshots/pr.png 18 $B/cards/caption-pr.png
motion 06-plug    $B/clips/pull-the-plug.mp4 30 2.0 $B/cards/caption-plug.png
ffmpeg -y -loglevel error -loop 1 -t 28 -i assets/screenshots/morning-report.png -loop 1 -i $B/cards/caption-report.png \
  -filter_complex "[0:v]crop=1600:900:0:'min(300+t*55,1700)',scale=1920:1080,setsar=1,fps=30[b];[b][1:v]overlay=0:H-110[o]" \
  -map "[o]" -t 28 "${ENC[@]}" $B/segments/07-report.mp4
still  08-outro   $B/cards/outro.png 12

echo "== join"
ls $B/segments/*.mp4 | sed "s#^$B/segments/#file '#; s#\$#'#" > $B/segments/list.txt
ffmpeg -y -loglevel error -f concat -safe 0 -i $B/segments/list.txt -c copy out/moonlighter-demo.mp4
printf "out/moonlighter-demo.mp4  %ss\n" "$(ffprobe -v error -show_entries format=duration -of csv=p=0 out/moonlighter-demo.mp4)"
