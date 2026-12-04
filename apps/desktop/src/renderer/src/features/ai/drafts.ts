import { create } from 'zustand'
import type { DraftImage } from './images'

interface Draft {
  text: string
  attachment?: { label: string; selection: string }
  /** Images to send with the question (features/ai/images.ts), at most 4. */
  images?: DraftImage[]
  /** Why an image was not attached (too many, unreadable, the team policy). */
  imageNote?: string
}

/** The workspace chat's images live here too, under this key (its text is in workspace-chat.ts). Never a tab id. */
export const WORKSPACE_DRAFT = '@workspace'
/** The capture chat's images (features/packets/CaptureChat.tsx). Never a tab id. */
export const CAPTURE_DRAFT = '@capture'

interface DraftState {
  byTab: Record<string, Draft>
  edit(tabId: string, patch: Partial<Draft>): void
  clear(tabId: string): void
}

/** Unsent text and captured output belong to one live terminal, including when it is in a split. */
export const useDrafts = create<DraftState>((set) => ({
  byTab: {},
  edit: (tabId, patch) => set(({ byTab }) => ({
    byTab: { ...byTab, [tabId]: { text: '', ...byTab[tabId], ...patch } }
  })),
  clear: (tabId) => set((state) => {
    if (!(tabId in state.byTab)) return state
    const { [tabId]: removed, ...byTab } = state.byTab
    return { byTab }
  })
}))
