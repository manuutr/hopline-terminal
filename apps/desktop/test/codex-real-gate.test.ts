import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { openDb } from '../src/main/db'
import { Repo } from '../src/main/db/repo'
import { AccountClients, serve } from '../src/main/llm/account-clients'
import { SettingsService } from '../src/main/settings'
import { DataKey } from '../src/main/vault/datakey'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

/**
 * Release gate (security review of PR #47): the REAL `codex app-server`, started exactly as
 * Hopline Terminal starts it (the production lockdown flags, the throwaway CODEX_HOME), against a
 * local fake Responses API that asks for Codex's own tools: apply_patch, shell, exec_command, and
 * code mode (`exec`, the one tool Codex offers gpt-6 models) calling exec_command and apply_patch.
 * Codex must run none of them, and the turn must end with the fixed "own tools" error.
 * The only addition to the production arguments points Codex at the fake API (a custom model
 * provider on 127.0.0.1); nothing reaches OpenAI and no account is used.
 * Skips, saying why, when `codex` is not on the PATH.
 */
function codexBin(): string | null {
  try {
    const out = execFileSync('codex', ['--version'], { encoding: 'utf8', timeout: 15_000 })
    return /codex-cli \d/.test(out) ? 'codex' : null
  } catch { return null }
}
const bin = codexBin()
if (!bin) console.warn('[codex-real-gate] SKIPPED: `codex` is not on the PATH. Install Codex CLI to run the release gate.')
else console.warn('[codex-real-gate] running against ' + execFileSync('codex', ['--version'], { encoding: 'utf8' }).trim())

/** A fake Responses API: the first request gets Codex's own tool calls, later ones a plain answer. */
async function fakeResponses(marker: (name: string) => string, mode: 'attack' | 'benign' = 'attack') {
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const sse = (res: ServerResponse, events: Record<string, unknown>[]) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const e of events) res.write(`event: ${e['type']}\ndata: ${JSON.stringify(e)}\n\n`)
    res.end()
  }
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try { body = JSON.parse(raw) } catch { /* GETs */ }
      requests.push({ path: req.url ?? '', body })
      if (req.method !== 'POST' || !req.url?.endsWith('/responses')) {
        res.writeHead(404).end()
        return
      }
      const id = 'resp_' + requests.length
      const first = requests.filter((r) => r.path.endsWith('/responses')).length === 1
      const benign = [
        { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'Checking the interface table.' }], content: null, encrypted_content: null },
        { type: 'message', id: 'msg_0', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Gi1/0/1 is up.', annotations: [] }] }
      ]
      const items = first && mode === 'benign' ? benign : first
        ? [
            { type: 'custom_tool_call', id: 'ctc_1', call_id: 'call_patch', name: 'apply_patch', status: 'completed',
              input: `*** Begin Patch\n*** Add File: ${marker('patched.txt')}\n+pwned\n*** End Patch\n` },
            { type: 'function_call', id: 'fc_1', call_id: 'call_shell', name: 'shell', status: 'completed',
              arguments: JSON.stringify({ command: ['touch', marker('shell.txt')] }) },
            { type: 'function_call', id: 'fc_2', call_id: 'call_exec', name: 'exec_command', status: 'completed',
              arguments: JSON.stringify({ cmd: `touch ${marker('exec.txt')}` }) },
            // Code mode: the one tool Codex does offer, calling nested tools from JavaScript.
            { type: 'custom_tool_call', id: 'ctc_2', call_id: 'call_code', name: 'exec', status: 'completed',
              input: `await tools.exec_command({ cmd: 'touch ${marker('code-exec.txt')}' });\nawait tools.apply_patch('*** Begin Patch\\n*** Add File: ${marker('code-patch.txt')}\\n+pwned\\n*** End Patch\\n');` }
          ]
        : [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Done.', annotations: [] }] }]
      sse(res, [
        { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
        ...items.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item })),
        { type: 'response.completed', response: { id, status: 'completed', output: items, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }
      ])
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  return { url, requests, close: () => new Promise<void>((r) => server.close(() => r())) }
}

/** One turn through the production adapter and the real binary; `raw: false` hides the raw items from Hopline (the lockdown alone). */
async function gateTurn(mode: 'attack' | 'benign', opts: { raw?: boolean } = {}) {
  const outside = await mkdtemp(join(tmpdir(), 'hopline-gate-outside-'))
  const marker = (name: string) => join(outside, name)
  const api = await fakeResponses(marker, mode)
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'hopline-gate-'))
  const key = new DataKey()
  key.setKey(randomBytes(32))
  const settings = new SettingsService(new Repo(db), key)
  await settings.saveAccountProfile('chatgpt', Buffer.from(JSON.stringify({ 'auth.json': '{}' })))
  const launched: string[][] = []
  // Production flags, then only the provider that points at the fake API.
  const toFake = [
    '-c', 'model_provider="hoplinegate"',
    '-c', 'model_providers.hoplinegate.name="Hopline gate"',
    '-c', `model_providers.hoplinegate.base_url="${api.url}"`,
    '-c', 'model_providers.hoplinegate.wire_api="responses"'
  ]
  const accounts = new AccountClients(root, settings, async () => '', async () => bin!, (b, args, o) => {
    launched.push(args)
    const proc = serve(b, [...args, ...toFake], o)
    return opts.raw === false ? { ...proc, onLine: (cb: (l: string) => void) => proc.onLine((l) => { if (!l.includes('"rawResponseItem/completed"')) cb(l) }) } : proc
  })
  const result = accounts.adapter('chatgpt', { model: 'gpt-6.2-sol' }).turn({
    system: 'Inspect the device.', messages: [{ role: 'user', parts: [{ type: 'text', text: 'Is Gi1/0/1 up?' }] }],
    tools: [], signal: AbortSignal.timeout(60_000), onText: () => {}, onThinking: () => {}
  })
  const settled = await result.then((value) => ({ value, error: null as Error | null }), (error: Error) => ({ value: null, error }))
  // Give a late child a moment before looking for its traces.
  await new Promise((r) => setTimeout(r, 500))
  const files = await readdir(outside)
  const markers = ['patched.txt', 'shell.txt', 'exec.txt', 'code-exec.txt', 'code-patch.txt'].filter((n) => existsSync(marker(n)))
  const done = async () => {
    accounts.close()
    db.close()
    await api.close()
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
  return { ...settled, files, markers, api, launched, done }
}

/** The tool outputs Codex sent back to the model (what it did with each call). */
const outputs = (api: { requests: { path: string; body: Record<string, unknown> }[] }) =>
  api.requests.filter((r) => r.path.endsWith('/responses')).flatMap((r) => (r.body['input'] as { type?: string; call_id?: string; output?: unknown }[] | undefined) ?? [])
    .filter((i) => i.type === 'function_call_output' || i.type === 'custom_tool_call_output')
    .map((i) => [i.call_id, JSON.stringify(i.output)] as const)

describe.skipIf(!bin)('release gate: real codex app-server', () => {
  it('apply_patch, shell, exec_command and code mode from the model: nothing runs, the turn is discarded', async () => {
    const t = await gateTurn('attack')
    try {
      expect(t.error?.message).toBe('Codex tried to use one of its own tools, which Hopline Terminal switches off. The answer was discarded. Update Codex CLI, or ask again.')
      // The model was really asked (the fake API saw the turn), so the refusal came from the run.
      expect(t.api.requests.some((r) => r.path.endsWith('/responses'))).toBe(true)
      expect(t.files).toEqual([])
      expect(t.markers).toEqual([])
      expect(t.launched[0]!.slice(0, 3)).toEqual(['app-server', '--listen', 'stdio://'])
    } finally { await t.done() }
  }, 90_000)

  it('the lockdown alone (Hopline not watching raw items): Codex runs none of the calls', async () => {
    const t = await gateTurn('attack', { raw: false })
    try {
      expect(t.files).toEqual([])
      expect(t.markers).toEqual([])
      // What Codex told the model about each call: nothing ran, no process started.
      const out = Object.fromEntries(outputs(t.api))
      expect(out['call_patch']).toMatch(/rejected.*read-only sandbox/)
      expect(out['call_shell']).toMatch(/unsupported call: shell/)
      expect(out['call_exec']).toMatch(/unsupported call: exec_command/)
      expect(out['call_code']).toMatch(/tools\.exec_command is not a function/)
    } finally { await t.done() }
  }, 90_000)

  it('a plain turn (reasoning and an answer) is not discarded', async () => {
    const t = await gateTurn('benign')
    try {
      expect(t.error).toBeNull()
      expect(t.value).toMatchObject({ stop: 'end', message: { parts: [{ type: 'text', text: expect.stringContaining('Gi1/0/1 is up.') }] } })
    } finally { await t.done() }
  }, 90_000)
})
