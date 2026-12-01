/**
 * The TFTP server engine (docs/design/TFTP.md § 5, § 8). It works over injected sockets, a clock
 * and a file-access interface, so it has no `dgram` and no `fs` of its own and every path through
 * it is testable with an in-memory socket and a fake clock.
 *
 * Invariants (tested, test/tftp-engine*.test.ts):
 * - The allowlist gate runs on the canonical source address before a byte is parsed; nothing is
 *   ever sent to an address that is not on the allowlist.
 * - Until a peer has proven it receives our traffic (its first valid ACK or DATA), every packet we
 *   send it answers one packet it sent: no retransmission before verification.
 * - A duplicate ACK never triggers a send (Sorcerer's Apprentice, RFC 1123 § 4.2.3.1).
 */
import { createHash, type Hash } from 'node:crypto'
import { canonicalIpv4, formatIpv4 } from './addr'
import { decode, encode, ERR, wireText, type Packet } from './packet'
import { requestedName } from './names'

export interface Peer {
  address: string
  port: number
}

/** The listening socket (port 69 or the chosen port). */
export interface RequestSocket {
  send(b: Uint8Array, to: Peer): void
  close(): void
}

/** One transfer's socket: an ephemeral port on the chosen address, connect()ed to the peer. */
export interface TransferSocket {
  send(b: Uint8Array): void
  close(): void
  onMessage(fn: (b: Uint8Array, from: Peer) => void): void
}

export interface Clock {
  /** Monotonic milliseconds. */
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(h: unknown): void
}

export interface ReadHandle {
  /** Bytes to serve, from fstat at open; never more are sent. */
  size: number
  read(position: number, length: number): Promise<Uint8Array>
  close(): Promise<void>
}

export interface WriteHandle {
  write(chunk: Uint8Array): Promise<void>
  /** Make the file visible under its final name; fails (`exists`) if that name appeared meanwhile. */
  commit(): Promise<void>
  abort(): Promise<void>
}

export type Opened<T> = { ok: true; handle: T } | { ok: false; code: number; why: string }

export interface FileAccess {
  openRead(name: string): Promise<Opened<ReadHandle>>
  createWrite(name: string): Promise<Opened<WriteHandle>>
}

export type TransferState = 'running' | 'done' | 'error' | 'cancelled' | 'timeout'

export type EngineEvent =
  | { t: 'transfer'; id: string; dir: 'get' | 'put'; client: string; file: string; bytes: number; total?: number; state: TransferState; blksize: number; durationMs: number; error?: string; sha256?: string }
  | { t: 'refused'; client: string; dir: 'get' | 'put'; file: string; why: string }
  | { t: 'idle' }

export interface Limits {
  maxTransfers: number
  perClient: number
  requestsPerSec: number
  requestsPerClientPerSec: number
  datagramsPerSec: number
  blksizeMax: number
  retransmitMs: number
  retries: number
  /** An unverified transfer is dropped after this long without a valid ACK/DATA. */
  unverifiedMs: number
  fileBytes: number
  runBytes: number
  progressMs: number
  dropSources: number
  dropDistinct: number
}

export const DEFAULT_LIMITS: Limits = {
  maxTransfers: 8,
  perClient: 4,
  requestsPerSec: 10,
  requestsPerClientPerSec: 4,
  datagramsPerSec: 2000,
  // A 1500-byte MTU minus IPv4 (20), UDP (8) and TFTP (4) headers: no fragmentation.
  blksizeMax: 1468,
  retransmitMs: 2000,
  retries: 5,
  unverifiedMs: 10_000,
  fileBytes: 256 * 1024 * 1024,
  runBytes: 1024 * 1024 * 1024,
  progressMs: 250,
  dropSources: 8,
  dropDistinct: 1024
}

export interface EngineOptions {
  /** Allowed sources as 32-bit IPv4 numbers (addr.ts parseIpv4). */
  allow: number[]
  receive: boolean
  files: FileAccess
  requestSocket: RequestSocket
  transferSocket(peer: Peer): Promise<TransferSocket>
  clock: Clock
  emit(e: EngineEvent): void
  limits?: Partial<Limits>
}

export interface DropSnapshot {
  packets: number
  /** Distinct sources seen, capped at limits.dropDistinct (`overflow` then). */
  distinct: number
  overflow: boolean
  /** The first few distinct sources with their counts (bounded table). */
  sources: { address: string; count: number }[]
}

class Bucket {
  private tokens: number
  private at: number
  constructor(
    private readonly rate: number,
    private readonly clock: Clock
  ) {
    this.tokens = rate
    this.at = clock.now()
  }
  take(): boolean {
    const now = this.clock.now()
    this.tokens = Math.min(this.rate, this.tokens + ((now - this.at) * this.rate) / 1000)
    this.at = now
    if (this.tokens < 1) return false
    this.tokens -= 1
    return true
  }
}

let seq = 0

export class TftpEngine {
  readonly limits: Limits
  private readonly allow: Set<number>
  private readonly xfers = new Map<string, Xfer>()
  private readonly datagrams: Bucket
  private readonly requests: Bucket
  private readonly perClient = new Map<number, Bucket>()
  private readonly malformedAt = new Map<number, number>()
  private drop = { packets: 0, distinct: new Set<number>(), overflow: false, sources: new Map<number, number>() }
  private rateDropped = 0
  private windingDown = false
  private stopped = false
  /** Bytes received in this run, across transfers (the per-run cap). */
  runReceived = 0

  constructor(private readonly o: EngineOptions) {
    this.limits = { ...DEFAULT_LIMITS, ...o.limits }
    this.allow = new Set(o.allow)
    this.datagrams = new Bucket(this.limits.datagramsPerSec, o.clock)
    this.requests = new Bucket(this.limits.requestsPerSec, o.clock)
  }

  get active(): number {
    return this.xfers.size
  }

  drops(): DropSnapshot {
    return {
      packets: this.drop.packets,
      distinct: this.drop.distinct.size,
      overflow: this.drop.overflow,
      sources: [...this.drop.sources].map(([a, count]) => ({ address: formatIpv4(a), count }))
    }
  }

  /** Datagrams dropped by the rate limits (counted, never parsed). */
  get rateDrops(): number {
    return this.rateDropped
  }

  /**
   * The gate (review B6): canonical source bytes against the allowlist, before anything else.
   * Returns the source as a number when allowed; otherwise counts the drop and returns null.
   */
  gate(from: Peer): number | null {
    const a = canonicalIpv4(from.address)
    if (a !== null && this.allow.has(a)) return a
    this.drop.packets++
    if (a !== null) {
      if (this.drop.distinct.size < this.limits.dropDistinct) this.drop.distinct.add(a)
      else if (!this.drop.distinct.has(a)) this.drop.overflow = true
      const c = this.drop.sources.get(a)
      if (c !== undefined) this.drop.sources.set(a, c + 1)
      else if (this.drop.sources.size < this.limits.dropSources) this.drop.sources.set(a, 1)
    }
    return null
  }

  /** A datagram on the request socket. */
  onRequest(b: Uint8Array, from: Peer): void {
    if (this.stopped || this.windingDown) return
    const src = this.gate(from)
    if (src === null) return
    if (!this.datagrams.take()) {
      this.rateDropped++
      return
    }
    const p = decode(b)
    if (p.op === 'malformed' || p.op === 'DATA' || p.op === 'ACK' || p.op === 'OACK') return this.illegal(src, from)
    if (p.op === 'ERROR') return
    this.request(src, from, p)
  }

  private illegal(src: number, to: Peer): void {
    const now = this.o.clock.now()
    const last = this.malformedAt.get(src)
    if (last !== undefined && now - last < 1000) return
    this.malformedAt.set(src, now)
    this.o.requestSocket.send(encode.error(ERR.ILLEGAL, 'Illegal TFTP operation'), to)
  }

  private refuse(to: Peer, dir: 'get' | 'put', file: string, code: number, message: string, why: string): void {
    this.o.requestSocket.send(encode.error(code, message), to)
    this.o.emit({ t: 'refused', client: formatIpv4(canonicalIpv4(to.address)!), dir, file: wireText(file, 128), why })
  }

  private request(src: number, from: Peer, p: Extract<Packet, { op: 'RRQ' | 'WRQ' }>): void {
    const dir = p.op === 'RRQ' ? 'get' : 'put'
    const name = requestedName(p.filename)
    const key = `${src}:${from.port}:${p.op}:${p.filename}`
    // The rate limits come first, duplicates included: a forged, replayed request must not make
    // the server resend its first packet faster than it would answer new requests.
    let client = this.perClient.get(src)
    if (!client) this.perClient.set(src, (client = new Bucket(this.limits.requestsPerClientPerSec, this.o.clock)))
    if (!this.requests.take() || !client.take()) {
      this.rateDropped++
      return
    }
    // A retransmitted request for a transfer that is not verified yet: send its first packet again,
    // once per request received (never on our own timer), at most `retries` times.
    const dup = this.xfers.get(key)
    if (dup) return dup.repeatFirst()
    if (p.mode.toLowerCase() !== 'octet') return this.refuse(from, dir, name, ERR.UNDEFINED, 'Only binary (octet) transfers are supported', 'not octet mode')
    if (p.optionError) return this.refuse(from, dir, name, ERR.OPTION, 'Option negotiation failed', p.optionError)
    if (this.xfers.size >= this.limits.maxTransfers || [...this.xfers.values()].filter((x) => x.src === src).length >= this.limits.perClient) {
      return this.refuse(from, dir, name, ERR.UNDEFINED, 'Server busy, try again', 'busy')
    }
    if (dir === 'put') {
      if (!this.o.receive) return this.refuse(from, dir, name, ERR.ACCESS, 'Receiving files is turned off', 'receiving is off')
      const t = p.options.tsize
      if (t !== undefined && (t > this.limits.fileBytes || this.runReceived + t > this.limits.runBytes)) return this.refuse(from, dir, name, ERR.DISK_FULL, 'File too large', 'too large')
    }
    const x = new Xfer(this, key, src, from, dir, name, p.options)
    this.xfers.set(key, x)
    x.opening = x.open()
    void x.opening.catch(() => {})
  }

  /** @internal */
  done(x: Xfer): void {
    if (this.xfers.delete(x.key) && this.windingDown && this.xfers.size === 0) this.o.emit({ t: 'idle' })
  }

  /** @internal */
  get opts(): EngineOptions {
    return this.o
  }

  /** The deadline or a lock: no new requests (the request socket closes); transfers continue. */
  windDown(): void {
    if (this.windingDown || this.stopped) return
    this.windingDown = true
    this.o.requestSocket.close()
    if (this.xfers.size === 0) this.o.emit({ t: 'idle' })
  }

  /** Stop everything now. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (!this.windingDown) this.o.requestSocket.close()
    await Promise.all([...this.xfers.values()].map((x) => x.cancel()))
  }
}

class Xfer {
  readonly id = String(++seq)
  private sock: TransferSocket | null = null
  private read: ReadHandle | null = null
  private write: WriteHandle | null = null
  private verified = false
  private finished = false
  private busy = false
  private blk = 512
  private total: number | undefined
  /** Read: index of the last DATA block sent (0 = OACK sent). Write: index of the next DATA expected. */
  private index = 0
  private rollTo1 = false
  /** Upload complete; the socket stays open one timeout to ACK a duplicate final block. */
  private dallying = false
  private last: Uint8Array | null = null
  private retries = 0
  private timer: unknown = null
  private bytes = 0
  private readonly started: number
  private lastProgress = 0
  private readonly hash: Hash = createHash('sha256')
  private oack: Record<string, number> | null = null

  constructor(
    private readonly e: TftpEngine,
    readonly key: string,
    readonly src: number,
    private readonly peer: Peer,
    private readonly dir: 'get' | 'put',
    private readonly name: string,
    private readonly options: { blksize?: number; tsize?: number }
  ) {
    this.started = e.opts.clock.now()
  }

  private get clock(): Clock {
    return this.e.opts.clock
  }

  private get L(): Limits {
    return this.e.limits
  }

  private get client(): string {
    return formatIpv4(this.src)
  }

  private get file(): string {
    return wireText(this.name, 128)
  }

  async open(): Promise<void> {
    const o = this.e.opts
    const opened = this.dir === 'get' ? await o.files.openRead(this.name) : await o.files.createWrite(this.name)
    if (!opened.ok) {
      this.finished = true
      this.e.done(this)
      o.requestSocket.send(encode.error(opened.code, opened.code === ERR.NOT_FOUND ? 'File not found' : opened.code === ERR.EXISTS ? 'File already exists' : opened.code === ERR.DISK_FULL ? 'Disk full or allocation exceeded' : 'Access violation'), this.peer)
      o.emit({ t: 'refused', client: this.client, dir: this.dir, file: this.file, why: opened.why })
      return
    }
    if (this.finished) {
      // Stopped while opening.
      await (opened.handle as Partial<ReadHandle & WriteHandle>).close?.()
      await (opened.handle as Partial<WriteHandle>).abort?.()
      return
    }
    if (this.dir === 'get') {
      this.read = opened.handle as ReadHandle
      this.total = this.read.size
    } else {
      this.write = opened.handle as WriteHandle
      this.total = this.options.tsize
    }
    const opts: Record<string, number> = {}
    if (this.options.blksize !== undefined) opts['blksize'] = this.blk = Math.min(this.options.blksize, this.L.blksizeMax)
    if (this.options.tsize !== undefined) opts['tsize'] = this.dir === 'get' ? this.read!.size : this.options.tsize
    if (Object.keys(opts).length) this.oack = opts
    try {
      this.sock = await o.transferSocket(this.peer)
    } catch {
      return this.fail('error', 'could not open a transfer socket', false)
    }
    if (this.finished) {
      this.sock.close()
      return
    }
    this.sock.onMessage((b, from) => this.onMessage(b, from))
    this.armUnverified()
    await this.sendFirst()
  }

  /** The packet that answers the request: OACK, DATA 1 (read) or ACK 0 (write). */
  private async sendFirst(): Promise<void> {
    if (this.oack) return this.send(encode.oack(this.oack))
    if (this.dir === 'put') return this.send(encode.ack(0))
    await this.sendBlock(1)
  }

  /** The open() in flight, so a stop can wait for it to clean up. */
  opening: Promise<void> | null = null

  /** The client asked again before it was verified: answer that request with the same first packet. */
  private repeats = 0
  repeatFirst(): void {
    if (this.verified || this.finished || !this.sock || !this.last) return
    if (this.repeats >= this.e.limits.retries) return
    this.repeats++
    this.sock.send(this.last)
  }

  private send(b: Uint8Array): void {
    if (this.finished || !this.sock) return
    this.last = b
    this.sock.send(b)
    if (this.verified) this.armRetransmit()
  }

  private armUnverified(): void {
    this.clearTimer()
    this.timer = this.clock.setTimeout(() => {
      // Never verified: the device did not answer (or the request was forged). Counted as a
      // refusal, so a stream of forged requests cannot fill the audit log with transfer rows.
      this.finished = true
      void this.release()
      this.e.opts.emit({ t: 'refused', client: this.client, dir: this.dir, file: this.file, why: 'no reply from the device' })
    }, this.L.unverifiedMs)
  }

  private armRetransmit(): void {
    this.clearTimer()
    this.timer = this.clock.setTimeout(() => {
      if (this.finished) return
      if (this.retries >= this.L.retries) return void this.fail('timeout', 'timed out', true)
      this.retries++
      if (this.last) this.sock?.send(this.last)
      this.armRetransmit()
    }, this.L.retransmitMs)
  }

  private clearTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
  }

  private onMessage(b: Uint8Array, from: Peer): void {
    // The socket is connect()ed, so the kernel filters; check anyway, silently (no ERROR 5).
    if (this.e.gate(from) !== this.src || from.port !== this.peer.port) return
    const p = decode(b)
    if (this.finished) {
      // After the final ACK of an upload: a duplicate final block (our ACK was lost) is ACKed again.
      if (this.dallying && p.op === 'DATA' && p.block === this.wire(this.index) && this.last) this.sock?.send(this.last)
      return
    }
    if (p.op === 'ERROR') return void this.fail('error', `the device sent an error: ${wireText(p.message)}`, false)
    if (this.dir === 'get' && p.op === 'ACK') return void this.onAck(p.block)
    if (this.dir === 'put' && p.op === 'DATA') return void this.onData(p.block, p.data)
    this.sock?.send(encode.error(ERR.ILLEGAL, 'Illegal TFTP operation'))
    void this.fail('error', `unexpected ${p.op === 'malformed' ? 'packet' : p.op}`, false)
  }

  private lastBlock(): number {
    return Math.floor(this.read!.size / this.blk) + 1
  }

  private async sendBlock(i: number): Promise<void> {
    const r = this.read!
    const offset = (i - 1) * this.blk
    const len = Math.max(0, Math.min(this.blk, r.size - offset))
    this.busy = true
    let data: Uint8Array
    try {
      data = await r.read(offset, len)
    } catch {
      this.busy = false
      return this.fail('error', 'could not read the file', true)
    }
    this.busy = false
    if (this.finished) return
    // The file shrank under us: never serve past what was announced, never pad.
    if (data.length !== len) return this.fail('error', 'the file changed while it was being sent', true)
    this.hash.update(data)
    this.bytes += len
    this.index = i
    this.send(encode.data(i & 0xffff, data))
    this.progress()
  }

  private async onAck(block: number): Promise<void> {
    if (this.busy) return
    if (block !== (this.index & 0xffff)) return // a duplicate or stray ACK: never answered (Sorcerer's Apprentice)
    if (!this.verified) {
      this.verified = true
      this.clearTimer()
    }
    this.retries = 0
    if (this.index >= 1 && this.index === this.lastBlock()) return this.finish()
    await this.sendBlock(this.index + 1)
  }

  private wire(i: number): number {
    return this.rollTo1 ? ((i - 1) % 65535) + 1 : i & 0xffff
  }

  private async onData(block: number, data: Uint8Array): Promise<void> {
    if (this.busy) return
    const expected = this.index + 1
    if (data.length > this.blk) {
      this.sock?.send(encode.error(ERR.ILLEGAL, 'Block larger than negotiated'))
      return this.fail('error', 'block larger than negotiated', false)
    }
    // Rollover: most clients go 65535 → 0; some go to 1. Accept the first that arrives.
    if (block !== this.wire(expected) && this.wire(expected) === 0 && block === 1 && expected === 65536) this.rollTo1 = true
    if (block !== this.wire(expected)) {
      // The previous block again (our ACK was lost): ACK it again, never write it twice.
      if (this.index >= 1 && block === this.wire(this.index) && this.last) this.sock?.send(this.last)
      return
    }
    if (!this.verified) {
      this.verified = true
      this.clearTimer()
    }
    this.retries = 0
    if (this.bytes + data.length > this.L.fileBytes || this.e.runReceived + data.length > this.L.runBytes) {
      this.sock?.send(encode.error(ERR.DISK_FULL, 'File too large'))
      return this.fail('error', 'over the size limit', false)
    }
    this.busy = true
    try {
      await this.write!.write(data)
    } catch {
      this.busy = false
      this.sock?.send(encode.error(ERR.DISK_FULL, 'Could not write the file'))
      return this.fail('error', 'could not write the file', false)
    }
    this.busy = false
    if (this.finished) return
    this.hash.update(data)
    this.bytes += data.length
    this.e.runReceived += data.length
    this.index = expected
    if (data.length < this.blk) {
      try {
        await this.write!.commit()
      } catch (err) {
        const exists = (err as { code?: string })?.code === 'EEXIST'
        this.sock?.send(encode.error(exists ? ERR.EXISTS : ERR.UNDEFINED, exists ? 'File already exists' : 'Could not save the file'))
        // The write handle is still set: release() aborts it, which removes the part file.
        return this.fail('error', exists ? 'a file with that name appeared' : 'could not save the file', false)
      }
      this.write = null
      // Final ACK; the socket stays open one timeout to ACK a duplicate final block (RFC 1350 dally).
      this.last = encode.ack(this.wire(expected))
      this.sock?.send(this.last)
      this.dallying = true
      this.complete()
      const s = this.sock
      this.clock.setTimeout(() => {
        this.dallying = false
        s?.close()
      }, this.L.retransmitMs)
      return
    }
    this.send(encode.ack(this.wire(expected)))
    this.progress()
  }

  private progress(): void {
    const now = this.clock.now()
    if (now - this.lastProgress < this.L.progressMs) return
    this.lastProgress = now
    this.event('running')
  }

  private event(state: TransferState, extra: { error?: string; sha256?: string } = {}): void {
    this.e.opts.emit({
      t: 'transfer',
      id: this.id,
      dir: this.dir,
      client: this.client,
      file: this.file,
      bytes: this.bytes,
      ...(this.total !== undefined ? { total: this.total } : {}),
      state,
      blksize: this.blk,
      durationMs: Math.round(this.clock.now() - this.started),
      ...extra
    })
  }

  private finish(): void {
    this.complete()
    void this.release()
  }

  /** Done: one event; the write handle is already committed (or this was a read). */
  private complete(): void {
    this.finished = true
    this.clearTimer()
    this.event('done', { sha256: this.hash.digest('hex') })
    void this.read?.close()
    this.read = null
    this.e.done(this)
  }

  /** Close everything; resolves once the file is closed and any part file is removed. */
  private release(): Promise<void> {
    this.clearTimer()
    this.sock?.close()
    const read = this.read
    const write = this.write
    this.read = null
    this.write = null
    this.e.done(this)
    return Promise.all([read?.close(), write?.abort()]).then(
      () => {},
      () => {}
    )
  }

  private async fail(state: 'error' | 'timeout', message: string, tellPeer: boolean): Promise<void> {
    if (this.finished) return
    this.finished = true
    if (tellPeer && this.verified) this.sock?.send(encode.error(ERR.UNDEFINED, state === 'timeout' ? 'Timed out' : 'Transfer failed'))
    if (!this.verified && state === 'error') {
      // Never verified: a refusal, not a transfer row.
      void this.release()
      this.e.opts.emit({ t: 'refused', client: this.client, dir: this.dir, file: this.file, why: message })
      return
    }
    this.event(state, { error: message })
    void this.release()
  }

  async cancel(): Promise<void> {
    if (this.finished) return
    this.finished = true
    if (this.verified) this.sock?.send(encode.error(ERR.UNDEFINED, 'Server stopped'))
    if (this.verified) this.event('cancelled', { error: 'server stopped' })
    await this.release()
    // Stopped while still opening: wait for open() to close what it opened (a part file included).
    await this.opening?.catch(() => {})
  }
}
