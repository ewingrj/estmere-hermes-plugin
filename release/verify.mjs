// Verify a release directory the way the updater will.
//   node release/verify.mjs releases/0.1.0 [--pub <base64 key or a file holding it>]      (defaults to release/PUBLIC_KEY)
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { publicKeyFromBase64, verifyRelease } from './lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(process.argv[2] ?? '')
const at = process.argv.indexOf('--pub')
const pubArg = at > 0 ? process.argv[at + 1] : join(here, 'PUBLIC_KEY')
const pubText = existsSync(pubArg) ? readFileSync(pubArg, 'utf8').split('\n').find(l => l.trim() && !l.startsWith('#')) : pubArg

if (!pubText || pubText.trim() === 'UNSET') throw new Error('release/PUBLIC_KEY is not set yet (run release/keygen.mjs and put the public key in it)')

const manifest = verifyRelease({
  manifestBytes: readFileSync(join(dir, 'manifest.json')),
  pluginBytes: readFileSync(join(dir, 'plugin.js')),
  publicKey: publicKeyFromBase64(pubText),
  signature: readFileSync(join(dir, 'manifest.json.sig'), 'utf8')
})

console.log(`OK: estmere ${manifest.version}, ${manifest.size} bytes, sha256 ${manifest.sha256}`)
