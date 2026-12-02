import { useEffect, useState } from 'react'
import {
  ACCOUNTS,
  CLOUD,
  CURATED_MODELS,
  EFFORT_LABELS,
  EFFORTS,
  accountModel,
  isAccount,
  isModelId,
  type EffortChoice
} from '@shared/providers'
import { ANTHROPIC_MODELS, type AiProviderId, type ModelChoice, type ModelList, type OllamaModel, type Settings } from '@shared/types'
import { Input, Segmented, SelectMenu, type SelectOption } from '../../design'
import { ollamaOptions } from './setup-parts'

/**
 * The one model and effort picker (Settings › Assistant and the provider chip in the panel header).
 * It only edits settings; main reads them when it builds the provider for a run, and re-checks
 * every value (ipc/schemas.ts: ModelId, EffortChoice).
 */

export type ModelPatch = Partial<Pick<Settings, 'aiModel' | 'openaiModel' | 'geminiModel' | 'ollamaModel' | 'accountModels' | 'aiEffort'>>

/** The configured model id for a provider ('' for an account's default). */
export function modelValue(p: AiProviderId, s: Settings): string {
  if (isAccount(p)) return accountModel(p, s)
  if (p === 'ollama') return s.ollamaModel
  if (p === 'anthropic') return s.aiModel
  return s[CLOUD[p].modelField] ?? CLOUD[p].defaultModel
}

export function modelPatch(p: AiProviderId, s: Settings, id: string): ModelPatch {
  if (isAccount(p)) return { accountModels: { ...s.accountModels, [p]: id } }
  if (p === 'ollama') return { ollamaModel: id }
  if (p === 'anthropic') return { aiModel: id }
  return { [CLOUD[p].modelField]: id }
}

export const effortValue = (p: AiProviderId, s: Settings): EffortChoice => s.aiEffort?.[p] ?? 'default'
export const effortPatch = (p: AiProviderId, s: Settings, v: EffortChoice): ModelPatch => ({ aiEffort: { ...s.aiEffort, [p]: v } })

/** The text a model is shown as: a known label, else the id; '' is the account's default. */
export function modelText(id: string): string {
  return id || 'default model'
}

const lists = new Map<AiProviderId, Promise<ModelList>>()

/** One request per provider per window; a fallback (no key yet, refused) is asked again next time. */
export function loadModelList(p: AiProviderId): Promise<ModelList> {
  let pending = lists.get(p)
  if (!pending) {
    pending = window.hopline.ai.models(p).catch((): ModelList => ({ source: 'curated', models: [], note: 'The model list could not be read.' }))
    lists.set(p, pending)
    // Not cached when it fell back: a key saved later should get the live list.
    void pending.then((r) => r.source === 'curated' && lists.delete(p))
  }
  return pending
}

/** The models Hopline Terminal knows for a provider, shown until (or without) a live list. */
export function curatedChoices(p: AiProviderId): ModelChoice[] {
  if (p === 'ollama') return []
  return p === 'anthropic' ? ANTHROPIC_MODELS.map((m) => ({ id: m.id, label: m.label })) : [...CURATED_MODELS[p]]
}

/** The provider's models (main asks the API or client once per provider per window; a failure falls back to the curated list). */
export function useModelList(p: AiProviderId, enabled = true): ModelList | null {
  const [list, setList] = useState<ModelList | null>(null)
  useEffect(() => {
    if (!enabled || p === 'ollama') return
    let live = true
    void loadModelList(p).then((r) => live && setList(r))
    return () => {
      live = false
    }
  }, [p, enabled])
  return list
}

const CUSTOM = '__custom__'
const ID_HINT = 'Letters, digits and . _ : / @ + - only, not starting with -.'

/**
 * The model control. Accounts offer "Default model" first. Any provider but Ollama also takes a
 * typed id ("Other model…"), saved only when it is a valid id: a value can never become a flag.
 */
export function ModelField({
  provider,
  settings,
  onChange,
  list,
  ollama,
  disabled
}: {
  provider: AiProviderId
  settings: Settings
  onChange: (patch: ModelPatch) => void
  list: ModelList | null
  /** Ollama: the models the server reported. */
  ollama?: { models: OllamaModel[]; loading: boolean }
  disabled?: boolean
}): React.JSX.Element {
  const value = modelValue(provider, settings)
  const [custom, setCustom] = useState<string | null>(null)
  const label = provider === 'anthropic' ? 'Claude model' : provider === 'ollama' ? 'Ollama model' : `${isAccount(provider) ? ACCOUNTS[provider].label : CLOUD[provider].label} model`

  if (provider === 'ollama') {
    const models = ollama?.models ?? []
    return (
      <SelectMenu
        aria-label={label}
        value={value}
        onValueChange={(v) => onChange(modelPatch(provider, settings, v))}
        options={ollamaOptions(models, value)}
        placeholder={ollama?.loading ? 'Looking for models…' : 'Pick a model'}
        disabled={disabled || (!models.length && !value)}
      />
    )
  }

  // Until the list arrives (or without one): the models Hopline Terminal knows.
  const choices: ModelChoice[] = list?.models ?? curatedChoices(provider)
  const options: SelectOption<string>[] = [
    ...(isAccount(provider) ? [{ value: '', label: 'Default model', hint: 'the model your plan picks' }] : []),
    ...choices.map((m) => ({ value: m.id, label: m.label, text: m.label, hint: m.label !== m.id ? m.id : undefined }))
  ]
  if (value && !choices.some((m) => m.id === value)) options.push({ value, label: value, hint: 'typed' })
  options.push({ value: CUSTOM, label: 'Other model…', hint: 'type its id' })
  const typing = custom !== null
  const valid = typing && isModelId(custom.trim())
  const save = () => {
    if (!typing) return
    if (valid) {
      onChange(modelPatch(provider, settings, custom.trim()))
      setCustom(null)
    }
  }
  return (
    <div className="space-y-1.5">
      <SelectMenu
        aria-label={label}
        value={typing ? CUSTOM : value}
        disabled={disabled}
        onValueChange={(v) => {
          if (v === CUSTOM) setCustom(value)
          else {
            setCustom(null)
            onChange(modelPatch(provider, settings, v))
          }
        }}
        options={options}
      />
      {typing && (
        <div className="space-y-1">
          <Input
            aria-label={`${label} id`}
            data-model-custom=""
            autoFocus
            value={custom}
            placeholder={isAccount(provider) ? 'gpt-6.2-sol' : modelValue(provider, settings) || 'model id'}
            onChange={(e) => setCustom(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                save()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setCustom(null)
              }
            }}
            aria-invalid={!!custom.trim() && !valid}
            className="font-mono"
          />
          {!!custom.trim() && !valid && <div role="alert" className="text-2xs text-danger">{ID_HINT}</div>}
        </div>
      )}
      {list?.note && list.source === 'curated' && <div className="text-2xs text-fg-subtle">{list.note}</div>}
    </div>
  )
}

/**
 * Effort: how long the model thinks before it answers (lower is faster). "Model default" sends
 * nothing. Hidden where it cannot reach the model: an Ollama model that does not think.
 */
export function EffortField({
  provider,
  settings,
  onChange,
  list,
  ollamaThinking
}: {
  provider: AiProviderId
  settings: Settings
  onChange: (patch: ModelPatch) => void
  list: ModelList | null
  ollamaThinking?: boolean
}): React.JSX.Element | null {
  if (provider === 'ollama' && !ollamaThinking) return null
  const model = list?.models.find((m) => m.id === modelValue(provider, settings))
  const offered = model?.efforts ?? EFFORTS
  const items = (['default', ...EFFORTS] as const).map((v) => ({ value: v, label: EFFORT_LABELS[v], disabled: v !== 'default' && !offered.includes(v) }))
  const effort = effortValue(provider, settings)
  const segmented = <Segmented<EffortChoice> label="Effort" size="sm" value={effort} onChange={(v) => onChange(effortPatch(provider, settings, v))} items={items} />
  // A model that thinks little by default and shares no summary leaves the Thinking block empty:
  // say so, so a quiet block does not look stuck.
  if (!model?.quietThinking || (effort !== 'default' && effort !== 'low')) return segmented
  return (
    <div className="flex flex-col gap-1.5">
      {segmented}
      <p data-quiet-thinking className="text-xs text-fg-muted">{QUIET_THINKING_NOTE}</p>
    </div>
  )
}

export const QUIET_THINKING_NOTE = 'This model often answers without showing its thinking at this effort. Choose Medium or High to see it think.'

export const EFFORT_HINT = 'How long the model thinks before it answers. Lower is faster; Model default sends nothing and lets the model decide.'
