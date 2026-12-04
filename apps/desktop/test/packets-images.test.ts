import { randomBytes } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { IMAGES_POLICY_OFF, type AgentImage } from '@shared/images'
import { PacketWorkspace } from '../src/main/packets/workspace'
import type { LlmProvider, TurnRequest } from '../src/main/llm/types'
import type { GuardedRunner } from '../src/main/productivity/runner'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

/** A real PNG of random noise, `w`×`h`. */
function png(w = 64, h = 48): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), randomBytes(w * 3)])))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const img: AgentImage = { mediaType: 'image/png', data: png().toString('base64') }

function workspace(vision: boolean, locked = false) {
  const turns: TurnRequest[] = []
  const provider = {
    id: 'anthropic', capabilities: { vision }, selection: { model: 'test-model' },
    turn: async (req: TurnRequest) => { turns.push(req); return { message: { role: 'assistant', parts: [{ type: 'text', text: 'Frame 2 is NXDOMAIN.' }] } } }
  } as unknown as LlmProvider
  const w = new PacketWorkspace({
    choose: async () => null, saveAs: async () => null, download: () => undefined, receive: async () => null, destination: async () => false,
    runner: {} as GuardedRunner, owns: () => false, stage: () => {}, provider: async () => provider, sessions: () => [],
    locks: () => ({ assistantImagesDisabled: locked })
  })
  return { w, turns }
}

describe('capture chat images', () => {
  it('a vision model gets the image before the question', async () => {
    const { w, turns } = workspace(true)
    expect(await w.ask({ question: 'what is this?', images: [img] })).toContain('NXDOMAIN')
    const last = turns.at(-1)!.messages.at(-1)!
    expect(last.parts.map((p) => p.type)).toEqual(['image', 'text'])
  })
  it('a model that cannot read images is refused before anything is sent', async () => {
    const { w, turns } = workspace(false)
    await expect(w.ask({ question: 'what is this?', images: [img] })).rejects.toThrow(/test-model/)
    expect(turns).toHaveLength(0)
    // Without images the same model answers.
    expect(await w.ask({ question: 'what is this?' })).toContain('NXDOMAIN')
  })
  it('the team policy refuses images', async () => {
    const { w, turns } = workspace(true, true)
    await expect(w.ask({ question: 'what is this?', images: [img] })).rejects.toThrow(IMAGES_POLICY_OFF)
    expect(turns).toHaveLength(0)
  })
  it('bytes that are not the image they claim are refused', async () => {
    const { w, turns } = workspace(true)
    await expect(w.ask({ question: 'x', images: [{ mediaType: 'image/png', data: Buffer.from('not a png at all').toString('base64') }] })).rejects.toThrow()
    expect(turns).toHaveLength(0)
  })
})
