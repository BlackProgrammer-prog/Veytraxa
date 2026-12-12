#!/usr/bin/env bash
set -euo pipefail

bundle=$(cd "$(dirname "$0")/.." && pwd)
work=$(realpath "$1")
mode=${2:-production}
pids=()
cleanup() {
  if (( ${#pids[@]} )); then kill "${pids[@]}" 2>/dev/null || true; fi
}
trap cleanup EXIT
mkdir -p "$bundle/logs"
for pair in standalone:4301 react:4302 three:4303; do
  app=${pair%:*} port=${pair#*:}
  (cd "$work/$app" && PORT=$port exec node server.mjs) > "$bundle/logs/$app-server.log" 2>&1 &
  pids+=("$!")
done
(
  cd "$work/next"
  export NEXT_TELEMETRY_DISABLED=1
  case "$mode" in
    production) exec ./node_modules/.bin/next start -H 0.0.0.0 -p 4304 ;;
    development) exec ./node_modules/.bin/next dev --webpack -H 0.0.0.0 -p 4304 ;;
    static) PUBLIC_DIR=out PORT=4304 exec node server.mjs ;;
    *) echo "Unknown Next.js mode $mode" >&2; exit 2 ;;
  esac
) > "$bundle/logs/next-$mode-server.log" 2>&1 &
pids+=("$!")
for port in 4301 4302 4303 4304; do
  curl -fsS --retry 8 --retry-connrefused "http://127.0.0.1:$port/" >/dev/null
done
if [[ "${VTX_WAIT_ONLY:-0}" == 1 ]]; then
  sleep "${VTX_SERVER_SECONDS:-60}"
else
  node "$bundle/tests/browser.mjs"
fi
