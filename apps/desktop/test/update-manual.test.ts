import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { downloadInstaller, installerAsset, linuxPackage, parseSums } from '../src/main/update/manual'

describe('installerAsset: the release file this install came from', () => {
  const v = '1.3.1'
  it('names the files release.yml publishes', () => {
    expect(installerAsset({ platform: 'win32', arch: 'x64', linuxPackage: null }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-win-x64.exe', action: 'install' })
    expect(installerAsset({ platform: 'darwin', arch: 'arm64', linuxPackage: null }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-mac-arm64.dmg', action: 'install' })
    expect(installerAsset({ platform: 'darwin', arch: 'x64', linuxPackage: null }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-mac-x64.dmg', action: 'install' })
    expect(installerAsset({ platform: 'linux', arch: 'x64', linuxPackage: 'appimage' }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-linux-x86_64.AppImage', action: 'show' })
    expect(installerAsset({ platform: 'linux', arch: 'x64', linuxPackage: 'deb' }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-linux-amd64.deb', action: 'show' })
    expect(installerAsset({ platform: 'linux', arch: 'x64', linuxPackage: 'rpm' }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-linux-x86_64.rpm', action: 'show' })
  })
  it('arm64: Windows on Arm and Linux on Arm get their own files', () => {
    expect(installerAsset({ platform: 'win32', arch: 'arm64', linuxPackage: null }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-win-arm64.exe', action: 'install' })
    expect(installerAsset({ platform: 'linux', arch: 'arm64', linuxPackage: 'appimage' }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-linux-arm64.AppImage', action: 'show' })
    expect(installerAsset({ platform: 'linux', arch: 'arm64', linuxPackage: 'deb' }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-linux-arm64.deb', action: 'show' })
    expect(installerAsset({ platform: 'linux', arch: 'arm64', linuxPackage: 'rpm' }, v)).toEqual({ file: 'Hopline-Terminal-1.3.1-linux-aarch64.rpm', action: 'show' })
    expect(installerAsset({ platform: 'linux', arch: 'arm64', linuxPackage: null }, v)).toBeNull()
  })
  it('nothing where no build exists, the packaging is unknown, or the version is not a version', () => {
    expect(installerAsset({ platform: 'win32', arch: 'ia32', linuxPackage: null }, v)).toBeNull()
    expect(installerAsset({ platform: 'linux', arch: 'arm', linuxPackage: 'deb' }, v)).toBeNull()
    expect(installerAsset({ platform: 'darwin', arch: 'ppc64', linuxPackage: null }, v)).toBeNull()
    expect(installerAsset({ platform: 'freebsd', arch: 'x64', linuxPackage: null }, v)).toBeNull()
    expect(installerAsset({ platform: 'linux', arch: 'x64', linuxPackage: null }, v)).toBeNull()
    expect(installerAsset({ platform: 'win32', arch: 'x64', linuxPackage: null }, '../../x')).toBeNull()
  })
  it('an AppImage first, then resources/package-type', () => {
    expect(linuxPackage({ APPIMAGE: '/a/H.AppImage' }, () => 'deb')).toBe('appimage')
    expect(linuxPackage({}, () => 'deb\n')).toBe('deb')
    expect(linuxPackage({}, () => 'rpm')).toBe('rpm')
    expect(linuxPackage({}, () => 'pacman')).toBeNull()
    expect(linuxPackage({}, () => null)).toBeNull()
  })
})

describe('parseSums', () => {
  it('reads sha256sum lines, binary marker included', () => {
    const a = 'a'.repeat(64)
    const m = parseSums(`${a}  Hopline-Terminal-1.3.0-win-x64.exe\r\n${'B'.repeat(64)} *x.dmg\nnot a line\n`)
    expect(m.get('Hopline-Terminal-1.3.0-win-x64.exe')).toBe(a)
    expect(m.get('x.dmg')).toBe('b'.repeat(64))
    expect(m.size).toBe(2)
  })
})

describe('downloadInstaller', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
  const payload = Buffer.from('MZ the installer bytes '.repeat(1000))
  const sha = createHash('sha256').update(payload).digest('hex')
  const file = 'Hopline-Terminal-1.3.1-win-x64.exe'
  const base = 'https://github.com/o/r/releases'

  function fake(o: { sums?: string; body?: Buffer; redirectTo?: string; status?: number } = {}) {
    const urls: string[] = []
    const fetch = async (url: string) => {
      urls.push(url)
      if (url.endsWith('/SHA256SUMS.txt')) return new Response(o.sums ?? `${sha}  ${file}\n`, { status: o.status ?? 200 })
      const r = new Response(new Uint8Array(o.body ?? payload), { headers: { 'content-length': String((o.body ?? payload).length) } })
      if (o.redirectTo) Object.defineProperty(r, 'url', { value: o.redirectTo })
      return r
    }
    const dir = mkdtempSync(join(tmpdir(), 'hopline-upd-'))
    dirs.push(dir)
    return { fetch, dir, urls }
  }

  it('downloads from the tag, checks SHA256SUMS.txt, reports progress, drops older installers', async () => {
    const f = fake()
    writeFileSync(join(f.dir, 'Hopline-Terminal-1.3.0-win-x64.exe'), 'old')
    const seen: number[] = []
    const path = await downloadInstaller({ fetch: f.fetch, dir: f.dir }, { base: `${base}/`, version: '1.3.1', file, onProgress: (p) => seen.push(p) })
    expect(f.urls).toEqual([`${base}/download/v1.3.1/SHA256SUMS.txt`, `${base}/download/v1.3.1/${file}`])
    expect(readFileSync(path)).toEqual(payload)
    expect(readdirSync(f.dir)).toEqual([file])
    expect(seen.at(-1)).toBe(100)
  })

  it('a stalled download ends with an error and leaves nothing behind', async () => {
    const f = fake()
    const stalled = async (url: string) => {
      if (url.endsWith('/SHA256SUMS.txt')) return f.fetch(url)
      // One chunk, then nothing more.
      const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array(payload.subarray(0, 100))) })
      return new Response(body, { headers: { 'content-length': String(payload.length) } })
    }
    await expect(downloadInstaller({ fetch: stalled, dir: f.dir, idleMs: 50 }, { base, version: '1.3.1', file })).rejects.toThrow(/stalled/)
    expect(readdirSync(f.dir)).toEqual([])
  })

  it('a mismatch deletes the download', async () => {
    const f = fake({ body: Buffer.from('something else') })
    await expect(downloadInstaller({ fetch: f.fetch, dir: f.dir }, { base, version: '1.3.1', file })).rejects.toThrow(/does not match the release checksum/)
    expect(readdirSync(f.dir)).toEqual([])
  })

  it('a file missing from the checksums is never downloaded', async () => {
    const f = fake({ sums: `${sha}  other.exe\n` })
    await expect(downloadInstaller({ fetch: f.fetch, dir: f.dir }, { base, version: '1.3.1', file })).rejects.toThrow(/not listed/)
    expect(f.urls).toHaveLength(1)
  })

  it('https only (loopback aside), and not redirected off it', async () => {
    const f = fake()
    await expect(downloadInstaller({ fetch: f.fetch, dir: f.dir }, { base: 'http://example.com/r', version: '1.3.1', file })).rejects.toThrow(/not https/)
    expect(f.urls).toEqual([])
    const r = fake({ redirectTo: 'http://evil.example/x.exe' })
    await expect(downloadInstaller({ fetch: r.fetch, dir: r.dir }, { base, version: '1.3.1', file })).rejects.toThrow(/redirected/)
    expect(existsSync(join(r.dir, file))).toBe(false)
    const status = fake({ status: 404 })
    await expect(downloadInstaller({ fetch: status.fetch, dir: status.dir }, { base, version: '1.3.1', file })).rejects.toThrow(/answered 404/)
  })
})
