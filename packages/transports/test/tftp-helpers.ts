/**
 * In-memory network, clock and files for the TFTP engine tests: nothing opens a socket or a file.
 */
import { decode, encode, type Packet } from '../src/tftp/packet.ts'
import { parseIpv4 } from '../src/tftp/addr.ts'
import { TftpEngine, type Clock, type EngineEvent, type FileAccess, type Limits, type Opened, type Peer, type ReadHandle, type TransferSocket, type WriteHandle } from '../src/tftp/engine.ts'

export class FakeClock implements Clock {
  t = 0
  private timers: { at: number; fn: () => void; id: number }[] = []
  private ids = 0
  now(): number {
    return this.t
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.ids
    this.timers.push({ at: this.t + ms, fn, id })
    return id
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h)
  }
  /** Advance time, running every timer that falls due, in order. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at)
      const next = this.timers[0]
      if (!next || next.at > end) break
      this.timers.shift()
      this.t = next.at
      next.fn()
      await flush()
    }
    this.t = end
    await flush()
  }
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
}

export interface Sent {
  /** 'request' for the listening socket, else the transfer socket's id. */
  from: string
  to: Peer
  packet: Packet
  raw: Uint8Array
}

export class FakeNet {
  sent: Sent[] = []
  requestClosed = false
  sockets = new Map<string, { peer: Peer; closed: boolean; fn?: (b: Uint8Array, from: Peer) => void }>()
  private n = 0
  readonly requestSocket = {
    send: (b: Uint8Array, to: Peer) => {
      if (this.requestClosed) throw new Error('send on a closed socket')
      this.sent.push({ from: 'request', to, packet: decode(b), raw: b })
    },
    close: () => void (this.requestClosed = true)
  }
  transferSocket = async (peer: Peer): Promise<TransferSocket> => {
    const id = `t${++this.n}`
    const s: { peer: Peer; closed: boolean; fn?: (b: Uint8Array, from: Peer) => void } = { peer, closed: false }
    this.sockets.set(id, s)
    return {
      send: (b) => {
        if (!s.closed) this.sent.push({ from: id, to: peer, packet: decode(b), raw: b })
      },
      close: () => void (s.closed = true),
      onMessage: (fn) => void (s.fn = fn)
    }
  }
  /** Deliver a datagram from `from` to the transfer socket that serves `from`'s address:port. */
  toTransfer(from: Peer, b: Uint8Array): void {
    for (const s of this.sockets.values()) if (!s.closed && s.peer.port === from.port && s.fn) s.fn(b, from)
  }
  /** Deliver to a specific transfer socket regardless of who sends (forged sources, wrong ports). */
  toSocket(id: string, from: Peer, b: Uint8Array): void {
    this.sockets.get(id)?.fn?.(b, from)
  }
  sentTo(address: string): Sent[] {
    return this.sent.filter((s) => s.to.address === address)
  }
}

export class MemFiles implements FileAccess {
  files = new Map<string, Uint8Array>()
  opened: string[] = []
  partial = new Map<string, number[]>()
  aborted = 0
  /** Make reads return fewer bytes than asked from this offset on (a file truncated under us). */
  truncateAt: number | null = null
  async openRead(name: string): Promise<Opened<ReadHandle>> {
    this.opened.push(name)
    const data = this.files.get(name)
    if (!data) return { ok: false, code: 1, why: 'not found' }
    return {
      ok: true,
      handle: {
        size: data.length,
        read: async (pos, len) => {
          const end = this.truncateAt !== null ? Math.min(pos + len, this.truncateAt) : pos + len
          return data.subarray(pos, Math.max(pos, end))
        },
        close: async () => {}
      }
    }
  }
  async createWrite(name: string): Promise<Opened<WriteHandle>> {
    if (this.files.has(name)) return { ok: false, code: 6, why: 'exists' }
    const chunks: number[] = []
    this.partial.set(name, chunks)
    return {
      ok: true,
      handle: {
        write: async (c) => void chunks.push(...c),
        commit: async () => {
          if (this.files.has(name)) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
          this.files.set(name, Uint8Array.from(chunks))
          this.partial.delete(name)
        },
        abort: async () => {
          // A real abort unlinks a file: it finishes later than the call.
          await new Promise((r) => setImmediate(r))
          this.aborted++
          this.partial.delete(name)
        }
      }
    }
  }
}

export const DEVICE: Peer = { address: '10.0.0.9', port: 50001 }
export const OTHER: Peer = { address: '10.0.0.66', port: 50002 }

export function setup(opts: { receive?: boolean; limits?: Partial<Limits>; allow?: string[] } = {}) {
  const clock = new FakeClock()
  const net = new FakeNet()
  const files = new MemFiles()
  const events: EngineEvent[] = []
  const engine = new TftpEngine({
    allow: (opts.allow ?? [DEVICE.address]).map((a) => parseIpv4(a)!),
    receive: opts.receive ?? false,
    files,
    requestSocket: net.requestSocket,
    transferSocket: net.transferSocket,
    clock,
    emit: (e) => events.push(e),
    limits: opts.limits
  })
  return { clock, net, files, events, engine }
}

export const rrq = (name: string, options: Record<string, string | number> = {}, mode = 'octet') => encode.request('RRQ', name, mode, options)
export const wrq = (name: string, options: Record<string, string | number> = {}, mode = 'octet') => encode.request('WRQ', name, mode, options)
export { encode, decode }
