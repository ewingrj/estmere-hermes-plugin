> The key now lives in 1Password; releases are signed with `release/sign-with-1password.sh <version>` (see [RELEASING.md](RELEASING.md)). This page is the one-time key setup and the manual route.

# Signing a release (RJ, on your own machine)

Members' updaters accept a `plugin.js` only if its sha256 is named in a `manifest.json` carrying an **ed25519 signature** from your key. The private key is made once, on your own computer, and **never goes
on a server, in CI, in this repository, or in a chat**. Only the public key (32 bytes, base64) is committed (`release/PUBLIC_KEY`) and compiled into the updater / installer.

You need Node 20 or newer, `git`, and `gh` logged in as the repository owner. Nothing else is installed.

## 1. Once: make the key

```sh
git clone https://github.com/ewingrj/estmere-hermes-plugin.git && cd estmere-hermes-plugin
export ESTMERE_KEY_PASSPHRASE='choose a long passphrase'     # optional but recommended; read from the environment, never typed as an argument
node release/keygen.mjs --out ~/.estmere-release --passphrase-env ESTMERE_KEY_PASSPHRASE
```

It writes `~/.estmere-release/ed25519-private.pem` (mode 0600; encrypted when you gave a passphrase), refuses to overwrite an existing key, and prints one line: **the public key**.

* **Back the private key up offline** (a password manager's secure note, or an encrypted drive). Lose it and no new release can be signed until a new installer with a new public key reaches every member.
* Put the printed public key in `release/PUBLIC_KEY` (replace the `UNSET` line), then:

```sh
git add release/PUBLIC_KEY && git commit -m "release public key" && git push
```

Send the same line to engineering: it is compiled into the updater (`-ldflags "-X main.publicKey=<key>"`) and goes into the installer. Both are public values.

## 2. Each release

```sh
git pull
export ESTMERE_KEY_PASSPHRASE='…'
node release/sign.mjs --key ~/.estmere-release/ed25519-private.pem --passphrase-env ESTMERE_KEY_PASSPHRASE --version 0.1.0
```

This builds `plugin.js` at that version, writes `releases/0.1.0/{plugin.js, manifest.json, manifest.json.sig}`, checks the signature against the public key derived from your private key **and** against
`release/PUBLIC_KEY` (they must be the same key), and prints the publish commands. It refuses to rewrite a version that already exists; bump the version instead.

Check what you are about to publish the way the updater will:

```sh
node release/verify.mjs releases/0.1.0
```

Publish (these are the commands the script prints):

```sh
git add releases/0.1.0 && git commit -m "release 0.1.0" && git push
gh release create v0.1.0 releases/0.1.0/plugin.js releases/0.1.0/manifest.json releases/0.1.0/manifest.json.sig --title "estmere plugin 0.1.0" --notes "Signed release 0.1.0."
```

Attach the updater binaries too, the first time and whenever `updater/` changes (Go 1.22+; they hold only the public key):

```sh
sh release/build-updater.sh                     # writes releases/updater/estmere-plugin-updater-* and estmere-plugin-updater.sha256
gh release upload v0.1.0 releases/updater/* --clobber
```

Updaters read `https://github.com/ewingrj/estmere-hermes-plugin/releases/latest/download/{manifest.json,manifest.json.sig,plugin.js}`, so the **latest** GitHub release is what members get within about six hours.

## Rolling back

Publish a **higher** version that carries the old code (updaters refuse an older version than the one installed). For one machine: `estmere-plugin-updater install --from <old release dir> --allow-downgrade`.

## If the key is lost or leaked

Leaked: make a new key (move the old one away first), commit the new `release/PUBLIC_KEY`, ship a new installer/updater build with it. Old updaters keep trusting the old key until they are replaced, so treat a leak as
a reason to retire the old key from every machine, not as a routine step.
