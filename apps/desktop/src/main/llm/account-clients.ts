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

/** Run the official executable directly. Only the parsed answer or a fixed error can leave main. */
const execute: Execute = (bin, args, { cwd, env, signal, input, onOutput }) => new Promise((resolve, reject) => {
  signal.throwIfAborted()
  const child: ChildProcessWithoutNullStreams = spawn(bin, args, { cwd, env, shell: false, windowsHide: true, stdio: 'pipe', detached: process.platform !== 'win32' })
  let text = '', size = 0, oversized = false
  const stop = () => {
    if (!child.pid) return
    try {
      if (process.platform === 'win32') {
        spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
      } else process.kill(-child.pid, 'SIGKILL')
    } catch { child.kill() }
  }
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

/**
 * Where an official client may be, in order: the PATH, the usual install folders, then (Copilot) the
 * copy `gh copilot` downloads into GitHub CLI's data folder. That copy is the same official
 * release, and gh never puts it on the PATH, so people who run `gh copilot` have no `copilot`.
 */
export function clientCandidates(id: AccountProvider, platform: NodeJS.Platform, arch: string, env: NodeJS.ProcessEnv, home: string): string[] {
  const command = ACCOUNTS[id].command
  const win = platform === 'win32'
  // Paths for the platform asked about (the same as the host's in the app; tests ask for others).
  const { join, delimiter, isAbsolute } = win ? win32 : posix
  const dirs = [...(env.PATH ?? '').split(delimiter), join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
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
  throw new Error(`Install ${ACCOUNTS[id].client}${alt} and make its executable available to Hopline Terminal.`)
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
export const codexFlags = [
  'exec', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--json',
  '-c', 'default_permissions="hopline"', '-c', 'permissions.hopline.filesystem={":root"="deny"}',
  '-c', 'permissions.hopline.network.enabled=false', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '-c', 'tools.experimental_request_user_input.enabled=false', '-c', 'include_environment_context=false',
  '-c', 'cli_auth_credentials_store="file"', '-c', 'project_doc_max_bytes=0', '-c', 'forced_login_method="chatgpt"',
  ...['shell_tool','unified_exec','plugins','hooks','browser_use','image_generation','view_image','goals','multi_agent','multi_agent_v2',
    'apps','computer_use','browser_use_external'].flatMap(f => ['--disable', f]),
  ...['in_app_browser','tool_suggest','skill_search','remote_plugin','skill_mcp_dependency_install','workspace_dependencies','memories']
    .flatMap(f => ['-c', `features.${f}=false`]),
  '-'
]

/** Codex `--json` item types that are only text: anything else means Codex used a tool of its own. */
const CODEX_TEXT_ITEMS = new Set(['agent_message', 'reasoning', 'error', 'todo_list'])

/**
 * The final agent message and usage of Codex CLI's JSONL output (`exec --json`). A turn in which
 * Codex ran a tool of its own (a command, a file change, an MCP or app call, a web search, a
 * sub-agent) is discarded: device work only goes through Hopline Terminal's tools.
 */
export function codexAnswer(out: string): { answer: string; usage?: TurnResult['usage'] } {
  let answer = '', usage: TurnResult['usage'], complete = false
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { throw new Error('Codex returned an unreadable response.') }
    if (typeof event?.type === 'string' && event.type.startsWith('item.')) {
      const kind = event.item?.type
      if (typeof kind !== 'string' || !CODEX_TEXT_ITEMS.has(kind)) throw new Error('Codex tried to use one of its own tools, which Hopline Terminal switches off. The answer was discarded. Update Codex CLI, or ask again.')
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
  if (id === 'chatgpt') {
    // codexFlags ends with '-' (the prompt on stdin): options go before it.
    return [
      ...codexFlags.slice(0, -1), ...model,
      ...(sel.effort ? ['-c', `model_reasoning_effort="${sel.effort}"`] : []),
      // The catalog's models default to no reasoning summary; ask for one so the panel can show it.
      '-c', 'model_reasoning_summary="auto"',
      '-'
    ]
  }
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

  constructor(private readonly id: AccountProvider, private readonly on: { activity: () => void; thinking: (text: string) => void }) {}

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

/** The listed models of `codex debug models` (visibility "list"), with the effort levels Hopline Terminal offers. */
export function codexModels(out: string): { id: string; label: string; efforts?: Effort[] }[] {
  let data: unknown
  try { data = JSON.parse(out) } catch { return [] }
  const models = (data as { models?: unknown })?.models
  if (!Array.isArray(models)) return []
  return models.flatMap((m: { slug?: unknown; display_name?: unknown; visibility?: unknown; supported_reasoning_levels?: unknown }) => {
    if (typeof m?.slug !== 'string' || !isModelId(m.slug) || m.visibility !== 'list') return []
    const levels: unknown[] = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels.map((l: { effort?: unknown }) => l?.effort) : []
    const efforts = EFFORTS.filter(e => levels.includes(e))
    return [{ id: m.slug, label: typeof m.display_name === 'string' ? m.display_name : m.slug, ...(levels.length ? { efforts } : {}) }]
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
 * (copilotFlags, codexFlags), so it cannot reach a device or this machine. Instead the model asks Hopline
 * Terminal to run a tool by answering with one fenced block in a fixed format; the adapter turns
 * that block into ordinary tool calls, and the agent loop runs them exactly like an API model's:
 * through the guard, the audit log, the approval cards and the per-turn limits. The next turn sends
 * the results back. Nothing in the block runs unless it names one of the tools this request offered.
 */
export const TOOL_FENCE = 'hopline-tool-calls'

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
    'You are running inside Hopline Terminal, not as a coding agent. Ignore the working directory and your usual tools; they are switched off on purpose.',
    'Hopline Terminal gives you the tools listed under TOOLS. They are real and available now: they run on the user\'s network device, and each result is added to the conversation.',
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
  const m = new RegExp('```' + TOOL_FENCE + '[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?```\\s*$').exec(answer)
  if (!m) return null
  const text = answer.slice(0, m.index).trim()
  const names = new Set(tools.map(t => t.name))
  let list: unknown
  try { list = JSON.parse(m[1]!) } catch { list = undefined }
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

  constructor(private readonly root: string, private readonly settings: SettingsService, private readonly run = execute, private readonly locate = findClient) {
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
   * The models Codex CLI offers (`codex debug models`): signed in, the client refreshes its catalog
   * for the account; otherwise its bundled one, with no network. Ids that fail MODEL_ID_RE are
   * dropped. Copilot CLI has no list command.
   */
  async models(id: AccountProvider): Promise<{ id: string; label: string; efforts?: Effort[] }[]> {
    if (id !== 'chatgpt' || this.closed) return []
    const signal = AbortSignal.timeout(20_000)
    const read = (ctx: { bin: string; cwd: string; env: NodeJS.ProcessEnv }, args: string[]) => this.run(ctx.bin, args, { ...ctx, signal })
    let out: string
    if (this.settings.get().connectedAccounts?.[id]) {
      out = await this.exclusive(id, () => this.withProfile(id, false, signal, ctx => read(ctx, ['debug', 'models', '-c', 'cli_auth_credentials_store="file"', '-c', 'forced_login_method="chatgpt"'])))
    } else {
      await this.cleanup
      const bin = await this.locate(id)
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const profile = await mkdtemp(join(this.root, 'run-'))
      try {
        await mkdir(join(profile, 'client'), { mode: 0o700 })
        out = await read({ bin, cwd: profile, env: environment(id, profile) }, ['debug', 'models', '--bundled'])
      } finally { await rm(profile, { force: true, recursive: true }) }
    }
    return codexModels(out)
  }

  adapter(id: AccountProvider, selection: AccountSelection = { model: '' }): LlmProvider {
    return {
      id, logsWire: false, selection,
      // Tool calls run one client process per step, one at a time: not for fleet runs (fleet/run.ts).
      capabilities: { tools: ACCOUNTS[id].tools, maxContext: ACCOUNTS[id].tools ? 64_000 : 32_000, fleet: false },
      turn: (req: TurnRequest): Promise<TurnResult> => this.exclusive(id, async () => {
        req.signal.throwIfAborted()
        if (this.closed) throw new Error('Hopline Terminal is closing.')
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
          const progress = new JsonlProgress(id, { activity: () => req.onActivity?.(), thinking: (t) => req.onThinking(t) })
          const { out, counts } = await this.withProfile(id, false, signal, async ctx => {
            await req.beforeSend?.({ client: ACCOUNTS[id].client, prompt })
            signal.throwIfAborted()
            req.onAttempt?.()
            const usageFile = join(ctx.cwd, 'usage.json')
            const args = accountArgs(id, selection, usageFile)
            const out = await this.run(ctx.bin, args, { ...ctx, input: prompt, signal, onOutput: (chunk, stdout) => {
              if (stdout) progress.push(chunk)
              else req.onActivity?.()
            } })
            return { out, counts: id === 'copilot' ? await copilotUsage(usageFile) : undefined }
          })
          let answer = out.trim(), usage: TurnResult['usage'] = counts
          if (id === 'copilot') answer = copilotAnswer(out)
          if (id === 'chatgpt') ({ answer, usage } = codexAnswer(out))
          if (!answer) throw new Error('The provider returned an empty answer.')
          const called = tools.length ? parseToolReply(answer, tools) : null
          if (called) {
            if (called.text) req.onText(called.text + '\n')
            const parts: Part[] = [...(called.text ? [{ type: 'text' as const, text: called.text }] : []), ...called.calls]
            return { message: { role: 'assistant', parts }, stop: 'tool_use', usage, ...(progress.model ? { model: progress.model } : {}) }
          }
          req.onText(answer)
          return { message: { role: 'assistant', parts: [{ type: 'text', text: answer }] }, stop: 'end', usage, ...(progress.model ? { model: progress.model } : {}) }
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
