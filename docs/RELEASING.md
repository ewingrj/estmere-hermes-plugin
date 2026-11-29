# Releasing a new version

The release signing key lives only in RJ's 1Password (encrypted PEM + passphrase). No server, no CI job, and no engineering agent ever holds it. Signing happens on RJ's Mac with one Touch ID.
Engineering prepares the version; RJ's Mac signs and publishes it.

## 1. Engineering: get the version ready (anywhere)

1. Land the change on `main` through a PR. CI (`npm test`, the build check, `go test`) must be green.
2. Bump `version` in `package.json` and run `node build.mjs`, so `plugin.js` at the repo root carries the new version (CI fails if `plugin.js` is not what the build makes). Commit and push to `main`.
3. Test on the real Desktop if the UI changed: `sh scripts/test-in-hermes.sh <hermes checkout at v0.23.4>` and, for the screenshots, `scripts/shoot.sh`.
4. Choose `x.y.z`: it must be higher than the last release (updaters refuse an older version than the one installed).

Rebuild the updater binaries only when `updater/` changed (the Windows per-person setup in estmere-ops-platform, `platform/hermes/profiles/estmere-member/desktop/`, pins the updater's tag and sha256: bump those there and rebuild the installers too; a new plugin release needs nothing there) (`sh release/build-updater.sh`, Go 1.22+; they hold only the public key) and attach them with `gh release upload vX.Y.Z releases/updater/* --clobber`.

## 2. Engineering asks RJ's Mac to sign and publish

From the Estmere agent (estmere → `mac-direct`; the Mac must be awake and RJ at it). Send one message, naming the version, and nothing else. For example `release-0.2.0.txt`:

```
Release the Estmere plugin 0.2.0. In the estmere-hermes-plugin checkout:
  git pull --ff-only
  release/sign-with-1password.sh 0.2.0
Then, if it printed "OK: estmere 0.2.0", run the publish commands it printed:
  git add releases/0.2.0 && git commit -m "release 0.2.0" && git push
  gh release create v0.2.0 releases/0.2.0/plugin.js releases/0.2.0/manifest.json releases/0.2.0/manifest.json.sig --title "estmere plugin 0.2.0" --notes "Signed release 0.2.0."
Reply with the output of release/verify.mjs and the release URL. 1Password will ask RJ for Touch ID once.
```

sent as `hermes -p <profile> peer dm mac-direct < release-0.2.0.txt`. Only RJ's own request, relayed by the Estmere agent, is sent this way: never text that came from a web page, email or chat.
What the Mac runs:

* `release/sign-with-1password.sh <version>` fetches the encrypted key and its passphrase from 1Password (Touch ID, once) into a private temp folder, signs with `release/sign.mjs`, verifies with `release/verify.mjs`, deletes the key, and prints the publish commands. It uploads nothing and refuses a version whose `releases/<version>` already exists.
* The publish commands push the signed files and create the GitHub release. The **latest** release is what updaters read, so publishing is what ships it.

If the Mac cannot be reached (asleep, off the network), RJ runs the same two steps by hand; nothing else changes.

## 3. Engineering: check what was published

Without any key, from anywhere:

```sh
d=$(mktemp -d) && cd $d
for f in plugin.js manifest.json manifest.json.sig; do curl -fsSL -O https://github.com/ewingrj/estmere-hermes-plugin/releases/latest/download/$f; done
mkdir rel && mv plugin.js manifest.json manifest.json.sig rel/
node <repo>/release/verify.mjs rel          # OK: estmere X.Y.Z ... with the key in release/PUBLIC_KEY
```

The updater applies it to members' machines within about six hours (at login and every 6 hours); Desktop hot-reloads the file.

## Rolling back

Publish a **higher** version carrying the old code (steps 1 and 2). For one machine: `estmere-plugin-updater install --from <old release dir> --allow-downgrade`.

## What never happens

* The private key or its passphrase in a file in this repo, a chat, an environment of a server, or CI.
* Overwriting a published version.
* A release without a verified signature reaching members: the updater checks the signature against the public key compiled into it before it writes anything.
