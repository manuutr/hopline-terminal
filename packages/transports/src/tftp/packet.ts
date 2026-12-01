/**
 * TFTP packet codec (RFC 1350, 2347, 2348, and 2349 `tsize`). Pure functions over bytes with explicit
 * bounds checks; a decode never throws. Strings are decoded as latin1, so every byte maps to one
 * character and a byte-exact comparison stays exact (the name validator only accepts ASCII).
 */

export const OP = { RRQ: 1, WRQ: 2, DATA: 3, ACK: 4, ERROR: 5, OACK: 6 } as const

export const ERR = {
  UNDEFINED: 0,
  NOT_FOUND: 1,
  ACCESS: 2,
  DISK_FULL: 3,
  ILLEGAL: 4,
  UNKNOWN_TID: 5,
  EXISTS: 6,
  NO_USER: 7,
  OPTION: 8
} as const

/** RFC 2347: a request (with its options) is at most 512 bytes. */
export const MAX_REQUEST = 512

export interface RequestOptions {
  blksize?: number
  tsize?: number
}

export type Packet =
  | { op: 'RRQ' | 'WRQ'; filename: string; mode: string; options: RequestOptions; optionError?: string }
  | { op: 'DATA'; block: number; data: Uint8Array }
  | { op: 'ACK'; block: number }
  | { op: 'ERROR'; code: number; message: string }
  | { op: 'OACK'; options: Record<string, string> }
  | { op: 'malformed'; reason: string }

const latin1 = (b: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!)
  return s
}

const u16 = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!

/** NUL-terminated fields from `start`; null when the last field isn't terminated. */
function fields(b: Uint8Array, start: number): string[] | null {
  const out: string[] = []
  let from = start
  for (let i = start; i < b.length; i++) {
    if (b[i] === 0) {
      out.push(latin1(b.subarray(from, i)))
      from = i + 1
    }
  }
  return from === b.length ? out : null
}

/** A decimal option value (at most 10 digits), or null. */
const decimal = (s: string): number | null => (/^\d{1,10}$/.test(s) ? Number(s) : null)

export function decode(b: Uint8Array): Packet {
  if (b.length < 2) return { op: 'malformed', reason: 'too short' }
  const op = u16(b, 0)
  switch (op) {
    case OP.RRQ:
    case OP.WRQ: {
      if (b.length > MAX_REQUEST) return { op: 'malformed', reason: 'request too long' }
      const f = fields(b, 2)
      if (!f || f.length < 2) return { op: 'malformed', reason: 'unterminated request' }
      const [filename, mode, ...opts] = f as [string, string, ...string[]]
      if (!filename || !mode) return { op: 'malformed', reason: 'empty filename or mode' }
      if (opts.length % 2 !== 0) return { op: 'malformed', reason: 'odd option count' }
      const options: RequestOptions = {}
      const seen = new Set<string>()
      let optionError: string | undefined
      for (let i = 0; i < opts.length; i += 2) {
        const name = opts[i]!.toLowerCase()
        const value = opts[i + 1]!
        if (seen.has(name)) optionError ??= 'duplicate option'
        seen.add(name)
        if (name === 'blksize') {
          const v = decimal(value)
          // RFC 2348: 8–65464.
          if (v === null || v < 8 || v > 65464) optionError ??= 'invalid blksize'
          else options.blksize = v
        } else if (name === 'tsize') {
          const v = decimal(value)
          if (v === null) optionError ??= 'invalid tsize'
          else options.tsize = v
        }
        // Every other option (timeout, windowsize, …) is ignored, as RFC 2347 allows.
      }
      return { op: op === OP.RRQ ? 'RRQ' : 'WRQ', filename, mode, options, ...(optionError ? { optionError } : {}) }
    }
    case OP.DATA:
      if (b.length < 4) return { op: 'malformed', reason: 'short DATA' }
      return { op: 'DATA', block: u16(b, 2), data: b.subarray(4) }
    case OP.ACK:
      if (b.length !== 4) return { op: 'malformed', reason: 'bad ACK length' }
      return { op: 'ACK', block: u16(b, 2) }
    case OP.ERROR: {
      if (b.length < 4) return { op: 'malformed', reason: 'short ERROR' }
      let end = b.indexOf(0, 4)
      if (end < 0) end = b.length
      return { op: 'ERROR', code: u16(b, 2), message: latin1(b.subarray(4, Math.min(end, 4 + 512))) }
    }
    case OP.OACK: {
      const f = fields(b, 2)
      if (!f || f.length % 2 !== 0) return { op: 'malformed', reason: 'bad OACK' }
      const options: Record<string, string> = {}
      for (let i = 0; i < f.length; i += 2) options[f[i]!.toLowerCase()] = f[i + 1]!
      return { op: 'OACK', options }
    }
    default:
      return { op: 'malformed', reason: 'unknown opcode' }
  }
}

const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0) & 0xff)

function packet(op: number, body: number[]): Uint8Array {
  return Uint8Array.from([op >> 8, op & 0xff, ...body])
}

const strings = (parts: string[]): number[] => parts.flatMap((p) => [...ascii(p), 0])

export const encode = {
  request(op: 'RRQ' | 'WRQ', filename: string, mode = 'octet', options: Record<string, string | number> = {}): Uint8Array {
    return packet(op === 'RRQ' ? OP.RRQ : OP.WRQ, strings([filename, mode, ...Object.entries(options).flatMap(([k, v]) => [k, String(v)])]))
  },
  data(block: number, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(4 + data.length)
    out[1] = OP.DATA
    out[2] = (block >> 8) & 0xff
    out[3] = block & 0xff
    out.set(data, 4)
    return out
  },
  ack(block: number): Uint8Array {
    return Uint8Array.of(0, OP.ACK, (block >> 8) & 0xff, block & 0xff)
  },
  error(code: number, message: string): Uint8Array {
    return packet(OP.ERROR, [(code >> 8) & 0xff, code & 0xff, ...strings([wireText(message)])])
  },
  oack(options: Record<string, string | number>): Uint8Array {
    return packet(OP.OACK, strings(Object.entries(options).flatMap(([k, v]) => [k, String(v)])))
  }
}

/**
 * Text from the wire (a file name, a peer's ERROR message) made safe to show, store and export:
 * every byte outside printable ASCII becomes `?`, then it is cut to `max` characters.
 */
export function wireText(s: string, max = 120): string {
  return s.replace(/[^\x20-\x7e]/g, '?').slice(0, max)
}
