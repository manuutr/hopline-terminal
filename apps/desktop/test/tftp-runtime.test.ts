/**
 * The tftp-host runtime on real UDP sockets, loopback only (CONTRIBUTING rule 8): the gate, every
 * way a run ends (the port is free again afterwards), the heartbeat, bind errors, and full transfers.
 */
import { createSocket, type Socket } from 'node:dgram'
import { promises as fs, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decode, encode } from '@hopline/transports/src/tftp/packet.ts'
import type { TftpHostToMain } from '@shared/tftp'
import { realClock, runHost } from '../src/tftp-host/runtime'
import { tftpGet, tftpPut } from '@hopline/simulator/src/tftp-client.ts'

let dir: string
let host: ReturnType<typeof startHost> | null = null
/** On Windows every folder listing starts PowerShell (about a second on a CI runner), and a run lists before it starts. */
const WAIT = process.platform === 'win32' ? 15_000 : 5000
if (process.platform === 'win32') vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hopline-tftp-rt-'))
  writeFileSync(join(dir, 'image.bin'), Buffer.alloc(3000, 7))
})
afterEach(async () => {
  host?.post({ t: 'stop', reason: 'test over' })
  host = null
  await new Promise((r) => setTimeout(r, 100))
  await fs.rm(dir, { recursive: true, force: true })
})

function startHost(o: { heartbeatMs?: number } = {}) {
  const events: TftpHostToMain[] = []
  let onMessage: (m: unknown) => void = () => {}
  let onClose: () => void = () => {}
  let exited = false
  const waiters: (() => void)[] = []
  runHost(
    {
      post: (m) => {
        events.push(m)
        for (const w of waiters.splice(0)) w()
      },
      onMessage: (fn) => void (onMessage = fn),
      onClose: (fn) => void (onClose = fn)
    },
    { clock: realClock, exit: () => void (exited = true), heartbeatMs: o.heartbeatMs ?? 60_000 }
  )
  /** The first event of type `t` (a transfer: its final one, not a progress update). */
  const until = async <T extends TftpHostToMain['t']>(t: T, ms = WAIT): Promise<Extract<TftpHostToMain, { t: T }>> => {
    const end = Date.now() + ms
    for (;;) {
      const e = events.find((x) => x.t === t && (x.t !== 'transfer' || x.state !== 'running'))
      if (e) return e as Extract<TftpHostToMain, { t: T }>
      if (Date.now() > end) throw new Error(`no ${t} event; got ${events.map((x) => x.t).join(',')}`)
      await new Promise<void>((r) => {
        waiters.push(r)
        setTimeout(r, 50)
      })
    }
  }
  return { events, post: (m: unknown) => onMessage(m), close: () => onClose(), until, get exited() { return exited } }
}

async function folderSpec() {
  const st = await fs.lstat(dir, { bigint: true })
  return { path: dir, dev: String(st.dev), ino: String(st.ino) }
}

async function start(h: ReturnType<typeof startHost>, extra: Record<string, unknown> = {}) {
  h.post({ t: 'start', bind: '127.0.0.1', port: 0, wildcard: false, allow: ['127.0.0.1'], folder: await folderSpec(), receive: false, durationMs: 60_000, graceMs: 60_000, ...extra })
  return (await h.until('started')).port
}

function client(address = '127.0.0.1'): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createSocket('udp4')
    s.once('error', reject)
    s.bind({ address, port: 0 }, () => {
      s.off('error', reject)
      resolve(s)
    })
  })
}

function recv(s: Socket, ms = 1000): Promise<{ msg: Buffer; port: number } | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      s.off('message', on)
      resolve(null)
    }, ms)
    const on = (msg: Buffer, r: { port: number }) => {
      clearTimeout(t)
      s.off('message', on)
      resolve({ msg, port: r.port })
    }
    s.on('message', on)
  })
}

async function canBind(port: number): Promise<boolean> {
  const s = createSocket('udp4')
  return new Promise((resolve) => {
    s.once('error', () => resolve(false))
    s.bind({ address: '127.0.0.1', port }, () => {
      s.close()
      resolve(true)
    })
  })
}

describe('tftp-host runtime (loopback)', () => {
  it('serves a whole file to an allowed client', async () => {
    host = startHost()
    const port = await start(host)
    const c = await client()
    c.send(encode.request('RRQ', 'image.bin', 'octet', { blksize: 1468 }), port, '127.0.0.1')
    let r = await recv(c)
    expect(decode(r!.msg)).toMatchObject({ op: 'OACK' })
    const got: number[] = []
    let block = 0
    for (;;) {
      c.send(encode.ack(block), r!.port, '127.0.0.1')
      r = await recv(c)
      const p = decode(r!.msg)
      if (p.op !== 'DATA') throw new Error(JSON.stringify(p))
      got.push(...p.data)
      block = p.block
      if (p.data.length < 1468) break
    }
    c.send(encode.ack(block), r!.port, '127.0.0.1')
    expect(got).toHaveLength(3000)
    const done = await host.until('transfer')
    expect(done).toMatchObject({ dir: 'get', file: 'image.bin', state: 'done', bytes: 3000 })
    c.close()
  })

  it('the gate: a non-allowlisted source gets zero datagrams', async () => {
    host = startHost()
    const port = await start(host, { allow: ['127.0.0.2'] })
    const c = await client('127.0.0.1')
    c.send(encode.request('RRQ', 'image.bin'), port, '127.0.0.1')
    c.send(Uint8Array.of(0, 9, 9), port, '127.0.0.1')
    expect(await recv(c, 700)).toBeNull()
    c.close()
    // The allowlisted source, when this machine has a second loopback address. macOS has only
    // 127.0.0.1 unless aliased; the allowed path is covered there by the transfer tests.
    const allowed = await client('127.0.0.2').catch(() => null)
    if (allowed) {
      allowed.send(encode.request('RRQ', 'image.bin'), port, '127.0.0.1')
      expect(decode((await recv(allowed))!.msg)).toMatchObject({ op: 'DATA', block: 1 })
      allowed.close()
    } else expect(process.platform).toBe('darwin')
    host.post({ t: 'stop', reason: 'user' })
    const stopped = await host.until('stopped')
    expect(stopped.drops).toMatchObject({ packets: 2, sources: [{ address: '127.0.0.1', count: 2 }] })
  })

  for (const how of ['stop', 'deadline', 'wind-down', 'link closed', 'heartbeat'] as const) {
    it(`ends on ${how}, and the port can be bound again`, async () => {
      host = startHost({ heartbeatMs: how === 'heartbeat' ? 300 : 60_000 })
      const port = await start(host, how === 'deadline' ? { durationMs: 200 } : {})
      expect(await canBind(port)).toBe(false)
      if (how === 'stop') host.post({ t: 'stop', reason: 'user' })
      if (how === 'wind-down') host.post({ t: 'wind-down', reason: 'screen locked' })
      if (how === 'link closed') host.close()
      const stopped = await host.until('stopped')
      expect(stopped.reason).toMatch({ stop: /user/, deadline: /time limit/, 'wind-down': /screen locked/, 'link closed': /main went away/, heartbeat: /main stopped answering/ }[how])
      await new Promise((r) => setTimeout(r, 100))
      expect(host.exited).toBe(true)
      expect(await canBind(port)).toBe(true)
      host = null
    })
  }

  it('reports a bind error (port in use) and exits', async () => {
    const busy = createSocket('udp4')
    await new Promise<void>((r) => busy.bind({ address: '127.0.0.1', port: 0 }, () => r()))
    host = startHost()
    host.post({ t: 'start', bind: '127.0.0.1', port: busy.address().port, wildcard: false, allow: ['127.0.0.1'], folder: await folderSpec(), receive: false, durationMs: 60_000, graceMs: 0 })
    expect(await host.until('bind-error')).toMatchObject({ code: 'EADDRINUSE' })
    busy.close()
    await new Promise((r) => setTimeout(r, 100))
    expect(host.exited).toBe(true)
    host = null
  })

  it('ignores messages that do not match the protocol (a path field, a wildcard bind string, wildcard with receive)', async () => {
    host = startHost()
    host.post({ t: 'start', bind: '0.0.0.0x', port: 0, wildcard: false, allow: ['127.0.0.1'], folder: await folderSpec(), receive: false, durationMs: 1000, graceMs: 0 })
    host.post({ t: 'start', bind: '127.0.0.1', port: 0, wildcard: false, allow: ['127.0.0.1'], folder: await folderSpec(), receive: false, durationMs: 1000, graceMs: 0, path: '/etc' })
    // The wildcard bind is serve-only, in the host too.
    host.post({ t: 'start', bind: '127.0.0.1', port: 0, wildcard: true, allow: ['127.0.0.1'], folder: await folderSpec(), receive: true, durationMs: 1000, graceMs: 0 })
    await new Promise((r) => setTimeout(r, 200))
    expect(host.events).toEqual([])
  })

  it('receives an upload over real sockets', async () => {
    host = startHost()
    const port = await start(host, { receive: true })
    const c = await client()
    c.send(encode.request('WRQ', 'crash.txt'), port, '127.0.0.1')
    let r = await recv(c)
    expect(decode(r!.msg)).toEqual({ op: 'ACK', block: 0 })
    c.send(encode.data(1, Buffer.from('core dump')), r!.port, '127.0.0.1')
    r = await recv(c)
    expect(decode(r!.msg)).toEqual({ op: 'ACK', block: 1 })
    c.close()
    await host.until('transfer')
    expect(await fs.readFile(join(dir, 'crash.txt'), 'utf8')).toBe('core dump')
  })

  it("the simulator's TFTP client fetches and sends through it (what the e2e spec drives)", async () => {
    host = startHost()
    const port = await start(host, { receive: true })
    expect((await tftpGet({ host: '127.0.0.1', port, file: 'image.bin' })).length).toBe(3000)
    await tftpPut({ host: '127.0.0.1', port, file: 'running.cfg' }, Buffer.alloc(1100, 65))
    await host.until('transfer')
    expect((await fs.readFile(join(dir, 'running.cfg'))).length).toBe(1100)
    await expect(tftpGet({ host: '127.0.0.1', port, file: 'running.cfg' })).rejects.toThrow('File not found')
  })
})
