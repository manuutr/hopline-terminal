import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import type { Locator, Page } from '@playwright/test'
import { MOD, expect, test } from './fixtures'

/**
 * Images in the workspace chat, as in the device chat (assistant-images.spec.ts): pasted (a
 * synthetic paste event, never the real clipboard), dropped on the panel while the workspace chat
 * is showing (it stays there), chosen through the hidden file input (no native dialog), sent to the
 * fake Anthropic server as an image block, kept out of the "what left this machine" log, and turned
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

/** Paste an image file into a field through a synthetic ClipboardEvent. */
async function pasteImage(field: Locator, png: Buffer) {
  await field.evaluate((el, b64) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'topology.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, png.toString('base64'))
}

/** Drop an image on the panel (bubbling from the field), as a file manager sends it. */
async function dropImage(field: Locator, png: Buffer) {
  await field.evaluate((el, b64) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'diagram.png', { type: 'image/png' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  }, png.toString('base64'))
}

/** Connect Anthropic from a device conversation, then show the workspace chat. */
async function workspaceWithAnthropic(page: Page) {
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByLabel('API key').fill('sk-ant-e2e-good-images-key-0000')
  await setup.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByPlaceholder(/Ask about core-sw1/)).toBeVisible()
  await page.getByRole('radiogroup', { name: 'Assistant conversation scope' }).getByRole('radio', { name: 'Workspace' }).click()
  const field = page.getByRole('textbox', { name: 'Workspace question' })
  await expect(field).toBeVisible()
  return field
}

const IMAGE_NOTICE = "Images are sent as they are: text in them (hostnames, IPs, config) isn't masked."

test('workspace chat: a dropped image stays in the workspace, goes before the question, never in the log', async ({ hop }) => {
  const { page, dir } = hop
  await hop.connect('core-sw1')
  const field = await workspaceWithAnthropic(page)
  // A drop while the workspace chat is showing attaches to the workspace question; no switch to the device chat.
  await dropImage(field, noisePng(120, 80))
  await expect(page.getByTestId('image-chip')).toHaveCount(1)
  await expect(page.getByTestId('image-notice')).toHaveText(IMAGE_NOTICE)
  await expect(field).toBeVisible()
  await expect(page.getByPlaceholder(/Ask about core-sw1/)).toHaveCount(0)
  // Pasted and chosen through the input too, up to four.
  await pasteImage(field, noisePng(64, 64))
  await expect(page.getByTestId('image-chip')).toHaveCount(2)
  const files = [1, 2, 3].map((n) => {
    const p = join(dir, `ws-rack-${n}.png`)
    writeFileSync(p, noisePng(48, 48))
    return p
  })
  await page.getByTestId('image-file').setInputFiles(files)
  await expect(page.getByTestId('image-chip')).toHaveCount(4)
  await expect(page.getByTestId('image-note')).toHaveText('At most 4 images per message: one was not attached.')
  await expect(page.getByRole('button', { name: 'Attach image' })).toBeDisabled()
  for (const n of [4, 3, 2]) await page.getByRole('button', { name: `Remove image ${n}` }).click()
  await expect(page.getByTestId('image-chip')).toHaveCount(1)

  await field.fill('what does this topology show?')
  await field.press('Enter')
  const log = page.getByRole('log', { name: 'Workspace messages' })
  await expect(log.getByTestId('user-images').locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect(page.getByTestId('image-chip')).toHaveCount(0)
  await expect(log).toContainText('the uplink to isp-r2, is administratively down')

  // The question's request (connecting sends a non-streamed check first).
  const sent = hop.llm.anthropic.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/v1/messages') && (r.body as { stream?: boolean }).stream)
  const content = (sent.at(-1)!.body as { messages: { content: { type: string; text?: string; source?: { media_type: string; data: string } }[] }[] }).messages.at(-1)!.content
  expect(content.map((b) => b.type)).toEqual(['image', 'text'])
  expect(content[1]!.text).toContain('what does this topology show?')
  const image = content[0]!.source!

  await expect.poll(async () => (await page.evaluate(() => window.netaira.egress.list())).some((r) => r.source === 'workspace')).toBe(true)
  const row = (await page.evaluate(() => window.netaira.egress.list())).find((r) => r.source === 'workspace')!
  const detail = (await page.evaluate((id) => window.netaira.egress.get(id), row.id))!
  expect(JSON.stringify(detail)).not.toContain(image.data.slice(0, 200))
  const logged = JSON.parse(detail.payload!) as { messages: { content: { source?: { data: unknown } }[] }[] }
  expect(logged.messages.at(-1)!.content[0]!.source!.data).toEqual({ image: { mediaType: image.media_type, width: 120, height: 80, bytes: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } })
})

test('with no session open, a dropped image attaches to the workspace question', async ({ hop }) => {
  const { page } = hop
  await page.keyboard.press(`${MOD}+I`)
  const field = page.getByRole('textbox', { name: 'Workspace question' })
  await expect(field).toBeVisible()
  await dropImage(field, noisePng(80, 60))
  await expect(page.getByTestId('image-chip')).toHaveCount(1)
  await expect(page.getByRole('img', { name: /Attached image 1, 80×60/ })).toBeVisible()
  await expect(page.getByTestId('drop-note')).toHaveCount(0)
})

test.describe('team policy: no images in the workspace chat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netaira-e2e-ws-images-policy-'))
  const file = join(dir, 'no-images.json')
  writeFileSync(file, JSON.stringify({ version: 1, name: 'E2E NetOps', assistantImages: false }))
  test.afterAll(() => rmSync(dir, { recursive: true, force: true }))
  test.use({ hopEnv: { NETAIRA_POLICY: file } })

  test('no Attach image control; a dropped image is not attached and the composer says why', async ({ hop }) => {
    const { page } = hop
    await hop.connect('core-sw1')
    const field = await workspaceWithAnthropic(page)
    await expect(page.getByRole('button', { name: 'Attach image' })).toHaveCount(0)
    await dropImage(field, noisePng(64, 64))
    await expect(page.getByTestId('image-note')).toHaveText('Image attachments are turned off by your team policy.')
    await expect(page.getByTestId('image-chip')).toHaveCount(0)
    await expect(field).toBeVisible()
  })
})

test('Edit question on a stopped workspace question brings its images back', async ({ hop }) => {
  const { page } = hop
  await page.keyboard.press(`${MOD}+I`)
  const field = page.getByRole('textbox', { name: 'Workspace question' })
  await expect(field).toBeVisible()
  await dropImage(field, noisePng(80, 60))
  await expect(page.getByTestId('image-chip')).toHaveCount(1)
  // No model yet: the question waits for one, and Cancel question stops it.
  await field.fill('what does this rack photo show?')
  await field.press('Enter')
  await page.getByRole('button', { name: 'Cancel question' }).click()
  const log = page.getByRole('log', { name: 'Workspace messages' })
  await expect(log).toContainText('Question stopped.')
  await expect(page.getByTestId('image-chip')).toHaveCount(0)
  await log.getByRole('button', { name: 'Edit question' }).click()
  await expect(field).toHaveValue('what does this rack photo show?')
  await expect(page.getByTestId('image-chip')).toHaveCount(1)
  await expect(page.getByRole('img', { name: /Attached image 1, 80×60/ })).toBeVisible()
})
