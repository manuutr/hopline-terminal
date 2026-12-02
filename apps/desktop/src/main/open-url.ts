import { spawn } from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { app, shell } from 'electron'

/**
 * Opening a URL in the user's browser. Under WSL, Electron's shell.openExternal runs xdg-open,
 * which usually finds no browser in the Linux distribution ("xdg-open: no method available"), so
 * the Windows browser is reached directly instead.
 *
 * Never through cmd.exe: cmd re-parses its command line, so `&`, `|` and `^` in a URL (a link a
 * device printed, say) would run as commands even when passed as one argument. wslview (wslu) and
 * explorer.exe take the URL as a plain argument; every process is spawned without a shell.
 */

export interface UrlEnv {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  /** /proc/version, or '' when it cannot be read. */
  procVersion: string
  /** The file exists and is executable. */
  executable: (path: string) => boolean
}

export function hostUrlEnv(): UrlEnv {
  let procVersion = ''
  try { procVersion = process.platform === 'linux' ? readFileSync('/proc/version', 'utf8') : '' } catch { /* not Linux, or no /proc */ }
  return {
    platform: process.platform, env: process.env, procVersion,
    executable: (p) => { try { accessSync(p, constants.X_OK); return true } catch { return false } }
  }
}

export function isWsl(e: UrlEnv): boolean {
  return e.platform === 'linux' && (!!e.env.WSL_DISTRO_NAME || !!e.env.WSL_INTEROP || /microsoft|wsl/i.test(e.procVersion))
}

/**
 * First executable `name` on the PATH (absolute directories only), else null. POSIX paths always:
 * this only runs on Linux under WSL, and must not take the host's separators (tests run on Windows too).
 */
function onPath(name: string, e: UrlEnv): string | null {
  for (const dir of (e.env.PATH ?? '').split(posix.delimiter)) {
    if (!dir.startsWith('/')) continue
    const p = posix.join(dir, name)
    if (e.executable(p)) return p
  }
  return null
}

/**
 * The programs to try, in order, as [file, args]. Empty: use Electron's shell.openExternal.
 * WSL: wslview, then explorer.exe (from the PATH, or the usual Windows folder when Windows paths
 * are not appended to the WSL PATH).
 */
export function urlOpeners(url: string, e: UrlEnv): [string, string[]][] {
  if (!isWsl(e)) return []
  const out: [string, string[]][] = []
  const wslview = onPath('wslview', e)
  if (wslview) out.push([wslview, [url]])
  const explorer = onPath('explorer.exe', e) ?? (e.executable('/mnt/c/Windows/explorer.exe') ? '/mnt/c/Windows/explorer.exe' : null)
  if (explorer) out.push([explorer, [url]])
  return out
}

/** Start one opener; resolves true once it started (explorer.exe exits 1 even when it worked, so the exit code is not read). */
function start(file: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(file, args, { shell: false, stdio: 'ignore', detached: true, windowsHide: true })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}

/**
 * Open an http(s) URL in the user's browser. The caller validates and confirms it; this checks
 * again, so no other scheme (file:, ms-settings:, a UNC path) ever reaches an opener, and hands
 * each opener the parsed, normalized URL (spaces and quotes percent-encoded) as one argument.
 */
export async function openUrl(url: string, e: UrlEnv = hostUrlEnv(), run: (file: string, args: string[]) => Promise<boolean> = start, fallback: (url: string) => Promise<void> = (u) => shell.openExternal(u)): Promise<void> {
  let href: string
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error()
    href = u.href
  } catch {
    throw new Error('Only http and https links can be opened.')
  }
  // A test build never starts a real browser: the e2e fixture replaces shell.openExternal, which
  // the WSL openers below would go around (and open the developer's own browser mid-run).
  if (!e2eBuild()) for (const [file, args] of urlOpeners(href, e)) if (await run(file, args)) return
  await fallback(href)
}

/** An unpackaged build started by the e2e fixture (NETAIRA_E2E), the same test as main/index.ts. */
function e2eBuild(): boolean {
  try { return !!process.env['NETAIRA_E2E'] && !app.isPackaged } catch { return false }
}
