/**
 * Ollama endpoint rules shared by main (enforcement) and the renderer (labels and warnings).
 * Pure functions, no Node APIs.
 */

/** The URL, if it is http(s) without credentials; null otherwise. */
export function parseEndpoint(endpoint: string): URL | null {
  try {
    const u = new URL(endpoint.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (u.username || u.password) return null
    return u
  } catch {
    return null
  }
}

/**
 * The URL, if it is an http(s) origin without credentials; null otherwise. Origin only (review L2):
 * no path other than "/", no query, no fragment, so `http://h/admin/delete?x=` cannot turn the
 * model-list and connect checks into requests for other paths on an internal host. Used for the
 * user's Ollama server everywhere a request is made (the team policy's allow-list keeps its own
 * parsing and compares origins).
 */
export function parseOrigin(endpoint: string): URL | null {
  const e = endpoint.trim()
  const u = parseEndpoint(e)
  if (!u) return null
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || /[?#]/.test(e)) return null
  return u
}

/** Loopback only (localhost, 127.0.0.0/8, ::1): device output stays on this machine. */
export function isLoopbackEndpoint(endpoint: string): boolean {
  const u = parseEndpoint(endpoint)
  if (!u) return false
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h === '::1' || /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(h)
}

/**
 * A remote server over plain http: device output would cross the network unencrypted. Using it
 * needs an explicit acknowledgement bound to this exact endpoint string.
 */
export function isInsecureEndpoint(endpoint: string): boolean {
  const u = parseEndpoint(endpoint)
  return !!u && u.protocol === 'http:' && !isLoopbackEndpoint(endpoint)
}

/** An API path on the endpoint's origin, joined with the URL parser (never by string concatenation). */
export function endpointUrl(endpoint: string, path: string): string | null {
  const u = parseOrigin(endpoint)
  return u ? new URL(path, u.origin).toString() : null
}

/** The acknowledgement counts only for the endpoint it was given for. */
export const insecureAcked = (endpoint: string, ack: string | undefined | null): boolean => !!ack && ack.trim() === endpoint.trim()

/** "Ollama · gpu-box:11434": the server the model runs on, never just "local". */
export function ollamaHostLabel(endpoint: string): string {
  const u = parseEndpoint(endpoint)
  return u ? `Ollama · ${u.host}` : 'Ollama'
}

export const INSECURE_ENDPOINT_WARNING = 'Traffic to this server is not encrypted; device output will be sent there.'

/**
 * What the user typed, as an endpoint: trimmed, and `http://` added when no scheme was given
 * (`localhost:11434`, `gpu-box:11434`), which `new URL` would otherwise read as a scheme.
 */
export function normalizeEndpoint(endpoint: string): string {
  const e = endpoint.trim()
  if (!e || /^[a-z][a-z0-9+.-]*:\/\//i.test(e)) return e
  return `http://${e}`
}

/**
 * A model the Ollama server does not have (UX audit F17): one sentence for the cause, one for the
 * fix. The renderer reads the model back from this text (`missingOllamaModel`) to offer the pull
 * command and the model menu. Only a valid model id is ever named, so the command built from it is
 * safe to paste into a shell.
 */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/
const MISSING_RE = /^([A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}) isn't on your Ollama server\. /

export function missingModelMessage(model: string | null | undefined): string {
  if (!model || !MODEL_ID.test(model)) return `The model isn't on your Ollama server. Pull it with "ollama pull" or choose another model.`
  return `${model} isn't on your Ollama server. Pull it with "ollama pull ${model}" or choose another model.`
}

/** The model named by `missingModelMessage`, or null for any other text. */
export function missingOllamaModel(text: string): string | null {
  const m = MISSING_RE.exec(text)?.[1]
  return m && MODEL_ID.test(m) ? m : null
}

/** The command that fetches a model, for the clipboard. */
export const ollamaPullCommand = (model: string): string => `ollama pull ${model}`
