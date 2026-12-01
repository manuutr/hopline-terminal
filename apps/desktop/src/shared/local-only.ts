import { isLoopbackEndpoint, parseEndpoint } from './ollama'
import type { PolicyLocks } from './policy'
import { providerName } from './providers'

/**
 * "Local only": the assistant may use on-device models and nothing else. Pure, shared by main
 * (enforcement, in AiService and PolicyService) and the renderer (the status bar indicator).
 *
 * On-device means exactly: provider `ollama`, with an endpoint whose host is loopback (localhost,
 * 127.0.0.0/8, ::1), after URL parsing. `127.1` and `[::1]` are loopback; `localhost.evil.com`, a
 * LAN address and a remote Ollama server are not. Every cloud provider and account client is not.
 */
export function isOnDevice(provider: string, endpoint: string | null | undefined): boolean {
  return provider === 'ollama' && !!endpoint && isLoopbackEndpoint(endpoint)
}

/**
 * The policy's provider rules on their own already keep the assistant on this machine: Ollama is the
 * only provider allowed and every allowed Ollama server is loopback. `allowedProviders: []` (AI off)
 * and Ollama without an endpoint list are not local-only.
 */
export function policyImpliesLocalOnly(l: Pick<PolicyLocks, 'allowedProviders' | 'allowedOllamaEndpoints'>): boolean {
  return !!l.allowedProviders?.length && l.allowedProviders.every((p) => p === 'ollama') && !!l.allowedOllamaEndpoints?.length && l.allowedOllamaEndpoints.every(isLoopbackEndpoint)
}

/** Who keeps the assistant local: the team policy, the user's setting, or nobody (null). */
export type LocalOnlySource = 'policy' | 'setting'

export function localOnlySource(locks: Pick<PolicyLocks, 'assistantLocalOnly'> | null | undefined, settings: { aiLocalOnly?: boolean } | null | undefined): LocalOnlySource | null {
  if (locks?.assistantLocalOnly) return 'policy'
  if (settings?.aiLocalOnly) return 'setting'
  return null
}

/** Status bar tooltip. */
export function localOnlyTooltip(source: LocalOnlySource, policyName?: string | null): string {
  const who = source === 'policy' ? `Set by ${policyName ? `the team policy (${policyName})` : 'the team policy'}.` : 'Set in Settings › Assistant.'
  return `The assistant only uses a model on this machine (Ollama at localhost). Requests to cloud providers, accounts and remote Ollama servers are refused. ${who}`
}

/** Why this provider and endpoint are refused while local only is on, or null when they are on-device. */
export function localOnlyRefusal(provider: string, endpoint: string | null | undefined, source: LocalOnlySource): string | null {
  if (isOnDevice(provider, endpoint)) return null
  const why = source === 'policy' ? 'The team policy keeps the assistant on this machine' : 'Keep the assistant on this machine is on (Settings › Assistant)'
  const what =
    provider === 'ollama'
      ? `the Ollama server ${parseEndpoint(endpoint ?? '')?.host ?? (endpoint || '(none)')} is not on this machine`
      : `${providerName(provider)} is not on this machine`
  return `Local only: ${why}, and ${what}. Use Ollama at a localhost address (for example http://127.0.0.1:11434).`
}
