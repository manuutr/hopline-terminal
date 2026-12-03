import type { AccountClients } from './account-clients'
import { ACCOUNTS, accountModel, CLOUD, CURATED_MODELS, effortFor, isAccount, isModelId, modelFor, type AccountAction, type AccountProvider, type AccountState, type Effort } from '@shared/providers'
import { GeminiProvider } from './gemini'
import { OpenAIResponsesProvider } from './responses'
import { INSECURE_ENDPOINT_WARNING, insecureAcked, isInsecureEndpoint, parseOrigin } from '@shared/ollama'
import { localOnlyRefusal, localOnlySource } from '@shared/local-only'
import Anthropic from '@anthropic-ai/sdk'
import { ANTHROPIC_MODELS, type AiHealth, type AiProviderId, type AiTestRequest, type AiTestResult, type ModelChoice, type ModelList, type OllamaModelsResult } from '@shared/types'
import type { EgressLog } from '../egress/store'
import type { PolicyService } from '../policy/policy'
import type { SettingsService } from '../settings'
import { isLocked } from '../vault/datakey'
import { anthropicBaseURL, anthropicDrivable, anthropicHostOf, anthropicLabel, AnthropicProvider, classifyAnthropicError, testAnthropic } from './anthropic'
import { egressProvider } from './egress'
import { listOllamaModels, modelInfo, numCtxFor, OllamaError, ollamaHealth, OllamaProvider, testOllama, type ModelInfo } from './ollama'
import type { CheckRequest, LlmProvider } from './types'

/** Thrown by `provider()` when nothing is connected; the renderer queues the question instead. */
export const NO_PROVIDER = 'No AI provider is connected yet. Connect one in the Assistant panel (a cloud API key or an Ollama model).'

/** Refusal for a remote plain-http Ollama server nobody acknowledged (L3). */
export const INSECURE_REFUSAL = `${INSECURE_ENDPOINT_WARNING} Confirm that you accept this before using it, or use https or a server on this machine.`

export interface AiServiceOptions {
  /** e2e (dev builds only) and tests: a local fake Anthropic API. */
  anthropicBaseURL?: string
  /** Tests: replace the network checks. */
  vaultLocked?: () => boolean
  accounts?: AccountClients
  cloudFetch?: typeof fetch
  testAnthropic?: typeof testAnthropic
  testOllama?: typeof testOllama
  /** Tests: replace the /api/show lookup. */
  modelInfo?: typeof modelInfo
  /** The team policy (docs/POLICY.md); none: no policy. */
  policy?: PolicyService
  /** "What left this machine": every request is recorded here (when the setting or the policy says so). */
  egress?: EgressLog
}

/** How long a model's /api/show answer is reused. */
const MODEL_INFO_TTL_MS = 5 * 60_000

/**
 * Builds the agent's provider from settings, and runs the connect checks for onboarding.
 * Keys are read here, in main, and never returned: results carry a code, a message and settings.
 */
export class AiService {
  private infoCache = new Map<string, { at: number; info: ModelInfo }>()

  constructor(
    private readonly settings: SettingsService,
    private readonly opts: AiServiceOptions = {}
  ) {}

  /**
   * Why this provider (and Ollama endpoint) may not be used: the team policy, then local only (the
   * policy's `assistantLocalOnly` or the user's "Keep the assistant on this machine"). Every way to a
   * model goes through here: provider(), health(), test(), connect(), account() and ollamaModels().
   */
  private policyRefusal(provider: AiTestRequest['provider'], endpoint?: string): string | null {
    const policy = this.opts.policy?.providerRefusal(provider, endpoint) ?? null
    if (policy) return policy
    const source = localOnlySource(this.opts.policy?.locks, this.settings.get())
    return source ? localOnlyRefusal(provider, endpoint, source) : null
  }

  async account(id: AccountProvider, action: AccountAction): Promise<AccountState> {
    const refusal = this.policyRefusal(id)
    if (refusal && action !== 'cancel' && action !== 'disconnect') return { phase: 'error', message: refusal }
    if (this.opts.vaultLocked?.() && action !== 'cancel' && action !== 'disconnect') return { phase: 'error', message: 'Unlock the vault to use a provider account.' }
    if (!this.opts.accounts) return { phase: 'error', message: 'Account sign-in is unavailable.' }
    return this.opts.accounts.action(id, action)
  }

  /** Tool calling and context length of the configured Ollama model (cached; unknown on an old server). */
  private async ollamaInfo(endpoint: string, model: string): Promise<ModelInfo> {
    const k = `${endpoint}\n${model}`
    const hit = this.infoCache.get(k)
    if (hit && Date.now() - hit.at < MODEL_INFO_TTL_MS) return hit.info
    let info: ModelInfo = { tools: null, contextLength: null }
    try {
      info = await (this.opts.modelInfo ?? modelInfo)(endpoint, model)
    } catch (e) {
      // A missing model fails the run with its own message; anything else: run with the defaults.
      if (e instanceof OllamaError && e.code === 'model_not_found') throw e
    }
    this.infoCache.set(k, { at: Date.now(), info })
    return info
  }

  /**
   * The provider for one run: the team policy's provider rules, then the adapter, wrapped so every
   * request is recorded in the egress log. `AgentLoop` adds `safeProvider` around it, so the log
   * sees the redacted request exactly as the adapter sends it.
   */
  async provider(): Promise<LlmProvider> {
    const s = this.settings.get()
    const refusal = this.policyRefusal(s.aiProvider, s.aiProvider === 'ollama' ? s.ollamaEndpoint : undefined)
    if (refusal) throw new Error(refusal)
    let inner: LlmProvider
    let target: { provider: string; model: string; destination: string }
    if (s.aiProvider === 'ollama') {
      if (!s.ollamaModel) throw new Error(NO_PROVIDER)
      const u = parseOrigin(s.ollamaEndpoint)
      if (!u) throw new Error('The Ollama server address must be an http:// or https:// address with no path or query. Fix it in Settings → Assistant.')
      // Enforced here, not only in the window: device output never goes to an unacknowledged
      // remote plain-http server.
      if (isInsecureEndpoint(s.ollamaEndpoint) && !insecureAcked(s.ollamaEndpoint, s.ollamaInsecureAck)) throw new Error(INSECURE_REFUSAL)
      const info = await this.ollamaInfo(s.ollamaEndpoint, s.ollamaModel)
      inner = new OllamaProvider(s.ollamaEndpoint, s.ollamaModel, { tools: info.tools, numCtx: numCtxFor(info.contextLength), contextLength: info.contextLength, thinking: info.thinking, vision: info.vision }, effortFor('ollama', s))
      target = { provider: 'ollama', model: s.ollamaModel, destination: u.host }
    } else if (isAccount(s.aiProvider)) {
      if (!s.connectedAccounts?.[s.aiProvider] || !this.opts.accounts) throw new Error(NO_PROVIDER)
      inner = this.opts.accounts.adapter(s.aiProvider, { model: accountModel(s.aiProvider, s), effort: effortFor(s.aiProvider, s) })
      target = { provider: s.aiProvider, model: modelFor(s.aiProvider, s), destination: ACCOUNTS[s.aiProvider].destination }
    } else if (s.aiProvider === 'openai' || s.aiProvider === 'gemini') {
      const id = s.aiProvider
      const key = await this.settings.apiKey(id)
      if (!key) throw new Error(NO_PROVIDER)
      const model = modelFor(id, s)
      inner = this.cloud(id, key, model, effortFor(id, s))
      target = { provider: id, model, destination: CLOUD[id].host }
    } else {
      const key = await this.settings.apiKey()
      if (!key) throw new Error(NO_PROVIDER)
      inner = new AnthropicProvider(key, s.aiModel, { baseURL: this.opts.anthropicBaseURL }, effortFor('anthropic', s))
      target = { provider: 'anthropic', model: s.aiModel, destination: this.anthropicHost() }
    }
    const required = !!this.opts.policy?.locks.egressLogRequired
    const log = s.egressLog || required ? (this.opts.egress ?? null) : null
    return this.recheck(egressProvider(inner, { log, required, target }), s.aiProvider, s.aiProvider === 'ollama' ? s.ollamaEndpoint : undefined)
  }

  /** OpenAI (Responses API, streamed) or Gemini (native API, streamed). */
  private cloud(id: 'openai' | 'gemini', key: string, model: string, effort?: Effort): OpenAIResponsesProvider | GeminiProvider {
    return id === 'openai' ? new OpenAIResponsesProvider(key, model, this.opts.cloudFetch, effort) : new GeminiProvider(key, model, this.opts.cloudFetch, effort)
  }

  /**
   * A run keeps its provider for many turns: check the rules again before each request, so turning
   * on "Keep the assistant on this machine" mid-run stops the next request to a cloud model.
   */
  private recheck(p: LlmProvider, provider: AiTestRequest['provider'], endpoint: string | undefined): LlmProvider {
    return {
      id: p.id,
      capabilities: p.capabilities,
      logsWire: p.logsWire,
      ...(p.selection ? { selection: p.selection } : {}),
      turn: (req) => {
        const refusal = this.policyRefusal(provider, endpoint)
        return refusal ? Promise.reject(new Error(refusal)) : p.turn(req)
      }
    }
  }

  /**
   * The connect checks send a request to the model too, so each one is logged (review L4) with
   * source `check`, recorded just before it is sent (`onSend`), one row per request on the wire:
   * the Anthropic models lookup and the one-line message, the Ollama chat with a tool and, for a
   * model without tools, the plain one after it. They carry no conversation and no device output.
   * Best effort: a check that cannot be recorded (vault locked) still runs. Not logged: the health
   * check (`ai:health`: a models lookup, /api/version and /api/show, run each time the panel opens)
   * and model discovery (/api/tags, /api/show): neither sends a prompt.
   */
  private checkLog(target: { provider: string; model: string; destination: string }) {
    const required = !!this.opts.policy?.locks.egressLogRequired
    const log = this.settings.get().egressLog || required ? (this.opts.egress ?? null) : null
    let open: { id: number; t0: number } | null = null
    const close = (status: 'ok' | 'error') => {
      if (open && log) log.finish(open.id, { status, durationMs: Date.now() - open.t0, attempts: 1 })
      open = null
    }
    return {
      /** Before each request; `prevOk` closes the previous request's row. */
      onSend: async (request: CheckRequest, prevOk = true): Promise<void> => {
        close(prevOk ? 'ok' : 'error')
        if (!log) return
        try {
          open = { id: (await log.record({ ...target, source: 'check', body: request })).id, t0: Date.now() }
        } catch {
          open = null
        }
      },
      done: (ok: boolean) => close(ok ? 'ok' : 'error')
    }
  }

  private anthropicHost(): string {
    return anthropicHostOf(this.opts.anthropicBaseURL)
  }

  /** Health of the configured provider (no tokens spent: Ollama /api/version + /api/show; Anthropic models.retrieve). */
  async health(): Promise<AiHealth> {
    const s = this.settings.get()
    const refusal = this.policyRefusal(s.aiProvider, s.aiProvider === 'ollama' ? s.ollamaEndpoint : undefined)
    if (s.aiProvider === 'ollama') {
      const u = parseOrigin(s.ollamaEndpoint)
      if (refusal) return { ok: false, code: 'policy', provider: 'ollama', destination: u?.host ?? '', local: false, model: s.ollamaModel, message: refusal, policy: refusal }
      const h = await ollamaHealth(s.ollamaEndpoint, s.ollamaModel)
      if (h.ok) this.infoCache.set(`${s.ollamaEndpoint}\n${s.ollamaModel}`, { at: Date.now(), info: { tools: h.tools ?? null, contextLength: h.contextLength ?? null, thinking: h.thinking, vision: h.vision } })
      return h
    }
    const id = s.aiProvider
    if (isAccount(id)) {
      const ok = !refusal && !!s.connectedAccounts?.[id] && !!this.opts.accounts
      return { provider: id, destination: ACCOUNTS[id].destination, local: false, model: modelFor(id, s), tools: false, ok, ...(ok ? {} : { code: refusal ? ('policy' as const) : ('no_key' as const) }), message: refusal ?? (ok ? 'Account connected locally. Model access is checked when you ask a question.' : 'Sign in to your account.'), ...(refusal ? { policy: refusal } : {}) }
    }
    const base = { provider: id, destination: id === 'anthropic' ? this.anthropicHost() : CLOUD[id].host, local: false, model: modelFor(id, s) }
    if (refusal) return { ...base, ok: false, code: 'policy', message: refusal, policy: refusal }
    let key: string | undefined
    try {
      key = await this.settings.apiKey(id)
    } catch (e) {
      if (isLocked(e)) return { ...base, ok: false, code: 'vault_locked', message: 'The vault is locked. Unlock it to use the saved API key.' }
      throw e
    }
    if (!key) return { ...base, ok: false, code: 'no_key', message: 'No API key is saved.' }
    const t0 = Date.now()
    if (id !== 'anthropic') {
      const h = await this.cloud(id, key, base.model).health()
      return { ...base, ok: h.ok, ...(h.ok ? {} : { code: h.code }), message: h.message, latencyMs: Date.now() - t0 }
    }
    try {
      const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15_000, baseURL: anthropicBaseURL(this.opts.anthropicBaseURL) })
      const info = await client.models.retrieve(s.aiModel)
      return { ...base, ok: true, tools: true, latencyMs: Date.now() - t0, message: `${info.display_name || anthropicLabel(s.aiModel)} is reachable` }
    } catch (e) {
      const c = classifyAnthropicError(e)
      return { ...base, ok: false, code: c?.code ?? 'network', latencyMs: Date.now() - t0, message: c?.message ?? 'The Anthropic API could not be reached.' }
    }
  }

  private async cloudKey(provider: keyof typeof CLOUD, keyOverride?: string): Promise<{ key: string } | AiTestResult> {
    if (keyOverride) return { key: keyOverride }
    try {
      const key = await this.settings.apiKey(provider)
      return key ? { key } : { ok: false, code: 'no_key', message: `Enter your ${CLOUD[provider].label} API key first.` }
    } catch (e) {
      if (isLocked(e)) return { ok: false, code: 'vault_locked', message: 'The vault is locked. Unlock it to use the saved API key.' }
      throw e
    }
  }

  async test(req: AiTestRequest): Promise<AiTestResult> {
    // The policy first: an Ollama-only site never sends even the connect check to the cloud.
    const refusal = this.policyRefusal(req.provider, req.provider === 'ollama' ? (req.endpoint ?? '') : undefined)
    if (refusal) return { ok: false, code: 'policy', message: refusal }
    if (isAccount(req.provider)) {
      const connected = !!this.settings.get().connectedAccounts?.[req.provider] && !!this.opts.accounts
      return { ok: connected, code: connected ? 'ok' : 'no_key', message: !connected ? 'Sign in to your account first.' : ACCOUNTS[req.provider].tools ? 'Account connected. The assistant runs read-only commands itself; changes need your approval.' : 'Account connected. Commands require your approval.', suggestMode: !ACCOUNTS[req.provider].tools }
    }
    if (req.provider === 'ollama') {
      if (!req.endpoint) return { ok: false, code: 'bad_endpoint', message: 'Enter the Ollama server address.' }
      if (!parseOrigin(req.endpoint)) return { ok: false, code: 'bad_endpoint', message: 'The Ollama server must be an http:// or https:// address (scheme, host and port only) without credentials.' }
      if (isInsecureEndpoint(req.endpoint) && !req.insecureAck && !insecureAcked(req.endpoint, this.settings.get().ollamaInsecureAck))
        return { ok: false, code: 'insecure_endpoint', message: INSECURE_REFUSAL }
      const endpoint = req.endpoint
      const c = this.checkLog({ provider: 'ollama', model: req.model, destination: parseOrigin(endpoint)!.host })
      const r = await (this.opts.testOllama ?? testOllama)(endpoint, req.model, c.onSend)
      c.done(r.ok)
      return r
    }
    const k = await this.cloudKey(req.provider, req.key)
    if (!('key' in k)) return k
    if (req.provider !== 'anthropic') {
      const id = req.provider
      const check = this.checkLog({ provider: id, model: req.model, destination: CLOUD[id].host })
      const r = await this.cloud(id, k.key, req.model).check(check.onSend)
      check.done(r.ok)
      return r
    }
    const c = this.checkLog({ provider: 'anthropic', model: req.model, destination: this.anthropicHost() })
    const r = await (this.opts.testAnthropic ?? testAnthropic)(k.key, req.model, { baseURL: this.opts.anthropicBaseURL, onSend: c.onSend })
    c.done(r.ok || r.code === 'rate_limit')
    return r
  }

  /** Test, then save. A rate-limited key is valid, so it is saved too (with the rate-limit message). */
  async connect(req: AiTestRequest): Promise<AiTestResult> {
    const r = await this.test(req)
    if (!r.ok && !(req.provider === 'anthropic' && r.code === 'rate_limit')) return r
    try {
      if (isAccount(req.provider)) return { ...r, settings: this.settings.update({ aiProvider: req.provider }) }
      if (req.provider !== 'ollama') {
        if (req.key) await this.settings.setApiKey(req.key, req.provider)
        return { ...r, settings: this.settings.update({ aiProvider: req.provider, [CLOUD[req.provider].modelField]: req.model }) }
      }
      // The acknowledgement is stored bound to this exact endpoint: changing it later needs a new one.
      const ack = isInsecureEndpoint(req.endpoint!) ? (req.insecureAck || insecureAcked(req.endpoint!, this.settings.get().ollamaInsecureAck) ? req.endpoint!.trim() : '') : ''
      return { ...r, settings: this.settings.update({ aiProvider: 'ollama', ollamaEndpoint: req.endpoint!, ollamaModel: req.model, ollamaInsecureAck: ack }) }
    } catch (e) {
      if (isLocked(e)) return { ok: false, code: 'vault_locked', message: 'The key works, but the vault is locked, so it could not be saved. Unlock the vault and connect again.' }
      return { ok: false, code: 'other', message: `The key works, but could not be saved: ${e instanceof Error ? e.message : String(e)}` }
    }
  }

  /**
   * The models a picker offers for a provider: the provider's own list when it gives one (a model
   * lookup only, no prompt), else the curated list. Every id is checked against MODEL_ID_RE, so a
   * list from a server can never offer a value that would become a flag.
   */
  async models(provider: AiProviderId): Promise<ModelList> {
    const curated = (): ModelChoice[] => provider === 'anthropic' ? ANTHROPIC_MODELS.map((m) => ({ id: m.id, label: m.label })) : CURATED_MODELS[provider].map((m) => ({ ...m }))
    const fallback = (note: string): ModelList => ({ source: 'curated', models: curated(), note })
    if (provider === 'ollama') return fallback('Ollama models are listed from the server.')
    // The team policy and Local only: no list is fetched for a provider that may not be used.
    const refusal = this.policyRefusal(provider)
    if (refusal) return fallback(refusal)
    const clean = (list: ModelChoice[]): ModelChoice[] => {
      const seen = new Set<string>()
      return list.filter((m) => isModelId(m.id) && !seen.has(m.id) && !!seen.add(m.id)).slice(0, 200).map((m) => ({ ...m, label: m.label.replace(/[\u0000-\u001f]/g, '').slice(0, 80) || m.id }))
    }
    try {
      if (isAccount(provider)) {
        const live = provider === 'chatgpt' ? await this.opts.accounts?.models(provider) : undefined
        return live?.length ? { source: 'live', models: clean(live) } : fallback(provider === 'copilot' ? 'Models GitHub documents for Copilot, not confirmed by the CLI (it has no list command); your plan decides which answer. Type any other id it takes.' : 'Codex CLI did not list its models.')
      }
      const key = await this.settings.apiKey(provider).catch(() => undefined)
      if (!key) return fallback('Save an API key to see the models your account can use.')
      if (provider === 'anthropic') {
        const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15_000, baseURL: anthropicBaseURL(this.opts.anthropicBaseURL) })
        const out: ModelChoice[] = []
        for await (const m of client.models.list({ limit: 100 })) {
          if (anthropicDrivable(m.id)) out.push({ id: m.id, label: m.display_name || m.id })
          if (out.length >= 200) break
        }
        return out.length ? { source: 'live', models: clean(out) } : fallback('The API listed no models.')
      }
      const listed = provider === 'gemini'
        ? await new GeminiProvider(key, modelFor(provider, this.settings.get()), this.opts.cloudFetch).listModels()
        : (await new OpenAIResponsesProvider(key, modelFor(provider, this.settings.get()), this.opts.cloudFetch).listModels()).map((id) => ({ id, label: id }))
      return listed.length ? { source: 'live', models: clean(listed) } : fallback('The API listed no chat models.')
    } catch {
      return fallback('The model list could not be read.')
    }
  }

  async ollamaModels(endpoint: string): Promise<OllamaModelsResult> {
    const refusal = this.policyRefusal('ollama', endpoint)
    if (refusal) return { ok: false, code: 'policy', error: 'policy', message: refusal }
    return listOllamaModels(endpoint)
  }
}
