#!/bin/sh
# Run the Hermes Desktop integration tests against a Hermes checkout (v0.23.4 is the version members run: `git checkout 8fc0374447` of NousResearch/hermes-agent).
#   sh scripts/test-in-hermes.sh <hermes checkout, with node_modules installed>
# Builds the plugin, copies the test into the checkout's apps/desktop/src/contrib/ (and removes it again), runs vitest. The checkout's tracked files are not changed.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: test-in-hermes.sh <hermes checkout>}
node "$repo/build.mjs"
dest="$hermes/apps/desktop/src/contrib/estmere-plugin.test.tsx"
cp "$repo/tests/hermes/estmere-plugin.test.tsx" "$dest"
trap 'rm -f "$dest"' EXIT
cd "$hermes/apps/desktop"
ESTMERE_PLUGIN_REPO="$repo" node_modules/.bin/vitest run src/contrib/estmere-plugin.test.tsx
