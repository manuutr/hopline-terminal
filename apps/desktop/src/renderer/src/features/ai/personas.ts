import { create } from 'zustand'
import { activePersona, builtinPersona, DEFAULT_PERSONA_ID, isBuiltinPersona, PERSONA_LIMITS, resolvePersonas, type Persona } from '@shared/persona'
import type { Settings } from '@shared/types'
import { notifyError } from '../../lib/connect'
import { useUi } from '../../store'

/**
 * Persona changes save at once (like the log folder), through `settings:update`; main validates
 * every persona with the same rules (main/ipc/schemas.ts). Only what differs from the shipped
 * built-ins is stored (shared/persona.ts).
 */

/** The persona dialog: closed, a new persona (optionally prefilled), or editing one. */
export type PersonaDialogState = null | { mode: 'new'; from?: Persona } | { mode: 'edit'; persona: Persona }
/** `seq` counts openings, so each one starts a fresh form. */
export const usePersonaDialog = create<{ open: PersonaDialogState; seq: number; set: (open: PersonaDialogState) => void }>((set) => ({
  open: null,
  seq: 0,
  set: (open) => set((s) => ({ open, seq: open ? s.seq + 1 : s.seq }))
}))

export function usePersonas(): { all: Persona[]; active: Persona; stored: Persona[] } {
  const settings = useUi((s) => s.settings)
  return personasOf(settings)
}

export function personasOf(settings: Settings | null): { all: Persona[]; active: Persona; stored: Persona[] } {
  const stored = settings?.assistantPersonas ?? []
  return { all: resolvePersonas(stored), active: activePersona({ assistantPersonas: stored, assistantPersonaId: settings?.assistantPersonaId }), stored }
}

async function save(patch: Pick<Partial<Settings>, 'assistantPersonas' | 'assistantPersonaId'>): Promise<boolean> {
  try {
    useUi.getState().setSettings(await window.netaira.settings.update(patch))
    return true
  } catch (e) {
    notifyError('Could not save the persona', e)
    return false
  }
}

const stored = (): Persona[] => useUi.getState().settings?.assistantPersonas ?? []

/** Create or update a persona. A built-in saved back to its shipped text is no longer stored. */
export async function savePersona(p: Persona, use = false): Promise<boolean> {
  const list = stored()
  const shipped = builtinPersona(p.id)
  const same = shipped && shipped.name === p.name && shipped.about === p.about && shipped.avatar === p.avatar
  const next = same ? list.filter((x) => x.id !== p.id) : list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]
  if (next.length > PERSONA_LIMITS.count) {
    notifyError('Could not save the persona', new Error(`Up to ${PERSONA_LIMITS.count} personas of your own (edited built-ins count). Delete one first.`))
    return false
  }
  return save({ assistantPersonas: next, ...(use ? { assistantPersonaId: p.id } : {}) })
}

export const activatePersona = (id: string): Promise<boolean> => save({ assistantPersonaId: id })

/** Delete one of the user's personas; the active one falls back to Aira. */
export function deletePersona(id: string): Promise<boolean> {
  if (isBuiltinPersona(id)) return Promise.resolve(false)
  const active = useUi.getState().settings?.assistantPersonaId
  return save({ assistantPersonas: stored().filter((p) => p.id !== id), ...(active === id ? { assistantPersonaId: DEFAULT_PERSONA_ID } : {}) })
}

/** Put a built-in back to its shipped name, avatar and text. */
export const resetPersona = (id: string): Promise<boolean> => save({ assistantPersonas: stored().filter((p) => p.id !== id) })

export const newPersonaId = (): string => `user:${crypto.randomUUID()}`

/** A copy under a new id, opened in the dialog so it can be renamed. */
export function duplicatePersona(p: Persona): void {
  const name = `${p.name} copy`.slice(0, PERSONA_LIMITS.name)
  usePersonaDialog.getState().set({ mode: 'new', from: { ...p, id: newPersonaId(), name } })
}
