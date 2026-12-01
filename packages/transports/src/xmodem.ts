/**
 * XMODEM and YMODEM file transfer over a terminal connection (ROMMON and bootloader recovery on a
 * serial console, also over Telnet and SSH). Pure protocol: no sockets, no files, no Electron. The
 * session host feeds device bytes into a `ByteQueue` and writes what the engine returns.
 *
 * Variants:
 * - send `xmodem`: 128-byte blocks. The receiver picks the check: NAK asks for the 8-bit checksum
 *   (original XMODEM), `C` for CRC-16 (XMODEM-CRC).
 * - send `xmodem-1k`: 1024-byte blocks with CRC-16. A receiver that asks with NAK (checksum only)
 *   gets 128-byte blocks instead.
 * - send `ymodem`: YMODEM batch of one file: block 0 carries the name and size, then 1 KiB data
 *   blocks, then an empty block 0 ends the batch.
 * - receive `xmodem`: asks with `C` (CRC); after three unanswered tries it asks with NAK (checksum).
 *   XMODEM has no file length, so the file keeps the SUB (0x1A) padding of its last block exactly
 *   as the sender sent it.
 * - receive `ymodem`: CRC only; the file is cut to the size block 0 announced. One file per
 *   transfer: a second file in the same batch is refused with CAN CAN after the first is saved.
 *
 * Timing follows the classic spec (Christensen / Forsberg): the sender waits up to 60 s for the
 * receiver's first NAK or `C`, 10 s for each ACK, and gives up after 10 retries of one block; the
 * receiver asks every 3 s, allows 1 s between bytes of a block, NAKs a bad block after purging the
 * line, and treats two CANs in a row as an abort. Either side aborting sends CAN CAN.
 */

export const SOH = 0x01
export const STX = 0x02
export const EOT = 0x04
export const ACK = 0x06
export const NAK = 0x15
export const CAN = 0x18
export const SUB = 0x1a
/** 'C': the receiver asks for CRC-16 blocks. */
export const CRC_REQUEST = 0x43

export type ModemSendVariant = 'xmodem' | 'xmodem-1k' | 'ymodem'
export type ModemReceiveVariant = 'xmodem' | 'ymodem'
export type ModemVariant = ModemSendVariant

/** Protocol names as the UI and the audit show them. */
export const MODEM_LABEL: Record<ModemVariant, string> = { xmodem: 'XMODEM', 'xmodem-1k': 'XMODEM-1K', ymodem: 'YMODEM' }

// ------------------------------------------------------------------ checks

const CRC_TABLE = (() => {
  const t = new Uint16Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i << 8
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
    t[i] = c
  }
  return t
})()

/** CRC-16/XMODEM (CCITT polynomial 0x1021, initial value 0, no reflection): "123456789" → 0x31C3. */
export function crc16(data: Uint8Array, crc = 0): number {
  for (const b of data) crc = ((crc << 8) & 0xffff) ^ CRC_TABLE[((crc >> 8) ^ b) & 0xff]!
  return crc
}

/** The original XMODEM check: the sum of the data bytes, modulo 256. */
export function checksum8(data: Uint8Array): number {
  let s = 0
  for (const b of data) s = (s + b) & 0xff
  return s
}

/** One block as it goes on the wire: SOH|STX, number, its complement, data, then the check. */
export function frameBlock(seq: number, data: Uint8Array, crc: boolean): Uint8Array {
  if (data.length !== 128 && data.length !== 1024) throw new Error('a block holds 128 or 1024 bytes')
  const out = new Uint8Array(3 + data.length + (crc ? 2 : 1))
  out[0] = data.length === 1024 ? STX : SOH
  out[1] = seq & 0xff
  out[2] = 0xff - (seq & 0xff)
  out.set(data, 3)
  if (crc) {
    const c = crc16(data)
    out[3 + data.length] = c >> 8
    out[4 + data.length] = c & 0xff
  } else out[3 + data.length] = checksum8(data)
  return out
}

/** YMODEM block 0: `name NUL size NUL`, padded with NUL to 128 bytes (1024 for a long name). Empty name: end of batch. */
export function ymodemHeader(name: string, size: number): Uint8Array {
  if (!name) return new Uint8Array(128)
  // Only the base name goes to the device, in ASCII (a path or a non-ASCII byte confuses bootloaders).
  const base = name.split(/[\\/]/).pop()!.replace(/[^\x21-\x7e]/g, '_')
  const text = new TextEncoder().encode(`${base}\0${size}`)
  const out = new Uint8Array(text.length + 1 <= 128 ? 128 : 1024)
  out.set(text.subarray(0, out.length - 1))
  return out
}

/** Parse YMODEM block 0. `name` is '' for the end-of-batch block. The name is raw device input. */
export function parseYmodemHeader(data: Uint8Array): { name: string; size?: number } {
  const nul = data.indexOf(0)
  const name = new TextDecoder('latin1').decode(data.subarray(0, nul < 0 ? data.length : nul))
  if (!name) return { name: '' }
  const rest = new TextDecoder('latin1').decode(data.subarray(nul + 1))
  const m = /^(\d{1,15})(?=[\s\0]|$)/.exec(rest)
  return m ? { name, size: Number(m[1]) } : { name }
}

// ------------------------------------------------------------------ I/O

export type ModemErrorCode = 'cancelled' | 'remote-cancel' | 'timeout' | 'retries' | 'protocol' | 'too-large' | 'io'

export class ModemError extends Error {
  /** How far the transfer got before it failed (set by the sender). */
  progress?: ModemProgress

  constructor(
    readonly code: ModemErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'ModemError'
  }
}

const cancelled = () => new ModemError('cancelled', 'Cancelled')

/**
 * Bytes from the device, read one at a time with a timeout. Push whatever chunks arrive; the
 * engine reads across any chunk boundary.
 */
export class ByteQueue {
  private chunks: Uint8Array[] = []
  private head = 0
  private waiter: (() => void) | null = null

  push(data: Uint8Array): void {
    if (!data.length) return
    this.chunks.push(data)
    this.waiter?.()
  }

  get length(): number {
    let n = 0 - this.head
    for (const c of this.chunks) n += c.length
    return n
  }

  /** Take everything buffered (what the device sent after the transfer's last byte: its prompt). */
  drain(): Uint8Array {
    const rest = this.chunks.map((c, i) => (i === 0 ? c.subarray(this.head) : c))
    this.clear()
    const out = new Uint8Array(rest.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of rest) {
      out.set(c, at)
      at += c.length
    }
    return out
  }

  /** True as soon as a byte is buffered, false after `ms` without one. Takes nothing. */
  wait(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.reject(cancelled())
    if (this.peek() !== null) return Promise.resolve(true)
    return new Promise((resolve, reject) => {
      const done = (v: boolean, e?: Error) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.waiter = null
        if (e) reject(e)
        else resolve(v)
      }
      const onAbort = () => done(false, cancelled())
      const timer = setTimeout(() => done(false), Math.max(0, ms))
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiter = () => {
        if (this.peek() !== null) done(true)
      }
    })
  }

  /** The next buffered byte without taking it, or null when nothing is buffered. */
  peek(): number | null {
    for (let i = 0, h = this.head; i < this.chunks.length; i++, h = 0) {
      const c = this.chunks[i]!
      if (h < c.length) return c[h]!
    }
    return null
  }

  /** Drop everything buffered. */
  clear(): void {
    this.chunks = []
    this.head = 0
  }

  private take(): number | null {
    while (this.chunks.length) {
      const c = this.chunks[0]!
      if (this.head < c.length) return c[this.head++]!
      this.chunks.shift()
      this.head = 0
    }
    return null
  }

  /** The next byte, or null after `ms` without one. Rejects with ModemError('cancelled') on abort. */
  read(ms: number, signal?: AbortSignal): Promise<number | null> {
    if (signal?.aborted) return Promise.reject(cancelled())
    const b = this.take()
    if (b !== null) return Promise.resolve(b)
    return new Promise((resolve, reject) => {
      const done = (v: number | null, e?: Error) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.waiter = null
        if (e) reject(e)
        else resolve(v)
      }
      const onAbort = () => done(null, cancelled())
      const timer = setTimeout(() => done(null), Math.max(0, ms))
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiter = () => {
        const v = this.take()
        if (v !== null) done(v)
      }
    })
  }
}

/** What the engine needs: a way to write to the device, and the device's bytes. */
export interface ModemIO {
  write(data: Uint8Array): void
  input: ByteQueue
}

export interface ModemTimeouts {
  /** Sender: wait this long for the receiver's first NAK or `C`. */
  start: number
  /** Sender: wait this long for each ACK. Receiver: wait this long for the next block. */
  ack: number
  /** Receiver: ask again (`C` or NAK) after this long without an answer. */
  ask: number
  /** Receiver: tries before giving up on a sender that never starts. */
  askTries: number
  /** Most time between two bytes of one block. */
  byte: number
  /**
   * Sender: silence that must surround a start request (`C` or NAK) for it to count, or the time a
   * run of start requests must span when the receiver asks faster than that. A `C` inside device
   * text (`%SYS-5-CONFIG_I: Configured …`) is never one (review 1.5 M6).
   */
  quiet: number
}

export const DEFAULT_TIMEOUTS: ModemTimeouts = { start: 60_000, ack: 10_000, ask: 3_000, askTries: 20, byte: 1_000, quiet: 200 }
export const MAX_RETRIES = 10

export interface ModemProgress {
  /** Data blocks acknowledged (sent) or accepted (received). */
  blocks: number
  /** File bytes moved (padding excluded where the length is known). */
  bytes: number
  /** NAKs, timeouts and resent blocks so far. */
  retries: number
  /** The file size, when known (send; YMODEM receive). */
  total?: number
  /** Send: bytes actually written to the device (frames and resends included). */
  written?: number
}

interface Common {
  signal?: AbortSignal
  timeouts?: Partial<ModemTimeouts>
  maxRetries?: number
  onProgress?: (p: ModemProgress) => void
}

/** The local file, read in order. `read` returns fewer bytes only at the end, and an empty array after it. */
export interface ModemSource {
  size: number
  read(max: number): Promise<Uint8Array>
}

export interface SendOptions extends Common {
  variant: ModemSendVariant
  source: ModemSource
  /** YMODEM: the file name for block 0. */
  name?: string
}

export interface ModemSink {
  /** YMODEM: block 0 named the file. Throw to refuse it (the engine cancels the transfer). */
  begin?(info: { name: string; size?: number }): void | Promise<void>
  write(data: Uint8Array): void | Promise<void>
}

export interface ReceiveOptions extends Common {
  variant: ModemReceiveVariant
  sink: ModemSink
  /** Refuse (CAN CAN) a file larger than this. */
  maxBytes: number
}

export interface ReceiveResult extends ModemProgress {
  name?: string
  size?: number
  /** YMODEM: the sender offered more files after the first; they were refused. */
  moreFiles?: boolean
}

const ABORT = Uint8Array.of(CAN, CAN)

/** Run `fn`; on any failure except the peer's own cancel, send CAN CAN so the device stops too. */
async function guarded<T>(io: ModemIO, progress: ModemProgress | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    const err = e instanceof ModemError ? e : new ModemError('io', e instanceof Error ? e.message : String(e))
    if (progress) err.progress = { ...progress }
    if (err.code !== 'remote-cancel') {
      try {
        io.write(ABORT)
      } catch {
        /* the link is gone */
      }
    }
    throw err
  }
}

// ------------------------------------------------------------------ send

export async function sendFile(io: ModemIO, opts: SendOptions): Promise<ModemProgress> {
  const t = { ...DEFAULT_TIMEOUTS, ...opts.timeouts }
  const maxRetries = opts.maxRetries ?? MAX_RETRIES
  const { signal, source } = opts
  const p: ModemProgress = { blocks: 0, bytes: 0, retries: 0, total: source.size, written: 0 }
  const report = () => opts.onProgress?.({ ...p })
  const ymodem = opts.variant === 'ymodem'
  /** When the last byte from the device arrived, and which byte it was (review 1.5 M6). */
  let lastAt = -Infinity
  let last: number | null = null
  /** The previous byte was an ACK this sender accepted (a YMODEM receiver sends ACK and `C` back to back). */
  let afterAck = false
  /** The last start request seen was clean before (see waitStart). */
  let lastClean = false
  const read = async (ms: number): Promise<number | null> => {
    const b = await io.input.read(ms, signal)
    if (b !== null) {
      afterAck = false
      last = b
      lastAt = Date.now()
    }
    return b
  }
  const write = (d: Uint8Array) => {
    io.write(d)
    p.written! += d.length
  }

  /**
   * The receiver's NAK or `C`. CAN CAN is its abort. A start request only counts when it stands
   * alone: a run of that byte with silence (or the receiver's own ACK) before it, and either
   * silence for `quiet` after it, or the run going on for `quiet` (a receiver that asks faster).
   * A `C` or NAK inside device text (prompt, syslog, echo) is skipped (review 1.5 M6).
   */
  const waitStart = async (ms: number, what: string): Promise<'crc' | 'sum'> => {
    const until = Date.now() + ms
    let cans = 0
    for (;;) {
      const before = { at: lastAt, byte: last, ack: afterAck }
      const b = await read(until - Date.now())
      if (b === null) throw new ModemError('timeout', what)
      if (b === CAN) {
        if (++cans >= 2) throw new ModemError('remote-cancel', 'The device cancelled the transfer')
        continue
      }
      cans = 0
      if (b !== CRC_REQUEST && b !== NAK) continue
      // Clean before: nothing yet, silence, the receiver's ACK, or its own previous clean request
      // (an XMODEM receiver switching from `C` to NAK after three tries).
      const clean = before.ack || before.byte === null || lastAt - before.at >= t.quiet || ((before.byte === CRC_REQUEST || before.byte === NAK) && lastClean)
      lastClean = clean
      if (!clean) continue
      // A clean run of this start byte: wait for silence, or for the run to last `quiet`.
      const runStart = lastAt
      for (;;) {
        if (Date.now() - runStart >= t.quiet) return b === CRC_REQUEST ? 'crc' : 'sum'
        const left = until - Date.now()
        if (left <= 0) throw new ModemError('timeout', what)
        if (!(await io.input.wait(Math.min(t.quiet, left), signal))) {
          if (left < t.quiet) throw new ModemError('timeout', what)
          return b === CRC_REQUEST ? 'crc' : 'sum'
        }
        // Something followed: the same request again continues the run, anything else ends it
        // (and is read by the outer loop).
        if (io.input.peek() !== b) break
        await read(0)
      }
    }
  }

  /**
   * Wait for the answer to a block or EOT. Only a lone ACK or NAK counts: one with no other device
   * bytes since the frame went out, and nothing after it but a `C` (the YMODEM receiver's next
   * request). A device that echoes the frame back, or prints text, never acknowledges it (review
   * 1.5 M6). A `C` here is the receiver's start request still in flight, not a NAK: resending on it
   * would make the receiver ACK the block twice and put every later ACK one block behind.
   */
  const waitAck = async (ms = t.ack, tail = false): Promise<boolean> => {
    const until = Date.now() + ms
    let noise = false
    for (;;) {
      const left = until - Date.now()
      const b = left > 0 ? await read(left) : null
      if (b === null) return false
      if (b === CAN) {
        const b2 = await read(t.byte)
        if (b2 === CAN) throw new ModemError('remote-cancel', 'The device cancelled the transfer')
        noise = true
        continue
      }
      if (b === CRC_REQUEST) continue
      if (b !== ACK && b !== NAK) {
        noise = true
        continue
      }
      // After the last frame (EOT) the device may print its completion text right behind the ACK.
      const next = io.input.peek()
      if (noise || (!tail && next !== null && next !== CRC_REQUEST)) {
        noise = true
        continue
      }
      if (b === NAK) return false
      afterAck = true
      return true
    }
  }

  /** `free`: answers that are part of the protocol, not errors (a YMODEM receiver NAKs the first EOT). */
  const sendFrame = async (frame: Uint8Array, what: string, free = 0, retries = maxRetries, ms = t.ack, tail = false): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      if (attempt > retries + free) throw new ModemError('retries', `${what}: no ACK after ${retries} retries`)
      if (attempt > free) {
        p.retries++
        report()
      }
      // Whatever the device sent before this frame is not its answer to it.
      io.input.clear()
      write(frame)
      if (await waitAck(ms, tail)) return
    }
  }

  return guarded(io, p, async () => {
    const mode = await waitStart(t.start, `The device did not ask for the file (no NAK or C within ${Math.round(t.start / 1000)} s). Start the receive on the device first.`)
    if (ymodem && mode !== 'crc') throw new ModemError('protocol', 'The device asked for XMODEM checksum blocks, not YMODEM. Use Send with XMODEM instead.')
    const crc = mode === 'crc'
    if (ymodem) {
      await sendFrame(frameBlock(0, ymodemHeader(opts.name || 'file', source.size), true), 'File header (block 0)')
      // The receiver acknowledges block 0, then asks again with C for the data.
      await waitStart(t.ack, 'The device accepted the file header but did not ask for the data')
    }
    const big = opts.variant !== 'xmodem' && crc
    let seq = 1
    let pending = new Uint8Array(0)
    let eof = false
    const fill = async (want: number) => {
      while (!eof && pending.length < want) {
        const chunk = await source.read(Math.max(want - pending.length, 1024))
        if (!chunk.length) eof = true
        else {
          const merged = new Uint8Array(pending.length + chunk.length)
          merged.set(pending)
          merged.set(chunk, pending.length)
          pending = merged
        }
      }
    }
    for (;;) {
      if (signal?.aborted) throw cancelled()
      await fill(big ? 1024 : 128)
      if (!pending.length) break
      // A short tail goes in a 128-byte block, so a 1 KiB sender does not pad 900 bytes of SUB.
      const size = big && pending.length > 128 ? 1024 : 128
      const n = Math.min(size, pending.length)
      const data = new Uint8Array(size).fill(SUB)
      data.set(pending.subarray(0, n))
      pending = pending.subarray(n)
      await sendFrame(frameBlock(seq, data, crc), `Block ${seq}`)
      seq = (seq + 1) & 0xff
      p.blocks++
      p.bytes += n
      report()
    }
    // End of file: EOT until ACKed (YMODEM receivers NAK the first one on purpose).
    await sendFrame(Uint8Array.of(EOT), 'End of file', ymodem ? 1 : 0, maxRetries, t.ack, true)
    if (ymodem) {
      // End of batch: an empty block 0. The file is complete either way, so a receiver that
      // stops listening here is not an error, and this step is kept short (one retry, 3 s): the
      // `C` it waits for may be a letter of the device's own "Download Complete" text.
      try {
        await waitStart(Math.min(t.ack, 3_000), 'end of batch')
        await sendFrame(frameBlock(0, ymodemHeader('', 0), true), 'End of batch', 0, 1, Math.min(t.ack, 3_000), true)
      } catch (e) {
        if (e instanceof ModemError && e.code === 'cancelled') throw e
      }
    }
    return p
  })
}

// ------------------------------------------------------------------ receive

export async function receiveFile(io: ModemIO, opts: ReceiveOptions): Promise<ReceiveResult> {
  const t = { ...DEFAULT_TIMEOUTS, ...opts.timeouts }
  const maxRetries = opts.maxRetries ?? MAX_RETRIES
  const { signal, sink } = opts
  const ymodem = opts.variant === 'ymodem'
  const r: ReceiveResult = { blocks: 0, bytes: 0, retries: 0 }
  const read = (ms: number) => io.input.read(ms, signal)
  const report = () => opts.onProgress?.({ blocks: r.blocks, bytes: r.bytes, retries: r.retries, ...(r.size !== undefined ? { total: r.size } : {}) })
  const send = (b: number) => io.write(Uint8Array.of(b))

  /** Throw away line noise and the rest of a broken block: read until the line is quiet (at most 5 s). */
  const purge = async () => {
    const until = Date.now() + 5_000
    while (Date.now() < until && (await read(t.byte)) !== null) {
      /* discard */
    }
  }

  /** The rest of a block after its SOH/STX: number, complement, data, check. Null when bytes went missing. */
  const readBlock = async (len: number, crc: boolean): Promise<{ seq: number; data: Uint8Array } | 'bad' | null> => {
    const buf = new Uint8Array(2 + len + (crc ? 2 : 1))
    for (let i = 0; i < buf.length; i++) {
      const b = await read(t.byte)
      if (b === null) return null
      buf[i] = b
    }
    const seq = buf[0]!
    if (seq + buf[1]! !== 0xff) return 'bad'
    const data = buf.subarray(2, 2 + len)
    if (crc) {
      const c = (buf[2 + len]! << 8) | buf[3 + len]!
      if (c !== crc16(data)) return 'bad'
    } else if (buf[2 + len] !== checksum8(data)) return 'bad'
    return { seq, data }
  }

  return guarded(io, undefined, async () => {
    let crc = true
    let expected = ymodem ? 0 : 1
    let started = false
    let asks = 0
    let errors = 0
    let eotSeen = false
    let inHeader = ymodem
    /** After a YMODEM file: waiting for the next block 0 (the end of the batch). */
    let afterFile = false
    const nak = () => {
      errors++
      r.retries++
      report()
      if (errors > maxRetries) throw new ModemError('retries', `Too many bad blocks (${maxRetries} retries)`)
      send(NAK)
    }
    const ask = () => send(crc ? CRC_REQUEST : NAK)
    ask()
    for (;;) {
      const b = await read(started ? t.ack : t.ask)
      if (b === null) {
        if (afterFile) return r
        if (!started) {
          if (++asks >= t.askTries) throw new ModemError('timeout', 'The device did not start sending. Start the send on the device first.')
          // XMODEM: after three unanswered C's, fall back to the checksum NAK (original XMODEM).
          if (!ymodem && asks >= 3) crc = false
          ask()
          continue
        }
        nak()
        continue
      }
      if (b === CAN) {
        if ((await read(t.byte)) === CAN) throw new ModemError('remote-cancel', 'The device cancelled the transfer')
        continue
      }
      if (b === EOT) {
        if (!started || inHeader) continue
        if (ymodem && !eotSeen) {
          eotSeen = true
          send(NAK)
          continue
        }
        send(ACK)
        if (!ymodem) return r
        // YMODEM: ask for the next header; the sender answers with an empty block 0.
        afterFile = true
        inHeader = true
        expected = 0
        crc = true
        ask()
        continue
      }
      if (b !== SOH && b !== STX) continue // noise between blocks, or the device's text before it starts
      const len = b === STX ? 1024 : 128
      const blk = await readBlock(len, crc)
      if (blk === null || blk === 'bad') {
        await purge()
        nak()
        continue
      }
      started = true
      if (inHeader) {
        if (blk.seq !== 0) {
          // The sender skipped block 0: it is not YMODEM (or we lost its header).
          throw new ModemError('protocol', 'The device did not send a YMODEM file header. Use Receive with XMODEM instead.')
        }
        const h = parseYmodemHeader(blk.data)
        if (afterFile) {
          send(ACK)
          if (h.name) {
            r.moreFiles = true
            io.write(ABORT)
          }
          return r
        }
        if (!h.name) {
          send(ACK)
          throw new ModemError('protocol', 'The device ended the batch without sending a file')
        }
        if (h.size !== undefined && h.size > opts.maxBytes) throw new ModemError('too-large', `The file is larger than the ${formatLimit(opts.maxBytes)} limit`)
        await sink.begin?.({ name: h.name, ...(h.size !== undefined ? { size: h.size } : {}) })
        r.name = h.name
        if (h.size !== undefined) r.size = h.size
        report()
        send(ACK)
        inHeader = false
        expected = 1
        errors = 0
        ask()
        continue
      }
      if (blk.seq === ((expected - 1) & 0xff)) {
        // Our ACK was lost and the sender repeated the block: acknowledge it again, keep nothing.
        send(ACK)
        continue
      }
      if (blk.seq !== (expected & 0xff)) throw new ModemError('protocol', `Out of sequence: got block ${blk.seq}, expected ${expected & 0xff}`)
      let data = blk.data
      if (r.size !== undefined) data = data.subarray(0, Math.max(0, Math.min(data.length, r.size - r.bytes)))
      if (r.bytes + data.length > opts.maxBytes) throw new ModemError('too-large', `The file is larger than the ${formatLimit(opts.maxBytes)} limit`)
      if (data.length) await sink.write(data)
      r.bytes += data.length
      r.blocks++
      expected++
      errors = 0
      report()
      send(ACK)
    }
  })
}

function formatLimit(n: number): string {
  return n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MiB` : `${n} bytes`
}
