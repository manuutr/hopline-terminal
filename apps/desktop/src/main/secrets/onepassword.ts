import { spawn } from 'node:child_process'
import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { isOpReference, OP_INSTALL_URL } from '@shared/onepassword'

/**
 * Reads a password from 1Password with the official CLI (`op read <reference>`), in main only.
 *
 * Hardened like the subscription clients (llm/account-clients.ts): the executable is an absolute
 * path from a fixed list of install locations, it runs without a shell with an argument array,
 * a small allowlisted environment, a timeout and an output cap. The reference is validated before
 * anything runs. The value goes back to the caller and nowhere else: it is not logged, not cached
 * after the read finishes, and no error message carries it or anything `op` printed.
 */

export type OnePasswordFailure = 'not-installed' | 'not-signed-in' | 'declined' | 'not-found' | 'timeout' | 'invalid' | 'failed'

export class OnePasswordError extends Error {
  constructor(
    readonly code: OnePasswordFailure,
    message: string
  ) {
    super(message)
    this.name = 'OnePasswordError'
  }
}

const MESSAGES: Record<OnePasswordFailure, string> = {
  'not-installed': `1Password CLI (op) is not installed. Install it from ${OP_INSTALL_URL} and turn on "Integrate with 1Password CLI" in the 1Password app.`,
  'not-signed-in': '1Password CLI is not signed in. Unlock the 1Password app with "Integrate with 1Password CLI" turned on, or sign in with `op signin`.',
  declined: '1Password did not approve the request. Approve it in the 1Password prompt and try again.',
  'not-found': '1Password could not find that item or field. Check the vault, item and field names in the reference.',
  timeout: '1Password did not answer in time. If it asked for approval, approve it and try again.',
  invalid: 'That is not a 1Password secret reference. Use op://Vault/Item/field (letters, digits, spaces, "-", "_" and "." only).',
  failed: '1Password CLI could not read the secret. Run `op read` with the same reference in a terminal to see why.'
}

const fail = (code: OnePasswordFailure) => new OnePasswordError(code, MESSAGES[code])

/** Where `op` may be installed, in order: the PATH, then the usual install folders. Absolute paths only. */
export function opCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const win = platform === 'win32'
  const { join, delimiter, isAbsolute } = win ? win32 : posix
  const exe = win ? 'op.exe' : 'op'
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter)
  if (win) {
    const local = env.LOCALAPPDATA
    if (local && isAbsolute(local)) {
      dirs.push(join(local, 'Microsoft', 'WinGet', 'Links'))
      dirs.push(join(local, 'Microsoft', 'WinGet', 'Packages', 'AgileBits.1Password.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe'))
    }
    for (const pf of [env.ProgramFiles, 'C:\\Program Files']) if (pf && isAbsolute(pf)) dirs.push(join(pf, '1Password CLI'))
  } else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  return [...new Set(dirs.filter((d) => d && isAbsolute(d)).map((d) => join(d, exe)))]
}

/** The first candidate that is an executable file. */
export async function findOp(candidates: string[]): Promise<string> {
  for (const file of candidates) {
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile()) return file
    } catch {
      /* the next location */
    }
  }
  throw fail('not-installed')
}

/** Variables `op` reads: account selection, service accounts, Connect, its config dir, desktop-app unlock. */
const OP_VARS = ['OP_ACCOUNT', 'OP_SERVICE_ACCOUNT_TOKEN', 'OP_CONNECT_HOST', 'OP_CONNECT_TOKEN', 'OP_CONFIG_DIR', 'OP_BIOMETRIC_UNLOCK_ENABLED', 'OP_CACHE']
/**
 * The real home and config folders pass through (unlike the AI clients' throwaway profile): `op`
 * finds its account config and talks to the 1Password app through them. Proxy and CA settings
 * pass through so a company proxy works. Nothing else: no SSH agent, no API keys, no preloads.
 */
const BASE_VARS = [
  'PATH', 'Path', 'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'SystemRoot', 'WINDIR', 'COMSPEC',
  'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'
]

export function opEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const name of [...BASE_VARS, ...OP_VARS]) if (env[name]) out[name] = env[name]
  // `op signin` in a shell exports OP_SESSION_<account>: honour one if Hopline Terminal inherited it.
  for (const [name, v] of Object.entries(env)) if (/^OP_SESSION_[A-Za-z0-9_]{1,64}$/.test(name) && v) out[name] = v
  out.NO_COLOR = '1'
  return out
}

/**
 * Which failure `op` reported. Its stderr is read for this and then dropped: it is never shown,
 * logged or returned. Patterns follow the messages 1Password CLI 2 prints; anything else is the
 * generic failure (which still names no value).
 */
export function classifyOpError(stderr: string): OnePasswordFailure {
  // `op` puts vault, item and field names in double quotes: a vault called "Sign in" must not read
  // as a sign-in failure, so quoted names and references are left out of the match. (Not single
  // quotes: "isn't" and "couldn't" are part of the messages.)
  const s = stderr
    .replace(/op:\/\/\S+/g, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .toLowerCase()
  if (/dismissed|denied|declined|cancel+ed|not authori[sz]ed|unauthori[sz]ed/.test(s)) return 'declined'
  if (/not currently signed in|not signed in|no accounts? configured|account is not signed in|sign in|signin|session expired|unlock|connecting to desktop app|couldn't connect|could not connect|desktop app/.test(s)) return 'not-signed-in'
  if (/isn't an item|isn't a vault|isn't a field|isn't a section|could not find|couldn't find|not found|no item|no such|does not exist|doesn't exist|more than one item matches/.test(s)) return 'not-found'
  if (/invalid secret reference|invalid reference|could not parse/.test(s)) return 'invalid'
  return 'failed'
}

export interface OpRunOptions {
  timeoutMs: number
  maxBytes: number
  env: NodeJS.ProcessEnv
}

/** One `op read`. Resolves with stdout minus exactly one trailing newline. */
export function runOp(bin: string, reference: string, o: OpRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['read', reference], { env: o.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    const out: Buffer[] = []
    let size = 0
    let err = ''
    let oversized = false
    let timedOut = false
    const stop = () => {
      if (!child.pid) return
      try {
        if (process.platform === 'win32') {
          spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
        } else process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill()
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, o.timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > o.maxBytes) {
        if (!oversized) stop()
        oversized = true
        return
      }
      out.push(chunk)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (err.length < 16_384) err += chunk.slice(0, 16_384 - err.length)
    })
    const wipe = () => {
      for (const b of out) b.fill(0)
      out.length = 0
    }
    child.once('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      wipe()
      reject(fail(e.code === 'ENOENT' || e.code === 'EACCES' ? 'not-installed' : 'failed'))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (timedOut) return (wipe(), reject(fail('timeout')))
      if (oversized) return (wipe(), reject(fail('failed')))
      if (code !== 0) return (wipe(), reject(fail(classifyOpError(err))))
      const all = Buffer.concat(out)
      wipe()
      let value = all.toString('utf8')
      all.fill(0)
      value = value.endsWith('\r\n') ? value.slice(0, -2) : value.endsWith('\n') ? value.slice(0, -1) : value
      if (!value) return reject(new OnePasswordError('not-found', 'That 1Password field is empty.'))
      resolve(value)
    })
  })
}

export interface OnePasswordOptions {
  /** Install locations to try (absolute). Default: opCandidates for this machine. Tests pass a temp dir. */
  candidates?: () => string[]
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  maxBytes?: number
}

/**
 * Serialises reads: a multi-device run over twenty sessions with the same profile must not raise
 * twenty approval prompts at once. Reads of the same reference that overlap share one `op` run;
 * nothing is kept once it finishes.
 */
export class OnePassword {
  private tail: Promise<unknown> = Promise.resolve()
  private inflight = new Map<string, Promise<string>>()

  constructor(private readonly o: OnePasswordOptions = {}) {}

  read(reference: string): Promise<string> {
    if (!isOpReference(reference)) return Promise.reject(fail('invalid'))
    const running = this.inflight.get(reference)
    if (running) return running
    const p = this.tail.then(async () => {
      const env = this.o.env ?? process.env
      const bin = await findOp(this.o.candidates ? this.o.candidates() : opCandidates(process.platform, env))
      return runOp(bin, reference, { env: opEnvironment(env), timeoutMs: this.o.timeoutMs ?? 30_000, maxBytes: this.o.maxBytes ?? 64 * 1024 })
    })
    this.tail = p.catch(() => undefined)
    this.inflight.set(reference, p)
    const done = () => {
      if (this.inflight.get(reference) === p) this.inflight.delete(reference)
    }
    p.then(done, done)
    return p
  }

  /** Read and discard: whether the reference resolves, never what it holds. */
  async test(reference: string): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      await this.read(reference)
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e instanceof OnePasswordError ? e.message : MESSAGES.failed }
    }
  }
}
