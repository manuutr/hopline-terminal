import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isOpReference } from '../src/shared/onepassword'
import { classifyOpError, opCandidates, opEnvironment, OnePassword, OnePasswordError } from '../src/main/secrets/onepassword'

/** Never the real `op`: every read in this file runs a fake one from a temp dir. */
const CANARY = 'Op-Canary-Value-9913'
const REF = 'op://Network Team/core-sw admin/password'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hopline-op-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function fakeOp(body: string): Promise<string> {
  const file = join(dir, 'op')
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  await chmod(file, 0o755)
  return file
}
const client = (o: Partial<ConstructorParameters<typeof OnePassword>[0]> = {}) =>
  new OnePassword({ candidates: () => [join(dir, 'op')], env: { PATH: '/usr/bin:/bin', HOME: dir }, ...o })

describe('secret references', () => {
  it('accepts the documented forms and nothing else', () => {
    for (const ok of ['op://Private/Router/password', REF, 'op://vault-1/item_2/Section A/field.name', 'op://Réseau/Équipe/mot de passe', 'op://abcd1234efgh5678/ijkl9012/password'])
      expect(isOpReference(ok), ok).toBe(true)
    for (const bad of [
      '-op://a/b/c',
      '--account=x',
      'op://a/b',
      'op://a/b/c/d/e',
      'op://a/b/c?attribute=otp',
      'op:// a/b/c',
      'op://a /b/c',
      'op://../b/c',
      'op://a/b/c\n',
      'op://a/b/c;rm -rf ~',
      'op://a/b/$(id)',
      'op://a/"b"/c',
      'OP://a/b/c',
      'http://a/b/c',
      'op://a/b/' + 'c'.repeat(600)
    ])
      expect(isOpReference(bad), bad).toBe(false)
  })
})

describe('where op is looked for', () => {
  it('PATH first, then the usual install folders; absolute paths only', () => {
    const mac = opCandidates('darwin', { PATH: '/usr/bin:relative/bin' })
    expect(mac[0]).toBe('/usr/bin/op')
    expect(mac).toContain('/opt/homebrew/bin/op')
    expect(mac).toContain('/usr/local/bin/op')
    expect(mac.every((p) => p.startsWith('/'))).toBe(true)
    const win = opCandidates('win32', { PATH: 'C:\\Tools;.\\here', LOCALAPPDATA: 'C:\\Users\\eng\\AppData\\Local' })
    expect(win[0]).toBe('C:\\Tools\\op.exe')
    expect(win).toContain('C:\\Users\\eng\\AppData\\Local\\Microsoft\\WinGet\\Links\\op.exe')
    expect(win).toContain('C:\\Users\\eng\\AppData\\Local\\Microsoft\\WinGet\\Packages\\AgileBits.1Password.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe\\op.exe')
    expect(win).toContain('C:\\Program Files\\1Password CLI\\op.exe')
    expect(win.some((p) => p.startsWith('.'))).toBe(false)
  })

  it('passes only what op needs to its environment', () => {
    const env = opEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/eng',
      OP_ACCOUNT: 'team.1password.com',
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_x',
      OP_SESSION_team: 'tok',
      HTTPS_PROXY: 'http://proxy:3128',
      SSH_AUTH_SOCK: '/tmp/agent',
      ANTHROPIC_API_KEY: 'sk-ant',
      NODE_OPTIONS: '--require /tmp/evil.js',
      LD_PRELOAD: '/tmp/evil.so',
      OP_SESSION_bad$: 'x'
    })
    expect(env).toMatchObject({ PATH: '/usr/bin', HOME: '/home/eng', OP_ACCOUNT: 'team.1password.com', OP_SERVICE_ACCOUNT_TOKEN: 'ops_x', OP_SESSION_team: 'tok', HTTPS_PROXY: 'http://proxy:3128', NO_COLOR: '1' })
    for (const k of ['SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS', 'LD_PRELOAD', 'OP_SESSION_bad$']) expect(env[k], k).toBeUndefined()
  })
})

describe.skipIf(process.platform === 'win32')('reading a secret with a fake op', () => {
  it('runs `op read <reference>` with no shell and trims exactly one trailing newline', async () => {
    await fakeOp(`for a in "$@"; do printf '%s\\n' "$a" >> "${dir}/args"; done\nenv > "${dir}/env"\nprintf '${CANARY}\\n\\n'`)
    const value = await client({ env: { PATH: '/usr/bin:/bin', HOME: dir, OP_ACCOUNT: 'team', SSH_AUTH_SOCK: '/tmp/a' } }).read(REF)
    expect(value).toBe(CANARY + '\n')
    expect((await readFile(join(dir, 'args'), 'utf8')).split('\n').filter(Boolean)).toEqual(['read', REF])
    const env = await readFile(join(dir, 'env'), 'utf8')
    expect(env).toContain('OP_ACCOUNT=team')
    expect(env).not.toContain('SSH_AUTH_SOCK')
  })

  it('refuses an invalid reference before anything runs', async () => {
    await fakeOp(`touch "${dir}/ran"`)
    await expect(client().read('--help')).rejects.toMatchObject({ code: 'invalid' })
    await expect(readFile(join(dir, 'ran'))).rejects.toThrow()
  })

  it('says when op is not installed', async () => {
    const e = await client().read(REF).catch((x) => x)
    expect(e).toBeInstanceOf(OnePasswordError)
    expect(e.code).toBe('not-installed')
    expect(e.message).toContain('https://developer.1password.com/docs/cli/get-started/')
  })

  it('reports specific failures without anything op printed', async () => {
    const cases: [string, string][] = [
      ['[ERROR] 2026/11/30 10:00:00 You are not currently signed in. Please run `op signin --help` for instructions', 'not-signed-in'],
      ['[ERROR] 2026/11/30 10:00:00 could not read secret \'op://x/y/z\': error initializing client: connecting to desktop app: read: connection reset, make sure 1Password CLI is installed correctly', 'not-signed-in'],
      ['[ERROR] 2026/11/30 10:00:00 could not read secret \'op://x/y/z\': error initializing client: authorization prompt dismissed, please try again', 'declined'],
      ['[ERROR] 2026/11/30 10:00:00 could not read secret \'op://x/y/z\': "y" isn\'t an item in the "x" vault. Specify the item with its UUID, name, or domain.', 'not-found'],
      ['[ERROR] 2026/11/30 10:00:00 could not read secret \'op://x/y/z\': could not find field z', 'not-found'],
      [`something unexpected ${CANARY}`, 'failed'],
      // Names are the user's: a vault called "Sign in" or an item "Unlock codes" is still "not found".
      ['[ERROR] 2026/11/30 10:00:00 "Sign in" isn\'t a vault in this account. Specify the vault with its ID or name.', 'not-found'],
      ['[ERROR] 2026/11/30 10:00:00 could not read secret \'op://Ops/Unlock codes/password\': "Unlock codes" isn\'t an item in the "Ops" vault.', 'not-found']
    ]
    for (const [stderr, code] of cases) {
      expect(classifyOpError(stderr), stderr).toBe(code)
    }
    await fakeOp(`echo "[ERROR] \\"core\\" isn't an item in the \\"Network\\" vault ${CANARY}" >&2\nexit 1`)
    const e = await client().read(REF).catch((x) => x)
    expect(e.code).toBe('not-found')
    expect(e.message).not.toContain(CANARY)
    expect(e.message).not.toContain('Network')
  })

  it('stops a read that takes too long, and one that prints too much', async () => {
    await fakeOp('sleep 5')
    const started = Date.now()
    await expect(client({ timeoutMs: 300 }).read(REF)).rejects.toMatchObject({ code: 'timeout' })
    expect(Date.now() - started).toBeLessThan(3000)
    await fakeOp(`head -c 200000 /dev/zero`)
    await expect(client({ maxBytes: 1024 }).read(REF)).rejects.toMatchObject({ code: 'failed' })
  })

  it('runs one op at a time and shares a read already running for the same reference', async () => {
    await fakeOp(`echo x >> "${dir}/runs"\nsleep 0.2\nprintf '%s' "$2"`)
    const op = client()
    const [a, b, c] = await Promise.all([op.read(REF), op.read(REF), op.read('op://Private/Other/password')])
    expect([a, b, c]).toEqual([REF, REF, 'op://Private/Other/password'])
    expect((await readFile(join(dir, 'runs'), 'utf8')).trim().split('\n')).toHaveLength(2)
    // Nothing is cached once a read is over: the next one runs op again.
    await op.read(REF)
    expect((await readFile(join(dir, 'runs'), 'utf8')).trim().split('\n')).toHaveLength(3)
  })

  it('test() reports success or a message, never the value', async () => {
    await fakeOp(`printf '${CANARY}'`)
    const r = await client().test(REF)
    expect(r).toEqual({ ok: true })
    expect(JSON.stringify(r)).not.toContain(CANARY)
    expect(await client().test('nope')).toMatchObject({ ok: false })
  })
})
