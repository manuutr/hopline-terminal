import { DropdownMenu as DM } from 'radix-ui'
import { ChevronDown, ImageUp } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { BUILTIN_AVATARS, BUILTIN_PERSONAS, PERSONA_LIMITS, personaProblem, type Persona } from '@shared/persona'
import { Button, cn, Dialog, Input, Kbd, Label, menuContent, menuItem, menuSurface, Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../../design'
import { isMac } from '../../lib/keys'
import { AVATARS, avatarSrc, downscaleAvatar } from './avatars'
import { newPersonaId, savePersona, usePersonaDialog } from './personas'

/** A persona's avatar: always an <img> (an SVG is never inlined), round, decorative next to its name. */
export function PersonaAvatar({ avatar, size = 20, className }: { avatar: string | undefined; size?: number; className?: string }): React.JSX.Element {
  return <img src={avatarSrc(avatar)} alt="" aria-hidden draggable={false} width={size} height={size} className={cn('shrink-0 rounded-full object-cover', className)} style={{ width: size, height: size }} />
}

/**
 * New persona / Edit persona: avatar, name and "who it is and what it does". Mounted once (AppShell),
 * opened from the assistant header menu and Settings › Assistant › Persona. Saved at once; main
 * checks the same limits.
 */
export function PersonaDialog(): React.JSX.Element {
  const open = usePersonaDialog((s) => s.open)
  const seq = usePersonaDialog((s) => s.seq)
  // The last request stays rendered while the dialog fades out.
  const [last, setLast] = useState(open)
  useEffect(() => { if (open) setLast(open) }, [open])
  const shown = open ?? last
  const initial = shown?.mode === 'edit' ? shown.persona : shown?.from
  return <PersonaForm key={seq} open={!!open} initial={initial} editing={shown?.mode === 'edit'} onDone={() => usePersonaDialog.getState().set(null)} />
}

function PersonaForm({ open, initial, editing, onDone }: { open: boolean; initial?: Persona; editing: boolean; onDone: () => void }): React.JSX.Element {
  const [id] = useState(() => initial?.id ?? newPersonaId())
  const [name, setName] = useState(initial?.name ?? '')
  const [about, setAbout] = useState(initial?.about ?? '')
  const [avatar, setAvatar] = useState(initial?.avatar ?? 'builtin:aira')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nameId = useId()
  const aboutId = useId()

  const persona: Persona = { id, name: name.trim(), avatar, about: about.trim() }
  const problem = personaProblem(persona)
  const submit = async () => {
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    const ok = await savePersona(persona, !editing)
    setBusy(false)
    if (ok) onDone()
  }

  const footer = (
    <>
      <TemplateMenu onPick={(t) => {
        setAbout(t.about)
        if (!name.trim()) setName(t.name)
        if (!avatar.startsWith('data:')) setAvatar(t.avatar)
        setError(null)
      }} />
      <span className="mr-auto" />
      <Button variant="ghost" onClick={onDone}>Cancel</Button>
      <Button variant="primary" data-testid="persona-save" disabled={busy || !name.trim()} onClick={() => void submit()}>
        {editing ? 'Save' : 'Create'} <Kbd keys={isMac ? 'Meta+Enter' : 'Ctrl+Enter'} />
      </Button>
    </>
  )

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onDone()} title={editing ? 'Edit persona' : 'New persona'} description="How the assistant introduces itself and answers. It never changes what the assistant is allowed to do." footer={footer}>
    <div
      className="space-y-3"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (isMac ? e.metaKey : e.ctrlKey)) {
          e.preventDefault()
          void submit()
        }
      }}
    >
      <div className="flex items-start gap-3">
        <AvatarPicker avatar={avatar} onChange={(a) => { setAvatar(a); setError(null) }} onError={setError} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-baseline justify-between">
            <Label htmlFor={nameId}>Name</Label>
            <span className="text-2xs tabular-nums text-fg-subtle">{name.length}/{PERSONA_LIMITS.name}</span>
          </div>
          <Input id={nameId} data-testid="persona-name" value={name} maxLength={PERSONA_LIMITS.name} placeholder="Name it" onChange={(e) => { setName(e.target.value); setError(null) }} />
        </div>
      </div>
      <div className="space-y-1">
        <div className="flex items-baseline justify-between">
          <Label htmlFor={aboutId}>Who it is and what it does</Label>
          <span className="text-2xs tabular-nums text-fg-subtle">{about.length}/{PERSONA_LIMITS.about}</span>
        </div>
        <textarea
          id={aboutId}
          data-testid="persona-about"
          value={about}
          maxLength={PERSONA_LIMITS.about}
          rows={7}
          spellCheck
          placeholder="A calm senior network engineer. Short answers, shows the exact commands, says what it is unsure of."
          onChange={(e) => { setAbout(e.target.value); setError(null) }}
          className="block w-full resize-y rounded-md border border-line-input bg-surface px-2.5 py-1.5 text-sm leading-relaxed text-fg placeholder:text-fg-subtle transition-colors duration-[var(--dur-fast)] focus:border-accent/60 focus:outline-none"
        />
        <p className="text-xs text-fg-muted">Tone, name and focus only. Read-only mode, approvals, the command guard and redaction always apply.</p>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
    </Dialog>
  )
}

/** Fill the form from a built-in persona. */
function TemplateMenu({ onPick }: { onPick: (t: Persona) => void }): React.JSX.Element {
  return (
    <DM.Root>
      <DM.Trigger asChild>
        <Button variant="ghost" data-testid="persona-template">Template <ChevronDown /></Button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content {...menuSurface} align="start" sideOffset={4} className={menuContent}>
          {BUILTIN_PERSONAS.map((t) => (
            <DM.Item key={t.id} className={menuItem} onSelect={() => onPick(t)}>
              <PersonaAvatar avatar={t.avatar} size={16} />
              <span className="min-w-0 flex-1 truncate">{t.name}</span>
            </DM.Item>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  )
}

/** Click the avatar to change it: a built-in, or a picture from disk (downscaled here, checked again in main). */
function AvatarPicker({ avatar, onChange, onError }: { avatar: string; onChange: (a: string) => void; onError: (e: string) => void }): React.JSX.Element {
  const file = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Change avatar" data-testid="persona-avatar" className="group relative mt-0.5 rounded-full outline-offset-2 transition-transform duration-[var(--dur-fast)] active:scale-[0.97]">
          <PersonaAvatar avatar={avatar} size={52} />
          <span className="absolute inset-0 grid place-items-center rounded-full bg-black/45 text-white opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100 group-focus-visible:opacity-100">
            <ImageUp className="size-4" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-2">
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Built-in avatars">
          {BUILTIN_AVATARS.map((a) => (
            <PopoverClose asChild key={a}>
              <button
                type="button"
                aria-label={`${AVATARS[a].label} avatar`}
                aria-pressed={avatar === a}
                onClick={() => onChange(a)}
                className={cn('grid place-items-center rounded-full p-0.5 outline-offset-1 hover:bg-hover', avatar === a && 'ring-2 ring-accent')}
              >
                <PersonaAvatar avatar={a} size={40} />
              </button>
            </PopoverClose>
          ))}
        </div>
        <Button size="sm" variant="ghost" className="mt-2 w-full justify-start" onClick={() => file.current?.click()}>
          <ImageUp /> Upload image…
        </Button>
        <p className="px-2 pt-0.5 text-2xs text-fg-subtle">Square crop, saved at 96 px.</p>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          data-testid="persona-avatar-file"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              onChange(await downscaleAvatar(f))
              setOpen(false)
            } catch (err) {
              onError(err instanceof Error ? err.message : 'This picture cannot be used.')
            }
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
