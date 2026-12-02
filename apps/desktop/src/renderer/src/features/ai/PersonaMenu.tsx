import { DropdownMenu as DM } from 'radix-ui'
import { ChevronDown } from 'lucide-react'
import { menuContent, menuItem, menuLabel, menuSeparator, menuSurface, MenuCheck } from '../../design'
import { openSettings } from '../../lib/settings-nav'
import { PersonaAvatar } from './PersonaDialog'
import { activatePersona, duplicatePersona, openPersonaGallery, usePersonaDialog, usePersonas } from './personas'

/**
 * The assistant panel's title: the active persona's avatar and name. Opens a menu to switch
 * persona, edit the active one or make a new one. The panel's accessible name stays "Assistant".
 */
export function PersonaMenu(): React.JSX.Element {
  const { all, active } = usePersonas()
  const dialog = usePersonaDialog.getState()
  return (
    <DM.Root>
      <DM.Trigger asChild>
        <button
          type="button"
          data-testid="ai-persona"
          aria-label={`Assistant persona: ${active.name}`}
          className="-ml-1 flex h-8 min-w-0 max-w-[12rem] items-center gap-2 rounded-md pl-1 pr-1 text-sm font-semibold text-fg transition-colors duration-[var(--dur-fast)] hover:bg-hover active:bg-active data-[state=open]:bg-active"
        >
          <PersonaAvatar avatar={active.avatar} size={28} />
          <span className="min-w-0 truncate">{active.name}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
        </button>
      </DM.Trigger>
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
          <DM.Item className={menuItem} onSelect={() => dialog.set({ mode: 'edit', persona: active })}>
            <span className="min-w-0 flex-1 truncate">Edit {active.name}…</span>
          </DM.Item>
          <DM.Item className={menuItem} onSelect={() => duplicatePersona(active)}>
            Duplicate…
          </DM.Item>
          <DM.Item className={menuItem} onSelect={() => dialog.set({ mode: 'new' })}>
            New persona…
          </DM.Item>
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
