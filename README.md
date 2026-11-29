# estmere-hermes-plugin

The Estmere plugin for [Hermes Desktop](https://hermes-agent.nousresearch.com/): **one plugin for everybody**, features added over time. It is a single ESM file, `plugin.js`, that Hermes Desktop loads from
`$HERMES_HOME/desktop-plugins/estmere/plugin.js` and hot-reloads when the file changes.

This repository holds only the plugin source, its build, its tests and signed releases. No client data, no credentials, no server addresses: the tests use synthetic data (a fake company, fake ids).

## Features

| feature | what it does |
|---|---|
| `qbo-change-sets` | Draws a QuickBooks change set the way the Ledger app does (green new/changed lines, red lines as they are now, totals and a Balanced badge, the reason, a details toggle, the exact text) **inline in the chat**, right before Hermes's own approval card. A set of 2 to 25 changes is one card you flip through (1 of N); deletes and voids are drawn in red under a DELETE / VOID label. Approve / Reject on the card answers **the same approval** the native card asks, through the Desktop's own connection; the native card stays as the fallback. |

### How the QuickBooks card stays honest

* It draws only what the Estie gateway **returned** for `estmere_qbo_api_preview` (read from the live `tool.complete` event, keyed by the gateway's `preview_id`). The agent's message can only *name* a preview
  (`::estmere-changeset{preview_id="…" fingerprint="…"}`); it cannot supply a drawn character. A fingerprint in the message that differs from the preview's turns the card red.
* The drawing is checked against the exact text (every account and amount drawn must appear in it) and the fingerprints in the text, the result and the drawing model must agree. If not, the card says so and draws no colour.
* Approve / Reject use the two RPCs the native card itself uses: `approval.pending` to find the request, `approval.respond {session_id, request_id, choice: "once" | "deny", all: false}` to answer it. No new
  server route, nothing the agent can call. It answers a pending approval only when (a) the approval is the QuickBooks write (core patch 0002's technical line), (b) its text holds the gateway's exact text for that
  preview, and (c) the person already decided. It never sends `all: true`, `session` or `always`. If this Desktop cannot list pending approvals, the card shows **Approve on the card below ↓** and answers nothing.
* A set is **one** native approval: one decision covers all of its changes (`SCHEMA-batch.md` in the Estmere platform repo is the contract). Per-change Skip inside a set is not offered: an approval carries no "which items".
* Every string from QuickBooks is escaped (hidden and bidirectional characters become visible `\uXXXX` escapes) and drawn with `createElement`, never `innerHTML`.

## Install and update

* **A Mac:** [docs/INSTALL-MAC.md](docs/INSTALL-MAC.md).
* **Updates for Mac and Windows:** [docs/UPDATES.md](docs/UPDATES.md): a small signed-release updater (`updater/`, Go, standard library only) that verifies an ed25519 signature before it replaces `plugin.js`.
* **Making a release:** [docs/RELEASING.md](docs/RELEASING.md) (engineering prepares, RJ's Mac signs with Touch ID). One-time key setup: [docs/SIGNING.md](docs/SIGNING.md). The release private key is made on a maintainer's own machine and is never in this repository or on any server.

## Develop

```sh
npm test                  # unit tests (Node, no dependencies): model, store, release signing
node build.mjs            # concatenate src/ into plugin.js (the same sources always give the same bytes)
(cd updater && go test ./...)

# against a Hermes Desktop checkout at v0.23.4 (the version members run), with node_modules installed:
sh scripts/test-in-hermes.sh <hermes checkout>                       # the plugin through the app's real runtime loader, real directive leaf, real $gateway store
CHROME=<headless chrome> sh scripts/shoot.sh <hermes checkout> <out> # screenshots of the real chat: inline card, then the native approval card
```

`tests/fixtures/` are `estmere_qbo_api_preview` results made by the gateway's own code from fake data (`make_fixtures.py` lives in the platform repo); `tests/fixtures/native/` is the text Hermes's own approval card shows
for each (core patches 0001 to 0003).

`plugin.js` at the root is the build output, committed so Hermes's *Install from Git* (and a plain copy) work. Release builds are made by `release/sign.mjs`.
