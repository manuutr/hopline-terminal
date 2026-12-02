/**
 * XMODEM/YMODEM on a terminal tab (the protocol itself is @netaira/transports xmodem.ts).
 *
 * While a transfer runs the tab is in raw mode: device bytes go to the protocol engine only (not
 * the terminal, the log, auto-detect, the assistant or any tap), the user's keystrokes are dropped
 * except Ctrl-C (abort), and nothing else may write to the device. Main streams an upload's bytes
 * in (xfer-data, under its ack window) and writes a download's bytes out (xfer-data from here);
 * local files never reach this process.
 */
import { ByteQueue, MODEM_LABEL, ModemError, receiveFile, sendFile, type ModemProgress, type ModemSource } from '@netaira/transports'
import type { HostToMain, ModemSpec, ModemResult } from '@shared/host-protocol'

/** What a transfer needs from its tab. */
export interface ModemTab {
  /** Raw bytes to the device (bypasses the user lock: the transfer owns the tab). */
  writeRaw(data: Uint8Array): void
  /** Transport raw mode on or off (Telnet: IAC-only escaping, BINARY). */
  setRaw(on: boolean): void
}

/** Progress messages to main at most this often. */
const PROGRESS_MS = 150

/** The upload's bytes as main streams them in. */
class Inbound implements ModemSource {
  private chunks: Uint8Array[] = []
  private ended = false
  private failed: Error | null = null
  private wake: (() => void) | null = null
  constructor(
    readonly size: number,
    private readonly ack: (n: number) => void
  ) {}

  push(d: Uint8Array): void {
    this.chunks.push(d)
    this.wake?.()
  }

  end(): void {
    this.ended = true
    this.wake?.()
  }

  fail(e: Error): void {
    this.failed = e
    this.wake?.()
  }

  async read(max: number): Promise<Uint8Array> {
    for (;;) {
      if (this.failed) throw this.failed
      const c = this.chunks[0]
      if (c) {
        const out = c.subarray(0, max)
        if (out.length === c.length) this.chunks.shift()
        else this.chunks[0] = c.subarray(out.length)
        this.ack(out.length)
        return out
      }
      if (this.ended) return new Uint8Array(0)
      await new Promise<void>((r) => (this.wake = r))
      this.wake = null
    }
  }
}

export class TabModem {
  readonly input = new ByteQueue()
  private readonly ctrl = new AbortController()
  private readonly upload: Inbound | null
  private lastProgress = 0

  constructor(
    readonly spec: ModemSpec,
    private readonly tab: ModemTab,
    private readonly post: (m: HostToMain) => void
  ) {
    this.upload = spec.direction === 'upload' ? new Inbound(spec.size ?? 0, (n) => post({ t: 'xfer-ack', xferId: spec.xferId, n })) : null
  }

  get label(): string {
    return MODEM_LABEL[this.spec.variant]
  }

  /** Device bytes while the transfer runs. */
  feed(d: Uint8Array): void {
    this.input.push(d)
  }

  /** Upload bytes from main. */
  data(d: Uint8Array): void {
    this.upload?.push(d)
  }

  end(): void {
    this.upload?.end()
  }

  /** Stop: the engine sends CAN CAN and the run rejects with "cancelled". */
  cancel(why?: string): void {
    // An upload may be waiting for main's next chunk rather than for the device: wake it too.
    this.upload?.fail(why ? new ModemError('io', why) : new ModemError('cancelled', 'Cancelled'))
    this.ctrl.abort()
  }

  private progress(p: ModemProgress, force = false): void {
    const now = Date.now()
    if (!force && now - this.lastProgress < PROGRESS_MS) return
    this.lastProgress = now
    this.post({ t: 'xfer-progress', xferId: this.spec.xferId, ...p })
  }

  async run(): Promise<ModemResult> {
    const io = { input: this.input, write: (d: Uint8Array) => this.tab.writeRaw(d) }
    const signal = this.ctrl.signal
    const onProgress = (p: ModemProgress) => this.progress(p)
    this.tab.setRaw(true)
    try {
      if (this.spec.direction === 'upload') {
        let p: ModemProgress
        try {
          p = await sendFile(io, { variant: this.spec.variant, source: this.upload!, name: this.spec.name, signal, onProgress })
        } catch (e) {
          // Main audits what really went to the device, also when the send failed (review 1.5 M6).
          if (e instanceof ModemError && e.progress) this.progress(e.progress, true)
          throw e
        }
        this.progress(p, true)
        return { blocks: p.blocks, bytes: p.bytes, retries: p.retries, ...(p.written !== undefined ? { written: p.written } : {}) }
      }
      const variant = this.spec.variant === 'ymodem' ? 'ymodem' : 'xmodem'
      const max = this.spec.maxBytes ?? 0
      const r = await receiveFile(io, {
        variant,
        maxBytes: max,
        signal,
        onProgress,
        sink: {
          begin: ({ name, size }) => this.post({ t: 'xfer-meta', xferId: this.spec.xferId, name, size: size ?? 0 }),
          write: (d) => this.post({ t: 'xfer-data', xferId: this.spec.xferId, d: Uint8Array.from(d) })
        }
      })
      this.progress(r, true)
      return { blocks: r.blocks, bytes: r.bytes, retries: r.retries, ...(r.name !== undefined ? { name: r.name } : {}), ...(r.size !== undefined ? { size: r.size } : {}), ...(r.moreFiles ? { moreFiles: true } : {}) }
    } finally {
      this.tab.setRaw(false)
    }
  }
}
