import { create } from 'zustand'
import type { AiHealth } from '@shared/types'
import { NO_LOCKS, type PolicyInfo, type PolicyLocks } from '@shared/policy'

/** Trust UX and team policy state in the window: the policy as main loaded it, provider health, the egress viewer. */
interface TrustState {
  policy: PolicyInfo
  health: AiHealth | null
  checking: boolean
  egressOpen: boolean
  loadPolicy: () => Promise<void>
  checkHealth: () => Promise<void>
  openEgress: (open: boolean) => void
}

export const useTrust = create<TrustState>((set, get) => ({
  policy: { state: 'none', source: null, locks: NO_LOCKS },
  health: null,
  checking: false,
  egressOpen: false,
  loadPolicy: async () => {
    try {
      set({ policy: await window.netaira.policy.info() })
    } catch {
      /* keep "none": main enforces regardless of what the window shows */
    }
  },
  checkHealth: async () => {
    if (get().checking) return
    set({ checking: true })
    try {
      set({ health: await window.netaira.ai.health() })
    } catch {
      set({ health: null })
    } finally {
      set({ checking: false })
    }
  },
  openEgress: (open) => set({ egressOpen: open })
}))

export const useLocks = (): PolicyLocks => useTrust((s) => s.policy.locks)

/**
 * The policy file's path for display. A policy still read from the location an older install used
 * (`…/hopline/policy.json`) keeps its real path, since an administrator has to find that file, and
 * says it is the legacy location, so the old product name never reads as this app's.
 */
export const policyPath = (source: string | null | undefined): string => (source && /[\\/]hopline[\\/]policy\.json$/i.test(source) ? `${source} (legacy location)` : (source ?? ''))

/** The label on settings a policy fixes. */
export const policyName = (p: PolicyInfo): string => (p.state === 'active' && p.name ? p.name : 'team policy')
