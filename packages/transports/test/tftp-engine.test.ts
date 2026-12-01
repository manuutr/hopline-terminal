import { describe, expect, it } from 'vitest'
import { DEVICE, OTHER, encode, flush, rrq, setup, wrq } from './tftp-helpers.ts'

const bytes = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff)

/** Drive a read to completion from the client's side, ACKing every DATA as it arrives. */
async function readAll(t: ReturnType<typeof setup>, name: string, options: Record<string, string | number> = {}, from = DEVICE) {
  t.engine.onRequest(rrq(name, options), from)
  await flush()
  const got: number[] = []
  for (let guard = 0; guard < 200_000; guard++) {
    const last = t.net.sent[t.net.sent.length - 1]
    if (!last || last.from === 'request') break
    const p = last.packet
    if (p.op === 'OACK') t.net.toTransfer(from, encode.ack(0))
    else if (p.op === 'DATA') {
      got.push(...p.data)
      t.net.toTransfer(from, encode.ack(p.block))
      if (p.data.length < (Number(options['blksize']) || 512)) break
    } else break
    await flush()
  }
  await flush()
  return Uint8Array.from(got)
}

describe('TFTP engine: reads', () => {
  it('serves a file without options (512-byte blocks) and reports one transfer', async () => {
    const t = setup()
    const data = bytes(1300)
    t.files.files.set('image.bin', data)
    expect(await readAll(t, 'image.bin')).toEqual(data)
    const done = t.events.find((e) => e.t === 'transfer' && e.state === 'done')
    expect(done).toMatchObject({ dir: 'get', client: '10.0.0.9', file: 'image.bin', bytes: 1300, blksize: 512 })
    expect(t.engine.active).toBe(0)
  })

  it('negotiates blksize (capped at 1468) and tsize in an OACK', async () => {
    const t = setup()
    t.files.files.set('big.bin', bytes(5000))
    t.engine.onRequest(rrq('big.bin', { blksize: 8192, tsize: 0, timeout: 9 }), DEVICE)
    await flush()
    expect(t.net.sent[0]!.packet).toEqual({ op: 'OACK', options: { blksize: '1468', tsize: '5000' } })
    expect(t.net.sent[0]!.from).not.toBe('request')
  })

  it('ends an exact multiple of blksize with an empty block', async () => {
    const t = setup()
    t.files.files.set('even.bin', bytes(1024))
    expect(await readAll(t, 'even.bin')).toHaveLength(1024)
    const datas = t.net.sent.filter((s) => s.packet.op === 'DATA')
    expect(datas.map((d) => (d.packet as { data: Uint8Array }).data.length)).toEqual([512, 512, 0])
  })

  it('rolls block numbers over to 0 past 65535', async () => {
    const t = setup({ limits: { fileBytes: 1e12 } })
    const size = 512 * 65_540 + 10
    t.files.files.set('huge.bin', new Uint8Array(size))
    const got = await readAll(t, 'huge.bin')
    expect(got.length).toBe(size)
    const blocks = t.net.sent.filter((s) => s.packet.op === 'DATA').map((s) => (s.packet as { block: number }).block)
    expect(blocks[65534]).toBe(65535)
    expect(blocks[65535]).toBe(0)
    expect(blocks[65536]).toBe(1)
  }, 60_000)

  it('never answers a duplicate ACK (Sorcerer’s Apprentice)', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    t.net.toTransfer(DEVICE, encode.ack(1))
    await flush()
    const before = t.net.sent.length
    t.net.toTransfer(DEVICE, encode.ack(1))
    t.net.toTransfer(DEVICE, encode.ack(1))
    await flush()
    expect(t.net.sent.length).toBe(before)
  })

  it('does not retransmit before the peer is verified; one reply per request received', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    expect(t.net.sent).toHaveLength(1)
    await t.clock.advance(9_000)
    expect(t.net.sent).toHaveLength(1)
    // The client asks again: exactly one more packet.
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    expect(t.net.sent).toHaveLength(2)
    // Never verified: given up quietly, reported as a refusal (not a transfer row).
    await t.clock.advance(11_000)
    expect(t.engine.active).toBe(0)
    expect(t.events).toContainEqual(expect.objectContaining({ t: 'refused', why: 'no reply from the device' }))
    expect(t.events.some((e) => e.t === 'transfer')).toBe(false)
  })

  it('a replayed request is rate-limited and capped: no DATA 1 flood from forged RRQs', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    // 1,000 copies of the same RRQ in one second: the per-client bucket (4/s) lets 4 through.
    for (let i = 0; i < 1000; i++) t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    expect(t.net.sent.length).toBeLessThanOrEqual(4)
    expect(t.engine.rateDrops).toBeGreaterThanOrEqual(996)
    // Over many seconds, still never more than the first packet plus 5 repeats.
    for (let s = 0; s < 8; s++) {
      await t.clock.advance(1000)
      for (let i = 0; i < 50; i++) t.engine.onRequest(rrq('f.bin'), DEVICE)
      await flush()
    }
    expect(t.net.sent.filter((x) => x.packet.op === 'DATA')).toHaveLength(6)
  })

  it('retransmits a verified peer at most 5 times, then times out', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    t.net.toTransfer(DEVICE, encode.ack(1))
    await flush()
    const before = t.net.sent.length
    await t.clock.advance(60_000)
    const resent = t.net.sent.slice(before)
    expect(resent.filter((s) => s.packet.op === 'DATA')).toHaveLength(5)
    expect(resent[resent.length - 1]!.packet).toMatchObject({ op: 'ERROR', message: 'Timed out' })
    expect(t.events).toContainEqual(expect.objectContaining({ t: 'transfer', state: 'timeout' }))
  })

  it('aborts when the file shrinks under it, never padding or serving past the size', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    t.files.truncateAt = 700
    await readAll(t, 'f.bin')
    expect(t.events).toContainEqual(expect.objectContaining({ t: 'transfer', state: 'error', error: 'the file changed while it was being sent' }))
    const served = t.net.sent.filter((s) => s.packet.op === 'DATA').reduce((n, s) => n + (s.packet as { data: Uint8Array }).data.length, 0)
    expect(served).toBe(512)
  })

  it('refuses a missing file, netascii, bad options and busy, from the request socket', async () => {
    const t = setup({ limits: { maxTransfers: 1 } })
    t.files.files.set('a.bin', bytes(2000))
    t.engine.onRequest(rrq('nope.bin'), DEVICE)
    t.engine.onRequest(rrq('a.bin', {}, 'netascii'), DEVICE)
    t.engine.onRequest(rrq('a.bin', { blksize: 2 }), DEVICE)
    await flush()
    t.engine.onRequest(rrq('a.bin'), { ...DEVICE, port: 50010 })
    await flush()
    await t.clock.advance(300)
    t.engine.onRequest(rrq('a.bin'), { ...DEVICE, port: 50011 })
    await flush()
    const errs = t.net.sent.filter((s) => s.from === 'request').map((s) => s.packet)
    expect(errs).toEqual([
      { op: 'ERROR', code: 0, message: 'Only binary (octet) transfers are supported' },
      { op: 'ERROR', code: 8, message: 'Option negotiation failed' },
      { op: 'ERROR', code: 1, message: 'File not found' },
      { op: 'ERROR', code: 0, message: 'Server busy, try again' }
    ])
    expect(t.events.filter((e) => e.t === 'refused').map((e) => (e as { why: string }).why).sort()).toEqual(['busy', 'invalid blksize', 'not found', 'not octet mode'])
  })

  it('answers malformed packets at most once per second per source', async () => {
    const t = setup()
    for (let i = 0; i < 20; i++) t.engine.onRequest(Uint8Array.of(0, 9, 1, 2), DEVICE)
    expect(t.net.sent).toHaveLength(1)
    expect(t.net.sent[0]!.packet).toMatchObject({ op: 'ERROR', code: 4 })
    await t.clock.advance(1000)
    t.engine.onRequest(encode.ack(3), DEVICE)
    expect(t.net.sent).toHaveLength(2)
    // An ERROR to the listening socket is never answered.
    t.engine.onRequest(encode.error(0, 'x'), DEVICE)
    await t.clock.advance(1000)
    t.engine.onRequest(encode.error(0, 'x'), DEVICE)
    expect(t.net.sent).toHaveLength(2)
  })

  it('a peer ERROR aborts the transfer with its text sanitised', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    t.net.toTransfer(DEVICE, encode.ack(1))
    await flush()
    const raw = Uint8Array.from([0, 5, 0, 0, ...Array.from('disk\x1b[31m full\u0085', (c) => c.charCodeAt(0) & 0xff), 0])
    t.net.toTransfer(DEVICE, raw)
    await flush()
    const ev = t.events.find((e) => e.t === 'transfer' && e.state === 'error') as { error: string }
    expect(ev.error).toBe('the device sent an error: disk?[31m full?')
  })
})

describe('TFTP engine: the gate', () => {
  it('drops non-allowlisted sources before parsing and sends them nothing', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(2000))
    t.engine.onRequest(rrq('f.bin'), OTHER)
    t.engine.onRequest(Uint8Array.of(0, 9), OTHER)
    t.engine.onRequest(rrq('f.bin'), { address: 'fe80::1%eth0', port: 1 })
    await flush()
    expect(t.net.sent).toEqual([])
    expect(t.files.opened).toEqual([])
    expect(t.engine.drops()).toMatchObject({ packets: 3, distinct: 1, sources: [{ address: '10.0.0.66', count: 2 }] })
  })

  it('accepts IPv4-mapped spellings of an allowed address', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(10))
    t.engine.onRequest(rrq('f.bin'), { address: '::ffff:10.0.0.9', port: 50001 })
    await flush()
    expect(t.net.sent).toHaveLength(1)
  })

  it('drops datagrams from another source on a transfer socket silently (no ERROR 5)', async () => {
    const t = setup({ allow: [DEVICE.address, '10.0.0.10'] })
    t.files.files.set('f.bin', bytes(2000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    const id = t.net.sent[0]!.from
    const before = t.net.sent.length
    t.net.toSocket(id, OTHER, encode.ack(1))
    t.net.toSocket(id, { address: '10.0.0.10', port: DEVICE.port }, encode.ack(1))
    t.net.toSocket(id, { ...DEVICE, port: 1 }, encode.ack(1))
    await flush()
    expect(t.net.sent.length).toBe(before)
    expect(t.engine.active).toBe(1)
  })

  it('keeps the dropped-source table bounded under 10,000 sources', () => {
    const t = setup()
    for (let i = 0; i < 10_000; i++) t.engine.onRequest(rrq('x'), { address: `11.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, port: 1 })
    const d = t.engine.drops()
    expect(d.packets).toBe(10_000)
    expect(d.sources).toHaveLength(8)
    expect(d.distinct).toBe(1024)
    expect(d.overflow).toBe(true)
  })

  it('rate-limits new requests and datagrams, counting the excess', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(10))
    for (let i = 0; i < 50; i++) t.engine.onRequest(rrq('f.bin'), { ...DEVICE, port: 40000 + i })
    await flush()
    // 4 per second per client.
    expect(t.net.sent.length).toBeLessThanOrEqual(4)
    expect(t.engine.rateDrops).toBeGreaterThanOrEqual(46)
  })
})

describe('TFTP engine: writes', () => {
  it('refuses writes when receiving is off', async () => {
    const t = setup()
    t.engine.onRequest(wrq('crash.txt'), DEVICE)
    await flush()
    expect(t.net.sent[0]!.packet).toMatchObject({ op: 'ERROR', code: 2 })
  })

  it('receives a file, re-ACKs a duplicate block without writing it twice', async () => {
    const t = setup({ receive: true })
    t.engine.onRequest(wrq('crash.txt'), DEVICE)
    await flush()
    expect(t.net.sent[0]!.packet).toEqual({ op: 'ACK', block: 0 })
    const a = bytes(512, 1)
    const b = bytes(100, 2)
    t.net.toTransfer(DEVICE, encode.data(1, a))
    await flush()
    t.net.toTransfer(DEVICE, encode.data(1, a))
    await flush()
    t.net.toTransfer(DEVICE, encode.data(2, b))
    await flush()
    expect(t.files.files.get('crash.txt')).toEqual(Uint8Array.from([...a, ...b]))
    expect(t.events).toContainEqual(expect.objectContaining({ t: 'transfer', dir: 'put', state: 'done', bytes: 612 }))
    // A duplicate final block (our last ACK was lost) is ACKed again while the socket dallies.
    const before = t.net.sent.length
    t.net.toTransfer(DEVICE, encode.data(2, b))
    expect(t.net.sent.length).toBe(before + 1)
  })

  it('accepts rollover to 0 and to 1 on upload', async () => {
    for (const rollTo of [0, 1]) {
      const t = setup({ receive: true, limits: { fileBytes: 1e12, runBytes: 1e12 } })
      t.engine.onRequest(wrq('big.bin', { blksize: 8 }), DEVICE)
      await flush()
      expect(t.net.sent[0]!.packet).toEqual({ op: 'OACK', options: { blksize: '8' } })
      const chunk = new Uint8Array(8)
      for (let i = 1; i <= 65_537; i++) {
        const wire = i <= 65535 ? i : rollTo === 0 ? i & 0xffff : ((i - 1) % 65535) + 1
        t.net.toTransfer(DEVICE, encode.data(wire, chunk))
        // A real client waits for the ACK before the next block.
        await new Promise((r) => setImmediate(r))
      }
      t.net.toTransfer(DEVICE, encode.data(rollTo === 0 ? 2 : 3, new Uint8Array(1)))
      await flush()
      expect(t.files.files.get('big.bin')?.length, `rollover to ${rollTo}`).toBe(65_537 * 8 + 1)
    }
  }, 60_000)

  it('refuses a tsize over the cap before ACK 0, and enforces a lying tsize as data arrives', async () => {
    const t = setup({ receive: true, limits: { fileBytes: 1000 } })
    t.engine.onRequest(wrq('big.bin', { tsize: 5000 }), DEVICE)
    await flush()
    expect(t.net.sent[0]!.packet).toMatchObject({ op: 'ERROR', code: 3 })
    t.engine.onRequest(wrq('liar.bin', { tsize: 10 }), { ...DEVICE, port: 50100 })
    await flush()
    const from = { ...DEVICE, port: 50100 }
    t.net.toTransfer(from, encode.data(1, new Uint8Array(512)))
    await flush()
    t.net.toTransfer(from, encode.data(2, new Uint8Array(512)))
    await flush()
    expect(t.files.files.has('liar.bin')).toBe(false)
    expect(t.files.aborted).toBe(1)
    expect(t.net.sent[t.net.sent.length - 1]!.packet).toMatchObject({ op: 'ERROR', code: 3 })
  })

  it('refuses an existing name, and loses the race cleanly when the name appears before commit', async () => {
    const t = setup({ receive: true })
    t.files.files.set('exists.txt', bytes(1))
    t.engine.onRequest(wrq('exists.txt'), DEVICE)
    await flush()
    expect(t.net.sent[0]!.packet).toMatchObject({ op: 'ERROR', code: 6 })
    t.engine.onRequest(wrq('race.txt'), { ...DEVICE, port: 50200 })
    await flush()
    t.files.files.set('race.txt', bytes(3))
    t.net.toTransfer({ ...DEVICE, port: 50200 }, encode.data(1, bytes(5)))
    await flush()
    expect(t.files.files.get('race.txt')).toEqual(bytes(3))
    expect(t.net.sent[t.net.sent.length - 1]!.packet).toMatchObject({ op: 'ERROR', code: 6 })
  })
})

describe('TFTP engine: wind-down and stop', () => {
  it('wind-down closes the request socket, lets a transfer finish, then reports idle', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(1000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    t.engine.windDown()
    expect(t.net.requestClosed).toBe(true)
    expect(t.events.some((e) => e.t === 'idle')).toBe(false)
    t.net.toTransfer(DEVICE, encode.ack(1))
    await flush()
    t.net.toTransfer(DEVICE, encode.ack(2))
    await flush()
    expect(t.events).toContainEqual({ t: 'idle' })
    expect(t.events).toContainEqual(expect.objectContaining({ t: 'transfer', state: 'done' }))
  })

  it('stop resolves only after the part file of an upload is removed', async () => {
    const t = setup({ receive: true })
    t.engine.onRequest(wrq('crash.txt'), DEVICE)
    await flush()
    t.net.toTransfer(DEVICE, encode.data(1, bytes(512)))
    await flush()
    expect(t.files.partial.has('crash.txt')).toBe(true)
    await t.engine.stop()
    expect(t.files.aborted).toBe(1)
    expect(t.files.partial.has('crash.txt')).toBe(false)
  })

  it('stop cancels verified transfers with an ERROR and closes every socket', async () => {
    const t = setup()
    t.files.files.set('f.bin', bytes(3000))
    t.engine.onRequest(rrq('f.bin'), DEVICE)
    await flush()
    t.net.toTransfer(DEVICE, encode.ack(1))
    await flush()
    await t.engine.stop()
    expect(t.net.sent[t.net.sent.length - 1]!.packet).toMatchObject({ op: 'ERROR', message: 'Server stopped' })
    expect([...t.net.sockets.values()].every((s) => s.closed)).toBe(true)
    expect(t.net.requestClosed).toBe(true)
    expect(t.events).toContainEqual(expect.objectContaining({ state: 'cancelled' }))
  })
})
