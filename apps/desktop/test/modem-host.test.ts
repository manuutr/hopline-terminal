import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { ByteQueue, CAN, receiveFile, sendFile, type ModemIO, type Transport } from '@hopline/transports'
import type { HostToMain, OpenSpec, PortToHost, PortToRenderer } from '@shared/host-protocol'
import { HostTab, type TabPort } from '../src/session-host/tab'

/** A device on the other end of the tab: what the tab writes goes into `fromTab`. */
class Device extends EventEmitter implements Transport {
  readonly kind = 'telnet' as const
  fromTab = new ByteQueue()
  wire: number[] = []
  raw: boolean[] = []
  paused = false
  async connect() {}
  write(d: Buffer | string) {
    const b = typeof d === 'string' ? Buffer.from(d) : d
    this.wire.push(...b)
    this.fromTab.push(Uint8Array.from(b))
  }
  resize() {}
  pause() {
    this.paused = true
  }
  resume() {
    this.paused = false
  }
  end() {
    this.emit('close')
  }
  setRawMode(on: boolean) {
    this.raw.push(on)
  }
  /** The device's side of the protocol. */
  io(): ModemIO {
    return { input: this.fromTab, write: (d) => setTimeout(() => this.emit('data', Buffer.from(d)), 0) }
  }
}

class Port implements TabPort {
  sent: PortToRenderer[] = []
  private fn: ((e: { data: PortToHost }) => void) | null = null
  postMessage(m: PortToRenderer) {
    this.sent.push(m)
  }
  on(_e: 'message', fn: (e: { data: PortToHost }) => void) {
    this.fn = fn
  }
  start() {}
  close() {}
  key(d: string) {
    this.fn?.({ data: { t: 'w', d } })
  }
  text() {
    return this.sent.map((m) => (m.t === 'd' ? m.d : '')).join('')
  }
}

const spec = (protocol: 'telnet' | 'serial' = 'telnet', flow: 'none' | 'xonxoff' = 'none'): OpenSpec => ({
  tabId: 't1',
  session: { id: 's1', name: 'rommon', host: 'h', port: 23, platform: 'ios', protocol, username: '', logToFile: false, options: { serial: { flow } } } as unknown as OpenSpec['session'],
  cols: 80,
  rows: 24,
  auth: { username: '' },
  settings: { keepAliveSec: 0, autoReconnect: false, log: { dir: '/tmp', template: '%S.log', timestamps: false, rotateDaily: false } }
})

async function open(s = spec()) {
  const dev = new Device()
  const tab = new HostTab(s, { state: () => {}, makeTransport: () => dev })
  await tab.connect()
  const port = new Port()
  tab.attach(port)
  const tapped: string[] = []
  tab.addTap((t) => tapped.push(t))
  return { dev, tab, port, tapped }
}

const FILE = Uint8Array.from({ length: 1500 }, (_, i) => (i % 3 === 0 ? 0xff : i % 5 === 0 ? 0x0d : i & 0xff))

describe('XMODEM on a tab', () => {
  it('uploads: bytes come from main, the device gets the file, nothing reaches the terminal or taps', async () => {
    const { dev, tab, port, tapped } = await open()
    const posted: HostToMain[] = []
    const device = receiveFile(dev.io(), { variant: 'ymodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1 << 20 })
    const got: number[] = []
    let modem: { data(d: Uint8Array): void; end(): void } | null = null
    const run = tab.runModem({ xferId: 'x1', direction: 'upload', variant: 'ymodem', name: 'c2900.bin', size: FILE.length }, (m) => posted.push(m), (m) => (modem = m))
    expect(tab.transferring).toBe(true)
    // Keys are dropped while it runs (only Ctrl-C would get through, as an abort).
    port.key('show version\r')
    modem!.data(FILE.subarray(0, 700))
    modem!.data(FILE.subarray(700))
    modem!.end()
    const [r, rx] = await Promise.all([run, device])
    expect(Uint8Array.from(got)).toEqual(FILE)
    expect(rx).toMatchObject({ name: 'c2900.bin', size: FILE.length })
    expect(r).toMatchObject({ bytes: FILE.length, retries: 0 })
    expect(dev.raw).toEqual([true, false])
    expect(tab.transferring).toBe(false)
    // Main got its upload window back and progress; the terminal got only Hopline's status lines.
    expect(posted.filter((m) => m.t === 'xfer-ack').reduce((n, m) => n + (m as { n: number }).n, 0)).toBe(FILE.length)
    expect(posted.some((m) => m.t === 'xfer-progress')).toBe(true)
    await new Promise((r) => setTimeout(r, 20))
    const text = port.text()
    expect(text).toMatch(/YMODEM upload of c2900\.bin started/)
    expect(text).toMatch(/finished: 1500 bytes/)
    expect(text).not.toMatch(/\x15|\x06/)
    expect(Buffer.from(dev.wire).toString('latin1')).not.toContain('show version')
    expect(tapped.join('')).not.toMatch(/[\x01\x02\x04\x06\x15]/)
    // The terminal works again afterwards.
    port.key('x')
    expect(dev.wire.at(-1)).toBe(0x78)
  })

  it('downloads: device bytes go to main as xfer-data, not to the terminal', async () => {
    const { dev, tab, port } = await open()
    const posted: HostToMain[] = []
    let pos = 0
    const source = { size: FILE.length, read: async (n: number) => FILE.subarray(pos, (pos = Math.min(FILE.length, pos + n))) }
    const device = sendFile(dev.io(), { variant: 'ymodem', name: 'running-config', source })
    const r = await tab.runModem({ xferId: 'x2', direction: 'download', variant: 'ymodem', maxBytes: 1 << 20 }, (m) => posted.push(m), () => {})
    await device
    expect(r).toMatchObject({ name: 'running-config', size: FILE.length, bytes: FILE.length })
    expect(posted.find((m) => m.t === 'xfer-meta')).toMatchObject({ name: 'running-config', size: FILE.length })
    const data = posted.filter((m) => m.t === 'xfer-data').flatMap((m) => [...(m as { d: Uint8Array }).d])
    expect(Uint8Array.from(data)).toEqual(FILE)
    await new Promise((r) => setTimeout(r, 20))
    expect(port.text()).not.toMatch(/[\x01\x02\x04]/)
  })

  it("the device's text that shares a read with the final ACK reaches the terminal", async () => {
    const { dev, tab, port } = await open()
    let modem: { data(d: Uint8Array): void; end(): void } | null = null
    const run = tab.runModem({ xferId: 'x7', direction: 'upload', variant: 'xmodem', size: 10 }, () => {}, (m) => (modem = m))
    modem!.data(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10))
    modem!.end()
    // A scripted receiver: C, ACK the block, then ACK the EOT and print in one write.
    dev.emit('data', Buffer.from([0x43]))
    for (let b = await dev.fromTab.read(1000); b !== 0x04; b = await dev.fromTab.read(1000)) {
      if (b === 0x01) {
        for (let i = 0; i < 131; i++) await dev.fromTab.read(1000)
        dev.emit('data', Buffer.from([0x06]))
      }
    }
    dev.emit('data', Buffer.concat([Buffer.from([0x06]), Buffer.from('\r\nDownload Complete!\r\nrommon 2 > ')]))
    await run
    await new Promise((r) => setTimeout(r, 20))
    expect(port.text()).toMatch(/finished: 10 bytes[\s\S]*Download Complete![\s\S]*rommon 2 > $/)
  })

  it('Ctrl-C aborts: the device gets CAN CAN, the run rejects, the tab is a terminal again', async () => {
    const { dev, tab, port } = await open()
    const run = tab.runModem({ xferId: 'x3', direction: 'download', variant: 'xmodem', maxBytes: 100 }, () => {}, () => {})
    await new Promise((r) => setTimeout(r, 20))
    port.key('\x03')
    await expect(run).rejects.toMatchObject({ code: 'cancelled' })
    expect(dev.wire.slice(-2)).toEqual([CAN, CAN])
    expect(tab.transferring).toBe(false)
    await new Promise((r) => setTimeout(r, 20))
    expect(port.text()).toMatch(/XMODEM receive stopped: Cancelled/)
  })

  it('the connection dropping ends the transfer', async () => {
    const { dev, tab } = await open()
    const run = tab.runModem({ xferId: 'x4', direction: 'download', variant: 'ymodem', maxBytes: 100 }, () => {}, () => {})
    dev.emit('close', 'link lost')
    await expect(run).rejects.toThrow()
    expect(tab.transferring).toBe(false)
  })

  it('refuses a second transfer, an agent command (send) is dropped, XON/XOFF serial is refused', async () => {
    const { dev, tab } = await open()
    const run = tab.runModem({ xferId: 'x5', direction: 'download', variant: 'xmodem', maxBytes: 100 }, () => {}, () => {})
    expect(tab.modemRefusal()).toMatch(/already running/)
    const before = dev.wire.length
    tab.send('reload\r')
    expect(dev.wire.length).toBe(before)
    tab.userInput('\x03')
    await expect(run).rejects.toBeTruthy()
    const serial = await open(spec('serial', 'xonxoff'))
    expect(serial.tab.modemRefusal()).toMatch(/XON\/XOFF/)
    await expect(serial.tab.runModem({ xferId: 'x6', direction: 'download', variant: 'xmodem', maxBytes: 1 }, () => {}, () => {})).rejects.toThrow(/XON\/XOFF/)
  })
})
