/**
 * Stateful fuzz of the TFTP engine (docs/design/TFTP.md § 10, review "tests to add"). Random
 * sequences of requests, ACKs, DATA, ERRORs, garbage and clock jumps, from allowed and forged
 * sources, checking invariants after every step:
 * - nothing is ever sent to an address that is not on the allowlist;
 * - before a peer has sent any ACK or DATA (so before it can be verified), packets out to it never
 *   exceed packets in from it (no amplification by retransmission);
 * - the engine never throws, and every transfer ends.
 */
import { describe, expect, it } from 'vitest'
import { canonicalIpv4 } from '../src/tftp/addr.ts'
import { DEVICE, encode, flush, setup } from './tftp-helpers.ts'

const ALLOWED = ['10.0.0.9', '10.0.0.10']
const SOURCES = [...ALLOWED, '::ffff:10.0.0.9', '10.0.0.66', '192.168.1.1', 'fe80::1']
const NAMES = ['f.bin', '/f.bin', 'big.bin', 'nope', '../etc/passwd', 'CON', 'new.txt', 'F.BIN', '']

describe('TFTP engine stateful fuzz', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`keeps its invariants (seed ${seed})`, async () => {
      let s = seed
      const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
      const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)]!
      const t = setup({ receive: true, allow: ALLOWED, limits: { fileBytes: 4096, runBytes: 8192 } })
      t.files.files.set('f.bin', Uint8Array.from({ length: 1500 }, (_, i) => i & 255))
      t.files.files.set('big.bin', new Uint8Array(3000))
      const stats = new Map<string, { in: number; out: number; acked: boolean }>()
      const key = (address: string, port: number) => `${canonicalIpv4(address) ?? address}:${port}`
      const stat = (k: string) => stats.get(k) ?? (stats.set(k, { in: 0, out: 0, acked: false }), stats.get(k)!)
      let seen = 0
      const check = () => {
        for (const sent of t.net.sent.slice(seen)) {
          const a = canonicalIpv4(sent.to.address)
          expect(a !== null && ALLOWED.some((x) => canonicalIpv4(x) === a), `sent to ${sent.to.address}`).toBe(true)
          stat(key(sent.to.address, sent.to.port)).out++
        }
        seen = t.net.sent.length
        for (const [k, v] of stats) if (!v.acked) expect(v.out, `amplification to ${k}`).toBeLessThanOrEqual(v.in)
      }
      for (let step = 0; step < 1500; step++) {
        const address = pick(SOURCES)
        const port = 40000 + Math.floor(rnd() * 4)
        const from = { address, port }
        const k = key(address, port)
        const r = rnd()
        let b: Uint8Array
        if (r < 0.2) b = encode.request(rnd() < 0.6 ? 'RRQ' : 'WRQ', pick(NAMES), rnd() < 0.9 ? 'octet' : 'netascii', rnd() < 0.5 ? { blksize: pick([8, 512, 1468, 9000]), tsize: 0 } : {})
        else if (r < 0.5) b = encode.ack(Math.floor(rnd() * 5))
        else if (r < 0.7) b = encode.data(1 + Math.floor(rnd() * 4), new Uint8Array(Math.floor(rnd() * 600)))
        else if (r < 0.75) b = encode.error(0, 'x')
        else if (r < 0.85) b = Uint8Array.from({ length: Math.floor(rnd() * 30) }, () => Math.floor(rnd() * 256))
        else {
          await t.clock.advance(Math.floor(rnd() * 4000))
          check()
          continue
        }
        const allowed = ALLOWED.some((x) => canonicalIpv4(x) === canonicalIpv4(address))
        if (rnd() < 0.4) {
          if (allowed) stat(k).in++
          t.engine.onRequest(b, from)
        } else {
          // To any open transfer socket (the right one, or forged onto another).
          const ids = [...t.net.sockets.keys()]
          if (!ids.length) continue
          const id = pick(ids)
          if (allowed) {
            stat(k).in++
            if (b[1] === 3 || b[1] === 4) stat(k).acked = true
          }
          t.net.toSocket(id, from, b)
        }
        await flush()
        check()
      }
      await t.clock.advance(120_000)
      await t.engine.stop()
      await flush()
      check()
      expect(t.engine.active).toBe(0)
      // Every file the engine asked for came from a request (the files layer decides what is served).
      for (const n of t.files.opened) expect(NAMES.map((x) => (x.startsWith('/') ? x.slice(1) : x))).toContain(n)
      // The run did real work: transfers were opened and packets flowed.
      expect(t.net.sockets.size).toBeGreaterThan(3)
      expect(t.net.sent.length).toBeGreaterThan(20)
      void DEVICE
    }, 60_000)
  }
})
