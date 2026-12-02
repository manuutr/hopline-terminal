/**
 * A minimal TFTP client (RFC 1350, octet, 512-byte blocks) for the simulated devices' `copy tftp:`,
 * so Netaira's TFTP server can be tested end to end. Loopback only: a simulated device never sends
 * a datagram to a real network (CONTRIBUTING rule 8).
 */
import { createSocket, type RemoteInfo } from 'node:dgram'

export interface TftpUrl {
  host: string
  port: number
  file: string
}

/** `tftp://host[:port]/file`. The port is a simulator nicety (IOS itself only uses 69). */
export function parseTftpUrl(url: string): TftpUrl | null {
  const m = /^tftp:\/\/([0-9.]+)(?::(\d{1,5}))?\/(.+)$/i.exec(url)
  if (!m) return null
  const port = m[2] ? Number(m[2]) : 69
  if (port < 1 || port > 65535) return null
  return { host: m[1]!, port, file: m[3]! }
}

export const isLoopback = (host: string): boolean => /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)

const req = (op: 1 | 2, file: string) => Buffer.concat([Buffer.from([0, op]), Buffer.from(file, 'latin1'), Buffer.from([0]), Buffer.from('octet'), Buffer.from([0])])
const ack = (n: number) => Buffer.from([0, 4, (n >> 8) & 255, n & 255])
const data = (n: number, b: Buffer) => Buffer.concat([Buffer.from([0, 3, (n >> 8) & 255, n & 255]), b])

export class TftpClientError extends Error {}

function exchange(url: TftpUrl, first: Buffer, onPacket: (msg: Buffer, reply: (b: Buffer) => void, done: (v?: Buffer) => void, fail: (e: string) => void) => void): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const sock = createSocket('udp4')
    let peer: RemoteInfo | null = null
    let last = first
    let tries = 0
    let timer: NodeJS.Timeout
    let pending = 0
    let closing = false
    const close = () => {
      try {
        sock.close()
      } catch {
        // Closed already.
      }
    }
    const finish = (err: string | null, v?: Buffer) => {
      clearTimeout(timer)
      // Close only once the last datagram (the final ACK) is out: closing first can drop it.
      closing = true
      if (pending === 0) close()
      if (err) reject(new TftpClientError(err))
      else resolve(v)
    }
    const sent = () => {
      if (--pending === 0 && closing) close()
    }
    const send = (b: Buffer) => {
      last = b
      tries = 0
      pending++
      if (peer) sock.send(b, peer.port, peer.address, sent)
      else sock.send(b, url.port, url.host, sent)
      arm()
    }
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (++tries > 5) return finish('Timed out')
        if (peer) sock.send(last, peer.port, peer.address)
        else sock.send(last, url.port, url.host)
        arm()
      }, 1000)
    }
    sock.on('error', (e) => finish(e.message))
    sock.on('message', (msg, r) => {
      if (r.address !== url.host) return
      if (!peer) peer = r
      else if (r.port !== peer.port) return
      if (msg.readUInt16BE(0) === 5) return finish(`${msg.subarray(4, msg.indexOf(0, 4) < 0 ? undefined : msg.indexOf(0, 4)).toString('latin1')}`)
      onPacket(msg, send, (v) => finish(null, v), (e) => finish(e))
    })
    sock.bind({ address: '127.0.0.1', port: 0 }, () => send(first))
  })
}

/** Fetch a file. Rejects with the server's error text, or "Timed out". */
export async function tftpGet(url: TftpUrl, onBlock?: () => void): Promise<Buffer> {
  const chunks: Buffer[] = []
  let expect = 1
  const out = await exchange(url, req(1, url.file), (msg, reply, done) => {
    if (msg.readUInt16BE(0) !== 3) return
    const n = msg.readUInt16BE(2)
    if (n !== (expect & 0xffff)) return reply(ack((expect - 1) & 0xffff))
    const body = msg.subarray(4)
    chunks.push(body)
    onBlock?.()
    expect++
    reply(ack(n))
    if (body.length < 512) done(Buffer.concat(chunks))
  })
  return out ?? Buffer.alloc(0)
}

/** Send a file. */
export async function tftpPut(url: TftpUrl, content: Buffer, onBlock?: () => void): Promise<void> {
  const blocks = Math.floor(content.length / 512) + 1
  await exchange(url, req(2, url.file), (msg, reply, done) => {
    if (msg.readUInt16BE(0) !== 4) return
    const n = msg.readUInt16BE(2)
    if (n === blocks) return done()
    const next = n + 1
    onBlock?.()
    reply(data(next & 0xffff, content.subarray(n * 512, next * 512)))
  })
}
