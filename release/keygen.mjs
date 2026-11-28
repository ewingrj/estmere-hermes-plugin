// Make the release signing key. RUN THIS ON YOUR OWN MACHINE, never on a server or in CI.
//
//   node release/keygen.mjs [--out ~/.estmere-release] [--passphrase-env ESTMERE_KEY_PASSPHRASE]
//
// Writes <out>/ed25519-private.pem (PKCS#8, mode 0600; encrypted with AES-256 when a passphrase is given) and prints the PUBLIC key: 32 raw bytes, base64.
// Only the public key goes into this repo (release/PUBLIC_KEY) and into the installer. The private key never leaves your machine; back it up offline
// (a password manager's secure note or an encrypted drive). Lose it and no new release can be signed: members' updaters would stop accepting releases until a new
// installer with a new public key is shipped.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const arg = name => {
  const at = process.argv.indexOf(name)

  return at > 0 ? process.argv[at + 1] : undefined
}
const out = resolve((arg('--out') ?? join(homedir(), '.estmere-release')).replace(/^~(?=\/|$)/, homedir()))
const passphraseEnv = arg('--passphrase-env')
const passphrase = passphraseEnv ? process.env[passphraseEnv] : undefined

if (passphraseEnv && !passphrase) throw new Error(`${passphraseEnv} is not set`)

const file = join(out, 'ed25519-private.pem')

if (existsSync(file)) throw new Error(`${file} already exists: refusing to overwrite a signing key. Move it away on purpose if you mean to replace it.`)

mkdirSync(out, { mode: 0o700, recursive: true })

const { privateKey } = generateKeyPairSync('ed25519')

writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8', ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}) }), { mode: 0o600 })
chmodSync(file, 0o600)

const publicRaw = createPublicKey(createPrivateKey({ format: 'pem', key: privateKey.export({ format: 'pem', type: 'pkcs8' }) })).export({ format: 'der', type: 'spki' }).subarray(-32)

console.log(`private key: ${file}  (mode 0600${passphrase ? ', encrypted' : ', NOT encrypted: keep the disk encrypted'})`)
console.log('')
console.log('PUBLIC KEY (put this line in release/PUBLIC_KEY and send it to engineering for the installer):')
console.log(publicRaw.toString('base64'))
