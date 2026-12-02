import { createHash } from 'node:crypto'
import { IMAGE_LIMITS, MAX_IMAGE_BASE64, type AgentImage, type ImageMediaType } from '@shared/images'
import type { Part } from './types'

export type ImagePart = Extract<Part, { type: 'image' }>

/** An image main will not send: the message says why, for the user. */
export class ImageRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageRefused'
  }
}

const u16be = (b: Buffer, o: number) => b.readUInt16BE(o)
const u16le = (b: Buffer, o: number) => b.readUInt16LE(o)
const u24le = (b: Buffer, o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16)

/** The type and pixel size the bytes themselves say, from the magic bytes and the header. Null: not an image we take. */
export function sniffImage(b: Buffer): { mediaType: ImageMediaType; width: number; height: number } | null {
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString('latin1', 12, 16) === 'IHDR') {
    return { mediaType: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  }
  if (b.length >= 10 && (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a')) {
    return { mediaType: 'image/gif', width: u16le(b, 6), height: u16le(b, 8) }
  }
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = b.toString('latin1', 12, 16)
    if (chunk === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { mediaType: 'image/webp', width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff }
    if (chunk === 'VP8L' && b[20] === 0x2f) {
      const [b0, b1, b2, b3] = [b[21]!, b[22]!, b[23]!, b[24]!]
      return { mediaType: 'image/webp', width: 1 + (b0 | ((b1 & 0x3f) << 8)), height: 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) }
    }
    if (chunk === 'VP8X') return { mediaType: 'image/webp', width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) }
    return null
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // Walk the segments to the first start-of-frame marker (not DHT C4, JPG C8 or DAC CC).
    let o = 2
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null
      const marker = b[o + 1]!
      if (marker === 0xff) { o++; continue }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue }
      if (marker === 0xd9 || marker === 0xda) return null
      const len = u16be(b, o + 2)
      if (len < 2) return null
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mediaType: 'image/jpeg', width: u16be(b, o + 7), height: u16be(b, o + 5) }
      }
      o += 2 + len
    }
    return null
  }
  return null
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * Check one image from the renderer before it goes into a conversation: canonical base64, the
 * magic bytes match the declared type, the size and the pixel dimensions (read from the header,
 * never taken from the renderer) are within the limits. Returns the image part with its SHA-256.
 */
export function checkImage(img: AgentImage): ImagePart {
  const data = typeof img?.data === 'string' ? img.data : ''
  if (!data || data.length > MAX_IMAGE_BASE64 || data.length % 4 !== 0 || !BASE64.test(data)) throw new ImageRefused('An attached image is not valid base64 or is larger than 2 MB. Attach it again.')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.toString('base64') !== data) throw new ImageRefused('An attached image is not valid base64. Attach it again.')
  if (bytes.length > IMAGE_LIMITS.maxBytes) throw new ImageRefused('An attached image is larger than 2 MB. Attach a smaller one.')
  const sniffed = sniffImage(bytes)
  if (!sniffed) throw new ImageRefused('An attached file is not a PNG, JPEG, WebP or GIF image.')
  if (sniffed.mediaType !== img.mediaType) throw new ImageRefused(`An attached image says it is ${String(img.mediaType).slice(0, 20)}, but its bytes are ${sniffed.mediaType}. Attach it again.`)
  const { width, height } = sniffed
  if (!width || !height || width > IMAGE_LIMITS.maxSide || height > IMAGE_LIMITS.maxSide) throw new ImageRefused(`An attached image is ${width}x${height} px; at most ${IMAGE_LIMITS.maxSide} px on the long side is sent. Attach it again.`)
  return { type: 'image', mediaType: sniffed.mediaType, data, width, height, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** Check a message's images: at most IMAGE_LIMITS.perMessage, each as checkImage. */
export function checkImages(images: readonly AgentImage[] | undefined): ImagePart[] {
  if (!images?.length) return []
  if (images.length > IMAGE_LIMITS.perMessage) throw new ImageRefused(`At most ${IMAGE_LIMITS.perMessage} images can be sent with one message.`)
  return images.map(checkImage)
}

/** Bytes an image part decodes to (for the egress placeholder). */
export const imageBytes = (p: ImagePart): number => Math.floor((p.data.length * 3) / 4) - (p.data.endsWith('==') ? 2 : p.data.endsWith('=') ? 1 : 0)

/** What the egress log stores in place of an image's bytes. */
export const imagePlaceholder = (p: ImagePart) => ({ image: { mediaType: p.mediaType, width: p.width, height: p.height, bytes: imageBytes(p), sha256: p.sha256 } })

/** `data:<type>;base64,<data>`: the form OpenAI takes. */
export const dataUrl = (p: ImagePart): string => `data:${p.mediaType};base64,${p.data}`
