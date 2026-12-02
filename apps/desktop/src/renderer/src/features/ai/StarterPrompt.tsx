import { CornerDownLeft } from 'lucide-react'
import { personaTemplate } from '@shared/persona'
import { useUi } from '../../store'
import { useDrafts } from './drafts'
import { PersonaAvatar } from './PersonaDialog'
import { usePersonas } from './personas'

/**
 * The persona's starter question in an empty device chat. A click puts it in the message box (never
 * sends it), so the user can adjust it first. Only with a model connected: without one, the message
 * box is the setup card.
 */
export function StarterPrompt({ tabId }: { tabId: string }): React.JSX.Element | null {
  const { active } = usePersonas()
  const starter = personaTemplate(active.templateId ?? active.id)?.starter
  const configured = useUi((s) => !!s.settings?.aiConfigured)
  if (!starter || !configured) return null
  return (
    <button
      type="button"
      data-testid="persona-starter"
      title="Put this question in the message box"
      onClick={() => {
        useDrafts.getState().edit(tabId, { text: starter })
        requestAnimationFrame(() => {
          const box = document.querySelector<HTMLTextAreaElement>('aside[aria-label=Assistant] textarea')
          box?.focus()
          box?.setSelectionRange(box.value.length, box.value.length)
        })
      }}
      className="group flex w-full items-start gap-2 rounded-md border border-line px-2.5 py-2 text-left transition-colors duration-[var(--dur-fast)] hover:border-line-strong hover:bg-hover active:bg-active"
    >
      <PersonaAvatar avatar={active.avatar} size={16} className="mt-px" />
      <span className="min-w-0 flex-1">
        <span className="block text-2xs font-medium text-fg-subtle">Start with {active.name}</span>
        <span className="block text-xs text-fg">{starter}</span>
      </span>
      <CornerDownLeft aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100" />
    </button>
  )
}
