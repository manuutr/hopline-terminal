import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs without types
import { checksums, legacyCopies, mergeArchFeeds, refreshFeeds, stage } from '../../../scripts/release/lib.mjs'

const ROOT = join(__dirname, '../../..')

/** A release folder like electron-builder leaves it. */
function release() {
  const dir = mkdtempSync(join(tmpdir(), 'netaira-rel-'))
  writeFileSync(join(dir, 'Netaira-0.7.0-linux-x86_64.AppImage'), 'appimage v1')
  writeFileSync(join(dir, 'Netaira-0.7.0-win-x64.exe'), 'installer v1')
  const sha = (s: string) => createHash('sha512').update(s).digest('base64')
  writeFileSync(
    join(dir, 'latest-linux.yml'),
    `version: 0.7.0\nfiles:\n  - url: Netaira-0.7.0-linux-x86_64.AppImage\n    sha512: ${sha('appimage v1')}\n    size: 11\n    blockMapSize: 1234\npath: Netaira-0.7.0-linux-x86_64.AppImage\nsha512: ${sha('appimage v1')}\nreleaseDate: '2026-11-25T00:00:00.000Z'\n`
  )
  writeFileSync(
    join(dir, 'latest.yml'),
    `version: 0.7.0\nfiles:\n  - url: Netaira-0.7.0-win-x64.exe\n    sha512: ${sha('installer v1')}\n    size: 12\npath: Netaira-0.7.0-win-x64.exe\nsha512: ${sha('installer v1')}\nreleaseDate: '2026-11-25T00:00:00.000Z'\n`
  )
  return { dir, sha }
}

describe('release scripts', () => {
  it('legacy: installers get their pre-1.7 names (what a 1.6 Update button downloads); feeds and zips do not', async () => {
    const { dir } = release()
    writeFileSync(join(dir, 'Netaira-0.7.0-mac-arm64.zip'), 'zip')
    writeFileSync(join(dir, 'Netaira-0.7.0-linux-amd64.deb'), 'deb')
    expect(legacyCopies(dir)).toEqual(['Hopline-Terminal-0.7.0-linux-amd64.deb', 'Hopline-Terminal-0.7.0-linux-x86_64.AppImage', 'Hopline-Terminal-0.7.0-win-x64.exe'])
    expect(readFileSync(join(dir, 'Hopline-Terminal-0.7.0-win-x64.exe'), 'utf8')).toBe('installer v1')
    expect(existsSync(join(dir, 'Hopline-Terminal-0.7.0-mac-arm64.zip'))).toBe(false)
    const rows: string[] = await checksums(dir)
    expect(rows.some((r) => r.endsWith('  Hopline-Terminal-0.7.0-win-x64.exe'))).toBe(true)
  })

  it('stage: sets the rollout share in every feed; 100 means everyone (key removed); bad values refused', () => {
    const { dir } = release()
    expect(stage(dir, 10)).toEqual(['latest-linux.yml', 'latest.yml'])
    expect(readFileSync(join(dir, 'latest.yml'), 'utf8')).toMatch(/\nstagingPercentage: 10\n$/)
    stage(dir, 0)
    expect(readFileSync(join(dir, 'latest.yml'), 'utf8').match(/stagingPercentage/g)).toHaveLength(1)
    expect(readFileSync(join(dir, 'latest.yml'), 'utf8')).toContain('stagingPercentage: 0')
    stage(dir, 100)
    expect(readFileSync(join(dir, 'latest.yml'), 'utf8')).not.toContain('stagingPercentage')
    for (const bad of [-1, 101, 2.5, 'abc']) expect(() => stage(dir, bad)).toThrow(/0-100/)
  })

  it('refresh: a file signed after the build gets its new sha512 and size; the stale block map is dropped', async () => {
    const { dir, sha } = release()
    writeFileSync(join(dir, 'Netaira-0.7.0-win-x64.exe'), 'installer v1 + Authenticode signature')
    const changed = await refreshFeeds(dir)
    expect(changed).toEqual(['latest.yml: Netaira-0.7.0-win-x64.exe', 'latest.yml: Netaira-0.7.0-win-x64.exe'])
    const yml = readFileSync(join(dir, 'latest.yml'), 'utf8')
    expect(yml.match(new RegExp(sha('installer v1 + Authenticode signature').replace(/[+/]/g, '\\$&'), 'g'))).toHaveLength(2)
    expect(yml).toContain(`    size: ${'installer v1 + Authenticode signature'.length}`)
    expect(yml).not.toContain(sha('installer v1'))
    // Untouched files keep their entries; the block map size goes (it no longer matches anything signed).
    const linux = readFileSync(join(dir, 'latest-linux.yml'), 'utf8')
    expect(linux).toContain(sha('appimage v1'))
    expect(linux).not.toContain('blockMapSize')
  })

  it('sums: one SHA256SUMS.txt in sha256sum format that sha256sum -c accepts, and no file per artifact', async () => {
    const { dir } = release()
    const rows = await checksums(dir)
    expect(rows).toHaveLength(2)
    expect(rows).toContain(`${createHash('sha256').update('installer v1').digest('hex')}  Netaira-0.7.0-win-x64.exe`)
    expect(existsSync(join(dir, 'Netaira-0.7.0-win-x64.exe.sha256'))).toBe(false)
    if (process.platform === 'linux') expect(execFileSync('sha256sum', ['-c', 'SHA256SUMS.txt'], { cwd: dir, encoding: 'utf8' })).toMatch(/AppImage: OK[\s\S]*exe: OK/)
  })

  it('merge: the Windows arm64 feed joins latest.yml; electron-updater then picks each install its own installer', async () => {
    const { dir, sha } = release()
    writeFileSync(join(dir, 'Netaira-0.7.0-win-arm64.exe'), 'arm installer')
    writeFileSync(
      join(dir, 'latest.yml.arm64'),
      `version: 0.7.0\nfiles:\n  - url: Netaira-0.7.0-win-arm64.exe\n    sha512: ${sha('arm installer')}\n    size: 13\npath: Netaira-0.7.0-win-arm64.exe\nsha512: ${sha('arm installer')}\nreleaseDate: '2026-11-25T00:00:00.000Z'\n`
    )
    // Not in the sums while unmerged, and never a feed of its own.
    expect(stage(dir, 100)).toEqual(['latest-linux.yml', 'latest.yml'])
    expect(mergeArchFeeds(dir)).toEqual(['latest.yml'])
    expect(existsSync(join(dir, 'latest.yml.arm64'))).toBe(false)
    expect(mergeArchFeeds(dir)).toEqual([])
    const yml = readFileSync(join(dir, 'latest.yml'), 'utf8')
    // x64 stays first and stays the top-level path: older updaters that ignore `files:` are unaffected.
    expect(yml).toMatch(/^path: Netaira-0\.7\.0-win-x64\.exe$/m)
    expect(yml.indexOf('win-x64.exe')).toBeLessThan(yml.indexOf('win-arm64.exe'))
    expect(await refreshFeeds(dir)).toEqual([])

    const { parseUpdateInfo, resolveFiles, findFile } = await import('electron-updater/out/providers/Provider')
    const info = parseUpdateInfo(yml, 'latest.yml', new URL('https://example.invalid/latest.yml'))
    const files = resolveFiles(info, new URL('https://github.com/manuutr/netaira/releases/download/v0.7.0/'))
    const pick = (arch: string) => {
      const real = Object.getOwnPropertyDescriptor(process, 'arch')!
      Object.defineProperty(process, 'arch', { value: arch })
      try { return findFile(files, 'exe') } finally { Object.defineProperty(process, 'arch', real) }
    }
    expect(pick('x64')?.info.url).toBe('Netaira-0.7.0-win-x64.exe')
    expect(pick('arm64')?.info.url).toBe('Netaira-0.7.0-win-arm64.exe')
    expect(pick('arm64')?.info.sha512).toBe(sha('arm installer'))
    // Anything else falls back to the first entry: the x64 installer, as before.
    expect(pick('ia32')?.info.url).toBe('Netaira-0.7.0-win-x64.exe')

    const rows = await checksums(dir)
    expect(rows.some((r: string) => r.endsWith('  Netaira-0.7.0-win-arm64.exe'))).toBe(true)
    expect(rows.some((r: string) => r.includes('.arm64'))).toBe(false)
  })

  it('merge: refuses a version mismatch, a missing x64 feed and a non-arm64 file', () => {
    const feed = (v: string, file: string) => `version: ${v}\nfiles:\n  - url: ${file}\n    sha512: abc\n    size: 1\npath: ${file}\nsha512: abc\n`
    let { dir } = release()
    writeFileSync(join(dir, 'latest.yml.arm64'), feed('0.7.1', 'Netaira-0.7.1-win-arm64.exe'))
    expect(() => mergeArchFeeds(dir)).toThrow(/does not match/)
    ;({ dir } = release())
    writeFileSync(join(dir, 'beta.yml.arm64'), feed('0.7.0', 'Netaira-0.7.0-win-arm64.exe'))
    expect(() => mergeArchFeeds(dir)).toThrow(/x64 build is missing/)
    ;({ dir } = release())
    writeFileSync(join(dir, 'latest.yml.arm64'), feed('0.7.0', 'Netaira-0.7.0-win-x64.exe'))
    expect(() => mergeArchFeeds(dir)).toThrow(/already in latest\.yml/)
  })

  it.runIf(process.platform === 'linux' && spawnSync('gpg', ['--version']).status === 0)('gpg-sign: no key is a no-op; with a key every Linux package and the sums get a verifiable .asc', async () => {
    const { dir } = release()
    await checksums(dir)
    const env = { ...process.env, GPG_PRIVATE_KEY: '', GPG_PASSPHRASE: '' }
    expect(execFileSync('bash', [join(ROOT, 'scripts/release/gpg-sign.sh'), dir], { env, encoding: 'utf8' })).toMatch(/not GPG-signed/)
    expect(existsSync(join(dir, 'SHA256SUMS.txt.asc'))).toBe(false)
    // A throwaway key in a throwaway keyring.
    const home = mkdtempSync(join(tmpdir(), 'netaira-gpg-'))
    const g = { ...process.env, GNUPGHOME: home }
    execFileSync('gpg', ['--batch', '--passphrase', '', '--quick-gen-key', 'Netaira Test <test@example.invalid>', 'ed25519', 'sign', '1d'], { env: g, stdio: 'ignore' })
    const key = execFileSync('gpg', ['--batch', '--armor', '--export-secret-keys'], { env: g, encoding: 'utf8' })
    const out = execFileSync('bash', [join(ROOT, 'scripts/release/gpg-sign.sh'), dir], { env: { ...env, GPG_PRIVATE_KEY: key }, encoding: 'utf8' })
    expect(out).toMatch(/signed SHA256SUMS\.txt/)
    expect(out).toMatch(/signed Netaira-0\.7\.0-linux-x86_64\.AppImage/)
    expect(existsSync(join(dir, 'Netaira-0.7.0-win-x64.exe.asc'))).toBe(false)
    // Anyone with the exported public key can verify.
    const verifier = mkdtempSync(join(tmpdir(), 'netaira-gpg-v-'))
    const v = { ...process.env, GNUPGHOME: verifier }
    execFileSync('gpg', ['--batch', '--import', join(dir, 'netaira-release-key.asc')], { env: v, stdio: 'ignore' })
    expect(spawnSync('gpg', ['--batch', '--verify', join(dir, 'SHA256SUMS.txt.asc'), join(dir, 'SHA256SUMS.txt')], { env: v }).status).toBe(0)
    writeFileSync(join(dir, 'SHA256SUMS.txt'), 'tampered\n')
    expect(spawnSync('gpg', ['--batch', '--verify', join(dir, 'SHA256SUMS.txt.asc'), join(dir, 'SHA256SUMS.txt')], { env: v }).status).not.toBe(0)
  })
})

describe('check-arch: a package is built for the CPU it is named after', () => {
  const pe = (machine: number) => {
    const b = Buffer.alloc(0x100)
    b.write('MZ', 0, 'latin1')
    b.writeUInt32LE(0x80, 0x3c)
    b.write('PE\0\0', 0x80, 'latin1')
    b.writeUInt16LE(machine, 0x84)
    return b
  }
  const elf = (machine: number) => {
    const b = Buffer.alloc(64)
    b.write('\x7fELF', 0, 'latin1')
    b[5] = 1
    b.writeUInt16LE(machine, 18)
    return b
  }
  it('reads PE and ELF machine fields', async () => {
    // @ts-expect-error plain .mjs without types
    const { machineOf } = await import('../scripts/check-arch.mjs')
    expect(machineOf(pe(0x8664))).toBe('x64')
    expect(machineOf(pe(0xaa64))).toBe('arm64')
    expect(machineOf(pe(0x14c))).toBeNull()
    expect(machineOf(elf(0x3e))).toBe('x64')
    expect(machineOf(elf(0xb7))).toBe('arm64')
    expect(machineOf(Buffer.from('#!/bin/sh\n'))).toBeNull()
  })
  it('the CLI fails on a mismatch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'netaira-arch-'))
    writeFileSync(join(dir, 'netaira.exe'), pe(0x8664))
    const script = join(ROOT, 'apps/desktop/scripts/check-arch.mjs')
    expect(spawnSync(process.execPath, [script, join(dir, 'netaira.exe'), 'x64']).status).toBe(0)
    const bad = spawnSync(process.execPath, [script, join(dir, 'netaira.exe'), 'arm64'], { encoding: 'utf8' })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/built for x64, expected arm64/)
  })
})
