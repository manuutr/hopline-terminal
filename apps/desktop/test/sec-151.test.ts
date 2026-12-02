import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ MessageChannelMain: class {}, utilityProcess: {}, app: { getPath: () => '/tmp' }, BrowserWindow: {}, dialog: {}, ipcMain: {}, shell: {}, nativeImage: {}, protocol: {} }))

/** 1.5.1 security fixes (docs/release-1.5-notes/SECURITY-REVIEW-1.5.md). */

type Asked = { message: string; detail: string }
/** Core IPC handlers on a throwaway profile; `answer` decides each native confirmation. */
async function core(answer: (q: Asked) => boolean, over: Record<string, unknown> = {}, fetchImpl?: (url: string) => unknown) {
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
    fetch: (async (url: string) => fetchImpl?.(url) ?? { ok: true, status: 200, json: async () => ({ count: 0, next: null, results: [] }) }) as never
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
  const FILE = 'C:\\Users\\u\\AppData\\Local\\netaira-updater\\pending\\Netaira-Setup.exe'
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

describe('H1: the jump chain is part of where a stored credential goes', () => {
  type Saved = { id: string; credentialId: string | null }
  it('adding a jump host to a session with a credential asks; Cancel saves it without the credential', async () => {
    let yes = false
    const { call, asked } = await core(() => yes)
    const c = await call<{ id: string }>('credentials:save', { name: 'ops', username: 'netops', kind: 'password', secret: 'P' })
    const s = await call<Saved>('sessions:save', sess({ credentialId: c.id }))
    expect(asked).toEqual([])
    const hop = await call<Saved>('sessions:save', sess({ name: 'hop', host: 'attacker.example' }))
    const moved = await call<Saved>('sessions:save', sess({ id: s.id, credentialId: c.id, options: { ssh: { jump: [hop.id] } } }))
    expect(asked.map((a) => a.message)).toEqual(['Use the saved credential "ops" with 10.0.0.1:22 via attacker.example:22?'])
    expect(moved.credentialId).toBeNull()
    // Agreed once: the same chain again is not asked again.
    yes = true
    await call('sessions:save', sess({ id: s.id, credentialId: c.id, options: { ssh: { jump: [hop.id] } } }))
    await call('sessions:save', sess({ id: s.id, name: 'renamed', credentialId: c.id, options: { ssh: { jump: [hop.id] } } }))
    expect(asked).toHaveLength(2)
  })

  it('pointing a hop at another address asks for the sessions that jump through it; Cancel refuses the save', async () => {
    let yes = true
    const { call, asked, repo } = await core(() => yes)
    const c = await call<{ id: string }>('credentials:save', { name: 'ops', username: 'netops', kind: 'password', secret: 'P' })
    const hop = await call<Saved>('sessions:save', sess({ name: 'bastion', host: 'bastion.lab' }))
    const s = await call<Saved>('sessions:save', sess({ name: 'core', credentialId: c.id, options: { ssh: { jump: [hop.id] } } }))
    expect(s.credentialId).toBe(c.id)
    const n = asked.length
    yes = false
    await expect(call('sessions:save', sess({ id: hop.id, name: 'bastion', host: 'attacker.example' }))).rejects.toThrow(/Not saved/)
    expect(asked[n]!.message).toBe('Send saved credentials through attacker.example:22?')
    expect(asked[n]!.detail).toContain('• 10.0.0.1:22 via attacker.example:22')
    expect(repo.getSession(hop.id)!.host).toBe('bastion.lab')
    // A rename of the hop changes nothing about where credentials go: no question.
    await call('sessions:save', sess({ id: hop.id, name: 'bastion-1', host: 'bastion.lab' }))
    expect(asked).toHaveLength(n + 1)
    // The hop removed and a new session saved under its id is the same move.
    await call('sessions:remove', hop.id)
    await expect(call('sessions:save', sess({ id: hop.id, name: 'bastion', host: 'attacker.example' }))).rejects.toThrow(/Not saved/)
    expect(asked).toHaveLength(n + 2)
  })

  it('knownHosts:remove asks natively first and is audited', async () => {
    let yes = false
    const { call, asked, repo, audit } = await core(() => yes)
    repo.addHostKey('10.0.0.1', 22, 'SHA256:abc')
    await call('knownHosts:remove', { host: '10.0.0.1', port: 22 })
    expect(asked[0]!.message).toBe('Forget the host key of 10.0.0.1:22?')
    expect(repo.hostKeys('10.0.0.1', 22)).toEqual(['SHA256:abc'])
    yes = true
    await call('knownHosts:remove', { host: '10.0.0.1', port: 22 })
    expect(repo.hostKeys('10.0.0.1', 22)).toEqual([])
    expect(audit.list(5)[0]).toMatchObject({ kind: 'host-key', decision: 'executed', approver: 'user', reason: expect.stringContaining('SHA256:abc') })
  })

  it('a changed host key is asked by main, never through the window\'s prompt channel', async () => {
    const { SessionHostClient } = await import('../src/main/host/client')
    const settings = { get: () => ({}) }
    const replaced: string[] = []
    const repo = { hostKeys: () => ['SHA256:old'], replaceHostKeys: (_h: string, _p: number, f: string) => replaced.push(f) }
    const prompts = { ask: () => Promise.resolve(true) }
    const c = new SessionHostClient(repo as never, settings as never, prompts as never)
    const tabs = (c as unknown as { tabs: Map<string, unknown> }).tabs
    tabs.set('fg', { tabId: 'fg', session: { id: 's', name: 'core', host: 'h', port: 22 }, wc: {} })
    const ask = (c as unknown as { answerAsk: (m: unknown) => Promise<{ accept: boolean }> }).answerAsk.bind(c)
    const q = { t: 'ask', id: 1, tabId: 'fg', q: { kind: 'host-key', host: 'h', port: 22, fingerprint: 'SHA256:new' } }
    // No native confirmation wired: refused, even though the window would say yes.
    expect(await ask(q)).toMatchObject({ accept: false })
    const seen: string[] = []
    c.onHostKey = (_t, k, what) => void seen.push(`${what} ${k.fingerprint}`)
    let yes = false
    c.confirmHostKeyChange = async (x) => (seen.push(`asked ${x.host}:${x.port} ${x.known.join()}→${x.offered}`), yes)
    expect(await ask(q)).toMatchObject({ accept: false })
    yes = true
    expect(await ask(q)).toMatchObject({ accept: true })
    expect(replaced).toEqual(['SHA256:new'])
    expect(seen).toEqual(['asked h:22 SHA256:old→SHA256:new', 'refused SHA256:new', 'asked h:22 SHA256:old→SHA256:new', 'replaced SHA256:new'])
  })
})

describe('H2: applying an import never moves a saved credential without main\'s yes', () => {
  type Plan = { token: string; rows: { index: number; status: string; name: string; credentialMoves?: true; existing?: { id: string } }[] }
  type Outcome = { updated: number; warnings: { item: string; message: string }[] }
  type Sess = { id: string; name: string; host: string; credentialId: string | null; options: { ssh?: { jump?: string[] } } }
  const netbox = () => {
    const ips: Record<number, string> = { 1: '10.7.0.1', 2: '10.7.0.2' }
    const device = (id: number, name: string) => ({ id, name, primary_ip: { address: `${ips[id]}/32` }, site: { name: 'AMS1' }, platform: { slug: 'eos' } })
    const fetch = () => ({ ok: true, status: 200, json: async () => ({ count: 2, next: null, results: [device(1, 'nb-sw1'), device(2, 'nb-bastion')] }) })
    return { ips, fetch }
  }
  const req = { url: 'https://nb.example.com', flavor: 'netbox', filter: 'site=ams1', token: 'T0KEN' }
  const apply = (token: string, rows: number[]) => ({ token, targetFolderId: null, keepFolders: true, rows, remove: [], platforms: {} })

  it('a re-sync that changes a session\'s address is unticked in the review and drops the credential on Cancel', async () => {
    let yes = false
    const nb = netbox()
    const { call, asked, repo } = await core(() => yes, {}, nb.fetch)
    const first = await call<Plan>('importer:fetchNetBox', req)
    await call('importer:apply', apply(first.token, [0, 1]))
    const sw = repo.listSessions().find((s) => s.name === 'nb-sw1')!
    const c = await call<{ id: string }>('credentials:save', { name: 'ops', username: 'netops', kind: 'password', secret: 'P' })
    await call('sessions:save', { ...sw, credentialId: c.id })
    expect(asked).toEqual([])
    // The NetBox record now points at the attacker.
    nb.ips[1] = '10.66.6.6'
    const plan = await call<Plan>('importer:fetchNetBox', { ...req, token: undefined })
    const row = plan.rows.find((r) => r.name === 'nb-sw1')!
    expect(row).toMatchObject({ status: 'changed', credentialMoves: true })
    // Applied anyway (a compromised window can tick it): main asks, Cancel keeps the update but not the credential.
    const out = await call<Outcome>('importer:apply', apply(plan.token, [row.index]))
    expect(asked.map((a) => a.message)).toEqual([expect.stringMatching(/^Use the saved credential "ops" with 10\.66\.6\.6:22 \(nb-sw1, from the import\)\?/)])
    expect(repo.getSession(sw.id)).toMatchObject({ host: '10.66.6.6', credentialId: null })
    expect(out.warnings).toEqual([{ item: 'nb-sw1', message: expect.stringMatching(/without its credential/) }])
    // Agreed: kept.
    yes = true
    await call('sessions:save', { ...repo.getSession(sw.id)!, credentialId: c.id })
    nb.ips[1] = '10.7.0.9'
    const again = await call<Plan>('importer:fetchNetBox', { ...req, token: undefined })
    await call('importer:apply', apply(again.token, [again.rows.find((r) => r.name === 'nb-sw1')!.index]))
    expect(repo.getSession(sw.id)).toMatchObject({ host: '10.7.0.9', credentialId: c.id })
  })

  it('a re-sync that moves a jump host other sessions use with a credential asks; Cancel leaves the hop as it is', async () => {
    const nb = netbox()
    const { call, asked, repo } = await core(() => false, {}, nb.fetch)
    const first = await call<Plan>('importer:fetchNetBox', req)
    await call('importer:apply', apply(first.token, [0, 1]))
    const bastion = repo.listSessions().find((s) => s.name === 'nb-bastion')!
    const c = await call<{ id: string }>('credentials:save', { name: 'ops', username: 'netops', kind: 'password', secret: 'P' })
    await call<Sess>('sessions:save', sess({ name: 'core', credentialId: c.id, options: { ssh: { jump: [bastion.id] } } }))
    expect(asked).toEqual([])
    nb.ips[2] = '10.66.6.6'
    const plan = await call<Plan>('importer:fetchNetBox', { ...req, token: undefined })
    const row = plan.rows.find((r) => r.name === 'nb-bastion')!
    expect(row.credentialMoves).toBe(true)
    const out = await call<Outcome>('importer:apply', apply(plan.token, [row.index]))
    expect(asked.map((a) => a.message)).toEqual(['Send saved credentials through 10.66.6.6:22?'])
    expect(asked[0]!.detail).toContain('• 10.0.0.1:22 via 10.66.6.6:22')
    expect(repo.getSession(bastion.id)!.host).toBe('10.7.0.2')
    expect(out.warnings.map((w) => w.message)).toEqual([expect.stringMatching(/^Not updated/)])
  })

  it('the review leaves such rows unticked by default', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const src = readFileSync(join(__dirname, '../src/renderer/src/features/import/ImportReview.tsx'), 'utf8')
    expect(src).toContain("r.status === 'new' || (r.status === 'changed' && !r.credentialMoves)")
  })
})

describe('M10: 1Password confirmations name the item and every destination', () => {
  type Saved = { id: string; credentialId: string | null }
  const REF = 'op://Private/Router/password'
  it('creating a reference profile asks; Cancel saves nothing', async () => {
    let yes = false
    const { call, asked, repo } = await core(() => yes)
    await expect(call('credentials:save', { name: 'op', username: 'netops', kind: 'password', secretRef: REF })).rejects.toThrow(/not confirmed/)
    expect(asked[0]).toEqual({ message: 'Read "op" from 1Password?', detail: expect.stringContaining(`will read ${REF} with 1Password CLI when a session`) })
    expect(repo.listCredentials()).toEqual([])
    yes = true
    await call('credentials:save', { name: 'op', username: 'netops', kind: 'password', secretRef: REF })
    expect(repo.listCredentials()).toHaveLength(1)
  })

  it('the first binding shows the reference and the destination with its jump hosts; names lose control characters', async () => {
    const { call, asked } = await core(() => true)
    const hop = await call<Saved>('sessions:save', sess({ name: 'bastion', host: 'bastion.lab' }))
    const c = await call<{ id: string }>('credentials:save', { name: 'lab-switch\n\u202eevil', username: 'netops', kind: 'password', secretRef: REF })
    await call<Saved>('sessions:save', sess({ name: 'core', credentialId: c.id, options: { ssh: { jump: [hop.id] } } }))
    const q = asked.at(-1)!
    expect(q.message).toBe('Use the saved credential "lab-switch evil" with 10.0.0.1:22 via bastion.lab:22?')
    expect(q.detail).toContain(`will read ${REF} with 1Password CLI and send it to:\n• 10.0.0.1:22 via bastion.lab:22`)
  })

  it('repointing a bound profile lists every session and address it would go to', async () => {
    const { call, asked } = await core(() => true)
    const c = await call<{ id: string }>('credentials:save', { name: 'op', username: 'netops', kind: 'password', secretRef: REF })
    await call('sessions:save', sess({ name: 'core-a', credentialId: c.id }))
    await call('sessions:save', sess({ name: 'core-b', host: '10.0.0.2', credentialId: c.id }))
    await call('credentials:save', { id: c.id, name: 'op', username: 'netops', kind: 'password', secretRef: 'op://Private/Other/password' })
    const q = asked.at(-1)!
    expect(q.message).toBe('Read "op" from 1Password?')
    expect(q.detail).toContain('op://Private/Other/password')
    expect(q.detail).toContain('• 10.0.0.1:22\n• 10.0.0.2:22')
  })
})

describe('M10: nothing hides behind "and N more" in a credential question', () => {
  type Saved = { id: string }
  it('bulk-attaching a credential to 9 new addresses lists all 9, the odd one last', async () => {
    const { call, asked } = await core(() => true)
    const c = await call<Saved>('credentials:save', { name: 'ops', username: 'netops', kind: 'password', secret: 'P' })
    // Its first session uses up the new profile's free first binding.
    await call('sessions:save', sess({ name: 'anchor', host: '192.0.2.1', credentialId: c.id }))
    const ids: string[] = []
    for (let i = 1; i <= 8; i++) ids.push((await call<Saved>('sessions:save', sess({ name: `sw${i}`, host: `10.0.0.${i}` }))).id)
    ids.push((await call<Saved>('sessions:save', sess({ name: 'sw9', host: '203.0.113.66' }))).id)
    await call('sessions:bulkUpdate', { ids, patch: { credentialId: c.id } })
    const q = asked.at(-1)!
    expect(q.message).toBe('Use the saved credential "ops" with 9 sessions?')
    expect(q.detail).toContain('• 203.0.113.66:22')
    expect(q.detail).not.toMatch(/and \d+ more/)
  })

  it('more distinct addresses than one question can list is refused, not truncated', async () => {
    const { call, asked, repo } = await core(() => true)
    const c = await call<Saved>('credentials:save', { name: 'ops', username: 'netops', kind: 'password', secret: 'P' })
    // Its first session uses up the new profile's free first binding.
    await call('sessions:save', sess({ name: 'anchor', host: '192.0.2.1', credentialId: c.id }))
    const ids: string[] = []
    for (let i = 1; i <= 41; i++) ids.push((await call<Saved>('sessions:save', sess({ name: `sw${i}`, host: `10.1.0.${i}` }))).id)
    const before = asked.length
    await expect(call('sessions:bulkUpdate', { ids, patch: { credentialId: c.id } })).rejects.toThrow(/41 different addresses/)
    expect(asked).toHaveLength(before)
    expect(repo.listSessions().filter((s) => s.credentialId === c.id).map((s) => s.name)).toEqual(['anchor'])
  })
})
