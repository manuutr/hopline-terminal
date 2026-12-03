import { usePersonas } from './personas'
import { Aira } from './Aira'
import { useAiraState, useWorkspaceAiraState } from './useAiraState'

/** The large Aira of an empty conversation and of setup. */
export const AIRA_HERO = 64

/**
 * An empty conversation's greeting (G2): a large Aira in her live state, and one short line, "Hi,
 * I'm Aira. Ask about core-sw1." No paragraph: the suggestion chips under it say the rest.
 * `tabId`: a device conversation (its thread drives her state); without it, the workspace chat.
 */
export function AiraGreeting({ tabId, children }: { tabId?: string; children: React.ReactNode }): React.JSX.Element {
  const persona = usePersonas().active
  const device = useAiraState(tabId)
  const workspace = useWorkspaceAiraState()
  return (
    <div data-testid="aira-greeting" className="flex items-center gap-3">
      <Aira state={tabId ? device : workspace} avatar={persona.avatar} size={AIRA_HERO} ambient follow />
      <p className="min-w-0 text-base leading-snug text-fg">
        Hi, I'm {persona.name}.
        <br />
        <span className="text-fg-muted">{children}</span>
      </p>
    </div>
  )
}
