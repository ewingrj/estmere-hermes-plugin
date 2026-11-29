import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../..')
const node = (script, ...args) => spawnSync(process.execPath, [join(repo, script), ...args], { encoding: 'utf8' })
const must = result => {
  assert.equal(result.status, 0, result.stderr || result.stdout)

  return result.stdout
}

// These tests make THROWAWAY keys in a temp dir. The real release key is made by RJ on his own machine (docs/SIGNING.md) and is never here.
describe('release signing', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'estmere-release-'))
  const keyDir = join(tmp, 'keys')
  const out = must(node('release/keygen.mjs', '--out', keyDir))
  const pub = out.trim().split('\n').pop()
  const priv = join(keyDir, 'ed25519-private.pem')
  const pubFile = join(tmp, 'PUBLIC_KEY')

  writeFileSync(pubFile, `# test key\n${pub}\n`)

  it('keygen prints a 32-byte public key, writes a 0600 private key, and refuses to overwrite it', () => {
    assert.equal(Buffer.from(pub, 'base64').length, 32)
    assert.equal(statSync(priv).mode & 0o777, 0o600)
    assert.match(readFileSync(priv, 'utf8'), /BEGIN PRIVATE KEY/)
    assert.notEqual(node('release/keygen.mjs', '--out', keyDir).status, 0)
  })

  it('signs a release that verifies, with the same bytes every time (reproducible build)', () => {
    must(node('release/sign.mjs', '--key', priv, '--version', '9.9.9', '--out', join(tmp, 'rel-a'), '--public-key-file', pubFile))
    must(node('release/sign.mjs', '--key', priv, '--version', '9.9.9', '--out', join(tmp, 'rel-b'), '--public-key-file', pubFile))
    assert.match(must(node('release/verify.mjs', join(tmp, 'rel-a/9.9.9'), '--pub', pub)), /OK: estmere 9.9.9/)
    assert.deepEqual(readFileSync(join(tmp, 'rel-a/9.9.9/plugin.js')), readFileSync(join(tmp, 'rel-b/9.9.9/plugin.js')))
    assert.match(readFileSync(join(tmp, 'rel-a/9.9.9/plugin.js'), 'utf8'), /export const VERSION = "9.9.9"/)
  })

  it('signing never rewrites the repository\'s own plugin.js, and a failed signing leaves no release folder behind', () => {
    const before = readFileSync(join(repo, 'plugin.js'))

    must(node('release/sign.mjs', '--key', priv, '--version', '7.7.7', '--out', join(tmp, 'rel-keep'), '--public-key-file', pubFile))
    assert.deepEqual(readFileSync(join(repo, 'plugin.js')), before)

    const otherPub = must(node('release/keygen.mjs', '--out', join(tmp, 'wrongkey'))).trim().split('\n').pop()
    const wrong = join(tmp, 'PUBLIC_KEY_WRONG')

    writeFileSync(wrong, `${otherPub}\n`)
    assert.notEqual(node('release/sign.mjs', '--key', priv, '--version', '7.7.8', '--out', join(tmp, 'rel-keep'), '--public-key-file', wrong).status, 0)
    assert.equal(existsSync(join(tmp, 'rel-keep/7.7.8')), false)
  })

  it('rejects a tampered plugin, a tampered manifest, a wrong key, and a file other than plugin.js', () => {
    const dir = join(tmp, 'rel-a/9.9.9')
    const other = must(node('release/keygen.mjs', '--out', join(tmp, 'other'))).trim().split('\n').pop()
    const plugin = readFileSync(join(dir, 'plugin.js'))
    const manifest = readFileSync(join(dir, 'manifest.json'), 'utf8')

    assert.equal(node('release/verify.mjs', dir, '--pub', other).status, 1, 'wrong key')
    writeFileSync(join(dir, 'plugin.js'), Buffer.concat([plugin, Buffer.from('\n//x')]))
    assert.match(node('release/verify.mjs', dir, '--pub', pub).stderr, /size differs|sha256 differs/)
    writeFileSync(join(dir, 'plugin.js'), plugin)
    writeFileSync(join(dir, 'manifest.json'), manifest.replace('9.9.9', '9.9.10'))
    assert.match(node('release/verify.mjs', dir, '--pub', pub).stderr, /signature does not verify/)
    writeFileSync(join(dir, 'manifest.json'), manifest)
    assert.match(must(node('release/verify.mjs', dir, '--pub', pub)), /OK/)
  })

  it('refuses to rewrite a published version, and a key that is not the committed public key', () => {
    assert.match(node('release/sign.mjs', '--key', priv, '--version', '9.9.9', '--out', join(tmp, 'rel-a'), '--public-key-file', pubFile).stderr, /already exists/)

    const otherPub = must(node('release/keygen.mjs', '--out', join(tmp, 'third'))).trim().split('\n').pop()
    const otherFile = join(tmp, 'PUBLIC_KEY_OTHER')

    writeFileSync(otherFile, `${otherPub}\n`)
    assert.match(node('release/sign.mjs', '--key', priv, '--version', '9.9.8', '--out', join(tmp, 'rel-c'), '--public-key-file', otherFile).stderr, /does not match release\/PUBLIC_KEY/)
  })

  it('works with an encrypted private key (passphrase from an environment variable, never an argument)', () => {
    const env = { ...process.env, TEST_PASS: 'correct horse' }
    const made = spawnSync(process.execPath, [join(repo, 'release/keygen.mjs'), '--out', join(tmp, 'enc'), '--passphrase-env', 'TEST_PASS'], { encoding: 'utf8', env })

    assert.equal(made.status, 0, made.stderr)
    assert.match(readFileSync(join(tmp, 'enc/ed25519-private.pem'), 'utf8'), /BEGIN ENCRYPTED PRIVATE KEY/)

    const encPub = made.stdout.trim().split('\n').pop()
    const encFile = join(tmp, 'PUBLIC_KEY_ENC')

    writeFileSync(encFile, `${encPub}\n`)

    const signed = spawnSync(process.execPath, [join(repo, 'release/sign.mjs'), '--key', join(tmp, 'enc/ed25519-private.pem'), '--passphrase-env', 'TEST_PASS', '--version', '1.0.0', '--out', join(tmp, 'rel-enc'), '--public-key-file', encFile], { encoding: 'utf8', env })

    assert.equal(signed.status, 0, signed.stderr)
    assert.match(must(node('release/verify.mjs', join(tmp, 'rel-enc/1.0.0'), '--pub', encPub)), /OK: estmere 1.0.0/)
  })

  it('the committed release/PUBLIC_KEY is either UNSET or a real 32-byte key, and no private key is in the repository', () => {
    const line = readFileSync(join(repo, 'release/PUBLIC_KEY'), 'utf8').split('\n').find(l => l.trim() && !l.startsWith('#')).trim()

    assert.ok(line === 'UNSET' || Buffer.from(line, 'base64').length === 32)
    const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' })

    assert.doesNotMatch(tracked, /\.pem$|private/im)
  })
})
