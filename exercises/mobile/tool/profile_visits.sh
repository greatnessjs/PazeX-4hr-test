#!/usr/bin/env bash
# One profile-mode measurement pass of the fixed preview workload (warmup + ten 15 s visits).
# Usage: tool/profile_visits.sh <label> <device-id> [extra `flutter drive` flags, e.g. --no-enable-impeller]
# Output in build/profile/<label>/:
#   report.json                    per-visit app counters (frames, UI/raster p95, >budget count, retained objects)
#   visits.timeline_summary.json   frame build/raster distributions from the traced visits
#   meminfo.csv                    process memory sampled by Android every 5 s (independent of app counters)
#   renderer.txt                   effective rendering backend and refresh rate reported on device
set -euo pipefail
label=$1; device=$2; shift 2
cd "$(dirname "$0")/.."
out="build/profile/$label"; mkdir -p "$out"
pkg=dev.example.courier_preview
adb=${ADB:-adb}

"$adb" -s "$device" logcat -c || true  # best effort
echo "epoch_s,total_pss_kb,total_rss_kb,graphics_kb" > "$out/meminfo.csv"
(
  while sleep 5; do
    info=$("$adb" -s "$device" shell dumpsys meminfo "$pkg" 2>/dev/null || true)
    pss=$(echo "$info" | awk '/TOTAL PSS:/{print $3; exit}')
    rss=$(echo "$info" | awk '/TOTAL RSS:/{for(i=1;i<=NF;i++) if($i=="RSS:") {print $(i+1); exit}}')
    gfx=$(echo "$info" | awk '/^ *Graphics:/{print $2; exit}')
    [ -n "$pss" ] && echo "$(date +%s),$pss,${rss:-},${gfx:-}" >> "$out/meminfo.csv"
  done
) &
sampler=$!
trap 'kill $sampler 2>/dev/null || true' EXIT

status=0
PROFILE_LABEL="$label" flutter drive --profile -d "$device" \
  --driver=test_driver/integration_test.dart \
  --target=integration_test/preview_visits_test.dart "$@" 2>&1 | tee "$out/drive.log" || status=$?

{
  echo "flags: ${*:-<default>}"
  "$adb" -s "$device" logcat -d | grep -iE "impeller|rendering backend|skia|vulkan|opengl" | grep -i flutter | head -5 || true
  echo "refresh: $("$adb" -s "$device" shell dumpsys display | grep -oE 'fps=[0-9.]+' | head -1)"
  echo "device: $("$adb" -s "$device" shell getprop ro.product.model) / Android $("$adb" -s "$device" shell getprop ro.build.version.release)"
} > "$out/renderer.txt"
"$adb" -s "$device" logcat -d | grep -E "PREVIEW_VISIT|PREVIEW_METRICS" > "$out/visits.log" || true
echo "wrote $out (drive exit $status)"
exit $status
