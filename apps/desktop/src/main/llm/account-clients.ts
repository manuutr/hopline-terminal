import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { ACCOUNTS, EFFORTS, isModelId, type AccountAction, type AccountProvider, type AccountState, type Effort } from '@shared/providers'
import type { SettingsService } from '../settings'
import { fitContext } from './context'
import { randomUUID } from 'node:crypto'
import type { LlmProvider, Part, ToolSpec, TurnRequest, TurnResult } from './types'

type Options = { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; input?: string; onOutput?: (chunk: string, stdout?: boolean) => void }
type Execute = (bin: string, args: string[], opts: Options) => Promise<string>
const verificationUrls = { chatgpt: 'https://auth.openai.com/codex/device', copilot: 'https://github.com/login/device' }
const loginLimit = 15 * 60_000

/** Stop a client and everything it started (its own process group; taskkill /t on Windows). */
function killTree(child: ChildProcessWithoutNullStreams): void {
  if (!child.pid) return
  try {
    if (process.platform === 'win32') {
      spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
    } else process.kill(-child.pid, 'SIGKILL')
  } catch { child.kill() }
}

/** Run the official executable directly. Only the parsed answer or a fixed error can leave main. */
const execute: Execute = (bin, args, { cwd, env, signal, input, onOutput }) => new Promise((resolve, reject) => {
  signal.throwIfAborted()
  const child: ChildProcessWithoutNullStreams = spawn(bin, args, { cwd, env, shell: false, windowsHide: true, stdio: 'pipe', detached: process.platform !== 'win32' })
  let text = '', size = 0, oversized = false
  const stop = () => killTree(child)
  signal.addEventListener('abort', stop, { once: true })
  const read = (data: string, stdout: boolean) => {
    size += Buffer.byteLength(data)
    if (size > 2 * 1024 * 1024) {
      if (!oversized) stop()
      oversized = true
      return
    }
    if (stdout) text += data
    onOutput?.(data, stdout)
  }
  child.stdout.setEncoding('utf8').on('data', chunk => read(chunk, true))
  child.stderr.setEncoding('utf8').on('data', chunk => read(chunk, false))
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  child.once('error', () => {
    signal.removeEventListener('abort', stop)
    reject(new Error('The provider client could not start. Check its installation.'))
  })
  child.once('close', code => {
    signal.removeEventListener('abort', stop)
    if (signal.aborted) reject(new Error('The request was cancelled or timed out.'))
    else if (oversized || code !== 0) reject(new Error('The provider client did not complete the request. Check your sign-in, subscription, and CLI version.'))
    else resolve(text)
  })
})

/** A long-running client spoken to line by line (Codex `app-server`, JSON-RPC over stdio). */
export interface ClientProcess {
  write(line: string): void
  /** Close stdin: the server finishes and exits. */
  end(): void
  kill(): void
  onLine(cb: (line: string) => void): void
  onStderr(cb: (chunk: string) => void): void
  /** The exit code; null when the client could not start or was killed. */
  exited: Promise<number | null>
}
export type Serve = (bin: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ClientProcess

/** Start the official client as a server: no shell, its own process group, at most 16 MiB of output. */
export const serve: Serve = (bin, args, { cwd, env }) => {
  const child: ChildProcessWithoutNullStreams = spawn(bin, args, { cwd, env, shell: false, windowsHide: true, stdio: 'pipe', detached: process.platform !== 'win32' })
  const lines: ((line: string) => void)[] = [], errs: ((chunk: string) => void)[] = []
  let buf = '', size = 0, stopped = false
  // Past either cap nothing more is read: what follows could be the tail of an oversized message.
  const stop = () => { stopped = true; buf = ''; killTree(child) }
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (stopped) return
    size += chunk.length
    if (size > 16 * 1024 * 1024) return stop()
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) for (const cb of lines) cb(line)
    }
    // One message over 4 MiB: stop the client (like the 16 MiB cap). Dropping it and reading on
    // could take the rest of an oversized message for a message of its own.
    if (buf.length > 4 * 1024 * 1024) stop()
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { for (const cb of errs) cb(chunk) })
  child.stdin.on('error', () => {})
  const exited = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(null))
    child.once('close', code => resolve(code))
  })
  return {
    write: line => { if (child.stdin.writable) child.stdin.write(line + '\n') },
    end: () => child.stdin.end(),
    kill: () => killTree(child),
    onLine: cb => { lines.push(cb) },
    onStderr: cb => { errs.push(cb) },
    exited
  }
}

/**
 * Where an official client may be, in order: the PATH, the usual install folders, then (Copilot) the
 * copy `gh copilot` downloads into GitHub CLI's data folder. That copy is the same official
 * release, and gh never puts it on the PATH, so people who run `gh copilot` have no `copilot`.
 */
export function clientCandidates(id: AccountProvider, platform: NodeJS.Platform, arch: string, env: NodeJS.ProcessEnv, home: string): string[] {
  const command = ACCOUNTS[id].command
  const win = platform === 'win32'
  // Paths for the platform asked about (the same as the host's in the app; tests ask for others).
  const { join, delimiter } = win ? win32 : posix
  // Review 1.5 M9: on Windows only a drive-letter path counts. A rooted path with no drive
  // (`\usr\local\bin`) resolves against the current drive, where another user may create it,
  // and a UNC path reaches another machine; the POSIX install folders are added off Windows only.
  const isAbsolute = win ? (p: string) => /^[A-Za-z]:[\\/]/.test(p) : posix.isAbsolute
  const dirs = [...(env.PATH ?? '').split(delimiter), join(home, '.local', 'bin'), ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])]
  const out: string[] = []
  for (const dir of dirs.filter(isAbsolute)) {
    out.push(join(dir, command + (win ? '.exe' : '')))
    if (win) {
      // npm's .cmd shim requires a shell. Prefer the native executable it installs.
      const architecture = arch === 'arm64' ? 'arm64' : 'x64'
      if (id === 'copilot') out.push(join(dir, 'node_modules', '@github', 'copilot', 'node_modules', '@github', 'copilot-win32-' + architecture, 'copilot.exe'))
      else {
        const triple = (architecture === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc'
        out.push(join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-' + architecture, 'vendor', triple, 'codex', 'codex.exe'))
      }
    }
  }
  if (id === 'copilot') {
    // GitHub CLI's data folder (go-gh config.DataDir): XDG_DATA_HOME, LOCALAPPDATA on Windows, else ~/.local/share.
    const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? join(env.XDG_DATA_HOME, 'gh')
      : win && env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA) ? join(env.LOCALAPPDATA, 'GitHub CLI')
      : join(home, '.local', 'share', 'gh')
    out.push(join(data, 'copilot', win ? 'copilot.exe' : 'copilot'))
    // A GUI launch may lack XDG_DATA_HOME even when the shell sets it; gh's default is still worth a look.
    if (!win) out.push(join(home, '.local', 'share', 'gh', 'copilot', 'copilot'))
  }
  return [...new Set(out)]
}

async function findClient(id: AccountProvider): Promise<string> {
  for (const file of clientCandidates(id, process.platform, process.arch, process.env, homedir())) {
    try { await access(file, constants.X_OK); return file } catch { /* Try the next installed location. */ }
  }
  const alt = id === 'copilot' ? ' (or run `gh copilot` once)' : ''
  throw new Error(`Install ${ACCOUNTS[id].client}${alt} and make its executable available to Netaira.`)
}

function environment(id: AccountProvider, profile: string): NodeJS.ProcessEnv {
  // Dedicated home and provider config. Never inherit API keys, SSH agents, personal CLI
  // config, custom model endpoints, plugins, Node preload scripts, or GitHub tokens.
  const env: NodeJS.ProcessEnv = {}
  // Proxy and CA settings pass through: behind a TLS-inspecting company proxy the client cannot
  // reach its provider without them, and they carry no account credential of their own.
  const network = ['HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SSL_CERT_DIR']
  for (const name of ['PATH','SystemRoot','WINDIR','COMSPEC','TMP','TEMP','TMPDIR','LANG','Display','DISPLAY','WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR', ...network]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return {
    ...env, HOME: profile, USERPROFILE: profile, APPDATA: join(profile, 'config'), LOCALAPPDATA: join(profile, 'local'),
    XDG_CONFIG_HOME: join(profile, 'config'), XDG_DATA_HOME: join(profile, 'data'), XDG_CACHE_HOME: join(profile, 'cache'),
    GH_CONFIG_DIR: join(profile, 'gh'), NO_COLOR: '1', DO_NOT_TRACK: '1',
    ...(id === 'chatgpt' ? { CODEX_HOME: join(profile, 'client') } : { COPILOT_HOME: join(profile, 'client'), COPILOT_CACHE_HOME: join(profile, 'cache') })
  }
}

/**
 * Codex CLI has no "no tools" switch like Copilot's `--available-tools=`, so it is locked down in
 * three layers (checked against Codex CLI 0.172.0 with a local fake Responses API; docs/guide/ai-assistant.md):
 * 1. Its tools are switched off by feature: shell, exec, plugins, hooks, browsers, computer use,
 *    ChatGPT apps (connectors), images, goals, agents. `--disable` refuses an unknown name, so a
 *    renamed feature stops the client (fails closed) instead of leaving the tool on; `-c
 *    features.x=false` is ignored when unknown and only adds belt and braces. What a model still
 *    sees is apply_patch (writes refused below), MCP resource listing (no servers: user config is
 *    ignored), the clock, and sub-agents that inherit all of this.
 * 2. The permission profile denies the whole filesystem and the network, and approvals never
 *    escalate: a patch is "rejected by the read-only sandbox", and a shell cannot even start.
 * 3. codexAnswer() discards a turn whose events show Codex ran a tool of its own. Only a backstop:
 *    the gpt-6 "code mode" `exec` tool calls its nested tools (apply_patch, MCP resources) without
 *    any JSONL event, so those rely on layers 1 and 2.
 * Device commands only ever run through the fenced protocol below, in main, through the guard.
 */
const codexLockdown = [
  '-c', 'default_permissions="netaira"', '-c', 'permissions.netaira.filesystem={":root"="deny"}',
  '-c', 'permissions.netaira.network.enabled=false', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '-c', 'tools.experimental_request_user_input.enabled=false', '-c', 'include_environment_context=false',
  '-c', 'cli_auth_credentials_store="file"', '-c', 'project_doc_max_bytes=0', '-c', 'forced_login_method="chatgpt"',
  ...['shell_tool','unified_exec','plugins','hooks','browser_use','image_generation','view_image','goals','multi_agent','multi_agent_v2',
    'apps','computer_use','browser_use_external'].flatMap(f => ['--disable', f]),
  ...['in_app_browser','tool_suggest','skill_search','remote_plugin','skill_mcp_dependency_install','workspace_dependencies','memories','remote_control']
    .flatMap(f => ['-c', `features.${f}=false`])
]

/** `codex exec` with the lockdown (kept for reference and tests; turns use the app-server below). */
export const codexFlags = ['exec', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--json', ...codexLockdown, '-']

/**
 * `codex app-server` (JSON-RPC over stdio, checked against Codex CLI 0.172.0) with the same
 * lockdown: every `-c` and `--disable` above. It streams reasoning summaries and the answer as
 * deltas, which `exec --json` never does (it emits a reasoning item once, complete, and drops an
 * empty one). The exec-only flags have equivalents: the thread is started `ephemeral` with approval
 * "never" (codexTurn); there is no git check; and `--ignore-user-config` / `--ignore-rules` only
 * skip `config.toml` and `rules/` in CODEX_HOME, which the throwaway profile never contains (only
 * `auth.json` is written there). The sandbox is never passed per thread: that would replace the
 * netaira permission profile. "detailed" asks for a reasoning summary (auto|concise|detailed|none);
 * the catalog's default for most models is none.
 */
export const codexServerFlags = ['app-server', '--listen', 'stdio://', ...codexLockdown, '-c', 'model_reasoning_summary="detailed"']

/** Codex `--json` item types that are only text: anything else means Codex used a tool of its own. */
const CODEX_TEXT_ITEMS = new Set(['agent_message', 'reasoning', 'error', 'todo_list'])

/**
 * The final agent message and usage of Codex CLI's JSONL output (`exec --json`). A turn in which
 * Codex ran a tool of its own (a command, a file change, an MCP or app call, a web search, a
 * sub-agent) is discarded: device work only goes through Netaira's tools.
 */
export function codexAnswer(out: string): { answer: string; usage?: TurnResult['usage'] } {
  let answer = '', usage: TurnResult['usage'], complete = false
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { throw new Error('Codex returned an unreadable response.') }
    if (typeof event?.type === 'string' && event.type.startsWith('item.')) {
      const kind = event.item?.type
      if (typeof kind !== 'string' || !CODEX_TEXT_ITEMS.has(kind)) throw new Error('Codex tried to use one of its own tools, which Netaira switches off. The answer was discarded. Update Codex CLI, or ask again.')
    }
    if (event?.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') answer = event.item.text
    if (event?.type === 'turn.completed') {
      complete = true
      if (Number.isSafeInteger(event.usage?.input_tokens) && Number.isSafeInteger(event.usage?.output_tokens)) usage = { inputTokens: event.usage.input_tokens, outputTokens: event.usage.output_tokens }
    }
  }
  if (!complete) throw new Error('Codex did not finish its answer.')
  return { answer, usage }
}
/** app-server item types that are only text; anything else means Codex used a tool of its own. */
const CODEX_SERVER_TEXT_ITEMS = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction'])
/**
 * Raw Responses API item types (`rawResponseItem/completed`) that are only text or bookkeeping
 * (`additional_tools` is the tool list Codex sends the model). Anything else is the model calling
 * a tool. Codex answers a call to a tool it does not offer with "unsupported call" and no item
 * event, and its code-mode `exec` tool runs nested tools without one (both checked against Codex
 * CLI 0.172.0), so the raw items are the only place such an attempt shows: the turn is discarded,
 * failing closed on any type not listed here.
 */
const CODEX_RAW_TEXT_ITEMS = new Set(['message', 'additional_tools', 'agent_message', 'reasoning', 'compaction', 'compaction_trigger', 'context_compaction', 'configuration_update'])
const CODEX_OWN_TOOL = 'Codex tried to use one of its own tools, which Netaira switches off. The answer was discarded. Update Codex CLI, or ask again.'

/**
 * The answer as it streams, up to the tool block: text before a `netaira-tool-calls` fence is shown
 * as it arrives, the block never is. A tail that could still become the fence, and surrounding
 * whitespace, wait for the next delta, so what was shown is always a prefix of the trimmed text
 * parseToolReply keeps (the adapter then sends only the rest).
 */
export class AnswerStream {
  private full = ''
  shown = ''
  constructor(private readonly emit: (text: string) => void) {}

  push(delta: string): void {
    this.full += delta
    const fence = '```' + TOOL_FENCE
    const at = this.full.indexOf(fence)
    let safe = at >= 0 ? at : this.full.length
    if (at < 0) for (let k = Math.min(fence.length - 1, safe); k > 0; k--) if (this.full.endsWith(fence.slice(0, k))) { safe -= k; break }
    const visible = this.full.slice(0, safe).trim()
    if (visible.length > this.shown.length && visible.startsWith(this.shown)) {
      this.emit(visible.slice(this.shown.length))
      this.shown = visible
    }
  }

  /** The final text to show: only what has not been shown yet (nothing if it no longer matches). */
  rest(final: string): string {
    return final.startsWith(this.shown) ? final.slice(this.shown.length) : ''
  }
}

/**
 * A turn failure from Codex as one of a few fixed messages. The provider's own text is only read
 * to pick one, never shown: it can echo the prompt, device output, a URL or a credential.
 */
export function codexError(message: unknown): string {
  const text = typeof message === 'string' ? message.toLowerCase() : ''
  if (/usage limit|rate.?limit|quota|too many requests|\b429\b/.test(text)) return 'Codex: your ChatGPT plan has reached its usage limit. Try again later.'
  if (/\b401\b|unauthori[sz]ed|not (logged|signed) in|(log ?in|sign ?in) (required|expired)|(refresh|access) token|authenticat/.test(text)) return 'Codex: the ChatGPT sign-in is no longer valid. Disconnect and sign in again.'
  if (/model\b.{0,80}\b(not (found|supported|available)|does not exist|unknown|unsupported)|(unknown|unsupported|invalid) model/.test(text)) return 'Codex: the selected model is not available to this account. Pick another model, or use the account default.'
  return 'The provider client did not complete the request. Check your sign-in, subscription, and CLI version.'
}

/**
 * One turn over Codex app-server's JSON-RPC: initialize, an ephemeral thread with approval "never"
 * (the model, if chosen, as data), a turn with the prompt, the effort and a detailed reasoning
 * summary. Reasoning summary deltas go to `thinking`, answer deltas to `answer` (up to the tool
 * block), every event counts as activity. A tool item of Codex's own, or any request from the
 * server (approvals, user input, dynamic tools), ends the turn: device work only goes through
 * Netaira's tools. Returns the joined answer, usage and the model the server named.
 */
export function codexTurn(proc: ClientProcess, o: {
  cwd: string; prompt: string; selection: AccountSelection; signal: AbortSignal
  progress: JsonlProgress; answer: AnswerStream; activity: () => void; debug?: (line: string) => void
}): Promise<{ answer: string; usage?: TurnResult['usage']; model?: string }> {
  return new Promise((resolve, reject) => {
    let next = 1, done = false, threadId = '', turnId = '', model: string | undefined, usage: TurnResult['usage']
    const pending = new Map<number, (r: { result?: unknown; error?: { message?: unknown } }) => void>()
    const parts = new Map<string, string>()
    let lastAnswerItem = ''
    const finish = (err: Error | null) => {
      if (done) return
      done = true
      o.signal.removeEventListener('abort', onAbort)
      if (err) {
        proc.kill()
        return reject(err)
      }
      const answer = [...parts.values()].map(t => t.trim()).filter(Boolean).join('\n\n')
      resolve({ answer, usage, ...(model ? { model } : {}) })
    }
    const onAbort = () => finish(new Error('The request was cancelled or timed out.'))
    o.signal.addEventListener('abort', onAbort, { once: true })
    const request = (method: string, params: unknown) => new Promise<unknown>((ok, fail) => {
      const id = next++
      pending.set(id, r => r.error ? fail(new Error(codexError(r.error.message))) : ok(r.result))
      proc.write(JSON.stringify({ id, method, params }))
    })
    const item = (it: unknown): { id: string; type: string; text?: unknown; summary?: unknown } | null =>
      it && typeof it === 'object' && typeof (it as { type?: unknown }).type === 'string'
        ? { ...(it as { type: string }), id: String((it as { id?: unknown }).id ?? '') }
        : null

    proc.onStderr(() => o.activity())
    proc.onLine(line => {
      if (done) return
      o.activity()
      let m: { id?: unknown; method?: unknown; params?: Record<string, unknown>; result?: unknown; error?: { message?: unknown } }
      try { m = JSON.parse(line) } catch { return }
      if (!m || typeof m !== 'object') return
      const method = typeof m.method === 'string' ? m.method : ''
      const p = m.params && typeof m.params === 'object' ? m.params : {}
      const it = item(p['item'])
      o.debug?.(`[provider-event] chatgpt ${method ? method.slice(0, 80) : 'response'}${it ? ' ' + it.type.slice(0, 40) : ''}`)
      if (!method) {
        if (typeof m.id === 'number') pending.get(m.id)?.(m)
        return
      }
      if (m.id !== undefined) {
        // A request from the server, whatever its name: nothing is approved or answered here, and
        // the turn ends (fail closed: a request Netaira does not know of may be Codex acting).
        proc.write(JSON.stringify({ id: m.id, error: { code: -32601, message: 'Not available in Netaira.' } }))
        return finish(new Error(CODEX_OWN_TOOL))
      }
      // Codex's own tools end the turn on any thread (a sub-agent's included), so these checks
      // come before the thread filter below.
      if (method === 'rawResponseItem/completed') {
        const raw = p['item'] && typeof p['item'] === 'object' ? (p['item'] as { type?: unknown }).type : undefined
        return typeof raw === 'string' && CODEX_RAW_TEXT_ITEMS.has(raw) ? undefined : finish(new Error(CODEX_OWN_TOOL))
      }
      if ((method === 'item/started' || method === 'item/completed') && it && !CODEX_SERVER_TEXT_ITEMS.has(it.type)) return finish(new Error(CODEX_OWN_TOOL))
      if (p['threadId'] !== undefined && threadId && p['threadId'] !== threadId) return
      switch (method) {
        case 'item/started':
        case 'item/completed':
          if (!it) return
          if (method === 'item/completed' && it.type === 'agentMessage' && typeof it.text === 'string') parts.set(it.id, it.text)
          // A summary that arrived without deltas (older clients) still reaches the panel, once.
          if (method === 'item/completed' && it.type === 'reasoning' && Array.isArray(it.summary))
            it.summary.forEach((t: unknown, i: number) => { if (typeof t === 'string' && !o.progress.has(`${it.id}:${i}`)) o.progress.reasoning(`${it.id}:${i}`, t) })
          return
        case 'item/reasoning/summaryTextDelta':
          if (typeof p['delta'] === 'string') o.progress.reasoningDelta(`${String(p['itemId'])}:${Number(p['summaryIndex']) || 0}`, p['delta'])
          return
        case 'item/agentMessage/delta': {
          if (typeof p['delta'] !== 'string') return
          const key = String(p['itemId'])
          if (lastAnswerItem && key !== lastAnswerItem) o.answer.push('\n\n')
          lastAnswerItem = key
          parts.set(key, (parts.get(key) ?? '') + p['delta'])
          o.answer.push(p['delta'])
          return
        }
        case 'thread/tokenUsage/updated': {
          const t = (p['tokenUsage'] as { total?: { inputTokens?: unknown; outputTokens?: unknown } } | undefined)?.total
          if (Number.isSafeInteger(t?.inputTokens) && Number.isSafeInteger(t?.outputTokens)) usage = { inputTokens: t!.inputTokens as number, outputTokens: t!.outputTokens as number }
          return
        }
        case 'model/rerouted':
          if (typeof p['toModel'] === 'string' && isModelId(p['toModel'])) model = p['toModel']
          return
        case 'turn/completed': {
          const turn = p['turn'] as { id?: unknown; status?: unknown; error?: { message?: unknown } | null } | undefined
          if (turnId && turn?.id !== undefined && turn.id !== turnId) return
          if (turn?.status === 'completed') return finish(null)
          if (turn?.status === 'interrupted') return finish(new Error('The request was cancelled or timed out.'))
          return finish(new Error(codexError(turn?.error?.message)))
        }
      }
    })
    void proc.exited.then(code => finish(new Error(code === null
      ? 'The provider client could not start. Check its installation.'
      : 'The provider client did not complete the request. Check your sign-in, subscription, and CLI version.')))

    void (async () => {
      await request('initialize', { clientInfo: { name: 'netaira', title: 'Netaira', version: '1' }, capabilities: { experimentalApi: true } })
      proc.write(JSON.stringify({ method: 'initialized' }))
      const started = await request('thread/start', {
        // Raw Responses items (an experimental opt-in) show a tool call Codex refuses silently.
        ephemeral: true, approvalPolicy: 'never', cwd: o.cwd, experimentalRawEvents: true,
        ...(o.selection.model ? { model: o.selection.model } : {})
      }) as { thread?: { id?: unknown }; model?: unknown }
      if (typeof started?.thread?.id !== 'string') throw new Error('Codex returned an unreadable response.')
      threadId = started.thread.id
      if (typeof started.model === 'string' && isModelId(started.model)) model = started.model
      const turn = await request('turn/start', {
        threadId, input: [{ type: 'text', text: o.prompt, text_elements: [] }],
        summary: 'detailed', ...(o.selection.effort ? { effort: o.selection.effort } : {})
      }) as { turn?: { id?: unknown } }
      if (typeof turn?.turn?.id === 'string') turnId = turn.turn.id
    })().catch((e: unknown) => finish(e instanceof Error ? e : new Error(String(e))))
  })
}

/** What the user picked for a subscription client: '' model is the account's default. */
export interface AccountSelection { model: string; effort?: Effort }

/**
 * The full argument list for one turn. The model and effort are added to the fixed lockdown flags,
 * never in place of one: the model is one `--model=<id>` argument (a value that matches MODEL_ID_RE
 * cannot start with `-`, and in the `=` form it cannot be read as a flag of its own), and the effort
 * comes only from the fixed list. Anything else refuses the turn before a process starts.
 */
export function accountArgs(id: AccountProvider, sel: AccountSelection, usageFile: string): string[] {
  if (sel.model && !isModelId(sel.model)) throw new Error('The selected model name is not valid. Pick another in Assistant settings.')
  if (sel.effort !== undefined && !(EFFORTS as readonly string[]).includes(sel.effort)) throw new Error('The selected effort is not valid.')
  const model = sel.model ? [`--model=${sel.model}`] : []
  // ChatGPT: the model and effort go in the JSON-RPC requests (thread/start, turn/start), as data.
  if (id === 'chatgpt') return [...codexServerFlags]
  return [...copilotFlags, ...model, ...(sel.effort ? [`--effort=${sel.effort}`] : []), '--usage-output-file', usageFile]
}

/** Reasoning shown in the panel per turn, at most (like Ollama's OLLAMA_MAX_THINKING). */
export const CLIENT_MAX_THINKING = 200_000

/**
 * Reads a client's JSONL output as it arrives (lines can be split across chunks): every complete
 * line is activity, reasoning text goes to `thinking` as it grows, and the model the client
 * reports is kept. Reasoning is only ever text for the panel: the answer, tool calls and the
 * "Codex used its own tool" check come from the whole output afterwards (codexAnswer, copilotAnswer).
 *
 * Codex CLI (`exec --json`) emits a reasoning item once, complete (`item.completed`), and never
 * names the model. Copilot CLI emits `assistant.reasoning` (and, where it streams them,
 * `assistant.reasoning_delta`), and names the model in `session.start`, `session.model_change`,
 * `assistant.usage` and `assistant.message`.
 */
export class JsonlProgress {
  private buf = ''
  private texts = new Map<string, string>()
  private total = 0
  model: string | undefined

  constructor(private readonly id: AccountProvider, private readonly on: { activity: () => void; thinking: (text: string) => void; debug?: (line: string) => void }) {}

  /** A reasoning text that arrived whole (or grew): what it added goes to the panel. */
  reasoning(key: string, text: string): void { this.grow(key, text) }
  /** A reasoning delta. */
  reasoningDelta(key: string, delta: string): void { this.grow(key, (this.texts.get(key) ?? '') + delta) }
  /** Whether this reasoning part already showed something (so a completed item does not repeat it). */
  has(key: string): boolean { return this.texts.has(key) }

  push(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (line) this.line(line)
    }
    // A line without an end can't grow without bound (the process is stopped at 2 MiB anyway).
    if (this.buf.length > 1024 * 1024) this.buf = ''
  }

  private line(line: string): void {
    this.on.activity()
    let event: unknown
    try { event = JSON.parse(line) } catch { return }
    if (!event || typeof event !== 'object') return
    const e = event as { type?: unknown; item?: { id?: unknown; type?: unknown; text?: unknown }; data?: Record<string, unknown> }
    // Development builds: what the client really sends, by type only (never its text).
    this.on.debug?.(`[provider-event] ${this.id} ${typeof e.type === 'string' ? e.type.slice(0, 80) : '?'}${typeof e.item?.type === 'string' ? ' ' + e.item.type.slice(0, 40) : ''}`)
    if (this.id === 'chatgpt') {
      if (typeof e.type === 'string' && e.type.startsWith('item.') && e.item?.type === 'reasoning' && typeof e.item.text === 'string') {
        this.grow(typeof e.item.id === 'string' ? e.item.id : 'reasoning', e.item.text)
      }
      return
    }
    const d = e.data && typeof e.data === 'object' ? e.data : {}
    const rid = typeof d['reasoningId'] === 'string' ? d['reasoningId'] : 'reasoning'
    if (e.type === 'assistant.reasoning' && typeof d['content'] === 'string') this.grow(rid, d['content'])
    else if (e.type === 'assistant.reasoning_delta' && typeof d['deltaContent'] === 'string') this.grow(rid, (this.texts.get(rid) ?? '') + d['deltaContent'])
    const named = e.type === 'session.start' ? d['selectedModel'] : e.type === 'session.model_change' ? d['newModel'] : e.type === 'assistant.usage' || e.type === 'assistant.message' ? d['model'] : undefined
    if (typeof named === 'string' && isModelId(named)) this.model = named
  }

  /** Emit what an item's text added since last time; a new item starts on its own paragraph. */
  private grow(key: string, text: string): void {
    const prev = this.texts.get(key)
    let delta: string
    if (prev === undefined) delta = (this.total ? '\n\n' : '') + text
    else if (text.startsWith(prev)) delta = text.slice(prev.length)
    else return
    this.texts.set(key, text)
    const room = CLIENT_MAX_THINKING - this.total
    if (room <= 0 || !delta) return
    const out = delta.slice(0, room)
    this.total += out.length
    this.on.thinking(out)
  }
}

/** The listed models of `codex debug models` (visibility "list"), with the effort levels Netaira offers. */
export function codexModels(out: string): { id: string; label: string; efforts?: Effort[]; quietThinking?: boolean }[] {
  let data: unknown
  try { data = JSON.parse(out) } catch { return [] }
  const models = (data as { models?: unknown })?.models
  if (!Array.isArray(models)) return []
  return models.flatMap((m: { slug?: unknown; display_name?: unknown; visibility?: unknown; supported_reasoning_levels?: unknown; default_reasoning_summary?: unknown }) => {
    if (typeof m?.slug !== 'string' || !isModelId(m.slug) || m.visibility !== 'list') return []
    const levels: unknown[] = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels.map((l: { effort?: unknown }) => l?.effort) : []
    const efforts = EFFORTS.filter(e => levels.includes(e))
    const quiet = m.default_reasoning_summary === 'none'
    return [{ id: m.slug, label: typeof m.display_name === 'string' ? m.display_name : m.slug, ...(levels.length ? { efforts } : {}), ...(quiet ? { quietThinking: true } : {}) }]
  }).slice(0, 100)
}

const copilotFlags = [
  '--silent', '--stream', 'off', '--no-auto-update', '--no-custom-instructions', '--no-ask-user',
  '--disable-builtin-mcps', '--available-tools=', '--deny-tool=shell', '--deny-tool=write', '--deny-tool=read', '--sync-session=off', '--log-level', 'none',
  // JSONL events: the reply exactly as the model wrote it. The text format renders Markdown for a
  // terminal (fences removed, lines wrapped at the width), which breaks tool-call blocks and answers.
  '--output-format', 'json'
]

/** The final `assistant.message` of Copilot CLI's JSONL output (`--output-format json`). */
export function copilotAnswer(out: string): string {
  let answer = ''
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { throw new Error('Copilot CLI returned an unreadable response.') }
    if (event?.type === 'assistant.message' && typeof event.data?.content === 'string' && event.data.content.trim()) answer = event.data.content
  }
  return answer
}

async function copilotUsage(file: string): Promise<TurnResult['usage']> {
  const stat = await lstat(file).catch(() => null)
  if (!stat?.isFile() || stat.size > 256 * 1024) return undefined
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    let inputTokens = 0, outputTokens = 0
    for (const item of Object.values(data.modelMetrics ?? {}) as { usage?: { inputTokens?: number; outputTokens?: number } }[]) {
      const usage = item.usage
      if (typeof usage?.inputTokens !== 'number' || typeof usage.outputTokens !== 'number') return undefined
      inputTokens += usage.inputTokens
      outputTokens += usage.outputTokens
    }
    return { inputTokens, outputTokens }
  } catch { return undefined }
}

/**
 * Tool calls for the subscription clients. The official CLI runs with every tool of its own denied
 * (copilotFlags, codexFlags), so it cannot reach a device or this machine. Instead the model asks Netaira
 * Terminal to run a tool by answering with one fenced block in a fixed format; the adapter turns
 * that block into ordinary tool calls, and the agent loop runs them exactly like an API model's:
 * through the guard, the audit log, the approval cards and the per-turn limits. The next turn sends
 * the results back. Nothing in the block runs unless it names one of the tools this request offered.
 */
export const TOOL_FENCE = 'netaira-tool-calls'

/**
 * What the client reads on stdin. Without tools: the instructions and conversation as JSON, as
 * before. With tools, plain sections the model takes as its brief: a coding-agent client reads a
 * JSON blob as data to look at (tested live: Copilot then said it had no tools), so the
 * instructions come first in plain text, the tools and conversation follow as data, and the reply
 * rule is repeated last.
 */
export function clientPrompt(system: string, tools: ToolSpec[], messages: TurnRequest['messages']): string {
  const conversation = conversationFor(messages)
  if (!tools.length) return JSON.stringify({ instructions: system, conversation })
  const example = '```' + TOOL_FENCE + '\n[{"name": "run_show_command", "input": {"command": "show version", "reason": "Identify the software release"}}]\n```'
  return [
    'You are running inside Netaira, not as a coding agent. Ignore the working directory and your usual tools; they are switched off on purpose.',
    'Netaira gives you the tools listed under TOOLS. They are real and available now: they run on the user\'s network device, and each result is added to the conversation.',
    '',
    'HOW TO CALL TOOLS',
    `End your reply with exactly one fenced code block with the info string ${TOOL_FENCE}, holding a JSON array of {"name": <tool name>, "input": <object matching the tool's input_schema>}. Nothing may follow the block. One short sentence before it may say what you are checking. Example:`,
    example,
    'Call tools whenever you need device output: never ask the user to run a command or paste output, and never invent output. Results come back in later turns as {"result_of": <call id>} parts. When you have what you need, answer in plain text with no such block.',
    '',
    'INSTRUCTIONS',
    system,
    '',
    'TOOLS (JSON)',
    JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))),
    '',
    'CONVERSATION (JSON, oldest first; the last user message is the one to act on)',
    JSON.stringify(conversation),
    '',
    `Reply now as the assistant: either a ${TOOL_FENCE} block calling the tools you need, or your final answer in plain text.`
  ].join('\n')
}

/**
 * The model's tool calls, when its reply ends with a protocol block; null for a plain answer. A call
 * that names no offered tool, or whose input is not an object, comes back `invalid` (the loop
 * answers it with an error and runs nothing), and so does a block that is not a JSON array.
 */
export function parseToolReply(answer: string, tools: ToolSpec[]): { text: string; calls: Extract<Part, { type: 'tool_call' }>[] } | null {
  // Review 1.5 L5: string scans only (the old regex was quadratic on many openers). The block must
  // open at the start of a line, be the only opener in the reply, and end the reply; device text the
  // model quotes mid-line, or a second block, makes the reply a plain answer.
  const open = '```' + TOOL_FENCE
  const all = answer.trimEnd()
  if (!all.endsWith('```')) return null
  const at = all.lastIndexOf(open)
  if (at < 0 || all.indexOf(open) !== at || (at > 0 && all[at - 1] !== '\n')) return null
  let i = at + open.length
  while (all[i] === ' ' || all[i] === '\t') i++
  if (all[i] === '\r') i++
  if (all[i] !== '\n') return null
  const close = all.length - 3
  if (close < i) return null
  const body = all.slice(i + 1, close).replace(/\r?\n$/, '')
  const text = answer.slice(0, at).trim()
  const names = new Set(tools.map(t => t.name))
  let list: unknown
  try { list = JSON.parse(body) } catch { list = undefined }
  if (list && !Array.isArray(list) && typeof list === 'object') list = [list]
  if (!Array.isArray(list) || !list.length) return { text, calls: [{ type: 'tool_call', id: randomUUID(), name: 'tool_calls', input: {}, invalid: `the ${TOOL_FENCE} block must hold a JSON array of {"name", "input"} objects` }] }
  const calls = list.slice(0, 16).map((c): Extract<Part, { type: 'tool_call' }> => {
    const id = randomUUID()
    const name = c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string' ? (c as { name: string }).name.slice(0, 64) : ''
    const input = c && typeof c === 'object' ? (c as { input?: unknown }).input : undefined
    if (!names.has(name)) return { type: 'tool_call', id, name: name || 'unknown', input: {}, invalid: `"${name || '(none)'}" is not one of the tools offered` }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { type: 'tool_call', id, name, input: {}, invalid: 'the input is not a JSON object' }
    return { type: 'tool_call', id, name, input }
  })
  return { text, calls }
}

/** The conversation as the client reads it: calls and results keep their ids so each result finds its call. */
function conversationFor(messages: TurnRequest['messages']) {
  return messages.map(m => ({
    role: m.role,
    parts: m.parts.map(p => p.type === 'text' ? { text: p.text }
      // Never reached (the loop replaces images for a model without vision); never send the bytes.
      : p.type === 'image' ? { text: `[image not sent: ${p.width}x${p.height}]` }
      : p.type === 'tool_result' ? { result_of: p.id, result: p.content, ...(p.isError ? { error: true } : {}) }
      : { call: p.id, tool: p.name, input: p.input })
  }))
}

export class AccountClients {
  private sessions = new Map<AccountProvider, { state: AccountState; abort: AbortController; done: Promise<void> }>()
  private queue = new Map<AccountProvider, Promise<void>>()
  private closed = false
  private disconnecting = new Set<AccountProvider>()
  private running = new Map<AccountProvider, Set<AbortController>>()
  private readonly cleanup: Promise<void>

  constructor(
    private readonly root: string,
    private readonly settings: SettingsService,
    private readonly run = execute,
    private readonly locate = findClient,
    private readonly server: Serve = serve,
    /** Development builds: one line per client event, by type only (never its text). */
    private readonly debug?: (line: string) => void
  ) {
    // A hard process exit can interrupt finally. Only remove our private run directories.
    this.cleanup = readdir(root, { withFileTypes: true }).then(async entries => {
      await Promise.all(entries.filter(e => e.isDirectory() && /^run-[A-Za-z0-9]{6}$/.test(e.name)).map(e => rm(join(root, e.name), { recursive: true, force: true })))
    }).catch(e => { if (e.code !== 'ENOENT') throw e })
    void this.cleanup.catch(() => {})
  }

  private async exclusive<T>(id: AccountProvider, work: () => Promise<T>): Promise<T> {
    const next = (this.queue.get(id) ?? Promise.resolve()).then(work)
    const tail = next.then(() => {}, () => {})
    this.queue.set(id, tail)
    try { return await next } finally { if (this.queue.get(id) === tail) this.queue.delete(id) }
  }

  private async withProfile<T>(id: AccountProvider, login: boolean, signal: AbortSignal, work: (ctx: { bin: string; cwd: string; env: NodeJS.ProcessEnv }) => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    await this.cleanup
    const bin = await this.locate(id)
    const stored = login ? null : await this.settings.accountProfile(id)
    if (!login && !stored) throw new Error('Sign in to your account first.')
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const profile = await mkdtemp(join(this.root, 'run-'))
    const client = join(profile, 'client'), cwd = join(profile, 'work')
    // Only these vendor-owned login files survive the run. The entire temporary CLI home
    // (including history, SQLite indexes, caches and logs) is removed in finally.
    const files = id === 'chatgpt' ? ['auth.json'] : ['config.json', 'auth.json']
    try {
      await mkdir(client, { mode: 0o700 })
      await mkdir(cwd, { mode: 0o700 })
      if (id === 'copilot') {
        await writeFile(join(client, 'settings.json'), JSON.stringify({ storeTokenPlaintext: true, disableAllHooks: true, commandHistoryMaxSize: 0 }), { mode: 0o600 })
      }
      if (stored) {
        const state = JSON.parse(stored.toString('utf8'))
        for (const name of files) if (typeof state[name] === 'string') await writeFile(join(client, name), state[name], { mode: 0o600 })
      }
      signal.throwIfAborted()
      const result = await work({ bin, cwd, env: environment(id, profile) })
      signal.throwIfAborted()
      const state: Record<string, string> = {}
      for (const name of files) {
        const path = join(client, name)
        const stat = await lstat(path).catch(e => { if (e.code === 'ENOENT') return null; throw e })
        if (!stat) continue
        if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('The provider returned invalid account storage.')
        state[name] = await readFile(path, 'utf8')
      }
      if (!Object.keys(state).length) throw new Error('The provider did not save a signed-in account. Try signing in again.')
      const bytes = Buffer.from(JSON.stringify(state))
      if (!stored?.equals(bytes)) await this.settings.saveAccountProfile(id, bytes)
      return result
    } finally {
      await rm(profile, { force: true, recursive: true })
    }
  }

  status(id: AccountProvider): AccountState {
    const state = this.sessions.get(id)?.state
    if (state && state.phase !== 'connected') return state
    return { phase: this.settings.get().connectedAccounts?.[id] ? 'connected' : 'idle' }
  }

  async action(id: AccountProvider, action: AccountAction): Promise<AccountState> {
    if (action === 'status') return this.status(id)
    if (action === 'disconnect') {
      this.disconnecting.add(id)
      for (const abort of this.running.get(id) ?? []) abort.abort()
    }
    if (action === 'disconnect' || action === 'cancel') this.sessions.get(id)?.abort.abort()
    try { return await this.exclusive(id, () => this.changeAccount(id, action)) }
    finally { if (action === 'disconnect') this.disconnecting.delete(id) }
  }

  private async changeAccount(id: AccountProvider, action: AccountAction): Promise<AccountState> {
    if (this.closed) return { phase: 'idle' }
    const current = this.sessions.get(id)
    if (action === 'cancel' || action === 'disconnect') {
      current?.abort.abort()
      await current?.done
      this.sessions.delete(id)
      if (action === 'disconnect') {
        await this.settings.saveAccountProfile(id, null)
      }
      return this.status(id)
    }
    if (this.settings.get().connectedAccounts?.[id]) return { phase: 'connected' }
    if (current && ['starting','authorize'].includes(current.state.phase)) return current.state
    const session = { state: { phase: 'starting' } as AccountState, abort: new AbortController(), done: Promise.resolve() }
    this.sessions.set(id, session)
    session.done = (async () => {
      try {
        const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(loginLimit)])
        let tail = ''
        const onOutput = (chunk: string) => {
          tail = (tail + stripVTControlCharacters(chunk)).slice(-8192)
          const code = tail.match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/)?.[0]
          if (code && tail.includes(verificationUrls[id])) session.state = { phase: 'authorize', code, verificationUrl: verificationUrls[id] }
        }
        const args = id === 'chatgpt' ? ['login','--device-auth','-c','cli_auth_credentials_store="file"'] : ['login','--device-code','--host','https://github.com']
        await this.withProfile(id, true, signal, ctx => this.run(ctx.bin, args, { ...ctx, signal, onOutput }))
        signal.throwIfAborted()
        session.state = { phase: 'connected' }
      } catch (e) {
        session.state = session.abort.signal.aborted ? { phase: 'idle' } : { phase: 'error', message: e instanceof Error ? e.message : 'Sign-in failed.' }
      }
    })()
    return session.state
  }

  /**
   * The models Codex CLI knows (`codex debug models --bundled`): the catalog shipped with the
   * installed client, read offline in a throwaway profile, so it never waits behind a question or
   * touches the saved sign-in. Ids that fail MODEL_ID_RE are dropped. Copilot CLI has no list command.
   */
  async models(id: AccountProvider): Promise<{ id: string; label: string; efforts?: Effort[]; quietThinking?: boolean }[]> {
    if (id !== 'chatgpt' || this.closed) return []
    // One client process at a time, and the list reused for a minute: the renderer can ask often
    // (the model menu, Settings), and each ask would otherwise start Codex.
    const cached = this.modelList
    if (cached && (cached.pending || Date.now() - cached.at < 60_000)) return cached.pending ?? cached.value
    const pending = this.readModels(id)
    this.modelList = { at: Date.now(), value: [], pending }
    try {
      const value = await pending
      this.modelList = { at: Date.now(), value }
      return value
    } catch (e) {
      this.modelList = undefined
      throw e
    }
  }

  private modelList?: { at: number; value: { id: string; label: string; efforts?: Effort[]; quietThinking?: boolean }[]; pending?: Promise<{ id: string; label: string; efforts?: Effort[]; quietThinking?: boolean }[]> }

  private async readModels(id: AccountProvider): Promise<{ id: string; label: string; efforts?: Effort[]; quietThinking?: boolean }[]> {
    await this.cleanup
    const bin = await this.locate(id)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const profile = await mkdtemp(join(this.root, 'run-'))
    try {
      await mkdir(join(profile, 'client'), { mode: 0o700 })
      return codexModels(await this.run(bin, ['debug', 'models', '--bundled'], { cwd: profile, env: environment(id, profile), signal: AbortSignal.timeout(20_000) }))
    } finally { await rm(profile, { force: true, recursive: true }) }
  }

  adapter(id: AccountProvider, selection: AccountSelection = { model: '' }): LlmProvider {
    return {
      id, logsWire: false, selection,
      // Tool calls run one client process per step, one at a time: not for fleet runs (fleet/run.ts).
      // No images: the clients read text on stdin, and Codex runs with view_image disabled.
      capabilities: { tools: ACCOUNTS[id].tools, maxContext: ACCOUNTS[id].tools ? 64_000 : 32_000, fleet: false, vision: false },
      turn: (req: TurnRequest): Promise<TurnResult> => this.exclusive(id, async () => {
        req.signal.throwIfAborted()
        if (this.closed) throw new Error('Netaira is closing.')
        if (this.disconnecting.has(id) || !this.settings.get().connectedAccounts?.[id]) throw new Error('Sign in to the provider in Assistant settings.')
        const abort = new AbortController()
        const active = this.running.get(id) ?? new Set<AbortController>()
        active.add(abort)
        this.running.set(id, active)
        const signal = AbortSignal.any([req.signal, abort.signal])
        try {
          const tools = ACCOUNTS[id].tools ? req.tools : []
          const { messages } = fitContext(req.system, req.messages, tools, ACCOUNTS[id].tools ? 64_000 : 32_000)
          const prompt = clientPrompt(req.system, tools, messages)
          const progress = new JsonlProgress(id, { activity: () => req.onActivity?.(), thinking: (t) => req.onThinking(t), debug: this.debug })
          const stream = new AnswerStream((t) => req.onText(t))
          let reported: string | undefined
          const { out, counts } = await this.withProfile(id, false, signal, async ctx => {
            await req.beforeSend?.({ client: ACCOUNTS[id].client, prompt })
            signal.throwIfAborted()
            req.onAttempt?.()
            const usageFile = join(ctx.cwd, 'usage.json')
            const args = accountArgs(id, selection, usageFile)
            if (id === 'chatgpt') {
              // Codex: the app-server, so reasoning and the answer stream as they are written.
              const proc = this.server(ctx.bin, args, ctx)
              try {
                const r = await codexTurn(proc, { cwd: ctx.cwd, prompt, selection, signal, progress, answer: stream, activity: () => req.onActivity?.(), debug: this.debug })
                reported = r.model
                // Let it exit (and save a refreshed sign-in) before the profile is read back.
                proc.end()
                await Promise.race([proc.exited, new Promise(ok => setTimeout(ok, 5000))])
                return { out: r.answer, counts: r.usage }
              } finally { proc.kill() }
            }
            const out = await this.run(ctx.bin, args, { ...ctx, input: prompt, signal, onOutput: (chunk, stdout) => {
              if (stdout) progress.push(chunk)
              else req.onActivity?.()
            } })
            return { out, counts: id === 'copilot' ? await copilotUsage(usageFile) : undefined }
          })
          let answer = out.trim()
          const usage: TurnResult['usage'] = counts
          if (id === 'copilot') answer = copilotAnswer(out)
          if (!answer) throw new Error('The provider returned an empty answer.')
          const model = reported ?? progress.model
          const called = tools.length ? parseToolReply(answer, tools) : null
          if (called) {
            if (called.text) req.onText(stream.rest(called.text) + '\n')
            const parts: Part[] = [...(called.text ? [{ type: 'text' as const, text: called.text }] : []), ...called.calls]
            return { message: { role: 'assistant', parts }, stop: 'tool_use', usage, ...(model ? { model } : {}) }
          }
          const rest = stream.rest(answer)
          if (rest) req.onText(rest)
          return { message: { role: 'assistant', parts: [{ type: 'text', text: answer }] }, stop: 'end', usage, ...(model ? { model } : {}) }
        } finally {
          active.delete(abort)
        }
      })
    }
  }

  close(): void {
    this.closed = true
    this.interrupt()
  }

  interrupt(): void {
    for (const session of this.sessions.values()) session.abort.abort()
    for (const runs of this.running.values()) for (const abort of runs) abort.abort()
  }
}
