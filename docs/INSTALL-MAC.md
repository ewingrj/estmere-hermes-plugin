# Installing the Estmere plugin on a Mac

Hermes Desktop loads a plugin from `~/.hermes/desktop-plugins/estmere/plugin.js` (that is `$HERMES_HOME/desktop-plugins/estmere/plugin.js`) and hot-reloads it within seconds of the file changing. Pick one route.

## A. The signed updater (recommended: it also keeps the plugin current)

1. Download `estmere-plugin-updater-darwin-arm64` (Apple silicon) or `…-darwin-amd64` (Intel) from the latest GitHub release, plus `estmere-plugin-updater.sha256`, and check it:
   ```sh
   cd ~/Downloads && shasum -a 256 -c estmere-plugin-updater.sha256 --ignore-missing
   chmod +x estmere-plugin-updater-darwin-arm64 && xattr -d com.apple.quarantine estmere-plugin-updater-darwin-arm64 2>/dev/null
   mkdir -p ~/.local/bin && mv estmere-plugin-updater-darwin-arm64 ~/.local/bin/estmere-plugin-updater
   ```
2. Install the latest signed release, and schedule updates (a per-user LaunchAgent: at login and every 6 hours, no administrator rights):
   ```sh
   ~/.local/bin/estmere-plugin-updater update
   ~/.local/bin/estmere-plugin-updater schedule
   ~/.local/bin/estmere-plugin-updater status
   ```
   The updater verifies the ed25519 signature on the manifest and the sha256 of `plugin.js` before it writes anything. Log: `~/.hermes/desktop-plugins/estmere/.update.log`. Remove with `estmere-plugin-updater unschedule`.

   Offline or from a downloaded release folder: `estmere-plugin-updater install --from <folder with plugin.js, manifest.json, manifest.json.sig>`.

## B. Manual copy (no updater)

```sh
mkdir -p ~/.hermes/desktop-plugins/estmere
curl -fsSL https://github.com/ewingrj/estmere-hermes-plugin/releases/latest/download/plugin.js -o ~/.hermes/desktop-plugins/estmere/plugin.js
```
Without the updater nothing verifies the file: check its sha256 against `manifest.json` from the same release yourself (`shasum -a 256 plugin.js`), or use route A.

## C. From Git, in the app (a developer's route)

Hermes Desktop → Plugins → **Install from Git** → `ewingrj/estmere-hermes-plugin`, with the Desktop target checked (the repo is a desktop-only plugin: `plugin.js` at its root). This installs whatever is on the
default branch, unsigned. Use it for development, not for members. The updater (route A) will replace the file with the next signed release; if you want Git to own the file, do not run the updater.

## Check it works

Restart nothing. Open Hermes Desktop → Plugins: **estmere** is listed and enabled. In a chat the assistant prepares a QuickBooks change: the Ledger-style card appears before Hermes's own *Approval needed* card.
If the plugin is installed but the card does not show, the assistant did not write the `::estmere-changeset{…}` line, or the Desktop is older than 0.23.4 (the card needs the transcript-directive area; without it the plugin does nothing and the native card is complete on its own).
