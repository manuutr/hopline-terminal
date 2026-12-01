import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ MessageChannelMain: class {}, utilityProcess: {}, app: { getPath: () => '/tmp' }, BrowserWindow: {}, dialog: {}, ipcMain: {}, shell: {}, nativeImage: {}, protocol: {} }))

/** 1.5.1 security fixes (docs/release-1.5-notes/SECURITY-REVIEW-1.5.md). */

type Asked = { message: string; detail: string }
/** Core IPC handlers on a throwaway profile; `answer` decides each native confirmation. */
async function core(answer: (q: Asked) => boolean, over: Record<string, unknown> = {}) {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { openDb } = await import('../src/main/db')
  const { Repo } = await import('../src/main/db/repo')
  const { AuditLog } = await import('../src/main/db/audit')
  const { Vault } = await import('../src/main/vault/vault')
  const { SettingsService } = await import('../src/main/settings')
  const { ScrollbackStore } = await import('../src/main/store/scrollback')
  const { UnlockBroker } = await import('../src/main/vault/unlock')
  const { FolderSync } = await import('../src/main/backup/sync')
  const { coreHandlers } = await import('../src/main/ipc')
  const dir = mkdtempSync(join(tmpdir(), 'sec151-'))
  const m = new Map<string, string>()
  const FAST = { N: 2 ** 10, r: 8, p: 1 }
  const vault = new Vault({ settings: { getSetting: (k) => m.get(k), setSetting: (k, v) => void (v === null ? m.delete(k) : m.set(k, v)) }, keychain: { backend: () => 'fake', available: async () => true, seal: async (b) => Buffer.from(b), unseal: async (b) => Buffer.from(b) }, kdf: FAST })
  await vault.init()
  const db = openDb(join(dir, 'h.db'))
  const repo = new Repo(db, vault.key)
  const asked: Asked[] = []
  const audit = new AuditLog(db)
  const settings = new SettingsService(repo, vault.key)
  const handlers = coreHandlers({
    repo,
    settings,
    audit,
    scrollback: new ScrollbackStore(join(dir, 'sb'), vault.key),
    vault,
    unlock: new UnlockBroker(vault, () => {}),
    sync: new FolderSync(repo, vault.key, { debounceMs: 10, kdf: FAST }),
    kdf: FAST,
    pickers: {
      openKeyFile: async () => null,
      saveExport: async () => null,
      openExport: async () => null,
      pickDir: async () => null,
      openImport: async () => null,
      sshConfigPath: () => '/nonexistent',
      confirm: async (message, detail) => (asked.push({ message, detail }), answer({ message, detail })),
      ...over
    },
    fetch: (async () => ({ ok: true, status: 200, json: async () => ({ count: 0, next: null, results: [] }) })) as never
  })
  const call = <T>(ch: string, arg?: unknown) => Promise.resolve(handlers[ch]!.fn(handlers[ch]!.schema.parse(arg) as never, {} as never)) as Promise<T>
  return { call, asked, repo, audit, settings, dir, handlers }
}
const sess = (o: Record<string, unknown>) => ({ name: 'x', folderId: null, host: '10.0.0.1', port: 22, protocol: 'ssh', platform: 'ios', username: '', credentialId: null, logToFile: false, notes: '', ...o })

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

describe('H3: the log folder is chosen in main and opened only as a local folder', () => {
  it('settings:update refuses logDir; settings:chooseLogDir takes the folder from main\'s dialog', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const folder = mkdtempSync(join(tmpdir(), 'sec151-logs-'))
    let pick: string | null = folder
    const { call, handlers } = await core(() => true, { pickLogDir: async () => pick })
    expect(() => handlers['settings:update']!.schema.parse({ logDir: 'C:\\Windows\\System32\\calc.exe' })).toThrow()
    const s = await call<{ logDir: string }>('settings:chooseLogDir')
    expect(s.logDir).toBe(folder)
    pick = null
    expect(await call('settings:chooseLogDir')).toBeNull()
    const file = join(folder, 'a.txt')
    writeFileSync(file, 'x')
    pick = file
    await expect(call('settings:chooseLogDir')).rejects.toThrow(/not a folder/)
    pick = '//server/share/logs'
    await expect(call('settings:chooseLogDir')).rejects.toThrow(/on this computer/)
  })

  it('help.logsFolder never opens a file, a missing path or a network share', async () => {
    const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { openLogFolder } = await import('../src/main/log-folder')
    const folder = mkdtempSync(join(tmpdir(), 'sec151-open-'))
    writeFileSync(join(folder, 'evil.desktop'), 'x')
    const opened: string[] = []
    const open = async (p: string) => (opened.push(p), '')
    expect(await openLogFolder(join(folder, 'evil.desktop'), open)).toBe(false)
    expect(await openLogFolder(join(folder, 'missing'), open)).toBe(false)
    expect(await openLogFolder('\\\\attacker\\share', open)).toBe(false)
    expect(await openLogFolder('//attacker/share', open)).toBe(false)
    expect(await openLogFolder('relative/dir', open)).toBe(false)
    expect(await openLogFolder(folder, open)).toBe(true)
    expect(opened).toEqual([folder])
    expect(readFileSync(join(__dirname, '../src/main/app-menu.ts'), 'utf8')).toMatch(/case 'help\.logsFolder':[\s\S]{0,120}return void openLogFolder\(logDir\(\), shell\.openPath\)/)
  })
})

describe('M2: saved forwards that reach beyond this computer are confirmed when saved', () => {
  it('asks for a new R or exposed forward; declined → saved without it; unchanged ones are not asked again', async () => {
    let yes = false
    const { call, asked } = await core(() => yes)
    type Saved = { id: string; options: { ssh?: { forwards?: { id: string }[] } } }
    const lo = { id: 'lo', kind: 'L', bindHost: '127.0.0.1', bindPort: 8080, destHost: '10.0.0.5', destPort: 80 }
    const rem = { id: 'r', kind: 'R', bindHost: '127.0.0.1', bindPort: 9000, destHost: '10.20.0.5', destPort: 443 }
    const lan = { id: 'lan', kind: 'D', bindHost: '0.0.0.0', bindPort: 1080 }
    const s = await call<Saved>('sessions:save', sess({ name: 'edge\u202egnp', options: { ssh: { forwards: [lo, rem] } } }))
    expect(asked).toEqual([{ message: 'Open a remote forward on edgegnp?', detail: expect.stringMatching(/to 10\.20\.0\.5:443 from this computer[\s\S]*Cancel saves the session without it/) }])
    expect(s.options.ssh?.forwards?.map((f) => f.id)).toEqual(['lo'])
    yes = true
    const s2 = await call<Saved>('sessions:save', sess({ id: s.id, options: { ssh: { forwards: [lo, rem, lan] } } }))
    expect(asked[1]!.message).toBe('Save 2 port forwards on x that reach beyond this computer?')
    expect(s2.options.ssh?.forwards?.map((f) => f.id)).toEqual(['lo', 'r', 'lan'])
    await call('sessions:save', sess({ id: s.id, name: 'renamed', options: { ssh: { forwards: [lo, rem, lan] } } }))
    expect(asked).toHaveLength(2)
  })
})
