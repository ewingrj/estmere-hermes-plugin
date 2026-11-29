#!/bin/sh
# The LIVE proof: the real Desktop renderer pieces against two real member-runtime containers (see harness/live.tsx).
#   WS_A='ws://127.0.0.1:19309/api/ws?token=...' WS_B='ws://127.0.0.1:19310/api/ws?token=...' CHROME=/usr/bin/google-chrome \
#   OLD_PLUGIN=<plugin.js of the release to compare with> sh scripts/shoot-live.sh <hermes checkout v0.23.4> <out dir>
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: shoot-live.sh <hermes checkout> <out dir>}
out=${2:?out dir}
port=${PORT:-5193}
node "$repo/build.mjs"
desk="$hermes/apps/desktop"
mkdir -p "$desk/harness"
cp "$repo/harness/live.tsx" "$repo/harness/live.html" "$desk/harness/"
cp "$repo/plugin.js" "$desk/harness/plugin.js"
cp "${OLD_PLUGIN:?OLD_PLUGIN=path to the older plugin.js}" "$desk/harness/plugin-old.js"
cd "$desk"
node_modules/.bin/vite --host 127.0.0.1 --port "$port" --config vite.config.ts >"${TMPDIR:-/tmp}/estmere-vite-live.log" 2>&1 &
vite=$!
trap 'kill $vite 2>/dev/null; rm -f "$desk/harness/live.tsx" "$desk/harness/live.html" "$desk/harness/plugin-old.js"' EXIT
for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 1; done
curl -s -o /dev/null -m 180 "http://127.0.0.1:$port/harness/live.html"
HERMES_DESKTOP="$desk" node "$repo/scripts/shoot-live.mjs" "$out" "http://127.0.0.1:$port"
