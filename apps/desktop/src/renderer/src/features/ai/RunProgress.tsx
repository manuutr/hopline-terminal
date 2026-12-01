import { ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { localOnlyRefusal, localOnlySource } from '@shared/local-only'
import { ACCOUNTS, isAccount, providerAllowed, providerName } from '@shared/providers'
import type { Settings } from '@shared/types'
import { Button, cn, Popover, PopoverContent, PopoverTrigger, Tooltip } from '../../design'
import { openSettings } from '../../lib/settings-nav'
import { useUi } from '../../store'
import { EFFORT_HINT, EffortField, ModelField, modelValue, useModelList, type ModelPatch } from './ModelPicker'
import { useLocks } from '../trust/store'
import { useOllamaModels, providerLabel } from './setup-parts'
import { silenceText, watchSilence } from './status'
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
      {open && (
        <div ref={body} className="selectable mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap border-l border-line pl-3 text-xs leading-relaxed text-fg-subtle animate-fade-in">
          {text}
        </div>
      )}
    </div>
  )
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

/** The chip's text: the model (reported when the provider said, else selected), with the account's name for subscriptions. */
export function chipText(s: Settings, reported: Record<string, string>): { text: string; title: string } {
  const p = s.aiProvider
  const who = providerLabel(s)
  if (isAccount(p)) {
    // The selection wins (a new pick shows at once); what the provider reported names the account default.
    const model = modelValue(p, s) || reported[p] || 'account default'
    return { text: `${ACCOUNTS[p].label} · ${model}`, title: `${ACCOUNTS[p].destination}, model ${model}` }
  }
  return { text: who.text, title: who.title }
}

/**
 * The provider chip in the panel header: which model answers, and a click opens the model and
 * effort picker (the same controls as Settings › Assistant), saved at once.
 */
export function ModelChip({ settings }: { settings: Settings }): React.JSX.Element {
  const reported = useAi((s) => s.reported)
  const [open, setOpen] = useState(false)
  const p = settings.aiProvider
  // Local only and the team policy: a refused provider offers no models (main refuses it too).
  const locks = useLocks()
  const source = localOnlySource(locks, settings)
  const refusal =
    (source && localOnlyRefusal(p, p === 'ollama' ? settings.ollamaEndpoint : null, source)) ||
    (!providerAllowed(p, locks) ? `${providerName(p)} is not allowed by the team policy.` : null)
  const list = useModelList(p, open && p !== 'ollama' && !refusal)
  const discovery = useOllamaModels(settings.ollamaEndpoint, open && p === 'ollama' && !refusal)
  const models = discovery.result?.ok ? discovery.result.models : []
  const ollamaThinking = models.find((m) => m.name === settings.ollamaModel)?.thinking === true
  const [error, setError] = useState('')
  const save = async (patch: ModelPatch) => {
    setError('')
    try {
      useUi.getState().setSettings(await window.hopline.settings.update(patch))
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(e))
    }
  }
  const { text, title } = chipText(settings, reported)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip label={`${title}. Click to change the model.`}>
        <PopoverTrigger asChild>
          <button
            data-testid="ai-provider"
            className="flex h-6 min-w-0 max-w-44 items-center rounded-md px-1.5 text-2xs font-medium text-fg-subtle transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active data-[state=open]:bg-hover data-[state=open]:text-fg"
          >
            <span className="truncate">{text}</span>
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        align="end"
        className="w-72 space-y-3"
        aria-label="Model and effort"
        // Esc in the typed-model field cancels the typing, not the picker.
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLElement && e.target.closest('[data-model-custom]')) e.preventDefault()
        }}
      >
        {refusal ? (
          <p data-testid="model-refused" className="text-2xs leading-snug text-fg-muted">{refusal}</p>
        ) : (<>
        <div className="space-y-1">
          <div className="text-2xs font-medium text-fg-muted">{providerName(p)} model</div>
          <ModelField provider={p} settings={settings} list={list} onChange={(patch) => void save(patch)} ollama={{ models, loading: discovery.loading }} />
        </div>
        {(p !== 'ollama' || ollamaThinking) && (
          <div className="space-y-1">
            <div className="text-2xs font-medium text-fg-muted">Effort</div>
            <EffortField provider={p} settings={settings} list={list} ollamaThinking={ollamaThinking} onChange={(patch) => void save(patch)} />
            <p className="text-2xs leading-snug text-fg-subtle">{EFFORT_HINT}</p>
          </div>
        )}
        </>)}
        {error && <div role="alert" className="text-2xs text-danger">{error}</div>}
        <div className="flex justify-end border-t border-line pt-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setOpen(false)
              openSettings('aiProvider')
            }}
          >
            Assistant settings
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
