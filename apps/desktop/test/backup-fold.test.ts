import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { Transport } from '@netaira/transports'
import type { OpenSpec, PortToHost, PortToRenderer } from '@shared/host-protocol'
import type { Session } from '@shared/types'
import { foldSummary, HostTab, type TabPort } from '../src/session-host/tab'
import { execute } from '../src/session-host/executor'
import { AuditLog } from '../src/main/db/audit'
import { openDb } from '../src/main/db'
import { Repo } from '../src/main/db/repo'
import { BackupService } from '../src/main/backups/service'
import { BackupStore } from '../src/main/backups/store'
import { DataKey } from '../src/main/vault/datakey'
import type { AgentTab, ExecOpts } from '../src/main/host/client'
import './helpers'

/**
 * Review F20: a backup taken from a connected tab never prints the running config (community
 * strings, keys) into the user's terminal. The background connection goes first; where the
 * session can't have one, the output is folded into one summary line.
 */

const SECRETS = /S3cretComm|104D000A0618/
const CONFIG = [
  'Building configuration...',
  '',
  'Current configuration : 4390 bytes',
  '!',
  'hostname core-sw1',
  '!',
  'interface Gi1/0/1',
  ' description uplink',
  '!',
  'snmp-server community S3cretComm RO',
  'tacacs-server host 10.0.0.9 key 7 104D000A0618',
  'end'
]

/**
 * A device that echoes what is typed and answers Enter after "show running-config" with the config.
 * `mode`: 'ok' answers at once; 'stall' sends the first half, then the rest and the prompt only
 * after an interrupt key (a timeout); 'drop' sends the first half and closes the connection.
 */
class Device extends EventEmitter implements Transport {
  readonly kind = 'ssh' as const
  private line = ''
  private stalled = false
  constructor(private readonly mode: 'ok' | 'stall' | 'drop' = 'ok') {
    super()
  }
  async connect() {}
  write(d: Buffer | string) {
    for (const ch of String(d)) {
      if (ch === '\r') {
        const cmd = this.line.trim()
        this.line = ''
        if (cmd !== 'show running-config' || this.mode === 'ok') {
          const body = cmd === 'show running-config' ? CONFIG.join('\r\n') + '\r\n' : ''
          setTimeout(() => this.emit('data', Buffer.from(`\r\n${body}core-sw1#`)), 5)
        } else {
          setTimeout(() => this.emit('data', Buffer.from(`\r\n${CONFIG.slice(0, 6).join('\r\n')}\r\n`)), 5)
          if (this.mode === 'stall') this.stalled = true
          else setTimeout(() => this.end(), 40)
        }
      } else if (ch === '\x1e' || ch === '\x03') {
        // An interrupt key: a stalled command prints the rest of its output, then the prompt.
        if (this.stalled) {
          this.stalled = false
          setTimeout(() => this.emit('data', Buffer.from(`${CONFIG.slice(6).join('\r\n')}\r\ncore-sw1#`)), 5)
        }
      } else if (ch < ' ') {
        // A line-clear key (Ctrl-U): the line is empty again, nothing is echoed.
        this.line = ''
      } else {
        this.line += ch
        this.emit('data', Buffer.from(ch))
      }
    }
  }
  resize() {}
  pause() {}
  resume() {}
  end() {
    this.emit('close')
  }
}

class Port implements TabPort {
  sent: PortToRenderer[] = []
  postMessage(m: PortToRenderer) {
    this.sent.push(m)
  }
  on(_e: 'message', _fn: (e: { data: PortToHost }) => void) {}
  start() {}
  close() {}
  text() {
    return this.sent.map((m) => (m.t === 'd' ? m.d : '')).join('')
  }
}

const spec = (): OpenSpec => ({
  tabId: 't1',
  session: { id: 's1', name: 'core-sw1', host: 'h', port: 23, platform: 'iosxe', protocol: 'ssh', username: 'admin', logToFile: false } as OpenSpec['session'],
  cols: 120,
  rows: 24,
  auth: { username: 'admin', password: 'pw' },
  settings: { keepAliveSec: 0, autoReconnect: false, log: { dir: '/tmp', template: '%S.log', timestamps: false, rotateDaily: false } }
})

async function open(mode: 'ok' | 'stall' | 'drop' = 'ok') {
  const dev = new Device(mode)
  const tab = new HostTab(spec(), { state: () => {}, makeTransport: () => dev })
  await tab.connect()
  const port = new Port()
  tab.attach(port)
  dev.emit('data', Buffer.from('\r\ncore-sw1#'))
  await new Promise((r) => setTimeout(r, 120))
  return { tab, port }
}
const settle = () => new Promise((r) => setTimeout(r, 60))
const opts = { timeoutMs: 5_000, capBytes: 1 << 20 }

describe("F20: a backup on the user's tab is folded", () => {
  it('the executor gets the whole config; the terminal gets the command, one summary line and the prompt', async () => {
    const { tab, port } = await open()
    const before = port.text().length
    const r = await tab.folded('show running-config', () => execute(tab, 'iosxe', 'show running-config', opts))
    await settle()
    expect(r).toMatchObject({ status: 'ok', error: undefined })
    expect(r.output).toMatch(SECRETS)
    const shown = port.text().slice(before)
    expect(shown).not.toMatch(SECRETS)
    expect(shown).not.toMatch(/hostname core-sw1|Building configuration/)
    expect(shown).toContain('show running-config\r\n')
    expect(shown).toMatch(/\[netaira\] Running config captured for backup \(1[12] lines\)/)
    expect(shown.endsWith('core-sw1#')).toBe(true)
    tab.dispose()
  })

  it('output after the fold reaches the terminal again', async () => {
    const { tab, port } = await open()
    await tab.folded('show running-config', () => execute(tab, 'iosxe', 'show running-config', opts))
    await settle()
    const n = port.text().length
    await execute(tab, 'iosxe', 'show running-config', opts)
    await settle()
    expect(port.text().slice(n)).toMatch(SECRETS)
    tab.dispose()
  })

  it('a timeout: the rest of the config, printed after the interrupt, stays folded too', async () => {
    const { tab, port } = await open('stall')
    const n = port.text().length
    const r = await tab.folded('show running-config', () => execute(tab, 'iosxe', 'show running-config', { timeoutMs: 400, capBytes: 1 << 20 }))
    expect(r.status).toBe('timeout')
    await new Promise((res) => setTimeout(res, 300))
    const shown = port.text().slice(n)
    expect(shown).not.toMatch(SECRETS)
    expect(shown).not.toMatch(/hostname core-sw1|Building configuration/)
    expect(shown).toContain('[netaira] Running config not captured for backup (timeout)')
    expect(shown.endsWith('core-sw1#')).toBe(true)
    tab.dispose()
  })

  it('capped: nothing of the config shows', async () => {
    const { tab, port } = await open()
    const n = port.text().length
    const r = await tab.folded('show running-config', () => execute(tab, 'iosxe', 'show running-config', { timeoutMs: 2_000, capBytes: 40 }))
    expect(r.status).toBe('capped')
    await new Promise((res) => setTimeout(res, 300))
    const shown = port.text().slice(n)
    expect(shown).not.toMatch(SECRETS)
    expect(shown).toContain('[netaira] Running config not captured for backup (capped)')
    tab.dispose()
  })

  it('the connection drops mid-capture: the half that arrived stays folded, and the close is said', async () => {
    const { tab, port } = await open('drop')
    const n = port.text().length
    await tab.folded('show running-config', () => execute(tab, 'iosxe', 'show running-config', opts))
    await settle()
    const shown = port.text().slice(n)
    expect(shown).not.toMatch(/hostname core-sw1|Building configuration/)
    expect(shown).toMatch(/\[netaira\] Running config not captured for backup/)
    expect(shown).toMatch(/Session closed/)
    tab.dispose()
  })

  it('a refusal before anything was typed leaves the terminal alone', async () => {
    const { tab, port } = await open()
    const n = port.text().length
    await tab.folded('show running-config', async () => ({ status: 'error', output: '', error: 'not at a prompt' }))
    await settle()
    expect(port.text().slice(n)).toBe('')
    expect(foldSummary({ status: 'timeout', output: 'x' })).toBe('Running config not captured for backup (timeout)')
    expect(foldSummary({ status: 'ok', output: 'a\r\nb\r\n' })).toBe('Running config captured for backup (2 lines)')
    tab.dispose()
  })
})

const key = () => {
  let sealed: Buffer | null = null
  return new DataKey({ load: () => sealed, save: (b) => void (sealed = b), seal: async (p) => Buffer.from(p), unseal: async (b) => Buffer.from(b) })
}

function rig(p: Partial<Session> = {}) {
  const db = openDb(':memory:')
  const repo = new Repo(db)
  const audit = new AuditLog(db)
  const store = new BackupStore(db, key(), Date.now, audit)
  const s = repo.saveSession({ name: 'core-sw1', folderId: null, host: '127.0.0.1', port: 22, protocol: 'ssh', platform: 'iosxe', username: 'admin', credentialId: null, logToFile: false, notes: '', options: { ssh: { useAgent: true } }, ...p } as never)
  const tab = { tabId: 'tab-1', session: s } as unknown as AgentTab
  const bg = { tabId: 'bg-1', session: s } as unknown as AgentTab
  const calls: { tabId: string; fold?: string }[] = []
  let bgFails = false
  let bgExecFails = false
  const svc = new BackupService({
    host: {
      exec: async (t: AgentTab, _c: string, _k: string, o: ExecOpts) => {
        calls.push({ tabId: t.tabId, fold: o.fold })
        // A stored login that lands at ">": the command is refused there.
        if (bgExecFails && t.tabId === 'bg-1') return { status: 'ok' as const, output: "% Invalid input detected at '^' marker.\n\nx\ny", durationMs: 1, bytes: 1, hostname: 'core-sw1' }
        return { status: 'ok' as const, output: CONFIG.join('\n'), durationMs: 1, bytes: 1, hostname: 'core-sw1' }
      },
      tabsOf: () => [tab],
      openBackground: async () => {
        if (bgFails) throw new Error('needs a typed sign-in')
        return bg
      },
      close: () => {}
    },
    repo,
    audit,
    settings: () => ({ commandTimeoutMs: 10_000, outputCapBytes: 512 * 1024 }),
    store
  })
  return { s, svc, calls, audit, failBackground: () => void (bgFails = true), failBackgroundExec: () => void (bgExecFails = true) }
}

describe('F20: which connection a backup uses', () => {
  it('a connected SSH tab with stored credentials: the background connection; the tab is never typed at', async () => {
    const r = rig()
    expect((await r.svc.take([r.s.id]))[0]).toMatchObject({ outcome: 'saved' })
    await r.svc.live(r.s.id)
    expect(r.calls.map((c) => c.tabId)).toEqual(['bg-1', 'bg-1'])
    expect(r.calls.every((c) => c.fold === undefined)).toBe(true)
  })
  it('no background connection possible: the tab, folded, and the failed attempt is not audited as a refusal', async () => {
    const r = rig()
    r.failBackground()
    expect((await r.svc.take([r.s.id]))[0]).toMatchObject({ outcome: 'saved' })
    expect(r.calls).toEqual([{ tabId: 'tab-1', fold: 'backup' }])
    expect(r.audit.list(10).filter((a) => a.source === 'backup').map((a) => a.decision)).toEqual(['executed'])
  })
  it('the background connection reaches the device but gets nothing to store: the tab, folded, with the reason audited', async () => {
    const r = rig()
    r.failBackgroundExec()
    expect((await r.svc.take([r.s.id]))[0]).toMatchObject({ outcome: 'saved' })
    expect(r.calls).toEqual([{ tabId: 'bg-1', fold: undefined }, { tabId: 'tab-1', fold: 'backup' }])
    const rows = r.audit.list(10).filter((a) => a.source === 'backup')
    expect(rows.find((a) => a.decision === 'error' && /background connection/.test(a.reason))).toBeTruthy()
    expect(rows.find((a) => a.decision === 'executed')).toBeTruthy()
  })
  it('a typed-password session (no stored credential, no agent): the tab, folded, never a background login attempt', async () => {
    const r = rig({ options: {} })
    expect((await r.svc.take([r.s.id]))[0]).toMatchObject({ outcome: 'saved' })
    expect(r.calls).toEqual([{ tabId: 'tab-1', fold: 'backup' }])
  })
  it('telnet: never a background connection; the tab, folded', async () => {
    const r = rig({ protocol: 'telnet', port: 23 })
    expect((await r.svc.take([r.s.id]))[0]).toMatchObject({ outcome: 'saved' })
    expect(r.calls).toEqual([{ tabId: 'tab-1', fold: 'backup' }])
  })
})
