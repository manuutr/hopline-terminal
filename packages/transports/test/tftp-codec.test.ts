import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalIpv4, formatIpv4, parseIpv4 } from '../src/tftp/addr.ts'
import { nameRefusal, requestedName, TFTP_PART_RE } from '../src/tftp/names.ts'
import { decode, encode, wireText } from '../src/tftp/packet.ts'

describe('TFTP packet codec', () => {
  it('round-trips every packet type', () => {
    expect(decode(encode.request('RRQ', 'c9300.bin', 'octet', { blksize: 1468, tsize: 0 }))).toEqual({ op: 'RRQ', filename: 'c9300.bin', mode: 'octet', options: { blksize: 1468, tsize: 0 } })
    expect(decode(encode.request('WRQ', 'crash.txt'))).toMatchObject({ op: 'WRQ', filename: 'crash.txt', options: {} })
    expect(decode(encode.data(65535, Uint8Array.of(1, 2, 3)))).toMatchObject({ op: 'DATA', block: 65535, data: Uint8Array.of(1, 2, 3) })
    expect(decode(encode.ack(7))).toEqual({ op: 'ACK', block: 7 })
    expect(decode(encode.error(1, 'File not found'))).toEqual({ op: 'ERROR', code: 1, message: 'File not found' })
    expect(decode(encode.oack({ blksize: 1468 }))).toEqual({ op: 'OACK', options: { blksize: '1468' } })
  })

  it('refuses every malformed shape without throwing', () => {
    const bad: [string, Uint8Array][] = [
      ['empty', new Uint8Array()],
      ['one byte', Uint8Array.of(0)],
      ['unknown opcode', Uint8Array.of(0, 9, 0, 0)],
      ['unterminated', Uint8Array.of(0, 1, 97, 0, 111)],
      ['no mode', Uint8Array.of(0, 1, 97, 0)],
      ['empty filename', Uint8Array.of(0, 1, 0, 111, 0)],
      ['odd options', encode.request('RRQ', 'a', 'octet', { blksize: 512 }).slice(0, -6)],
      ['short DATA', Uint8Array.of(0, 3, 0)],
      ['long ACK', Uint8Array.of(0, 4, 0, 1, 0)],
      ['short ACK', Uint8Array.of(0, 4, 0)],
      ['huge request', Uint8Array.from([0, 1, ...new Array(600).fill(97), 0, 111, 0])]
    ]
    for (const [label, b] of bad) expect(decode(b).op, label).toBe('malformed')
  })

  it('flags bad and duplicate options, and ignores unknown ones (timeout included)', () => {
    expect(decode(encode.request('RRQ', 'a', 'octet', { blksize: 7 }))).toMatchObject({ optionError: 'invalid blksize' })
    expect(decode(encode.request('RRQ', 'a', 'octet', { blksize: '12x' }))).toMatchObject({ optionError: 'invalid blksize' })
    expect(decode(encode.request('RRQ', 'a', 'octet', { tsize: -1 }))).toMatchObject({ optionError: 'invalid tsize' })
    const dup = Uint8Array.from([0, 1, 97, 0, 111, 0, ...'blksize'.split('').map((c) => c.charCodeAt(0)), 0, 53, 49, 50, 0, ...'BLKSIZE'.split('').map((c) => c.charCodeAt(0)), 0, 53, 49, 50, 0])
    expect(decode(dup)).toMatchObject({ optionError: 'duplicate option' })
    expect(decode(encode.request('RRQ', 'a', 'octet', { timeout: 5, windowsize: 8 }))).toMatchObject({ options: {}, op: 'RRQ' })
    expect(decode(encode.request('RRQ', 'a', 'octet', { timeout: 5 }))).not.toHaveProperty('optionError')
  })

  it('never throws on random bytes (fuzz)', () => {
    let seed = 42
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    for (let i = 0; i < 20_000; i++) {
      const len = Math.floor(rnd() * 80)
      const b = Uint8Array.from({ length: len }, (_, j) => (j < 2 && rnd() < 0.8 ? [0, 1, 2, 3, 4, 5, 6][Math.floor(rnd() * 7)]! : Math.floor(rnd() * 256)))
      expect(() => decode(b)).not.toThrow()
    }
  })

  it('makes wire text safe to show and store', () => {
    expect(wireText('evil\x1b]0;x\x07\u202e.bin\r\n=cmd')).toBe('evil?]0;x??.bin??=cmd')
    expect(wireText('a'.repeat(300), 128)).toHaveLength(128)
    // An ERROR we send never carries control characters either.
    expect(decode(encode.error(0, 'bad\x00\x1bname'))).toEqual({ op: 'ERROR', code: 0, message: 'bad??name' })
  })
})

describe('TFTP names', () => {
  const accept = ['c9300-universalk9.17.09.04a.SPA.bin', 'config.txt', 'a', 'show tech.txt', 'Image_v2-final.tar', 'x'.repeat(128)]
  const refuse = [
    '', '..', '.', '../x', 'a/../b', '/x/y', 'x/y', '\\x', 'a\\b', 'x:stream', 'C:x', 'C:', 'CON', 'con.txt', 'LPT1.tar.gz', 'COM¹', 'CON.', 'con .txt', 'Nul', 'conin$',
    '.hidden', '.bashrc', 'trailing ', 'trailing.', ' leading', 'x'.repeat(129), 'caf\u00e9.bin', 'evil\u202e.bin', 'tab\there', 'nul\x00byte', 'new\nline',
    'img.bin.hopline-part', 'IMG.BIN.HOPLINE-PART', '.hopline-tftp-0123456789abcdef0123456789abcdef.hopline-part', 'a<b', 'a>b', 'a"b', 'a|b', 'a?b', 'a*b', 'x..y'
  ]
  it('accepts plain names and refuses everything else', () => {
    for (const n of accept) expect(nameRefusal(n), n).toBeNull()
    for (const n of refuse) expect(nameRefusal(n), JSON.stringify(n)).not.toBeNull()
  })

  it('strips exactly one leading slash', () => {
    expect(requestedName('/c9300.bin')).toBe('c9300.bin')
    expect(requestedName('//c9300.bin')).toBe('/c9300.bin')
    expect(nameRefusal(requestedName('//c9300.bin'))).not.toBeNull()
  })

  it('every accepted name stays directly inside the folder, on POSIX and on Windows (property)', () => {
    const alphabet = ['a', 'Z', '0', '.', '/', '\\', ':', ' ', '~', '$', '%', '-', '_', '*', '?', '"', '<', '>', '|', '\x00', '\x1f', '\u00e9', 'C', 'O', 'N']
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    const cases: [typeof posix, string][] = [[posix, '/srv/tftp'], [win32, 'C:\\Users\\me\\Hopline TFTP']]
    let accepted = 0
    for (let i = 0; i < 50_000; i++) {
      const len = 1 + Math.floor(rnd() * 12)
      const name = Array.from({ length: len }, () => alphabet[Math.floor(rnd() * alphabet.length)]!).join('')
      if (nameRefusal(name) !== null) continue
      accepted++
      for (const [p, folder] of cases) {
        const full = p.join(folder, name)
        expect(p.dirname(full), `${name} under ${folder}`).toBe(p.normalize(folder))
        expect(p.basename(full)).toBe(name)
      }
    }
    expect(accepted).toBeGreaterThan(1000)
  })

  it('recognises only its own part files', () => {
    expect(TFTP_PART_RE.test('.hopline-tftp-0123456789abcdef0123456789abcdef.hopline-part')).toBe(true)
    expect(TFTP_PART_RE.test('image.bin.hopline-part')).toBe(false)
    expect(TFTP_PART_RE.test('.hopline-tftp-0123.hopline-part')).toBe(false)
  })
})

describe('canonical IPv4', () => {
  it('parses strict dotted quads only', () => {
    expect(parseIpv4('10.0.0.1')).toBe(0x0a000001)
    for (const bad of ['10.0.0', '10.0.0.01', '010.0.0.1', '256.0.0.1', '0x0a.0.0.1', '10.0.0.1 ', '', '1.2.3.4.5']) expect(parseIpv4(bad), bad).toBeNull()
  })
  it('maps every IPv4-mapped spelling and strips a scope', () => {
    for (const s of ['10.0.0.1', '::ffff:10.0.0.1', '::FFFF:10.0.0.1', '::ffff:a00:1', '0:0:0:0:0:ffff:10.0.0.1', '0000:0000:0000:0000:0000:ffff:0a00:0001', '[::ffff:10.0.0.1]', '10.0.0.1%eth0', '::ffff:10.0.0.1%3']) {
      expect(canonicalIpv4(s), s).toBe(0x0a000001)
    }
    for (const s of ['::1', 'fe80::1', '2001:db8::10.0.0.1', '::10.0.0.1', '::fffe:10.0.0.1', 'host', '']) expect(canonicalIpv4(s), s).toBeNull()
    expect(formatIpv4(0x0a000001)).toBe('10.0.0.1')
  })
})
