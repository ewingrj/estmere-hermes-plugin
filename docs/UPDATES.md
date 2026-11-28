# How the plugin updates itself (Mac and Windows)

## Why a separate updater

A Desktop plugin cannot write files, and the server cannot push code to a Desktop (the member server serves no desktop plugins). So an update has to be made on the person's own computer, by the person's own user.
Hermes Desktop watches `desktop-plugins/` and hot-reloads `plugin.js` when it changes, so replacing the file **is** the update; nothing restarts.

## The release

Three files per version, published as assets of a GitHub release of this repository:

| file | what |
|---|---|
| `plugin.js` | the whole plugin, one ESM file |
| `manifest.json` | `{format: 1, id: "estmere", version, file: "plugin.js", size, sha256, channel, created, requires}` |
| `manifest.json.sig` | base64 ed25519 signature over the **exact bytes** of `manifest.json` |

Built and signed by `release/sign.mjs` on a maintainer's machine ([SIGNING.md](SIGNING.md)). The build is reproducible: the same sources give the same bytes.

## The updater (`updater/`)

One Go program, standard library only, for macOS (arm64, amd64) and Windows (amd64, arm64). Commands: `update` (the scheduled one), `install --from <dir>`, `verify --from <dir>`, `status`, `schedule`, `unschedule`.

`update`, in order, and stopping at the first failure:

1. fetch `manifest.json` and `manifest.json.sig` from `…/releases/latest/download/` (https only; bounded sizes; five redirects at most, none to plain http);
2. **verify the signature** with the public key compiled into the binary (`-ldflags "-X main.publicKey=<base64>"`) — before any plugin byte is requested;
3. check the manifest's own claims (id `estmere`, file `plugin.js`, version `x.y.z`, a sane size);
4. fetch `plugin.js` (no more bytes than the manifest's `size`), check size and **sha256**;
5. refuse a version that is not newer than the installed one (a rollback is a deliberate act: publish a higher version, or `install --from … --allow-downgrade`);
6. write `plugin.js` atomically (staged beside it, then renamed; a few short retries on Windows if Desktop holds it open), then `.estmere-release.json`; never touch a `plugin.js` that is a symlink (a development checkout).

A release that is unsigned, signed by another key, tampered, or served by a stranger is never installed. Tests (`updater/updater_test.go`) cover each of these, plus a Node-signed release verified by the Go binary.

## Scheduling (per user, no administrator rights)

* **macOS:** a LaunchAgent `com.estmere.hermes-plugin-updater` (`~/Library/LaunchAgents`): `RunAtLoad` and `StartInterval` 21600 s.
* **Windows:** two scheduled tasks created with `schtasks` for the current user, `/RL LIMITED` (never SYSTEM, never elevated): at logon and every 6 hours.

## Paths

`$HERMES_HOME/desktop-plugins/estmere/` where `HERMES_HOME` defaults to `~/.hermes` (macOS) and `%LOCALAPPDATA%\hermes` (Windows). `--plugins-dir` overrides.

## What is not done yet

* **Windows setup `.exe`**: it should install the updater binary, run `update` once, and `schedule`. That wrapper (the existing per-user setup in the platform repo) is a later step; the updater is ready for it.
* **Code-signing the updater binary** (Apple notarization, Windows Authenticode): the release signature protects the *plugin*; the updater binary itself should be distributed through the installer.
* **Key rotation**: a new key needs a new installer/updater build; see [SIGNING.md](SIGNING.md).
