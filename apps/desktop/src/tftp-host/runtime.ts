/**
 * The tftp-host process's runtime (docs/design/TFTP.md § 2.3, § 3). It owns the UDP sockets and the
 * engine for one run, and its own lifetime:
 * - durations are monotonic (a `durationMs` from main, never a wall-clock deadline; review B7);
 * - at the deadline, or on a wind-down from main, the request socket closes and in-flight
 *   transfers get the grace period, then the process exits;
 * - it exits when its link to main closes, or when main's ping stops for 10 s, so it never
 *   outlives the app (review B7).
 *
 * Runs the same under Electron (index.ts, a MessagePort) and plain Node (nodeLink, child-process
 * IPC; the process tests use it).
 */
import { createSocket, type Socket } from 'node:dgram'
import { z } from 'zod'
import { parseIpv4 } from '@hopline/transports/src/tftp/addr.ts'
import { TftpEngine, type Clock, type Peer, type RequestSocket, type TransferSocket } from '@hopline/transports/src/tftp/engine.ts'
import { TFTP_FILE_BYTES, TFTP_FREE_FLOOR, TFTP_RUN_BYTES, type MainToTftpHost, type TftpBindError, type TftpHostToMain } from '@shared/tftp'
import { FolderFiles, freeBytes } from './files'

export interface Link {
  post(m: TftpHostToMain): void
  onMessage(fn: (m: unknown) => void): void
  onClose(fn: () => void): void
}

export interface HostDeps {
  clock: Clock
  exit(code: number): void
  /** How long without a ping from main before the process exits (default 10 s). */
  heartbeatMs?: number
  platform?: NodeJS.Platform
}

const ipv4 = z.string().refine((s) => parseIpv4(s) !== null, 'IPv4 address')
const Start = z.strictObject({
  t: z.literal('start'),
  bind: ipv4,
  port: z.number().int().min(0).max(65535),
  wildcard: z.boolean(),
  allow: z.array(ipv4).min(1).max(16),
  folder: z.strictObject({ path: z.string().min(1).max(4096), dev: z.string().regex(/^\d{1,40}$/), ino: z.string().regex(/^\d{1,40}$/) }),
  receive: z.boolean(),
  durationMs: z.number().int().min(1).max(120 * 60_000),
  graceMs: z.number().int().min(0).max(30 * 60_000)
}).refine((m) => !(m.wildcard && m.receive), 'the wildcard bind is serve-only')
const Message = z.union([
  Start,
  z.strictObject({ t: z.literal('extend'), durationMs: z.number().int().min(1).max(120 * 60_000) }),
  z.strictObject({ t: z.literal('wind-down'), reason: z.string().max(80) }),
  z.strictObject({ t: z.literal('stop'), reason: z.string().max(80) }),
  z.strictObject({ t: z.literal('ping') })
])

const bindCode = (e: unknown): TftpBindError => {
  const c = (e as NodeJS.ErrnoException)?.code
  return c === 'EACCES' || c === 'EADDRINUSE' || c === 'EADDRNOTAVAIL' ? c : 'other'
}

function bound(sock: Socket, address: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (e: Error) => reject(e)
    sock.once('error', onError)
    sock.bind({ address, port, exclusive: true }, () => {
      sock.off('error', onError)
      resolve()
    })
  })
}

export function runHost(rawLink: Link, deps: HostDeps): void {
  // Posting after main went away must never throw: the process is on its way out.
  const link: Link = {
    ...rawLink,
    post: (m) => {
      try {
        rawLink.post(m)
      } catch {
        // The link is closed.
      }
    }
  }
  const clock = deps.clock
  const heartbeatMs = deps.heartbeatMs ?? 10_000
  let lastPing = clock.now()
  let engine: TftpEngine | null = null
  let requestSock: Socket | null = null
  let deadline: unknown = null
  let grace: unknown = null
  let windReason: string | null = null
  let ended = false
  let dropsSent = ''

  const exit = () => {
    if (ended) return
    ended = true
    clock.setTimeout(() => deps.exit(0), 50)
  }

  const stop = async (reason: string) => {
    if (ended) return
    if (deadline !== null) clock.clearTimeout(deadline)
    if (grace !== null) clock.clearTimeout(grace)
    if (engine) await engine.stop()
    try {
      requestSock?.close()
    } catch {
      // Closed already.
    }
    link.post({ t: 'stopped', reason, drops: engine?.drops() ?? { packets: 0, distinct: 0, overflow: false, sources: [] }, rateDrops: engine?.rateDrops ?? 0 })
    exit()
  }

  const windDown = (reason: string) => {
    if (!engine || windReason !== null || ended) return
    windReason = reason
    if (deadline !== null) clock.clearTimeout(deadline)
    link.post({ t: 'winding-down', reason })
    grace = clock.setTimeout(() => void stop(`${reason}; grace period over`), graceMs)
    engine.windDown()
  }

  let graceMs = 0

  const start = async (m: z.infer<typeof Start>) => {
    if (engine || requestSock) return
    graceMs = m.graceMs
    const sock = createSocket({ type: 'udp4' })
    requestSock = sock
    try {
      await bound(sock, m.wildcard ? '0.0.0.0' : m.bind, m.port)
    } catch (e) {
      link.post({ t: 'bind-error', code: bindCode(e), message: (e as Error).message.slice(0, 200) })
      requestSock = null
      try {
        sock.close()
      } catch {
        // Never bound.
      }
      return exit()
    }
    sock.on('error', () => {})
    let closed = false
    const requestSocket: RequestSocket = {
      send: (b, to) => {
        if (!closed) sock.send(b, to.port, to.address)
      },
      close: () => {
        if (closed) return
        closed = true
        try {
          sock.close()
        } catch {
          // Closed already.
        }
      }
    }
    const transferSocket = async (peer: Peer): Promise<TransferSocket> => {
      const t = createSocket({ type: 'udp4' })
      t.on('error', () => {})
      await bound(t, m.bind, 0)
      // Connected: the kernel drops datagrams from any other address:port (review B6).
      await new Promise<void>((resolve, reject) => t.connect(peer.port, peer.address, (e?: Error) => (e ? reject(e) : resolve())))
      let done = false
      return {
        send: (b) => {
          if (!done) t.send(b)
        },
        close: () => {
          if (done) return
          done = true
          try {
            t.close()
          } catch {
            // Closed already.
          }
        },
        onMessage: (fn) => void t.on('message', (msg, r) => fn(msg, { address: r.address, port: r.port }))
      }
    }
    const files = new FolderFiles(m.folder, {
      receive: m.receive,
      now: () => clock.now(),
      platform: deps.platform,
      freeBytes,
      fileCap: TFTP_FILE_BYTES,
      freeFloor: TFTP_FREE_FLOOR,
      onReplaced: () => {
        link.post({ t: 'folder-replaced' })
        void stop('the folder was replaced')
      }
    })
    await files.refresh(true).catch(() => {})
    engine = new TftpEngine({
      allow: m.allow.map((a) => parseIpv4(a)!),
      receive: m.receive,
      files,
      requestSocket,
      transferSocket,
      clock,
      limits: { fileBytes: TFTP_FILE_BYTES, runBytes: TFTP_RUN_BYTES },
      emit: (e) => {
        if (e.t === 'idle') return void stop(windReason ?? 'deadline')
        link.post(e)
      }
    })
    const eng = engine
    sock.on('message', (msg, r) => eng.onRequest(msg, { address: r.address, port: r.port }))
    deadline = clock.setTimeout(() => windDown('time limit'), m.durationMs)
    link.post({ t: 'started', port: sock.address().port })
  }

  const tick = () => {
    if (ended) return
    if (clock.now() - lastPing > heartbeatMs) return void stop('main stopped answering')
    if (engine) {
      const d = engine.drops()
      const key = `${d.packets}:${engine.rateDrops}`
      if (key !== dropsSent) {
        dropsSent = key
        link.post({ t: 'drops', drops: d, rateDrops: engine.rateDrops })
      }
    }
    clock.setTimeout(tick, 1000)
  }
  clock.setTimeout(tick, 1000)

  link.onClose(() => void stop('main went away'))
  link.onMessage((raw) => {
    const parsed = Message.safeParse(raw)
    if (!parsed.success) return
    const m = parsed.data as MainToTftpHost
    lastPing = clock.now()
    switch (m.t) {
      case 'start':
        return void start(parsed.data as z.infer<typeof Start>)
      case 'extend':
        if (!engine || windReason !== null) return
        if (deadline !== null) clock.clearTimeout(deadline)
        deadline = clock.setTimeout(() => windDown('time limit'), m.durationMs)
        return
      case 'wind-down':
        return windDown(m.reason)
      case 'stop':
        return void stop(m.reason)
      case 'ping':
        return
    }
  })
}

/** A monotonic clock on real timers. */
export const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

/** The link over Node child-process IPC (plain Node; the process tests use it). */
export function nodeLink(): Link {
  return {
    post: (m) => {
      if (process.connected) process.send?.(m, undefined, undefined, () => {})
    },
    onMessage: (fn) => void process.on('message', fn),
    onClose: (fn) => void process.on('disconnect', fn)
  }
}
