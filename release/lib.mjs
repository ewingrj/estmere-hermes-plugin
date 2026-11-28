// Shared by sign.mjs and verify.mjs, and written to match the Go updater (updater/): the signature is ed25519 over the EXACT bytes of manifest.json.
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto'

export const MANIFEST_FORMAT = 1
// An SPKI header for a raw ed25519 public key (RFC 8410), so a 32-byte base64 key is all anyone needs to carry.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function publicKeyFromBase64(text) {
  const raw = Buffer.from(String(text).trim(), 'base64')

  if (raw.length !== 32) throw new Error('a public key is 32 bytes (44 base64 characters)')

  return createPublicKey({ format: 'der', key: Buffer.concat([SPKI_PREFIX, raw]), type: 'spki' })
}

export const privateKeyFromPem = (pem, passphrase) => createPrivateKey({ format: 'pem', key: pem, ...(passphrase ? { passphrase } : {}) })

export const publicKeyBase64 = privateKey => createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')

export const signBytes = (privateKey, bytes) => edSign(null, bytes, privateKey).toString('base64')

export const verifyBytes = (publicKey, bytes, signatureBase64) => edVerify(null, bytes, publicKey, Buffer.from(String(signatureBase64).trim(), 'base64'))

/** The manifest the updater reads. `file` is a bare name, never a path or URL. */
export function makeManifest({ version, bytes, created }) {
  return {
    channel: 'stable',
    created,
    file: 'plugin.js',
    format: MANIFEST_FORMAT,
    id: 'estmere',
    requires: { hermes_desktop: '>=0.23.4' },
    sha256: sha256(bytes),
    size: bytes.length,
    version
  }
}

/** Checks everything the updater checks, in Node, so a release can be verified before it is published. Returns the manifest or throws. */
export function verifyRelease({ publicKey, manifestBytes, signature, pluginBytes }) {
  if (!verifyBytes(publicKey, manifestBytes, signature)) throw new Error('the manifest signature does not verify against the public key')

  const manifest = JSON.parse(manifestBytes.toString('utf8'))

  if (manifest.format !== MANIFEST_FORMAT || manifest.id !== 'estmere') throw new Error('not an estmere manifest of this format')
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error('bad version')
  if (manifest.file !== 'plugin.js') throw new Error('the manifest names a file other than plugin.js')
  if (pluginBytes.length !== manifest.size) throw new Error('plugin.js size differs from the manifest')
  if (sha256(pluginBytes) !== manifest.sha256) throw new Error('plugin.js sha256 differs from the manifest')

  return manifest
}
