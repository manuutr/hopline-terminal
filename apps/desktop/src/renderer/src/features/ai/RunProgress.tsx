import { ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { providerName } from '@shared/providers'
import type { Settings } from '@shared/types'
import { cn, PopoverTrigger, Tooltip } from '../../design'
import { ModelMenu, modelShort } from './ModelMenu'
import { nextPhase, silenceText, watchSilence, type PhaseClock } from './status'
import { useAi } from './store'

/**
 * The model's reasoning for one step, quiet and dimmed (docs/guide/ai-assistant.md). Open while it
 * streams and no answer has started, folded once the answer arrives; a click keeps it the way the
 * reader set it. Plain text only (React text nodes, never HTML). Its own live region is off: the
 * thread announces answers, not every reasoning delta.
 */
export function ThinkingBlock({ text, live }: { text: string; live: boolean }): React.JSX.Element {
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? live
  const body = useRef<HTMLDivElement>(null)
  // Follow the newest line while it streams.
  useEffect(() => {
    if (live && open && body.current) body.current.scrollTop = body.current.scrollHeight
  }, [text, live, open])
  return (
    <div data-testid="ai-thinking" data-live={live || undefined} aria-live="off">
      <button
        onClick={() => setChosen(!open)}
        aria-expanded={open}
        className="flex items-center gap-1 text-2xs font-medium text-fg-subtle transition-colors duration-[var(--dur-fast)] hover:text-fg-muted"
      >
        <ChevronRight className={cn('size-3 transition-transform duration-[var(--dur-fast)]', open && 'rotate-90')} />
        <span>{live ? 'Thinking…' : 'Thinking'}</span>
      </button>
      {open && text && (
        <div ref={body} className="selectable mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap border-l border-line pl-3 text-xs leading-relaxed text-fg-subtle animate-fade-in">
          {text}
        </div>
      )}
    </div>
  )
}

/**
 * When the current phase began ("Thinking", "Running show version on R1", "Writing the answer"):
 * the status line's timer counts the phase, not the whole run, so a long wait reads as one.
 */
export function usePhaseSince(phase: string, runAt: number): number {
  const ref = useRef<PhaseClock>({ phase, at: runAt, run: runAt })
  ref.current = nextPhase(ref.current, phase, runAt, Date.now())
  return ref.current.at
}

/**
 * Silence during an open model request, from the tab's run (`wait.last`): null while the provider
 * is sending, else the quiet time (see watchSilence for the steps). A device command or a card
 * waiting for the user is not a model request, so it never counts.
 */
export function useSilence(tabId: string | undefined): { provider: string; quietMs: number } | null {
  const [quiet, setQuiet] = useState<{ provider: string; quietMs: number } | null>(null)
  const open = useAi((s) => (tabId ? !!s.byTab[tabId]?.run?.wait : false))
  useEffect(() => {
    if (!tabId || !open) {
      setQuiet(null)
      return
    }
    const wait = () => useAi.getState().byTab[tabId]?.run?.wait
    return watchSilence(
      () => wait()?.last ?? null,
      (ms) => setQuiet(ms === null ? null : { provider: wait()?.provider ?? '', quietMs: ms })
    )
  }, [tabId, open])
  return quiet
}

/** The status line's verb while silent: "No response from ChatGPT for 45s". */
export const silenceVerb = (q: { provider: string; quietMs: number }): string => silenceText(providerName(q.provider), q.quietMs)

/**
 * The chip in the panel header: the short model name (never just the provider), and a click opens
 * the model menu, the same one as the composer pill.
 */
export function ModelChip({ settings }: { settings: Settings }): React.JSX.Element {
  const reported = useAi((s) => s.reported)
  const { text, title } = modelShort(settings, reported)
  return (
    <ModelMenu settings={settings} place="header">
      <Tooltip label={`${title}. Click to switch model.`}>
        <PopoverTrigger asChild>
          <button
            data-testid="ai-provider"
            className="flex h-6 min-w-0 max-w-44 items-center rounded-md px-1.5 text-2xs font-medium text-fg-subtle transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active data-[state=open]:bg-hover data-[state=open]:text-fg"
          >
            <span className="truncate">{text}</span>
          </button>
        </PopoverTrigger>
      </Tooltip>
    </ModelMenu>
  )
}
