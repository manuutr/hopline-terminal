import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTelnetSim, type RunningTelnetSim } from '../../../packages/simulator/src/index.ts'
import { makeIosDevice } from '../../../packages/simulator/src/state.ts'
import { MOD, expect, stubDialogs, test } from './fixtures'

/**
 * XMODEM/YMODEM to and from a ROMMON console over Telnet (the simulator's protocol code is its
 * own, so this is an interop test too). The file holds 0xFF runs, CR NUL, CR LF, SUB and CAN, the
 * bytes Telnet and terminals mangle, with a length that is not a whole number of blocks.
 */
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

function hostileFile(len: number): Buffer {
  const out = Buffer.alloc(len)
  for (let i = 0; i < len; i++) out[i] = (i * 13) & 0xff
  const runs = [0xff, 0xff, 0xff, 0x0d, 0x00, 0x0d, 0x0a, 0x1a, 0x18, 0x18, 0xff, 0x0d]
  for (let i = 0; i + runs.length < len; i += 61) out.set(runs, i)
  return out
}

let sim: RunningTelnetSim
let work = ''
const preload = hostileFile(1777)
test.beforeEach(async () => {
  sim = await startTelnetSim({ device: makeIosDevice(), port: 0, rommon: { files: new Map([['config.text', new Uint8Array(preload)]]) } })
  work = mkdtempSync(join(tmpdir(), 'netaira-xmodem-'))
})
test.afterEach(async () => {
  await sim.close()
  rmSync(work, { recursive: true, force: true })
})

test('ROMMON over Telnet: send with YMODEM, receive with XMODEM, abort', async ({ hop }) => {
  const { page, app } = hop
  await page.evaluate(async (port) => {
    const h = (window as unknown as { netaira: { sessions: { save: (s: unknown) => Promise<unknown> } } }).netaira
    await h.sessions.save({ name: 'rommon-1', folderId: null, host: '127.0.0.1', port, protocol: 'telnet', platform: 'ios', username: '', credentialId: null, logToFile: false, notes: '', options: {} })
  }, sim.port)
  await page.reload()
  await page.getByText('rommon-1', { exact: true }).first().dblclick()
  await expect.poll(hop.termText).toMatch(/rommon 1 >\s*$/)
  await page.locator('.xterm:visible').first().click()
  const palette = async (title: string) => {
    await page.keyboard.press(`${MOD}+K`)
    await page.getByRole('combobox', { name: 'Command palette' }).fill(title)
    await page.getByRole('option', { name: new RegExp(`^${title}`) }).click()
  }
  const strip = page.locator('[data-modem-strip]')

  // ---- upload: the device waits first (xmodem -y), then the tab sends.
  const file = hostileFile(5000)
  const src = join(work, 'c2900-universalk9.bin')
  writeFileSync(src, file)
  await stubDialogs(app, { open: src, dir: work })
  await page.keyboard.type('xmodem -c -y flash.bin\r')
  await expect.poll(hop.termText).toMatch(/Start the send on your terminal now/)
  // Sending a file is a write to the device: refused while read-only mode is on (the default).
  await palette('Send file with YMODEM')
  await expect(page.getByText(/Upload refused: read-only mode is on/)).toBeVisible()
  await expect(strip).toHaveCount(0)
  await page.evaluate(() => window.netaira.settings.update({ aiReadOnly: false }))
  await page.locator('.xterm:visible').first().click()
  await palette('Send file with YMODEM')
  await expect(strip).toContainText('YMODEM')
  await expect(strip).toContainText('c2900-universalk9.bin')
  await expect(strip).toContainText(/Done · 4\.9 KB · \d+ blocks/, { timeout: 30_000 })
  await expect.poll(hop.termText).toMatch(/Download Complete!/)
  expect(sha(sim.files.get('flash.bin')!)).toBe(sha(file))
  await expect.poll(hop.termText).toMatch(/YMODEM upload of c2900-universalk9\.bin finished: 5000 bytes/)
  // No protocol bytes reached the screen, and the terminal is a terminal again.
  expect(await hop.termText()).not.toMatch(/[\x01\x02\x04\x06\x15]/)
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('dir\r')
  await expect.poll(hop.termText).toMatch(/5000 bytes\s+\w+\s+flash\.bin/)

  // ---- download into the download folder (XMODEM: no name from the device, padding kept).
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('xmodem -u config.text\r')
  await expect.poll(hop.termText).toMatch(/Start the receive on your terminal now/)
  await palette('Receive with XMODEM')
  await expect(strip).toContainText(/Done · /, { timeout: 30_000 })
  await expect.poll(hop.termText).toMatch(/Upload complete: 1777 bytes/)
  const saved = readdirSync(work).filter((n) => n.startsWith('rommon-1-xmodem-'))
  expect(saved).toHaveLength(1)
  const got = readFileSync(join(work, saved[0]!))
  expect(got.subarray(0, preload.length)).toEqual(preload)
  expect(got.length % 128).toBe(0)

  // ---- abort: started before the device is ready, the send waits for its NAK or C. Keys typed
  // meanwhile never reach the device; Abort sends CAN CAN and frees the terminal.
  const big = join(work, 'big.bin')
  writeFileSync(big, hostileFile(64 * 1024))
  await stubDialogs(app, { open: big, dir: work })
  await palette('Send file with XMODEM-1K')
  await expect(strip).toContainText('Waiting for the device to ask for the file')
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('boot\r')
  await strip.getByRole('button', { name: /^Abort / }).click()
  await expect(strip).toContainText('Cancelled')
  await expect.poll(hop.termText).toMatch(/XMODEM-1K upload of big\.bin stopped: Cancelled/)
  expect(await hop.termText()).not.toMatch(/cannot determine first file name/)
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('boot\r')
  await expect.poll(hop.termText).toMatch(/cannot determine first file name/)
})
