// Build and sign a release. RUN THIS ON YOUR OWN MACHINE, with the private key from release/keygen.mjs.
//
//   node release/sign.mjs --key ~/.estmere-release/ed25519-private.pem --version 0.1.0 [--passphrase-env ESTMERE_KEY_PASSPHRASE] [--out releases]
//
// Writes releases/<version>/{plugin.js, manifest.json, manifest.json.sig} (reproducible: same sources, same bytes), verifies them against the public key derived from
// your private key AND against release/PUBLIC_KEY (they must be the same key), and prints the commands to publish. Nothing is uploaded by this script.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeManifest, privateKeyFromPem, publicKeyBase64, publicKeyFromBase64, signBytes, verifyRelease } from './lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..')
const arg = name => {
  const at = process.argv.indexOf(name)

  return at > 0 ? process.argv[at + 1] : undefined
}
const keyPath = resolve((arg('--key') ?? '').replace(/^~(?=\/|$)/, homedir()))
const version = arg('--version')
const passphraseEnv = arg('--passphrase-env')
const outRoot = resolve(repo, arg('--out') ?? 'releases')
const publicKeyFile = resolve(arg('--public-key-file') ?? join(here, 'PUBLIC_KEY'))

if (!arg('--key') || !existsSync(keyPath)) throw new Error('--key <private key pem> is required (make one with: node release/keygen.mjs)')
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('--version x.y.z is required')
if (passphraseEnv && !process.env[passphraseEnv]) throw new Error(`${passphraseEnv} is not set`)

const dir = join(outRoot, version)

if (existsSync(dir)) throw new Error(`${dir} already exists: a published version is never rewritten. Bump the version.`)

mkdirSync(dir, { recursive: true })

try {
  // The release is built straight into its own folder: the repository's plugin.js (the development build) is not touched.
  execFileSync(process.execPath, [join(repo, 'build.mjs'), '--version', version, '--out', join(dir, 'plugin.js')], { stdio: 'inherit' })

  const pluginBytes = readFileSync(join(dir, 'plugin.js'))
  const privateKey = privateKeyFromPem(readFileSync(keyPath), passphraseEnv ? process.env[passphraseEnv] : undefined)
  const manifestBytes = Buffer.from(`${JSON.stringify(makeManifest({ bytes: pluginBytes, created: new Date().toISOString(), version }), null, 2)}\n`)
  const signature = signBytes(privateKey, manifestBytes)
  const pub = publicKeyBase64(privateKey)
  const committed = readFileSync(publicKeyFile, 'utf8').split('\n').find(l => l.trim() && !l.startsWith('#'))?.trim()

  if (!committed || committed === 'UNSET') {
    console.log(`NOTE: release/PUBLIC_KEY is not set yet. Put this in it, commit it, and send it to engineering for the installer:\n${pub}\n`)
  } else if (committed !== pub) {
    throw new Error('this private key does not match release/PUBLIC_KEY: members would reject the release. Use the right key, or replace PUBLIC_KEY on purpose.')
  }

  verifyRelease({ manifestBytes, pluginBytes, publicKey: publicKeyFromBase64(pub), signature })
  writeFileSync(join(dir, 'manifest.json'), manifestBytes)
  writeFileSync(join(dir, 'manifest.json.sig'), `${signature}\n`)

} catch (error) {
  rmSync(dir, { force: true, recursive: true }) // a failed signing leaves nothing behind, so the version can be tried again
  throw error
}

console.log(`signed ${dir}`)
console.log(`\nPublish (your machine, gh logged in as the repo owner):\n  git add releases/${version} release/PUBLIC_KEY && git commit -m "release ${version}" && git push\n  gh release create v${version} releases/${version}/plugin.js releases/${version}/manifest.json releases/${version}/manifest.json.sig --title "estmere plugin ${version}" --notes "Signed release ${version}."`)
