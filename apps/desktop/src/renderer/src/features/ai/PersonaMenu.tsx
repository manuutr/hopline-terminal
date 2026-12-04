import { useLocks } from '../trust/store'
import { DropdownMenu as DM } from 'radix-ui'
import { ChevronDown } from 'lucide-react'
import { menuContent, menuItem, menuLabel, menuSeparator, menuSurface, MenuCheck, Tooltip } from '../../design'
import { openSettings } from '../../lib/settings-nav'
import { PersonaAvatar } from './PersonaDialog'
import { Aira, AIRA_STATE_TEXT, READ_ONLY_BADGE } from './Aira'
import type { AiraState } from './aira-state'
import { activatePersona, duplicatePersona, openPersonaGallery, usePersonaDialog, usePersonas } from './personas'

/**
 * The assistant panel's title: the active persona's avatar and name. Opens a menu to switch
 * persona, edit the active one or make a new one. The panel's accessible name stays "Assistant".
 */
export function PersonaMenu({ state = 'idle', readOnly = false }: { state?: AiraState; readOnly?: boolean }): React.JSX.Element {
  const { all, active } = usePersonas()
  const builtinOnly = !!useLocks().builtinPersonasOnly
  const dialog = usePersonaDialog.getState()
  // G10: read-only shows here as Aira's pose and a lock on her avatar, not a second switch.
  const tip = readOnly ? READ_ONLY_BADGE : `${active.name}: ${AIRA_STATE_TEXT[state].toLowerCase()}`
  return (
    <DM.Root>
      <Tooltip label={tip}>
      <DM.Trigger asChild>
        <button
          type="button"
          data-testid="ai-persona"
          data-aira-header={state}
          aria-label={`Assistant persona: ${active.name}${readOnly ? '. Read-only: can read and explain, not change' : ''}`}
          className="-ml-1 flex h-8 min-w-0 max-w-[12rem] items-center gap-1.5 rounded-md pl-0.5 pr-0.5 text-xs font-semibold text-fg transition-colors duration-[var(--dur-fast)] @[22rem]:text-sm hover:bg-hover active:bg-active data-[state=open]:bg-active"
        >
          {/* Aira, live (G2): 28 px, 22 in a narrow panel (the class wins over the inline size). */}
          <Aira state={state} avatar={active.avatar} lock={readOnly} size={28} className="size-[22px]! @[22rem]:size-7!" />
          <span data-persona-name="" className="min-w-0 truncate">{active.name}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0 text-fg-subtle" />
        </button>
      </DM.Trigger>
      </Tooltip>
      <DM.Portal>
        <DM.Content {...menuSurface} data-inset="" align="start" sideOffset={4} className={menuContent}>
          <div className={menuLabel}>Persona</div>
          <DM.RadioGroup value={active.id} onValueChange={(id) => void activatePersona(id)}>
            {all.map((p) => (
              <DM.RadioItem key={p.id} value={p.id} className={menuItem}>
                <MenuCheck on={p.id === active.id} />
                <PersonaAvatar avatar={p.avatar} size={16} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
              </DM.RadioItem>
            ))}
          </DM.RadioGroup>
          <DM.Separator className={menuSeparator} />
          {/* The team policy's `personas: "builtin"`: switching only, no persona of your own. */}
          {!builtinOnly && <>
            <DM.Item className={menuItem} onSelect={() => dialog.set({ mode: 'edit', persona: active })}>
              <span className="min-w-0 flex-1 truncate">Edit {active.name}…</span>
            </DM.Item>
            <DM.Item className={menuItem} onSelect={() => duplicatePersona(active)}>
              Duplicate…
            </DM.Item>
            <DM.Item className={menuItem} onSelect={() => dialog.set({ mode: 'new' })}>
              New persona…
            </DM.Item>
          </>}
          <DM.Item className={menuItem} onSelect={openPersonaGallery}>
            Browse templates…
          </DM.Item>
          <DM.Separator className={menuSeparator} />
          <DM.Item className={menuItem} onSelect={() => openSettings('assistantPersonas')}>
            Manage personas…
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  )
}
