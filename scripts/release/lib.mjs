// Release-folder helpers used by .github/workflows/release.yml and RELEASING.md.
// No dependencies, so they run on a bare runner without `npm ci`. The feed files
// are edited line by line, which keeps the layout electron-builder wrote.
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** electron-updater feeds: latest.yml, latest-mac.yml, latest-linux.yml, beta*.yml, alpha*.yml. */
const FEED = /^(latest|beta|alpha)(-[\w.-]+)?\.yml$/

function feeds(dir) {
  return readdirSync(dir).filter((f) => FEED.test(f)).sort()
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function hashFile(path, algo, encoding) {
  return new Promise((resolve, reject) => {
    const h = createHash(algo)
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolve(h.digest(encoding)))
  })
}

function unquote(s) {
  return s.replace(/^(['"])(.*)\1$/, '$2')
}

/**
 * Set the staged-rollout share (`stagingPercentage`) in every feed.
 * 100 removes the key, so everyone is offered the update.
 * @param {string} dir release folder
 * @param {number|string} percent integer 0-100
 * @returns {string[]} the feed files written
 */
export function stage(dir, percent) {
  const n = typeof percent === 'string' && /^\s*\d+\s*$/.test(percent) ? Number(percent) : percent
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 100) {
    throw new Error(`staging percentage must be an integer 0-100, got ${JSON.stringify(percent)}`)
  }
  const names = feeds(dir)
  for (const name of names) {
    const path = join(dir, name)
    const kept = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => !/^stagingPercentage:/.test(line))
      .join('\n')
      .replace(/\n*$/, '\n')
    writeFileSync(path, n === 100 ? kept : `${kept}stagingPercentage: ${n}\n`)
  }
  return names
}

/**
 * Recompute sha512 (base64) and size in every feed for files whose bytes no
 * longer match, for example after an external tool signed them. Block map sizes
 * are dropped: a block map made before signing describes the old bytes, and
 * without the key electron-updater does a full download instead of failing.
 * @param {string} dir release folder
 * @returns {Promise<string[]>} one "feed: file" entry per rewritten sha512
 */
export async function refreshFeeds(dir) {
  const changed = []
  const cache = new Map()
  const actual = async (url) => {
    if (!cache.has(url)) {
      const path = join(dir, url)
      cache.set(url, isFile(path) ? { sha512: await hashFile(path, 'sha512', 'base64'), size: statSync(path).size } : null)
    }
    return cache.get(url)
  }

  for (const name of feeds(dir)) {
    const path = join(dir, name)
    const lines = readFileSync(path, 'utf8').split('\n')
    const topPath = lines.map((l) => /^path:\s*(.+?)\s*$/.exec(l)).find(Boolean)?.[1]
    const out = []
    let entry = null // url of the current `files:` list item
    for (const line of lines) {
      if (/^\s*blockMapSize:/.test(line)) continue
      let m
      if ((m = /^\s*-\s+url:\s*(.+?)\s*$/.exec(line))) {
        entry = unquote(m[1])
      } else if (/^\S/.test(line)) {
        entry = null // back at the top level
        if ((m = /^sha512:\s*(.+?)\s*$/.exec(line)) && topPath) {
          const a = await actual(unquote(topPath))
          if (a && unquote(m[1]) !== a.sha512) {
            changed.push(`${name}: ${unquote(topPath)}`)
            out.push(`sha512: ${a.sha512}`)
            continue
          }
        }
      } else if (entry && (m = /^(\s+)sha512:\s*(.+?)\s*$/.exec(line))) {
        const a = await actual(entry)
        if (a && unquote(m[2]) !== a.sha512) {
          changed.push(`${name}: ${entry}`)
          out.push(`${m[1]}sha512: ${a.sha512}`)
          continue
        }
      } else if (entry && (m = /^(\s+)size:\s*(\d+)\s*$/.exec(line))) {
        const a = await actual(entry)
        if (a && Number(m[2]) !== a.size) {
          out.push(`${m[1]}size: ${a.size}`)
          continue
        }
      }
      out.push(line)
    }
    writeFileSync(path, out.join('\n'))
  }
  return changed
}

/**
 * A Windows arm64 build's feeds, renamed by release.yml so they do not overwrite the x64 ones
 * (`latest.yml.arm64`, `beta.yml.arm64`). Both builds read `latest.yml`: electron-updater has no
 * per-arch feed name on Windows (it has one on Linux: latest-linux-arm64.yml).
 */
const ARCH_PART = /^((?:latest|beta|alpha)(?:-[\w.-]+)?\.yml)\.arm64$/

/** The `files:` list items of a feed, as lines, and the lines around them. */
function splitFiles(text, name) {
  const lines = text.replace(/\n*$/, '').split('\n')
  const start = lines.findIndex((l) => /^files:\s*$/.test(l))
  if (start < 0) throw new Error(`${name}: no files: list`)
  let end = start + 1
  while (end < lines.length && !/^\S/.test(lines[end])) end++
  return { before: lines.slice(0, start + 1), items: lines.slice(start + 1, end), after: lines.slice(end) }
}

function topValue(text, key) {
  const m = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm').exec(text)
  return m ? unquote(m[1]) : null
}

/**
 * Merge each `<feed>.yml.arm64` into `<feed>.yml`: the arm64 installer is appended to the x64
 * feed's `files:` list and the `.arm64` file is removed. The top-level `path`/`sha512` stay the x64
 * installer's, so updaters that ignore `files:` keep getting what they always got. electron-updater
 * (NsisUpdater → findFile) picks the `.exe` whose name contains `process.arch`, so an x64 install
 * gets `-win-x64.exe` and an arm64 install gets `-win-arm64.exe` from the same feed, the way one
 * latest-mac.yml serves both Mac builds.
 * @param {string} dir release folder
 * @returns {string[]} the feeds written
 */
export function mergeArchFeeds(dir) {
  const written = []
  for (const part of readdirSync(dir).sort()) {
    const m = ARCH_PART.exec(part)
    if (!m) continue
    const target = m[1]
    const partPath = join(dir, part)
    const targetPath = join(dir, target)
    if (!isFile(targetPath)) throw new Error(`${part}: no ${target} to merge into (the x64 build is missing)`)
    const a = readFileSync(targetPath, 'utf8')
    const b = readFileSync(partPath, 'utf8')
    if (topValue(a, 'version') !== topValue(b, 'version')) {
      throw new Error(`${part}: version ${topValue(b, 'version')} does not match ${target} (${topValue(a, 'version')})`)
    }
    const x = splitFiles(a, target)
    const y = splitFiles(b, part)
    const urls = (items) => items.map((l) => /^\s*-\s+url:\s*(.+?)\s*$/.exec(l)).filter(Boolean).map((u) => unquote(u[1]))
    const have = new Set(urls(x.items))
    const add = urls(y.items)
    if (!add.length) throw new Error(`${part}: no installer listed`)
    for (const u of add) {
      if (have.has(u)) throw new Error(`${part}: ${u} is already in ${target}`)
      if (!/arm64/.test(u)) throw new Error(`${part}: ${u} is not an arm64 file`)
    }
    for (const u of urls(x.items)) if (/arm64/.test(u)) throw new Error(`${target}: ${u} should be in ${part}`)
    writeFileSync(targetPath, `${[...x.before, ...x.items, ...y.items, ...x.after].join('\n')}\n`)
    rmSync(partPath)
    written.push(target)
  }
  return written
}

/** Release artifacts: everything except feeds, checksums, signatures and dotfiles. */
function isArtifact(name) {
  return !(FEED.test(name) || ARCH_PART.test(name) || name.endsWith('.sha256') || name.endsWith('.asc') || name === 'SHA256SUMS.txt' || name.startsWith('.'))
}

/**
 * Write SHA256SUMS.txt covering every artifact (`sha256sum -c SHA256SUMS.txt` accepts it). One
 * file for all of them keeps the release page short; the app's Update button reads it too.
 * @param {string} dir release folder
 * @returns {Promise<string[]>} the SHA256SUMS.txt rows
 */
export async function checksums(dir) {
  const rows = []
  for (const name of readdirSync(dir).sort()) {
    if (!isArtifact(name) || !isFile(join(dir, name))) continue
    rows.push(`${await hashFile(join(dir, name), 'sha256', 'hex')}  ${name}`)
  }
  writeFileSync(join(dir, 'SHA256SUMS.txt'), rows.length ? `${rows.join('\n')}\n` : '')
  return rows
}

/** What a 1.6 or older install's Update button downloads (update/manual.ts installerAsset at v1.6.0). */
const LEGACY_INSTALLER = /^Netaira-(\d[^]*-(?:win-(?:x64|arm64)\.exe|mac-(?:x64|arm64)\.dmg|linux-(?:x86_64|arm64)\.AppImage|linux-(?:amd64|arm64)\.deb|linux-(?:x86_64|aarch64)\.rpm))$/

/**
 * Copy each installer under its name from before the rename (Hopline-Terminal-<version>-…), so the
 * Update button of an install from 1.6 or older finds its file and checksum in this release.
 * Run before `sums`. Drop once every supported install is 1.7 or newer.
 * @param {string} dir release folder
 * @returns {string[]} the names written
 */
export function legacyCopies(dir) {
  const written = []
  for (const name of readdirSync(dir).sort()) {
    const m = LEGACY_INSTALLER.exec(name)
    if (!m || !isFile(join(dir, name))) continue
    const legacy = `Hopline-Terminal-${m[1]}`
    copyFileSync(join(dir, name), join(dir, legacy))
    written.push(legacy)
  }
  return written
}
