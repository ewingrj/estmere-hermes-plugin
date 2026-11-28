#!/bin/sh
# Build the updater for macOS and Windows with the release PUBLIC key compiled in (the key is a public value; nothing secret is needed to run this).
#   sh release/build-updater.sh [out dir]        needs Go 1.22+; reads release/PUBLIC_KEY
# Writes <out>/estmere-plugin-updater-{darwin-arm64,darwin-amd64,windows-amd64.exe,windows-arm64.exe} and estmere-plugin-updater.sha256. Attach them to the GitHub release.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-"$repo/releases/updater"}
key=$(grep -v '^#' "$repo/release/PUBLIC_KEY" | grep . | head -1)
[ "$key" != "UNSET" ] || { echo "release/PUBLIC_KEY is UNSET: make the key first (docs/SIGNING.md)" >&2; exit 1; }
mkdir -p "$out"
cd "$repo/updater"
go test ./...
for target in darwin/arm64 darwin/amd64 windows/amd64 windows/arm64; do
    os=${target%/*}; arch=${target#*/}; ext=""; [ "$os" = windows ] && ext=".exe"
    GOOS=$os GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.publicKey=$key" -o "$out/estmere-plugin-updater-$os-$arch$ext" .
    echo "built $os/$arch"
done
cd "$out"
if command -v sha256sum >/dev/null 2>&1; then sha256sum estmere-plugin-updater-* > estmere-plugin-updater.sha256; else shasum -a 256 estmere-plugin-updater-* > estmere-plugin-updater.sha256; fi
cat estmere-plugin-updater.sha256
