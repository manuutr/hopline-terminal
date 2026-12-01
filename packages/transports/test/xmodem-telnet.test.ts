/**
 * The XMODEM/YMODEM engine over a real Telnet connection to the simulator's ROMMON console, whose
 * protocol code is an independent implementation. The file holds every byte Telnet and terminals
 * mangle (IAC 0xFF runs, CR NUL, CR LF, SUB, CAN), so IAC escaping and raw mode are proven both ways.
 */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startTelnetSim, type RunningTelnetSim } from '../../simulator/src/telnet-server.ts'
import { makeIosDevice } from '../../simulator/src/state.ts'
import { TelnetTransport } from '../src/telnet'
import { ByteQueue, receiveFile, sendFile, type ModemIO, type ModemReceiveVariant, type ModemSendVariant } from '../src/xmodem'
import { waitFor } from './helpers'

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

function hostileFile(len: number): Uint8Array {
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = (i * 13) & 0xff
  const runs = [0xff, 0xff, 0xff, 0x0d, 0x00, 0x0d, 0x0a, 0x1a, 0x18, 0x18, 0xff, 0x0d]
  for (let i = 0; i + runs.length < len; i += 50) out.set(runs, i)
  return out
}

describe('XMODEM/YMODEM over Telnet against the ROMMON simulator', () => {
  let sim: RunningTelnetSim
  const preload = hostileFile(2345)
  beforeAll(async () => {
    sim = await startTelnetSim({ device: makeIosDevice(), port: 0, rommon: { files: new Map([['config.text', preload]]) } })
  })
  afterAll(() => sim.close())

  async function open() {
    const t = new TelnetTransport({ host: '127.0.0.1', port: sim.port })
    let text = ''
    const input = new ByteQueue()
    let raw = false
    t.on('data', (d: Buffer) => (raw ? input.push(Uint8Array.from(d)) : (text += d.toString('latin1'))))
    await t.connect()
    await waitFor(() => /rommon 1 > $/.test(text), 'the rommon prompt')
    const io: ModemIO = { input, write: (d) => t.write(Buffer.from(d)) }
    return {
      t,
      io,
      text: () => text,
      rawMode: (on: boolean) => {
        raw = on
        t.setRawMode(on)
        // The device's text after the last ACK may have come in the same read.
        if (!on) text += Buffer.from(input.drain()).toString('latin1')
      }
    }
  }

  const uploads: [ModemSendVariant, string][] = [
    ['xmodem', 'xmodem -c'],
    ['xmodem', 'xmodem'],
    ['xmodem-1k', 'xmodem -c'],
    ['ymodem', 'xmodem -y']
  ]
  for (const [variant, cmd] of uploads) {
    it(`sends with ${variant} to \`${cmd}\``, async () => {
      const c = await open()
      const file = hostileFile(variant === 'ymodem' ? 3001 : 1500)
      const name = `${variant}.bin`
      c.t.write(`${cmd} ${name}\r`)
      await waitFor(() => /Start the send on your terminal now/.test(c.text()), 'ready')
      c.rawMode(true)
      let pos = 0
      const p = await sendFile(c.io, { variant, name, source: { size: file.length, read: async (n) => file.subarray(pos, (pos = Math.min(file.length, pos + n))) } })
      c.rawMode(false)
      expect(p.bytes).toBe(file.length)
      await waitFor(() => /Download Complete!/.test(c.text()), 'complete')
      const got = sim.files.get(name)!
      // YMODEM is exact; XMODEM keeps its SUB padding.
      expect(got.subarray(0, file.length)).toEqual(file)
      if (variant === 'ymodem') expect(sha(got)).toBe(sha(file))
      // The terminal works again: the next command is understood.
      c.t.write('dir\r')
      await waitFor(() => c.text().includes(name), 'dir listing')
      c.t.end()
    })
  }

  const downloads: [ModemReceiveVariant, string][] = [
    ['xmodem', 'xmodem -u'],
    ['ymodem', 'xmodem -u -y']
  ]
  for (const [variant, cmd] of downloads) {
    it(`receives with ${variant} from \`${cmd}\``, async () => {
      const c = await open()
      c.t.write(`${cmd} config.text\r`)
      await waitFor(() => /Start the receive on your terminal now/.test(c.text()), 'ready')
      c.rawMode(true)
      const got: number[] = []
      const r = await receiveFile(c.io, { variant, sink: { write: (d) => void got.push(...d) }, maxBytes: 1 << 20 })
      c.rawMode(false)
      if (variant === 'ymodem') {
        expect(r).toMatchObject({ name: 'config.text', size: preload.length })
        expect(Uint8Array.from(got)).toEqual(preload)
      } else expect(Uint8Array.from(got).subarray(0, preload.length)).toEqual(preload)
      await waitFor(() => /Upload complete/.test(c.text()), 'device done')
      c.t.end()
    })
  }

  it('abort mid-transfer: the device sees CAN CAN and says so', async () => {
    const c = await open()
    c.t.write('xmodem -c big.bin\r')
    await waitFor(() => /Start the send/.test(c.text()), 'ready')
    c.rawMode(true)
    const ac = new AbortController()
    const big = hostileFile(200_000)
    let pos = 0
    const p = sendFile(c.io, { variant: 'xmodem-1k', signal: ac.signal, onProgress: (x) => x.blocks === 3 && ac.abort(), source: { size: big.length, read: async (n) => big.subarray(pos, (pos = Math.min(big.length, pos + n))) } })
    await expect(p).rejects.toMatchObject({ code: 'cancelled' })
    c.rawMode(false)
    await waitFor(() => /transfer aborted \(cancelled by the terminal\)/.test(c.text()), 'device abort')
    expect(sim.files.has('big.bin')).toBe(false)
    c.t.end()
  })
})
