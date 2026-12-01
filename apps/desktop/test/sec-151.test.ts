import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ MessageChannelMain: class {}, utilityProcess: {}, app: { getPath: () => '/tmp' }, BrowserWindow: {}, dialog: {}, ipcMain: {}, shell: {}, nativeImage: {}, protocol: {} }))

/** 1.5.1 security fixes (docs/release-1.5-notes/SECURITY-REVIEW-1.5.md). */

describe('L1: parallel master-password attempts still back off', () => {
  it('many wrong passwords at once hit the wait, and the right one is then refused too', async () => {
    const { Vault } = await import('../src/main/vault/vault')
    const m = new Map<string, string>()
    const keychain = { backend: () => 'fake', available: async () => true, seal: async (b: Buffer) => Buffer.from(b), unseal: async (b: Buffer) => Buffer.from(b) }
    const vault = new Vault({ settings: { getSetting: (k) => m.get(k), setSetting: (k, v) => void (v === null ? m.delete(k) : m.set(k, v)) }, keychain, kdf: { N: 2 ** 10, r: 8, p: 1 }, now: () => 1_000_000 })
    await vault.init()
    await vault.setMode('master', { password: 'correct-horse' })
    vault.lock()
    const r = await Promise.allSettled(Array.from({ length: 30 }, () => vault.unlock('nope-nope')))
    const waits = r.filter((x) => x.status === 'rejected' && /Try again in/.test(String((x.reason as Error).message)))
    expect(waits.length).toBeGreaterThanOrEqual(24)
    await expect(vault.unlock('correct-horse')).rejects.toThrow(/Try again in/)
  })
})

describe('M7: the Windows update signature check fails closed', () => {
  type Cb = (e: Error | null, out: string, err: string) => void
  const FILE = 'C:\\Users\\u\\AppData\\Local\\hopline-updater\\pending\\Hopline-Setup.exe'
  const run = async (reply: (cb: Cb) => void, names = ['CN=Vortrius SpA, O=Vortrius SpA, C=CL'], file = FILE) => {
    const { authenticodeVerifier } = await import('../src/main/update/verify')
    const calls: { file: string; args: string[] }[] = []
    const verify = authenticodeVerifier((f, args, _o, cb) => {
      calls.push({ file: f, args })
      reply(cb)
    })
    return { r: await verify(names, file), calls }
  }
  const ok = (o: Record<string, unknown> = {}) => JSON.stringify({ Status: 0, Path: FILE, SignerCertificate: { Subject: 'CN=Vortrius SpA, O=Vortrius SpA, C=CL' }, ...o })

  it('a verifier that cannot run rejects the update', async () => {
    expect((await run((cb) => cb(new Error('spawn powershell.exe ENOENT'), '', ''))).r).toMatch(/not installed: its signature could not be checked/)
    expect((await run((cb) => cb(null, '', 'Get-AuthenticodeSignature : blocked by policy'))).r).toMatch(/could not be checked/)
    expect((await run((cb) => cb(null, 'not json', ''))).r).toMatch(/unreadable/)
  })
  it('accepts only a valid signature on the same file by the expected publisher', async () => {
    const good = await run((cb) => cb(null, ok(), ''))
    expect(good.r).toBeNull()
    expect(good.calls[0]!.file).toBe('powershell.exe')
    expect(good.calls[0]!.args.at(-1)).toContain(`-LiteralPath '${FILE}'`)
    expect((await run((cb) => cb(null, ok({ Status: 1 }), ''))).r).toMatch(/not valid/)
    expect((await run((cb) => cb(null, ok({ Path: 'C:\\other.exe' }), ''))).r).toMatch(/another file/)
    expect((await run((cb) => cb(null, ok({ SignerCertificate: { Subject: 'CN=Vortrius SpA, O=Evil, C=CL' } }), ''))).r).toMatch(/not by the expected publisher/)
    expect((await run((cb) => cb(null, ok({ SignerCertificate: null }), ''))).r).toMatch(/names no publisher/)
    // A bare CN in publisherName compares the CN only, as electron-updater does.
    expect((await run((cb) => cb(null, ok(), ''), ['Vortrius SpA'])).r).toBeNull()
    expect((await run((cb) => cb(null, ok(), ''), [])).r).toMatch(/no publisher/)
  })
  it('a quote in the path cannot break out of the PowerShell literal', async () => {
    const { calls } = await run((cb) => cb(null, ok(), ''), ['Vortrius SpA'], "C:\\x\\a';calc;'.exe")
    expect(calls[0]!.args.at(-1)).toContain("-LiteralPath 'C:\\x\\a'';calc;''.exe'")
  })
  it('the updater uses it on Windows', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const src = readFileSync(join(__dirname, '../src/main/privacy.ts'), 'utf8')
    expect(src).toMatch(/verifyUpdateCodeSignature = authenticodeVerifier\(\)/)
  })
})
