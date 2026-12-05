import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import type { Page } from '@playwright/test'
import { MOD, expect, test } from './fixtures'

/**
 * Images in the device chat: pasted into the composer (a synthetic paste event that carries the
 * file, never the real clipboard), shown as a chip with the masking notice, sent to the fake
 * Anthropic server as an image block, kept out of the "what left this machine" log, and turned
 * off by the team policy's `assistantImages: false`.
 */

/** A `w`×`h` PNG of random noise. */
function noisePng(w: number, h: number): Buffer {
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

/** Paste an image file into the composer through a synthetic ClipboardEvent (the real clipboard is never touched). */
async function pasteImage(page: Page, png: Buffer, name = 'screenshot.png') {
  await page.getByPlaceholder(/Ask about core-sw1/).evaluate((el, { b64, name }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], name, { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, { b64: png.toString('base64'), name })
}

async function connectAnthropic(page: Page) {
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByLabel('API key').fill('sk-ant-e2e-good-images-key-0000')
  await setup.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByPlaceholder(/Ask about core-sw1/)).toBeVisible()
}

const IMAGE_NOTICE = "Images are sent as they are: text in them (hostnames, IPs, config) isn't masked."

test('a pasted image: chip and notice, sent as an image block before the question, never in the log', async ({ hop }) => {
  const { page } = hop
  await hop.connect('core-sw1')
  await connectAnthropic(page)
  const composer = page.getByPlaceholder(/Ask about core-sw1/)
  // 2,000 px wide: downscaled to the 1,568 px limit before it is attached.
  await pasteImage(page, noisePng(2000, 400))
  await expect(page.getByTestId('image-chip')).toHaveCount(1)
  await expect(page.getByTestId('image-notice')).toHaveText(IMAGE_NOTICE)
  await expect(page.getByRole('img', { name: /Attached image 1, 1568×314/ })).toBeVisible()
  // Removable, and back.
  await page.getByRole('button', { name: 'Remove image 1' }).click()
  await expect(page.getByTestId('image-chip')).toHaveCount(0)
  await pasteImage(page, noisePng(320, 200))
  await expect(page.getByTestId('image-chip')).toHaveCount(1)

  await composer.fill('what does this graph show?')
  await composer.press('Enter')
  await expect(page.getByText(/Gi1\/0\/2, the uplink to isp-r2, is administratively down/)).toBeVisible()
  await expect(page.getByTestId('image-chip')).toHaveCount(0)
  // The transcript shows the thumbnail (a data: URL: the CSP has no blob:).
  await expect(page.getByTestId('user-images').locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)

  const sent = hop.llm.anthropic.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/v1/messages') && (r.body as { stream?: boolean }).stream)
  const content = (sent.at(-1)!.body as { messages: { role: string; content: { type: string; text?: string; source?: { type: string; media_type: string; data: string } }[] }[] }).messages.at(-1)!.content
  expect(content.map((b) => b.type)).toEqual(['image', 'text'])
  const image = content[0]!.source!
  expect(image).toMatchObject({ type: 'base64', media_type: expect.stringMatching(/^image\/(png|jpeg)$/) })
  expect(image.data.length).toBeGreaterThan(1000)
  expect(content[1]!.text).toContain('what does this graph show?')

  const rows = await page.evaluate(() => window.netaira.egress.list())
  const row = rows.find((r) => r.source === 'agent')!
  const detail = (await page.evaluate((id) => window.netaira.egress.get(id), row.id))!
  expect(JSON.stringify(detail)).not.toContain(image.data.slice(0, 200))
  const logged = JSON.parse(detail.payload!) as { messages: { content: { source?: { data: unknown } }[] }[] }
  expect(logged.messages.at(-1)!.content[0]!.source!.data).toEqual({ image: { mediaType: image.media_type, width: expect.any(Number), height: expect.any(Number), bytes: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } })
})

test('dropped on the panel and chosen with Attach image; pasted text with an image stays text; at most 4', async ({ hop }) => {
  const { page, dir } = hop
  await hop.connect('core-sw1')
  await connectAnthropic(page)
  const composer = page.getByPlaceholder(/Ask about core-sw1/)
  // A drop on the panel (bubbling from the message box), as a file manager sends it.
  await composer.evaluate((el, b64) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'diagram.png', { type: 'image/png' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  }, noisePng(120, 80).toString('base64'))
  await expect(page.getByTestId('image-chip')).toHaveCount(1)
  // The Attach image control's file input (set directly: no native dialog opens).
  const files = [1, 2, 3, 4].map((n) => {
    const p = join(dir, `rack-${n}.png`)
    writeFileSync(p, noisePng(64, 64))
    return p
  })
  await page.getByTestId('image-file').setInputFiles(files)
  await expect(page.getByTestId('image-chip')).toHaveCount(4)
  await expect(page.getByTestId('image-note')).toHaveText('At most 4 images per message: one was not attached.')
  await expect(page.getByRole('button', { name: 'Attach image' })).toBeDisabled()
  // Cells copied from a spreadsheet carry text and a picture of them: the text is pasted, no image is attached.
  await page.getByRole('button', { name: 'Remove image 4' }).click()
  await composer.evaluate((el, b64) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'Gi1/0/1\tup')
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'cells.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, noisePng(40, 20).toString('base64'))
  await expect(page.getByTestId('image-chip')).toHaveCount(3)
})

test.describe('team policy: no images', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netaira-e2e-images-policy-'))
  const file = join(dir, 'no-images.json')
  writeFileSync(file, JSON.stringify({ version: 1, name: 'E2E NetOps', assistantImages: false }))
  test.afterAll(() => rmSync(dir, { recursive: true, force: true }))
  test.use({ hopEnv: { NETAIRA_POLICY: file } })

  test('no Attach image control; a pasted image is not attached and the composer says why', async ({ hop }) => {
    const { page } = hop
    await hop.connect('core-sw1')
    await connectAnthropic(page)
    await expect(page.getByRole('button', { name: 'Attach command output' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Attach image' })).toHaveCount(0)
    await pasteImage(page, noisePng(64, 64))
    await expect(page.getByTestId('image-note')).toHaveText('Image attachments are turned off by your team policy.')
    await expect(page.getByTestId('image-chip')).toHaveCount(0)
  })
})

test('Ask Aira bar: an image pasted with only its address as text is attached and sent with the question', async ({ hop }) => {
  const { page } = hop
  await hop.connect('core-sw1')
  await connectAnthropic(page)
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.press(`${MOD}+L`)
  const bar = page.getByRole('region', { name: 'Ask Aira' })
  const input = bar.getByRole('textbox', { name: 'Ask Aira' })
  await expect(input).toBeFocused()
  // Copied from a browser: the image plus its URL as text. The URL names the image; the image is meant.
  await input.evaluate((el, b64) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'https://wiki.example/diagrams/core.png')
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'core.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, noisePng(200, 120).toString('base64'))
  await expect(bar.getByTestId('image-chip')).toHaveCount(1)
  await expect(input).toHaveValue('')
  await input.fill('what does this diagram show?')
  await input.press('Enter')
  await expect(bar.getByTestId('image-chip')).toHaveCount(0)
  await expect.poll(() => hop.llm.anthropic.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/v1/messages') && (r.body as { stream?: boolean }).stream).length).toBeGreaterThan(0)
  const sent = hop.llm.anthropic.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/v1/messages') && (r.body as { stream?: boolean }).stream)
  const content = (sent.at(-1)!.body as { messages: { content: { type: string; text?: string }[] }[] }).messages.at(-1)!.content
  expect(content[0]!.type).toBe('image')
  expect(content.some((b) => b.type === 'text' && b.text?.includes('what does this diagram show?'))).toBe(true)
})
