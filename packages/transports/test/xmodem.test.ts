import { describe, expect, it } from 'vitest'
import {
  ACK,
  ByteQueue,
  CAN,
  CRC_REQUEST,
  EOT,
  ModemError,
  NAK,
  SOH,
  STX,
  SUB,
  checksum8,
  crc16,
  frameBlock,
  parseYmodemHeader,
  receiveFile,
  sendFile,
  ymodemHeader,
  type ModemIO,
  type ModemReceiveVariant,
  type ModemSendVariant,
  type ModemSource
} from '../src/xmodem'

/** Short timeouts so failure paths run in milliseconds. */
const FAST = { start: 1500, ack: 400, ask: 60, askTries: 25, byte: 80, quiet: 40 }

const source = (data: Uint8Array): ModemSource => {
  let pos = 0
  return {
    size: data.length,
    read: async (max) => {
      // Odd read sizes on purpose: the engine must assemble blocks across short reads.
      const n = Math.min(max, 333, data.length - pos)
      const out = data.subarray(pos, pos + n)
      pos += n
      return out
    }
  }
}

/** Bytes every value appears in, with the Telnet- and terminal-hostile ones in runs. */
function testFile(len: number): Uint8Array {
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = (i * 7 + (i >> 8)) & 0xff
  const hostile = [0xff, 0xff, 0x0d, 0x00, 0x0d, 0x0a, SUB, CAN, CAN, 0xff, 0x0d]
  for (let i = 0; i + hostile.length < len; i += 97) out.set(hostile, i)
  return out
}

/** Two engines wired back to back; `tamper` sees (and may change) each chunk going to the receiver. */
function link(tamper?: (chunk: Uint8Array, n: number) => Uint8Array | null) {
  const toRx = new ByteQueue()
  const toTx = new ByteQueue()
  let n = 0
  const txWire: number[] = []
  const rxWire: number[] = []
  const tx: ModemIO = {
    input: toTx,
    write: (d) => {
      txWire.push(...d)
      const out = tamper ? tamper(Uint8Array.from(d), n++) : d
      // Delivered on a later turn, like a real link.
      if (out) setTimeout(() => toRx.push(out), 0)
    }
  }
  const rx: ModemIO = {
    input: toRx,
    write: (d) => {
      rxWire.push(...d)
      setTimeout(() => toTx.push(Uint8Array.from(d)), 0)
    }
  }
  return { tx, rx, txWire, rxWire }
}

async function roundTrip(sendV: ModemSendVariant, recvV: ModemReceiveVariant, data: Uint8Array, tamper?: (c: Uint8Array, n: number) => Uint8Array | null) {
  const { tx, rx, txWire, rxWire } = link(tamper)
  const got: number[] = []
  const headers: { name: string; size?: number }[] = []
  const [sent, recv] = await Promise.all([
    sendFile(tx, { variant: sendV, source: source(data), name: 'c2900-universalk9.bin', timeouts: FAST }),
    receiveFile(rx, { variant: recvV, sink: { begin: (h) => void headers.push(h), write: (d) => void got.push(...d) }, maxBytes: 1 << 20, timeouts: FAST })
  ])
  return { sent, recv, got: Uint8Array.from(got), headers, txWire, rxWire }
}

describe('checks', () => {
  it('CRC-16/XMODEM vectors', () => {
    const ascii = (s: string) => new TextEncoder().encode(s)
    expect(crc16(ascii('123456789'))).toBe(0x31c3)
    expect(crc16(new Uint8Array(0))).toBe(0)
    expect(crc16(ascii('A'))).toBe(0x58e5)
    expect(crc16(new Uint8Array(128))).toBe(0)
    expect(crc16(new Uint8Array(128).fill(0xff))).toBe(0xeda9)
  })

  it('8-bit checksum vectors', () => {
    expect(checksum8(Uint8Array.of(1, 2, 3))).toBe(6)
    expect(checksum8(new Uint8Array(128).fill(0xff))).toBe(0x80)
    expect(checksum8(new Uint8Array(128).fill(SUB))).toBe(0x00)
  })

  it('frames blocks exactly as the spec lays them out', () => {
    const data = new Uint8Array(128).fill(SUB)
    data.set([0x48, 0x69])
    const sum = frameBlock(1, data, false)
    expect([...sum.subarray(0, 5)]).toEqual([SOH, 0x01, 0xfe, 0x48, 0x69])
    expect(sum.length).toBe(132)
    expect(sum[131]).toBe(checksum8(data))
    const crc = frameBlock(0x100 + 7, new Uint8Array(1024), true)
    expect([...crc.subarray(0, 3)]).toEqual([STX, 7, 0xf8])
    expect(crc.length).toBe(1029)
    expect([crc[1027], crc[1028]]).toEqual([0, 0])
    const one = frameBlock(2, new Uint8Array(128).fill(0xff), true)
    expect([one[131], one[132]]).toEqual([0xed, 0xa9])
  })

  it('YMODEM block 0: name NUL size, base name only, end of batch is all NUL', () => {
    const h = ymodemHeader('/home/me/images/c2900 image.bin', 4096)
    expect(h.length).toBe(128)
    expect(new TextDecoder().decode(h.subarray(0, 25))).toBe('c2900_image.bin\u00004096\u0000\u0000\u0000\u0000\u0000')
    expect(parseYmodemHeader(h)).toEqual({ name: 'c2900_image.bin', size: 4096 })
    expect(ymodemHeader('', 0)).toEqual(new Uint8Array(128))
    expect(parseYmodemHeader(new Uint8Array(128))).toEqual({ name: '' })
    expect(ymodemHeader('x'.repeat(200), 1).length).toBe(1024)
    // lrzsz adds mtime and mode after the size.
    expect(parseYmodemHeader(new TextEncoder().encode('a.txt\u000012 14000000000 100644\u0000'))).toEqual({ name: 'a.txt', size: 12 })
    expect(parseYmodemHeader(new TextEncoder().encode('../../etc/x\u0000\u0000'))).toEqual({ name: '../../etc/x' })
  })
})

describe('ByteQueue', () => {
  it('drain hands back the rest, across chunks', async () => {
    const q = new ByteQueue()
    q.push(Uint8Array.of(1, 2, 3))
    q.push(Uint8Array.of(4))
    expect(await q.read(5)).toBe(1)
    expect([...q.drain()]).toEqual([2, 3, 4])
    expect(q.length).toBe(0)
  })

  it('reads across chunks, times out, and rejects on abort', async () => {
    const q = new ByteQueue()
    q.push(Uint8Array.of(1, 2))
    q.push(Uint8Array.of(3))
    expect([await q.read(10), await q.read(10), await q.read(10)]).toEqual([1, 2, 3])
    expect(await q.read(5)).toBeNull()
    setTimeout(() => q.push(Uint8Array.of(9)), 5)
    expect(await q.read(500)).toBe(9)
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 5)
    await expect(q.read(5000, ac.signal)).rejects.toMatchObject({ code: 'cancelled' })
  })
})

describe('sender against receiver', () => {
  const sizes = [1, 127, 128, 129, 1023, 1024, 1025, 5000]
  for (const len of sizes) {
    it(`XMODEM-1K → XMODEM receive, ${len} bytes (SUB padded to a block)`, async () => {
      const data = testFile(len)
      const r = await roundTrip('xmodem-1k', 'xmodem', data)
      expect(r.got.subarray(0, len)).toEqual(data)
      expect(r.got.length % 128).toBe(0)
      expect([...r.got.subarray(len)].every((b) => b === SUB)).toBe(true)
      expect(r.sent.bytes).toBe(len)
      expect(r.recv.retries).toBe(0)
    })
    it(`YMODEM, ${len} bytes (cut to the announced size)`, async () => {
      const data = testFile(len)
      const r = await roundTrip('ymodem', 'ymodem', data)
      expect(r.got).toEqual(data)
      expect(r.headers).toEqual([{ name: 'c2900-universalk9.bin', size: len }])
      expect(r.recv).toMatchObject({ name: 'c2900-universalk9.bin', size: len, bytes: len })
      expect(r.recv.moreFiles).toBeUndefined()
    })
  }

  it('XMODEM (128) with a CRC receiver uses SOH blocks and CRC', async () => {
    const data = testFile(300)
    const r = await roundTrip('xmodem', 'xmodem', data)
    expect(r.got.subarray(0, 300)).toEqual(data)
    expect(r.txWire[0]).toBe(SOH)
    expect(r.rxWire[0]).toBe(CRC_REQUEST)
    expect(r.got.length).toBe(384)
  })

  it('the 1K sender sends the short tail as a 128-byte block', async () => {
    const r = await roundTrip('xmodem-1k', 'xmodem', testFile(1100))
    expect(r.txWire[0]).toBe(STX)
    expect(r.txWire[1029]).toBe(SOH)
    expect(r.got.length).toBe(1024 + 128)
  })

  it('more than 255 blocks: the block number wraps', async () => {
    const data = testFile(300 * 128 + 5)
    const r = await roundTrip('xmodem', 'xmodem', data)
    expect(r.got.subarray(0, data.length)).toEqual(data)
    expect(r.recv.blocks).toBe(301)
    // 301 lock-step blocks: well under a second locally, but over 5 s on a hosted Windows runner.
  }, 30_000)

  it('an empty file: EOT straight away (YMODEM still sends block 0 with size 0)', async () => {
    const r = await roundTrip('ymodem', 'ymodem', new Uint8Array(0))
    expect(r.got.length).toBe(0)
    expect(r.recv).toMatchObject({ size: 0, bytes: 0 })
  })
})

describe('checksum receivers and senders', () => {
  /** A minimal original-XMODEM receiver: NAK to start, checksum blocks, ACK each. */
  async function checksumReceiver(io: ModemIO): Promise<number[]> {
    const out: number[] = []
    io.write(Uint8Array.of(NAK))
    for (;;) {
      const b = await io.input.read(2000)
      if (b === EOT) {
        io.write(Uint8Array.of(ACK))
        return out
      }
      expect(b).toBe(SOH)
      const rest: number[] = []
      for (let i = 0; i < 131; i++) rest.push((await io.input.read(500))!)
      const data = Uint8Array.from(rest.slice(2, 130))
      expect(rest[130]).toBe(checksum8(data))
      out.push(...data)
      io.write(Uint8Array.of(ACK))
    }
  }

  it('XMODEM sender answers a NAK receiver with checksum blocks; 1K falls back to 128', async () => {
    for (const v of ['xmodem', 'xmodem-1k'] as const) {
      const { tx, rx } = link()
      const data = testFile(700)
      const [, got] = await Promise.all([sendFile(tx, { variant: v, source: source(data), timeouts: FAST }), checksumReceiver(rx)])
      expect(Uint8Array.from(got).subarray(0, 700)).toEqual(data)
      expect(got.length).toBe(768)
    }
  })

  it('YMODEM sender refuses a checksum-only receiver', async () => {
    const { tx, rx } = link()
    const p = sendFile(tx, { variant: 'ymodem', source: source(testFile(10)), timeouts: FAST })
    rx.write(Uint8Array.of(NAK))
    await expect(p).rejects.toMatchObject({ code: 'protocol' })
  })

  it('XMODEM receiver falls back to checksum after three unanswered Cs', async () => {
    const q = new ByteQueue()
    const wrote: number[] = []
    const data = new Uint8Array(128).fill(0x41)
    const io: ModemIO = {
      input: q,
      write: (d) => {
        wrote.push(...d)
        // The old sender only wakes up on NAK.
        if (d[0] === NAK && d.length === 1 && wrote.filter((x) => x === NAK).length === 1) {
          setTimeout(() => {
            q.push(frameBlock(1, data, false))
            setTimeout(() => q.push(Uint8Array.of(EOT)), 20)
          }, 0)
        }
      }
    }
    const got: number[] = []
    const r = await receiveFile(io, { variant: 'xmodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1000, timeouts: FAST })
    expect(wrote.slice(0, 4)).toEqual([CRC_REQUEST, CRC_REQUEST, CRC_REQUEST, NAK])
    expect(Uint8Array.from(got)).toEqual(data)
    expect(r.blocks).toBe(1)
  })
})

describe('line errors', () => {
  it('a corrupted block is NAKed and sent again', async () => {
    const data = testFile(2000)
    const r = await roundTrip('xmodem-1k', 'xmodem', data, (c, n) => {
      if (n === 1 && c.length > 100) {
        const bad = Uint8Array.from(c)
        bad[50] = bad[50]! ^ 0x10
        return bad
      }
      return c
    })
    expect(r.got.subarray(0, 2000)).toEqual(data)
    expect(r.recv.retries).toBe(1)
    expect(r.sent.retries).toBe(1)
    expect(r.rxWire).toContain(NAK)
  })

  it('a block lost on the wire times out and is sent again', async () => {
    const data = testFile(500)
    const r = await roundTrip('xmodem', 'xmodem', data, (c, n) => (n === 2 ? null : c))
    expect(r.got.subarray(0, 500)).toEqual(data)
    expect(r.sent.retries).toBeGreaterThanOrEqual(1)
  })

  it('a lost ACK makes the sender repeat a block, which the receiver acknowledges and drops', async () => {
    const { tx, rx } = link()
    let dropped = false
    const realWrite = rx.write
    rx.write = (d) => {
      if (!dropped && d.length === 1 && d[0] === ACK) {
        dropped = true
        return
      }
      realWrite(d)
    }
    const data = testFile(600)
    const got: number[] = []
    const [sent] = await Promise.all([
      sendFile(tx, { variant: 'xmodem', source: source(data), timeouts: FAST }),
      receiveFile(rx, { variant: 'xmodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1 << 20, timeouts: FAST })
    ])
    expect(Uint8Array.from(got).subarray(0, 600)).toEqual(data)
    expect(got.length).toBe(640)
    // The sender's ACK timeout and the receiver's block timeout race: one or two resends.
    expect(sent.retries).toBeGreaterThanOrEqual(1)
  })

  it('start requests still in flight when block 1 goes out are not NAKs (no duplicate, no ACK skew)', async () => {
    const q = new ByteQueue()
    const blocks: number[] = []
    const io: ModemIO = {
      input: q,
      write: (d) => {
        // A receiver that ACKs each block once.
        if (d[0] === SOH || d[0] === STX) {
          blocks.push(d[1]!)
          setTimeout(() => q.push(Uint8Array.of(ACK)), 0)
        } else if (d[0] === EOT) setTimeout(() => q.push(Uint8Array.of(ACK)), 0)
      }
    }
    // Three Cs already queued: the device asked again while the sender was getting ready.
    q.push(Uint8Array.of(CRC_REQUEST, CRC_REQUEST, CRC_REQUEST))
    const p = await sendFile(io, { variant: 'xmodem-1k', source: source(testFile(3 * 1024)), timeouts: FAST })
    expect(blocks).toEqual([1, 2, 3])
    expect(p.retries).toBe(0)
  })

  it('YMODEM with a receiver that asks very fast: exact file, no retries', async () => {
    const { tx, rx } = link()
    const data = testFile(5 * 1024 + 77)
    const got: number[] = []
    const recv = receiveFile(rx, { variant: 'ymodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1 << 20, timeouts: { ...FAST, ask: 2, askTries: 500 } })
    await new Promise((r) => setTimeout(r, 15))
    const [sent] = await Promise.all([sendFile(tx, { variant: 'ymodem', name: 'f', source: source(data), timeouts: FAST }), recv])
    expect(Uint8Array.from(got)).toEqual(data)
    expect(sent.retries).toBe(0)
  })

  it('YMODEM end of batch is short: a sender whose receiver stops answering after EOT still succeeds quickly', async () => {
    const q = new ByteQueue()
    const io: ModemIO = {
      input: q,
      write: (d) => {
        // A receiver that ACKs everything, then prints text with a capital C and goes quiet.
        if (d[0] === EOT) setTimeout(() => q.push(Uint8Array.of(ACK, ...new TextEncoder().encode('Download Complete!'))), 0)
        else if (d[0] === SOH || d[0] === STX) setTimeout(() => q.push(Uint8Array.of(ACK, ...(d[1] === 0 && d[3] !== 0 ? [CRC_REQUEST] : []))), 0)
      }
    }
    q.push(Uint8Array.of(CRC_REQUEST))
    const t0 = Date.now()
    const p = await sendFile(io, { variant: 'ymodem', name: 'a', source: source(testFile(300)), timeouts: { ...FAST, ack: 10_000 } })
    expect(p.bytes).toBe(300)
    expect(Date.now() - t0).toBeLessThan(8_000)
  }, 15_000)

  it('noise before the first block (prompt text, echo) is skipped by both sides', async () => {
    const { tx, rx } = link()
    rx.input.push(new TextEncoder().encode('xmodem -c flash:x\r\nReady to receive file...\r\n'))
    const data = testFile(256)
    const got: number[] = []
    await Promise.all([
      sendFile(tx, { variant: 'xmodem', source: source(data), timeouts: FAST }),
      receiveFile(rx, { variant: 'xmodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1 << 20, timeouts: FAST })
    ])
    expect(Uint8Array.from(got)).toEqual(data)
  })

  it('gives up after 10 retries of one block and sends CAN CAN', async () => {
    const q = new ByteQueue()
    const wrote: Uint8Array[] = []
    const io: ModemIO = {
      input: q,
      write: (d) => {
        wrote.push(Uint8Array.from(d))
        if (d[0] === SOH) setTimeout(() => q.push(Uint8Array.of(NAK)), 0)
      }
    }
    q.push(Uint8Array.of(CRC_REQUEST))
    await expect(sendFile(io, { variant: 'xmodem', source: source(testFile(10)), timeouts: FAST })).rejects.toMatchObject({ code: 'retries' })
    expect(wrote.filter((w) => w[0] === SOH)).toHaveLength(11)
    expect([...wrote.at(-1)!]).toEqual([CAN, CAN])
  })

  it('receiver gives up after 10 bad blocks', async () => {
    const q = new ByteQueue()
    const wrote: number[] = []
    const bad = frameBlock(1, new Uint8Array(128), true)
    bad[10] = 1
    const io: ModemIO = {
      input: q,
      write: (d) => {
        wrote.push(...d)
        if (d[0] === CRC_REQUEST || d[0] === NAK) setTimeout(() => q.push(bad), 0)
      }
    }
    await expect(receiveFile(io, { variant: 'xmodem', sink: { write: () => {} }, maxBytes: 1000, timeouts: FAST })).rejects.toBeInstanceOf(ModemError)
    expect(wrote.slice(-2)).toEqual([CAN, CAN])
  })
})

describe('timeouts and cancel', () => {
  it('sender: no NAK or C at all → timeout, CAN CAN', async () => {
    const q = new ByteQueue()
    const wrote: number[] = []
    const t0 = Date.now()
    await expect(sendFile({ input: q, write: (d) => void wrote.push(...d) }, { variant: 'xmodem', source: source(testFile(1)), timeouts: { ...FAST, start: 200 } })).rejects.toMatchObject({ code: 'timeout' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190)
    expect(wrote).toEqual([CAN, CAN])
  })

  it('receiver: a sender that never starts → timeout after the asks', async () => {
    const q = new ByteQueue()
    const wrote: number[] = []
    await expect(receiveFile({ input: q, write: (d) => void wrote.push(...d) }, { variant: 'ymodem', sink: { write: () => {} }, maxBytes: 10, timeouts: { ...FAST, askTries: 4 } })).rejects.toMatchObject({ code: 'timeout' })
    expect(wrote).toEqual([CRC_REQUEST, CRC_REQUEST, CRC_REQUEST, CRC_REQUEST, CAN, CAN])
  })

  it('the user aborts mid-transfer: both sides stop, the device gets CAN CAN', async () => {
    const ac = new AbortController()
    const { tx, rx, txWire } = link()
    const data = testFile(64 * 1024)
    const send = sendFile(tx, { variant: 'xmodem', source: source(data), timeouts: FAST, signal: ac.signal, onProgress: (p) => p.blocks === 5 && ac.abort() })
    const recv = receiveFile(rx, { variant: 'xmodem', sink: { write: () => {} }, maxBytes: 1 << 20, timeouts: FAST })
    await expect(send).rejects.toMatchObject({ code: 'cancelled' })
    await expect(recv).rejects.toMatchObject({ code: 'remote-cancel' })
    expect(txWire.slice(-2)).toEqual([CAN, CAN])
  })

  it('the device cancels: CAN CAN ends the send without answering CAN', async () => {
    const q = new ByteQueue()
    const wrote: number[] = []
    q.push(Uint8Array.of(CRC_REQUEST))
    const io: ModemIO = { input: q, write: (d) => (wrote.push(...d), void setTimeout(() => q.push(Uint8Array.of(CAN, CAN)), 0)) }
    await expect(sendFile(io, { variant: 'xmodem', source: source(testFile(10)), timeouts: FAST })).rejects.toMatchObject({ code: 'remote-cancel' })
    expect(wrote.filter((b) => b === CAN)).toHaveLength(0)
  })

  it('one stray CAN is not an abort', async () => {
    const data = testFile(400)
    let once = false
    const r = await roundTrip('xmodem', 'xmodem', data, (c) => {
      if (!once && c[0] === SOH) {
        once = true
        return Uint8Array.from([CAN, ...c])
      }
      return c
    })
    expect(r.got.subarray(0, 400)).toEqual(data)
  })
})

describe('receive limits and hostile headers', () => {
  it('refuses a YMODEM file announced larger than the cap before any data', async () => {
    const { tx, rx } = link()
    const writes: number[] = []
    const [s, r] = await Promise.allSettled([
      sendFile(tx, { variant: 'ymodem', source: source(testFile(5000)), name: 'big.bin', timeouts: FAST }),
      receiveFile(rx, { variant: 'ymodem', sink: { write: (d) => void writes.push(d.length) }, maxBytes: 4096, timeouts: FAST })
    ])
    expect(r).toMatchObject({ status: 'rejected', reason: { code: 'too-large' } })
    expect(s).toMatchObject({ status: 'rejected', reason: { code: 'remote-cancel' } })
    expect(writes).toEqual([])
  })

  it('stops an XMODEM file at the cap', async () => {
    const { tx, rx } = link()
    let got = 0
    const [, r] = await Promise.allSettled([
      sendFile(tx, { variant: 'xmodem', source: source(testFile(5000)), timeouts: FAST }),
      receiveFile(rx, { variant: 'xmodem', sink: { write: (d) => void (got += d.length) }, maxBytes: 1024, timeouts: FAST })
    ])
    expect(r).toMatchObject({ status: 'rejected', reason: { code: 'too-large' } })
    expect(got).toBeLessThanOrEqual(1024)
  })

  it('the sink can refuse a header (begin throws): the device gets CAN CAN', async () => {
    const { tx, rx, rxWire } = link()
    const [s, r] = await Promise.allSettled([
      sendFile(tx, { variant: 'ymodem', source: source(testFile(10)), name: 'x', timeouts: FAST }),
      receiveFile(rx, { variant: 'ymodem', sink: { begin: () => { throw new Error('no folder') }, write: () => {} }, maxBytes: 100, timeouts: FAST })
    ])
    expect(r).toMatchObject({ status: 'rejected', reason: { code: 'io', message: 'no folder' } })
    expect(s.status).toBe('rejected')
    expect(rxWire.slice(-2)).toEqual([CAN, CAN])
  })

  it('a second file in the batch is refused after the first is saved', async () => {
    const q = new ByteQueue()
    const wrote: number[] = []
    const file = new Uint8Array(128).fill(0x42)
    const script: Uint8Array[] = [
      frameBlock(0, ymodemHeader('one.txt', 100), true),
      frameBlock(1, file, true),
      Uint8Array.of(EOT),
      Uint8Array.of(EOT),
      frameBlock(0, ymodemHeader('two.txt', 5), true)
    ]
    const io: ModemIO = {
      input: q,
      write: (d) => {
        wrote.push(...d)
        if (d.length === 1 && (d[0] === CRC_REQUEST || d[0] === ACK || d[0] === NAK)) {
          // Each answer releases the sender's next frame, except the C that follows an ACK of block 0.
          const next = d[0] === CRC_REQUEST && wrote.at(-2) === ACK && script.length === 4 ? null : script.shift()
          if (next) setTimeout(() => q.push(next), 0)
        }
      }
    }
    const got: number[] = []
    const r = await receiveFile(io, { variant: 'ymodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1000, timeouts: FAST })
    expect(got.length).toBe(100)
    expect(r).toMatchObject({ name: 'one.txt', size: 100, moreFiles: true })
    expect(wrote.slice(-2)).toEqual([CAN, CAN])
  })

  it('an out-of-sequence block ends the transfer', async () => {
    const q = new ByteQueue()
    const io: ModemIO = { input: q, write: (d) => d[0] === CRC_REQUEST && void setTimeout(() => q.push(frameBlock(3, new Uint8Array(128), true)), 0) }
    await expect(receiveFile(io, { variant: 'xmodem', sink: { write: () => {} }, maxBytes: 1000, timeouts: FAST })).rejects.toMatchObject({ code: 'protocol' })
  })
})

/**
 * Security review 1.5 M6: Send started while the device is at a CLI prompt. A `C` or NAK inside
 * device text is not a start request, and an ACK byte inside an echo is not an acknowledgement:
 * no data block (file text typed at the prompt) goes out.
 */
describe('sender facing a CLI, not a receiver (review 1.5 M6)', () => {
  const T = { start: 700, ack: 150, ask: 60, askTries: 3, byte: 40 }
  const text = (s: string) => new TextEncoder().encode(s)
  const fileOf = (s: string): ModemSource => source(text(s))
  const dataBlocks = (wire: Uint8Array[]) => wire.filter((w) => (w[0] === SOH || w[0] === STX) && w.length > 100)

  it('prompt text containing C: no block, a timeout', async () => {
    const input = new ByteQueue()
    const wire: Uint8Array[] = []
    const p = sendFile({ input, write: (d) => void wire.push(d) }, { variant: 'xmodem', source: fileOf('configure terminal\r\nno router ospf 1\r\nend\r\n'), timeouts: T })
    input.push(text('\r\n%SYS-5-CONFIG_I: Configured from console by admin\r\nrouter#'))
    await expect(p).rejects.toMatchObject({ code: 'timeout' })
    expect(dataBlocks(wire)).toEqual([])
  })

  it('a NAK (Ctrl-U) or C inside text, or text right after it, starts nothing', async () => {
    for (const noise of [Uint8Array.of(0x61, NAK, 0x62), Uint8Array.of(CRC_REQUEST, 0x6f, 0x6e), text('router#C\r\n'), text('ACCESS-LIST\r\nrouter#')]) {
      const input = new ByteQueue()
      const wire: Uint8Array[] = []
      const p = sendFile({ input, write: (d) => void wire.push(d) }, { variant: 'xmodem-1k', source: fileOf('reload\r\ny\r\n'), timeouts: T, maxRetries: 1 })
      input.push(noise)
      await expect(p).rejects.toMatchObject({ code: 'timeout' })
      expect(dataBlocks(wire)).toEqual([])
    }
  })

  it('YMODEM: "Cisco" does not send block 0', async () => {
    const input = new ByteQueue()
    const wire: Uint8Array[] = []
    const p = sendFile({ input, write: (d) => void wire.push(d) }, { variant: 'ymodem', source: fileOf('reload\r\n'), name: 'a.cfg', timeouts: T, maxRetries: 1 })
    input.push(text('Cisco'))
    await expect(p).rejects.toMatchObject({ code: 'timeout' })
    expect(wire.filter((w) => w[0] === SOH)).toEqual([])
  })

  it('an echoing peer at a prompt: no data block is written', async () => {
    const input = new ByteQueue()
    const wire: Uint8Array[] = []
    // 0x06 in the file: an echoed block used to count as its own ACK and the whole file walked out.
    const file = ('\x7fELF\x06\r\nreload\r\n' + 'z'.repeat(128)).slice(0, 128).repeat(4)
    const echo = (d: Uint8Array) => {
      wire.push(d)
      if (d[0] !== CAN) setTimeout(() => input.push(d.slice()), 0)
    }
    const p = sendFile({ input, write: echo }, { variant: 'xmodem', source: fileOf(file), timeouts: T })
    input.push(text('Console> '))
    await expect(p).rejects.toMatchObject({ code: 'timeout' })
    expect(dataBlocks(wire)).toEqual([])
  })

  it('an echoing peer after a real start request: an echoed 0x06 is no ACK, the send fails and says what it wrote', async () => {
    const input = new ByteQueue()
    const wire: Uint8Array[] = []
    const file = ('\x7fELF\x06\r\n' + 'z'.repeat(128)).slice(0, 128).repeat(4)
    const echo = (d: Uint8Array) => {
      wire.push(d)
      if (d[0] !== CAN) setTimeout(() => input.push(d.slice()), 0)
    }
    const p = sendFile({ input, write: echo }, { variant: 'xmodem', source: fileOf(file), timeouts: T, maxRetries: 2 })
    input.push(Uint8Array.of(CRC_REQUEST))
    const err = await p.catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ModemError)
    expect((err as ModemError).code).toBe('retries')
    // Block 1 only (never block 2): nothing past the first block went out.
    expect(dataBlocks(wire).map((w) => w[1])).toEqual([1, 1, 1])
    expect((err as ModemError).progress).toMatchObject({ blocks: 0, bytes: 0, written: 3 * 133 })
  })

  it('a receiver whose first C follows its banner starts on its next, lone C', async () => {
    const { tx, rx } = link()
    const data = testFile(300)
    const got: number[] = []
    tx.input.push(text('Ready to receive file x.bin. Start the send on your terminal now.\r\nC'))
    const [sent] = await Promise.all([
      sendFile(tx, { variant: 'xmodem', source: source(data), timeouts: FAST }),
      receiveFile(rx, { variant: 'xmodem', sink: { write: (d) => void got.push(...d) }, maxBytes: 1 << 20, timeouts: FAST })
    ])
    expect(Uint8Array.from(got).subarray(0, 300)).toEqual(data)
    expect(sent.written).toBe(3 * 133 + 1)
  })
})
