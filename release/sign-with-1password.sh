#!/usr/bin/env bash
# Sign a release with the key kept in RJ's 1Password. RUN ON YOUR OWN MAC, never on a server or in CI.
#
#   release/sign-with-1password.sh 0.1.0
#
# 1Password asks for Touch ID. The encrypted private key is fetched into a private temp folder that is deleted on exit
# (success, failure or Ctrl-C). The passphrase goes only into this process's environment, never into a file or an argument.
# The script runs release/sign.mjs and release/verify.mjs, then prints the publish commands. Nothing is uploaded.
#
# Defaults, overridable through the environment (none of these are secrets):
#   ESTMERE_OP_ACCOUNT   1Password account          (default: my.1password.com)
#   ESTMERE_OP_ITEM      secret reference of the item (default: op://Private/Estmere plugin release signing key)
#   The item holds the passphrase in its password field and the encrypted PEM as the attachment
#   "pem" in section "ed25519-private" (that is how `op` stores a file attached as ed25519-private.pem).
set -euo pipefail
umask 077

VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: $0 x.y.z" >&2; exit 2; }

ACCOUNT="${ESTMERE_OP_ACCOUNT:-my.1password.com}"
ITEM="${ESTMERE_OP_ITEM:-op://Private/Estmere plugin release signing key}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

for t in op node; do command -v "$t" >/dev/null || { echo "$t is required" >&2; exit 2; }; done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || { echo "node 20+ is required" >&2; exit 2; }
[ -e "releases/$VERSION" ] && { echo "releases/$VERSION already exists: a published version is never rewritten. Bump the version." >&2; exit 2; }

# Use RJ's own 1Password sign-in (Touch ID), not a service account.
unset OP_SERVICE_ACCOUNT_TOKEN
export OP_BIOMETRIC_UNLOCK_ENABLED=true

WORK="$(mktemp -d "${TMPDIR:-/tmp}/estmere-sign.XXXXXX")"
chmod 700 "$WORK"
cleanup() {
  [ -f "$WORK/key.pem" ] && rm -P "$WORK/key.pem" 2>/dev/null || true
  rm -rf "$WORK"
  unset ESTMERE_KEY_PASSPHRASE
}
trap cleanup EXIT INT TERM

op read --account "$ACCOUNT" --out-file "$WORK/key.pem" "$ITEM/ed25519-private/pem" >/dev/null
chmod 600 "$WORK/key.pem"
grep -q 'BEGIN ENCRYPTED PRIVATE KEY' "$WORK/key.pem" || { echo "the key from 1Password is not an encrypted PEM: refusing" >&2; exit 1; }

ESTMERE_KEY_PASSPHRASE="$(op read --account "$ACCOUNT" "$ITEM/password")"
export ESTMERE_KEY_PASSPHRASE

node release/sign.mjs --key "$WORK/key.pem" --passphrase-env ESTMERE_KEY_PASSPHRASE --version "$VERSION"
unset ESTMERE_KEY_PASSPHRASE
cleanup
trap - EXIT INT TERM

echo
node release/verify.mjs "releases/$VERSION"

cat <<EOF

Publish:
  git add releases/$VERSION && git commit -m "release $VERSION" && git push
  gh release create v$VERSION releases/$VERSION/plugin.js releases/$VERSION/manifest.json releases/$VERSION/manifest.json.sig --title "estmere plugin $VERSION" --notes "Signed release $VERSION."
EOF
