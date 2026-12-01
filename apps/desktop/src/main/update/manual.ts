import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { InstallerAction } from '@shared/privacy'

/**
 * The Update button for builds that cannot install an update themselves (unsigned Windows and
 * macOS, every Linux package; update/mode.ts). On a click, and only then, it downloads the
 * installer this install came from, checks it against SHA256SUMS.txt from the same release, and
 * hands it to the system: the Windows installer or the macOS disk image opens, and a Linux package
 * (AppImage, deb, rpm) goes to Downloads and is shown in its folder.
 *
 * The checksum catches a broken or truncated download. It is not a signature: it comes from the
 * same GitHub release as the installer, so it says nothing about who published that release. That
 * is why nothing here runs without a click, and why Settings says "checksum matched", not
 * "verified" (docs/SIGNING.md › Which builds install updates).
 */

export type LinuxPackage = 'appimage' | 'deb' | 'rpm' | null

export interface InstallerFacts {
  platform: NodeJS.Platform
  arch: string
  /** Linux: how this copy was installed (`APPIMAGE`, else resources/package-type). */
  linuxPackage: LinuxPackage
}

/** A version as the release feed gives it: never a path. */
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.]{1,40})?$/

/** Each Linux package names the CPU its own way (electron-builder's getArtifactArchName). */
const LINUX_FILES = {
  x64: { appimage: 'linux-x86_64.AppImage', deb: 'linux-amd64.deb', rpm: 'linux-x86_64.rpm' },
  arm64: { appimage: 'linux-arm64.AppImage', deb: 'linux-arm64.deb', rpm: 'linux-aarch64.rpm' }
} as const

/**
 * The release file for this install, by the names release.yml publishes, and what opening it does.
 * x64 and arm64 on Windows, macOS and Linux. Null for any other CPU or an unknown Linux packaging:
 * Settings then links the release page as before.
 */
export function installerAsset(f: InstallerFacts, version: string): { file: string; action: InstallerAction } | null {
  if (!VERSION.test(version)) return null
  if (f.arch !== 'x64' && f.arch !== 'arm64') return null
  const p = `Hopline-Terminal-${version}`
  if (f.platform === 'win32') return { file: `${p}-win-${f.arch}.exe`, action: 'install' }
  if (f.platform === 'darwin') return { file: `${p}-mac-${f.arch}.dmg`, action: 'install' }
  if (f.platform !== 'linux' || !f.linuxPackage) return null
  // What opens a .deb or .rpm differs by distribution (and a sandboxed software centre may not read
  // the app's data folder), so Linux files go to Downloads and the status line names the command.
  return { file: `${p}-${LINUX_FILES[f.arch][f.linuxPackage]}`, action: 'show' }
}

/** resources/package-type, as electron-builder writes it into deb and rpm packages. */
export function linuxPackage(env: NodeJS.ProcessEnv, packageType: () => string | null): LinuxPackage {
  if (env['APPIMAGE']) return 'appimage'
  const t = packageType()?.trim()
  return t === 'deb' || t === 'rpm' ? t : null
}

/** `sha256  name` lines (sha256sum's format; a `*` before the name marks binary mode). */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *](\S.*)$/i.exec(line.trim())
    if (m) out.set(m[2]!.trim(), m[1]!.toLowerCase())
  }
  return out
}

export interface DownloadDeps {
  fetch: (url: string) => Promise<Response>
  /** Owner-only folder for downloads; emptied of older installers before each one. */
  dir: string
  /** Give up when no byte arrives for this long (default a minute): a stalled download must end. */
  idleMs?: number
}

/** `p`, or a rejection after `ms` with `message` (the timer never outlives it). */
function within<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => (t = setTimeout(() => reject(new Error(message)), ms)))
  return Promise.race([p, late]).finally(() => clearTimeout(t))
}

/** No installer is near this; a bigger answer is not ours. */
export const MAX_INSTALLER_BYTES = 800 * 1024 * 1024
const MAX_SUMS_BYTES = 64 * 1024

/** https only, except loopback (the e2e test's local release server). */
export function allowedUrl(u: string): boolean {
  try {
    const url = new URL(u)
    return url.protocol === 'https:' || (url.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname))
  } catch {
    return false
  }
}

async function get(d: DownloadDeps, url: string): Promise<Response> {
  if (!allowedUrl(url)) throw new Error('The release address is not https.')
  const r = await within(d.fetch(url), d.idleMs ?? 60_000, 'The release server did not answer.')
  if (!r.ok) throw new Error(`The release server answered ${r.status}.`)
  // GitHub answers with a redirect to its file host. Where the fetch reports where it ended (Node's
  // does; main's httpsOnlyFetch checks every hop instead), the end must be https too.
  if (r.url && !allowedUrl(r.url)) throw new Error('The download was redirected away from https.')
  return r
}

/**
 * Download `file` from the `v<version>` release under `base` (…/releases), check its SHA-256
 * against that release's SHA256SUMS.txt and return its path. A mismatch deletes the file.
 */
export async function downloadInstaller(
  d: DownloadDeps,
  o: { base: string; version: string; file: string; onProgress?: (percent: number) => void }
): Promise<string> {
  if (!VERSION.test(o.version) || !/^[\w.-]+$/.test(o.file)) throw new Error('Unexpected release file name.')
  const root = `${o.base.replace(/\/+$/, '')}/download/v${encodeURIComponent(o.version)}`
  const sumsRes = await get(d, `${root}/SHA256SUMS.txt`)
  const sumsText = await sumsRes.text()
  if (sumsText.length > MAX_SUMS_BYTES) throw new Error('SHA256SUMS.txt is too large.')
  const expected = parseSums(sumsText).get(o.file)
  if (!expected) throw new Error(`${o.file} is not listed in the release checksums.`)

  await mkdir(d.dir, { recursive: true, mode: 0o700 })
  // One installer at a time: drop older downloads and leftovers.
  for (const name of await readdir(d.dir).catch(() => [] as string[])) await rm(join(d.dir, name), { force: true, recursive: true })

  const res = await get(d, `${root}/${o.file}`)
  const total = Number(res.headers.get('content-length') ?? 0)
  if (total > MAX_INSTALLER_BYTES) throw new Error('The installer is larger than expected.')
  if (!res.body) throw new Error('The download was empty.')
  const part = join(d.dir, `${o.file}.part`)
  const hash = createHash('sha256')
  const out = createWriteStream(part, { mode: 0o600 })
  let got = 0
  let shown = -1
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await within(reader.read(), d.idleMs ?? 60_000, 'The download stalled.')
      if (done) break
      got += value.byteLength
      if (got > MAX_INSTALLER_BYTES) throw new Error('The installer is larger than expected.')
      hash.update(value)
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      const pct = total > 0 ? Math.min(99, Math.floor((got / total) * 100)) : 0
      if (pct !== shown) o.onProgress?.((shown = pct))
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
  } catch (e) {
    await reader.cancel().catch(() => undefined)
    out.destroy()
    await rm(part, { force: true })
    throw e
  }
  if (hash.digest('hex') !== expected) {
    await rm(part, { force: true })
    throw new Error('The download does not match the release checksum. It was deleted.')
  }
  const final = join(d.dir, o.file)
  await rename(part, final)
  o.onProgress?.(100)
  return final
}
