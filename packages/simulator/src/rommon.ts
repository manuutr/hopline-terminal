/**
 * A ROMMON-like console for the Telnet simulator, with XMODEM/YMODEM in both directions, for e2e
 * tests of serial-console file transfer (Cisco `xmodem -c` recovery).
 *
 * Deliberately independent of @hopline/transports' engine (event-driven here, async there), so a
 * shared misreading of the protocol shows up as a failed transfer. Plain erasable TypeScript: it
 * runs under `node` with type stripping.
 *
 * Commands:
 *   dir                         list the files in flash, with size and SHA-256
 *   xmodem [-c] [-y] <file>     receive <file> from the terminal (-c CRC, -y YMODEM)
 *   xmodem -u [-y] <file>       send <file> to the terminal (simulator only; real ROMMON can't)
 *   boot, reset                 harmless messages
 */
import { createHash } from 'node:crypto'

const SOH = 0x01
const STX = 0x02
const EOT = 0x04
const ACK = 0x06
const NAK = 0x15
const CAN = 0x18
const SUB = 0x1a
const C = 0x43

export interface RommonIO {
  /** Text for the terminal. */
  write: (s: string) => void
  /** Protocol bytes, untouched. */
  raw: (b: Uint8Array) => void
}

function crc16(data: Uint8Array): number {
  let crc = 0
  for (const byte of data) {
    crc ^= byte << 8
    for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

function sum8(data: Uint8Array): number {
  let s = 0
  for (const b of data) s = (s + b) & 0xff
  return s
}

function frame(seq: number, data: Uint8Array, crc: boolean): Uint8Array {
  const out = new Uint8Array(3 + data.length + (crc ? 2 : 1))
  out[0] = data.length === 1024 ? STX : SOH
  out[1] = seq & 0xff
  out[2] = ~seq & 0xff
  out.set(data, 3)
  if (crc) {
    const c = crc16(data)
    out[out.length - 2] = c >> 8
    out[out.length - 1] = c & 0xff
  } else out[out.length - 1] = sum8(data)
  return out
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/** The device receives a file (the terminal sends). */
class Receiver {
  private buf: number[] = []
  private expected: number
  private file: number[] = []
  /** YMODEM: the finished file while the end-of-batch block is awaited. */
  private result: Uint8Array | undefined
  private size: number | undefined
  private header: boolean
  private afterFile = false
  private eotNaked = false
  private tries = 0
  private timer: ReturnType<typeof setInterval>
  private stall: ReturnType<typeof setTimeout> | undefined
  name: string
  private readonly ymodem: boolean
  private readonly crc: boolean
  private readonly io: RommonIO
  private readonly done: (r: { ok: boolean; name: string; data?: Uint8Array; why?: string }) => void

  constructor(name: string, ymodem: boolean, crc: boolean, io: RommonIO, done: Receiver['done']) {
    this.name = name
    this.ymodem = ymodem
    this.crc = crc || ymodem
    this.io = io
    this.done = done
    this.header = ymodem
    this.expected = ymodem ? 0 : 1
    const ask = () => {
      if (++this.tries > 60) return this.finish({ ok: false, name, why: 'timeout' })
      io.raw(Uint8Array.of(this.crc ? C : NAK))
    }
    ask()
    this.timer = setInterval(ask, 1000)
  }

  private finish(r: { ok: boolean; name: string; data?: Uint8Array; why?: string }): void {
    clearInterval(this.timer)
    clearTimeout(this.stall)
    this.done(r)
  }

  stop(): void {
    clearInterval(this.timer)
    clearTimeout(this.stall)
  }

  feed(bytes: Uint8Array): void {
    for (const b of bytes) this.buf.push(b)
    this.process()
  }

  private send(b: number): void {
    this.io.raw(Uint8Array.of(b))
  }

  private process(): void {
    clearTimeout(this.stall)
    while (this.buf.length) {
      const b = this.buf[0]!
      if (b === CAN) {
        if (this.buf.length < 2) break
        if (this.buf[1] === CAN) return this.finish({ ok: false, name: this.name, why: 'cancelled by the terminal' })
        this.buf.shift()
        continue
      }
      if (b === EOT) {
        this.buf.shift()
        if (this.ymodem && !this.eotNaked) {
          this.eotNaked = true
          this.send(NAK)
          continue
        }
        this.send(ACK)
        const data = Uint8Array.from(this.size === undefined ? this.file : this.file.slice(0, this.size))
        if (!this.ymodem) return this.finish({ ok: true, name: this.name, data })
        this.afterFile = true
        this.header = true
        this.expected = 0
        this.result = data
        this.send(C)
        continue
      }
      if (b !== SOH && b !== STX) {
        this.buf.shift()
        continue
      }
      const len = b === STX ? 1024 : 128
      const need = 3 + len + (this.crc ? 2 : 1)
      if (this.buf.length < need) {
        // A block cut short: purge and NAK after a quiet second.
        this.stall = setTimeout(() => {
          this.buf = []
          this.send(NAK)
        }, 1000)
        return
      }
      const blk = Uint8Array.from(this.buf.splice(0, need))
      this.tries = 0
      clearInterval(this.timer)
      const seq = blk[1]!
      const data = blk.subarray(3, 3 + len)
      const good = seq === (~blk[2]! & 0xff) && (this.crc ? ((blk[need - 2]! << 8) | blk[need - 1]!) === crc16(data) : blk[need - 1] === sum8(data))
      if (!good) {
        this.send(NAK)
        continue
      }
      if (this.header) {
        const nul = data.indexOf(0)
        const name = Buffer.from(data.subarray(0, nul < 0 ? 0 : nul)).toString('latin1')
        this.send(ACK)
        if (this.afterFile) return this.finish({ ok: true, name: this.name, data: this.result })
        if (!name) return this.finish({ ok: false, name: this.name, why: 'empty batch' })
        this.name = name
        const m = /^(\d+)/.exec(Buffer.from(data.subarray(nul + 1)).toString('latin1'))
        this.size = m ? Number(m[1]) : undefined
        this.header = false
        this.expected = 1
        this.send(C)
        continue
      }
      if (seq === ((this.expected - 1) & 0xff)) {
        this.send(ACK)
        continue
      }
      if (seq !== (this.expected & 0xff)) {
        this.io.raw(Uint8Array.of(CAN, CAN))
        return this.finish({ ok: false, name: this.name, why: 'out of sequence' })
      }
      for (const x of data) this.file.push(x)
      this.expected++
      this.send(ACK)
    }
  }
}

/** The device sends a file (the terminal receives). */
class Sender {
  private state: 'start' | 'hdr' | 'hdr-c' | 'data' | 'eot' | 'end-c' | 'end' = 'start'
  private blocks: Uint8Array[] = []
  private i = 0
  private crc = true
  private cans = 0
  private timeout: ReturnType<typeof setTimeout>
  private readonly name: string
  private readonly data: Uint8Array
  private readonly ymodem: boolean
  private readonly io: RommonIO
  private readonly done: (ok: boolean, why?: string) => void

  constructor(name: string, data: Uint8Array, ymodem: boolean, io: RommonIO, done: (ok: boolean, why?: string) => void) {
    this.name = name
    this.data = data
    this.ymodem = ymodem
    this.io = io
    this.done = done
    this.timeout = setTimeout(() => this.finish(false, 'timeout'), 60_000)
  }

  private finish(ok: boolean, why?: string): void {
    clearTimeout(this.timeout)
    this.done(ok, why)
  }

  stop(): void {
    clearTimeout(this.timeout)
  }

  private build(): void {
    const size = this.crc ? 1024 : 128
    for (let pos = 0, seq = 1; pos < this.data.length; pos += size, seq++) {
      const d = new Uint8Array(size).fill(SUB)
      d.set(this.data.subarray(pos, pos + size))
      this.blocks.push(frame(seq, d, this.crc))
    }
  }

  private header(name: string): Uint8Array {
    const d = new Uint8Array(128)
    if (name) d.set(Buffer.from(`${name}\0${this.data.length}`, 'latin1'))
    return frame(0, d, true)
  }

  private next(): void {
    if (this.i < this.blocks.length) this.io.raw(this.blocks[this.i]!)
    else {
      this.state = 'eot'
      this.io.raw(Uint8Array.of(EOT))
    }
  }

  feed(bytes: Uint8Array): void {
    // Sixty quiet seconds end it; any byte from the terminal starts the clock again.
    clearTimeout(this.timeout)
    this.timeout = setTimeout(() => this.finish(false, 'timeout'), 60_000)
    for (const b of bytes) {
      if (b === CAN) {
        if (++this.cans >= 2) return this.finish(false, 'cancelled by the terminal')
        continue
      }
      this.cans = 0
      switch (this.state) {
        case 'start':
          if (b !== C && b !== NAK) break
          if (this.ymodem && b !== C) break
          this.crc = b === C
          this.build()
          if (this.ymodem) {
            this.state = 'hdr'
            this.io.raw(this.header(this.name))
          } else {
            this.state = 'data'
            this.next()
          }
          break
        case 'hdr':
          if (b === ACK) this.state = 'hdr-c'
          else if (b === NAK) this.io.raw(this.header(this.name))
          break
        case 'hdr-c':
          if (b === C) {
            this.state = 'data'
            this.next()
          }
          break
        case 'data':
          if (b === ACK) {
            this.i++
            this.next()
          } else if (b === NAK || b === C) this.next()
          break
        case 'eot':
          if (b === NAK) this.io.raw(Uint8Array.of(EOT))
          else if (b === ACK) {
            if (!this.ymodem) return this.finish(true)
            this.state = 'end-c'
          }
          break
        case 'end-c':
          if (b === C) {
            this.state = 'end'
            this.io.raw(this.header(''))
          }
          break
        case 'end':
          if (b === ACK) return this.finish(true)
          if (b === NAK) this.io.raw(this.header(''))
          break
      }
    }
  }
}

/** One ROMMON console: a line editor and the commands above. */
export class Rommon {
  private line = ''
  private n = 1
  private xfer: Receiver | Sender | null = null
  private readonly io: RommonIO
  private readonly files: Map<string, Uint8Array>
  private readonly log: (msg: string) => void

  constructor(io: RommonIO, files: Map<string, Uint8Array>, log: (msg: string) => void = () => {}) {
    this.io = io
    this.files = files
    this.log = log
  }

  /** A transfer owns the line: bytes go to it untouched (no CR NUL handling, no echo). */
  get raw(): boolean {
    return !!this.xfer
  }

  start(): void {
    this.io.write('\r\nSystem Bootstrap, Version 15.0(1r)M16, RELEASE SOFTWARE (fc1) (simulated)\r\n\r\n')
    this.prompt()
  }

  stop(): void {
    this.xfer?.stop()
  }

  private prompt(): void {
    this.io.write(`rommon ${this.n++} > `)
  }

  feed(bytes: Uint8Array): void {
    if (this.xfer) return this.xfer.feed(bytes)
    for (const b of bytes) {
      if (this.xfer) return
      const ch = String.fromCharCode(b)
      if (ch === '\r' || ch === '\n') {
        if (ch === '\n' && this.lastCR) {
          this.lastCR = false
          continue
        }
        this.lastCR = ch === '\r'
        this.io.write('\r\n')
        const cmd = this.line.trim()
        this.line = ''
        this.run(cmd)
        continue
      }
      this.lastCR = false
      if (b === 0) continue
      if (b === 0x7f || b === 8) {
        if (this.line) {
          this.line = this.line.slice(0, -1)
          this.io.write('\b \b')
        }
        continue
      }
      if (b < 0x20 || b > 0x7e) continue
      this.line += ch
      this.io.write(ch)
    }
  }

  private lastCR = false

  private run(cmd: string): void {
    const [verb, ...args] = cmd.split(/\s+/)
    if (!verb) return this.prompt()
    if (verb === 'dir') {
      this.io.write('File size           Checksum (SHA-256, first 16)   File name\r\n')
      for (const [name, data] of this.files) this.io.write(`${String(data.length).padStart(9)} bytes    ${sha256(data).slice(0, 16)}               ${name}\r\n`)
      return this.prompt()
    }
    if (verb === 'boot' || verb === 'reset') {
      this.io.write('boot: cannot determine first file name on device "flash:"\r\n')
      return this.prompt()
    }
    if (verb !== 'xmodem') {
      this.io.write(`monitor: command "${verb}" not found\r\n`)
      return this.prompt()
    }
    const flags = new Set(args.filter((a) => a.startsWith('-')).flatMap((a) => [...a.slice(1)]))
    const name = args.find((a) => !a.startsWith('-'))
    if (!name) {
      this.io.write('usage: xmodem [-cyu] <destination filename>\r\n')
      return this.prompt()
    }
    const ymodem = flags.has('y')
    const proto = ymodem ? 'YMODEM' : 'XMODEM'
    if (flags.has('u')) {
      const data = this.files.get(name)
      if (!data) {
        this.io.write(`xmodem: ${name}: no such file\r\n`)
        return this.prompt()
      }
      this.io.write(`Sending ${name} (${data.length} bytes) with ${proto}. Start the receive on your terminal now.\r\n`)
      this.xfer = new Sender(name, data, ymodem, this.io, (ok, why) => {
        this.xfer = null
        this.log(`rommon: sent ${name}: ${ok ? 'ok' : why}`)
        this.io.write(ok ? `\r\nUpload complete: ${data.length} bytes\r\n` : `\r\nxmodem: transfer aborted (${why})\r\n`)
        this.prompt()
      })
      return
    }
    this.io.write(`Do not start the sending program yet...\r\nReady to receive file ${name} with ${proto}${flags.has('c') || ymodem ? ' (CRC)' : ''}. Start the send on your terminal now.\r\n`)
    this.xfer = new Receiver(name, ymodem, flags.has('c'), this.io, (r) => {
      this.xfer = null
      if (r.ok && r.data) {
        // YMODEM: the file is stored under the name typed here, like ROMMON's destination argument.
        this.files.set(name, r.data)
        this.log(`rommon: received ${name} (${r.data.length} bytes, sent as ${r.name})`)
        this.io.write(`\r\nDownload Complete!\r\nReceived ${r.data.length} bytes, SHA-256 ${sha256(r.data)}\r\n`)
      } else this.io.write(`\r\nxmodem: transfer aborted (${r.why})\r\n`)
      this.prompt()
    })
  }
}
