#!/bin/sh
# Take the carousel screenshots against a Hermes Desktop checkout (v0.23.4, with node_modules installed). The checkout's tracked files are not changed.
#   CHROME=/path/to/chrome-headless-shell sh scripts/shoot.sh <hermes checkout> <out dir> [dark,light]
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: shoot.sh <hermes checkout> <out dir>}
out=${2:?out dir}
modes=${3:-dark,light}
port=${PORT:-5192}
node "$repo/build.mjs"
desk="$hermes/apps/desktop"
mkdir -p "$desk/harness" "$desk/tests/fixtures"
cp "$repo/harness/chat.tsx" "$repo/harness/chat.html" "$desk/harness/"
cp "$repo/dist/plugin.js" "$desk/harness/plugin.js"
cp -R "$repo/tests/fixtures/." "$desk/tests/fixtures/"
cd "$desk"
node_modules/.bin/vite --host 127.0.0.1 --port "$port" --config vite.config.ts >"${TMPDIR:-/tmp}/estmere-vite.log" 2>&1 &
vite=$!
trap 'kill $vite 2>/dev/null; rm -rf "$desk/harness/chat.tsx" "$desk/harness/chat.html" "$desk/harness/plugin.js" "$desk/tests/fixtures"; rmdir "$desk/tests" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 1; done
curl -s -o /dev/null -m 180 "http://127.0.0.1:$port/harness/chat.html"
HERMES_DESKTOP="$desk" node "$repo/scripts/shoot.mjs" "$out" "http://127.0.0.1:$port" "$modes"
