/**
 * Assistant personas: the name, avatar and "who it is and what it does" text the user picks for the
 * assistant (docs/guide/ai-assistant.md#persona). Pure data shared by main and the renderer.
 *
 * A persona only shapes tone, name and focus. Main places its text in the system prompt after every
 * fixed rule (main/agent/persona.ts); read-only mode, the guard, approvals and redaction are enforced
 * in code and never read it.
 *
 * Storage: `assistantPersonas` holds only what the user changed: their own personas (`user:<uuid>`)
 * and edited copies of built-ins (same `builtin:` id). Built-ins not in the list come from here, so
 * a new release can improve their text, and "Reset" just drops the edited copy.
 */

export interface Persona {
  /** `builtin:<name>` or `user:<uuid>`. */
  id: string
  name: string
  /** A built-in avatar id (`builtin:aira`…) or a 96×96 PNG data URL. */
  avatar: string
  /** Who it is and what it does: tone and focus, in the user's words. */
  about: string
}

export const PERSONA_LIMITS = {
  name: 40,
  about: 1500,
  /** Stored entries (user personas plus edited built-ins). Settings are broadcast whole: keep it small. */
  count: 12,
  /** Decoded PNG bytes of an uploaded avatar. */
  avatarBytes: 24 * 1024,
  avatarPx: 96
} as const

export const BUILTIN_AVATARS = ['builtin:aira', 'builtin:reviewer', 'builtin:teacher', 'builtin:terse'] as const
export type BuiltinAvatar = (typeof BUILTIN_AVATARS)[number]

export const DEFAULT_PERSONA_ID = 'builtin:aira'

export const BUILTIN_PERSONAS: readonly Persona[] = [
  {
    id: 'builtin:aira',
    name: 'Aira',
    avatar: 'builtin:aira',
    about:
      'Aira is a calm senior network engineer. Concise and plain-spoken: lead with the answer, then the evidence. Show the exact commands rather than describing them. Say plainly what you are unsure of and what would confirm it. No filler, no cheerleading.'
  },
  {
    id: 'builtin:reviewer',
    name: 'Change reviewer',
    avatar: 'builtin:reviewer',
    about:
      'A cautious change reviewer. Treat every change like a maintenance window: state the pre-checks, the exact change, the verification and the rollback, in that order (MOP style). Point out blast radius, dependencies and anything that could drop a session or a peer. Prefer the smallest change that fixes the problem.'
  },
  {
    id: 'builtin:teacher',
    name: 'Teacher',
    avatar: 'builtin:teacher',
    about:
      'A patient teacher for junior engineers studying at CCNA level. Explain what each command shows and why it matters, define acronyms the first time, and connect the output to the underlying concept. Keep it accurate and practical; end with one thing worth checking next.'
  },
  {
    id: 'builtin:terse',
    name: 'Terse',
    avatar: 'builtin:terse',
    about: 'Minimal output. Answer in as few words as possible: the finding, the command, the fix. No preamble, no summary, no explanations unless asked.'
  }
]

export const isBuiltinPersona = (id: string): boolean => id.startsWith('builtin:')
export const builtinPersona = (id: string): Persona | undefined => BUILTIN_PERSONAS.find((p) => p.id === id)

const PERSONA_ID = /^(?:builtin:[a-z]{1,20}|user:[0-9a-f-]{36})$/
/** Control characters (tab and newline allowed in `about` only) and bidi or zero-width marks. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f​-‏‪-‮⁠-⁤⁦-⁯﻿]/
const NAME_CONTROL = /[\x00-\x1f\x7f-\x9f​-‏‪-‮⁠-⁤⁦-⁯﻿]/
const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/

/** The decoded bytes of a base64 string (works in main and the renderer). */
function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** A built-in avatar id, or a PNG data URL of at most 96×96 px and 24 KB (signature and IHDR checked). */
export function validAvatar(avatar: string): boolean {
  if ((BUILTIN_AVATARS as readonly string[]).includes(avatar)) return true
  if (avatar.length > 64 + Math.ceil((PERSONA_LIMITS.avatarBytes * 4) / 3)) return false
  const m = PNG_DATA_URL.exec(avatar)
  if (!m) return false
  let bytes: Uint8Array
  try {
    bytes = decodeBase64(m[1]!)
  } catch {
    return false
  }
  if (bytes.length > PERSONA_LIMITS.avatarBytes || bytes.length < 33) return false
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (sig.some((b, i) => bytes[i] !== b)) return false
  // IHDR: width and height, big-endian, at bytes 16..23.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const w = view.getUint32(16)
  const h = view.getUint32(20)
  return w > 0 && h > 0 && w <= PERSONA_LIMITS.avatarPx && h <= PERSONA_LIMITS.avatarPx
}

/** Why a persona is not acceptable, or null. The same rules main's zod schema applies. */
export function personaProblem(p: Persona): string | null {
  if (!PERSONA_ID.test(p.id)) return 'Invalid persona id.'
  const name = p.name.trim()
  if (!name) return 'Give the persona a name.'
  if (name.length > PERSONA_LIMITS.name) return `Keep the name to ${PERSONA_LIMITS.name} characters.`
  if (NAME_CONTROL.test(p.name)) return 'The name cannot contain control characters.'
  if (p.about.length > PERSONA_LIMITS.about) return `Keep the description to ${PERSONA_LIMITS.about} characters.`
  if (CONTROL.test(p.about)) return 'The description cannot contain control characters.'
  if (!validAvatar(p.avatar)) return 'The avatar must be a built-in one or a small PNG.'
  return null
}

/** Every persona the user can pick: built-ins (or their edited copies) first, then the user's own. */
export function resolvePersonas(stored: readonly Persona[] | undefined): Persona[] {
  const list = Array.isArray(stored) ? stored : []
  const byId = new Map(list.map((p) => [p.id, p]))
  return [...BUILTIN_PERSONAS.map((b) => byId.get(b.id) ?? b), ...list.filter((p) => !isBuiltinPersona(p.id))]
}

/** The active persona; an unknown id falls back to Aira. */
export function activePersona(s: { assistantPersonas?: readonly Persona[]; assistantPersonaId?: string }): Persona {
  const all = resolvePersonas(s.assistantPersonas)
  return all.find((p) => p.id === s.assistantPersonaId) ?? all.find((p) => p.id === DEFAULT_PERSONA_ID) ?? BUILTIN_PERSONAS[0]!
}

/** A built-in persona the user has edited (its stored copy differs from the shipped one). */
export function isEdited(p: Persona): boolean {
  const b = builtinPersona(p.id)
  return !!b && (b.name !== p.name || b.about !== p.about || b.avatar !== p.avatar)
}
