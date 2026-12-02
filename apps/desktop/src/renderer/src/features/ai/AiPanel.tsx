import { CircleAlert, Clock, Paperclip, RotateCcw, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react'
import { useRef, useState } from 'react'
import { ModelChip, silenceVerb, ThinkingBlock, usePhaseSince, useSilence } from './RunProgress'
import { Button, cn, PanelHeader, Segmented, Tooltip } from '../../design'
import { READ_ONLY_OFF, READ_ONLY_ON } from '../../lib/read-only'
import { activeTab, sessionById, useUi } from '../../store'
import { PlatformNotice } from '../sessions/PlatformNotice'
import { openSettings } from '../../lib/settings-nav'
import { AssistantComposer } from './AssistantComposer'
import { AiSetup } from './AiSetup'
import { ScreenQuestions } from './ScreenQuestions'
import { StreamingAnswer } from './StreamingAnswer'
import { Markdown } from './Markdown'
import { ProposalCard } from './ProposalCard'
import { useAi, type Entry } from './store'
import { SuggestionList } from './Suggestions'
import { TrustBar } from './TrustBar'
import { PendingDeviceCheck, WorkspaceChat } from './WorkspaceChat'
import { resetWorkspaceChat, selectDeviceChat, useWorkspaceChat } from './workspace-chat'
import { DeviceFindings } from './DeviceFindings'
import { foldedSteps } from './fold'
import { LiveStatus, RunSummary } from './LiveStatus'
import { StepRow } from './StepRow'
import { liveVerb, runSummary } from './status'
import { useStickToBottom } from './useStickToBottom'
import { UserText } from './UserText'
import { PersonaMenu } from './PersonaMenu'
import { usePersonas } from './personas'
import { CaptureChat } from '../packets/CaptureChat'
import { attachCapture, usePackets } from '../packets/store'
import { useLocks } from '../trust/store'
import { attachImages, isImageFile } from './images'

/**
 * GitHub Copilot CLI streams no reasoning in prompt mode on most models: until anything arrives the
 * line names who is being waited for, not a model "thinking".
 */
function waitingVerb(verb: string, provider: string | undefined, run: readonly Entry[]): string {
  if (verb !== 'Thinking' || provider !== 'copilot' || run.some((e) => e.kind === 'assistant' && e.thinking)) return verb
  return 'Waiting for GitHub Copilot'
}

/** Main's "nothing connected" error (a race with the renderer's queue): a neutral row, not a danger card. */
const isNoProvider = (text: string) => /No AI provider is connected/.test(text)

/**
 * Optional first-run note (F2): what the assistant does and how it is kept safe. Flat text under a
 * hairline, no box and no icons (review P2). Dismissible, never blocking.
 */
function IntroCard(): React.JSX.Element {
  const dismiss = async () => useUi.getState().setSettings(await window.netaira.settings.update({ aiIntroDismissed: true }))
  return (
    <div data-testid="ai-intro" className="border-t border-line pt-2 text-xs leading-snug text-fg-muted animate-fade-in">
      <div className="flex h-6 items-center">
        <span className="flex-1 font-medium text-fg">How the assistant works</span>
        <Button variant="ghost" size="sm" aria-label="Dismiss" onClick={() => void dismiss()}>
          Dismiss
        </Button>
      </div>
      <ul className="list-none space-y-1">
        <li>Every command is checked before it runs. Read-only by default; a config change runs only after you approve its exact lines.</li>
        <li>
          Type <code className="font-mono text-fg">@ai</code> in the terminal, or select output and choose Explain.
        </li>
        <li>Long output is filtered in Netaira (tail, grep, count), the same on every vendor.</li>
      </ul>
    </div>
  )
}

export function AiPanel(): React.JSX.Element {
  const tab = useUi(activeTab)
  const { settings, sessions, quick, aiOpen } = useUi()
  const thread = useAi((s) => (tab ? s.byTab[tab.tabId] : undefined))
  const persona = usePersonas().active
  const reset = useAi((s) => s.reset)
  const scroller = useRef<HTMLDivElement>(null)
  const session = tab && sessionById({ sessions, quick }, tab.sessionId)
  const running = !!thread?.runId
  const entries = thread?.entries ?? []
  const notConfigured = !!settings && !settings.aiConfigured
  const waiting = !!thread?.waiting
  const silence = useSilence(tab?.tabId)
  /** What a drag would do: attach images to this tab's question, or open a packet capture. */
  const [dragging, setDragging] = useState<'capture' | 'images' | null>(null)
  /** Why dropped images were not attached (no device conversation). Cleared by the next drag. */
  const [dropNote, setDropNote] = useState<string | null>(null)
  const captureChat = usePackets((s) => s.chat)
  const captureBusy = usePackets((s) => s.busy)
  const captureId = usePackets((s) => s.view?.id)
  const scope = useWorkspaceChat((s) => s.scope)
  const workspaceHasTurns = useWorkspaceChat((s) => !!s.turns.length)
  const workspaceBusy = useWorkspaceChat((s) => !!s.pendingId || s.resetting)
  const conversation = captureChat ? 'capture' : !tab || !session ? 'workspace' : scope
  const locks = useLocks()
  const folded = foldedSteps(entries)
  const lastRun = thread?.lastRun
  // The status line's phase and its own timer (usePhaseSince).
  const phase = liveVerb(entries.slice(thread?.run?.from ?? 0), session?.name)
  const phaseSince = usePhaseSince(phase, thread?.run?.at ?? 0)
  const last = entries.at(-1)
  // Follow the conversation while the reader is at the bottom; asking something (or coming back to
  // this conversation) goes back to the bottom. A reply never moves a view scrolled up to read.
  const lastUser = entries.findLast((e) => e.kind === 'user')?.id
  useStickToBottom(scroller, `${conversation}:${tab?.tabId}:${aiOpen}:${lastUser}`)
  // Esc stops the run from anywhere in the conversation (not from a card's own fields, and not
  // while an approved change is being applied: that stops through its card).
  const applying = entries.some((e) => e.kind === 'proposal' && e.change?.phase === 'applying')
  const stopOnEsc = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !running || applying || !tab) return
    const t = e.target as HTMLElement
    if (t.closest('input, select, [contenteditable="true"]')) return
    e.preventDefault()
    e.stopPropagation()
    useAi.getState().cancel(tab.tabId)
  }

  const toggleReadOnly = async () => {
    if (!settings || locks.readOnly) return
    useUi.getState().setSettings(await window.netaira.settings.update({ aiReadOnly: !settings.aiReadOnly }))
  }

  return (
    <div className="relative flex h-full flex-col bg-surface" onDragOver={(e) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      // Images go to this tab's question (when there is a device conversation); anything else is a capture.
      const images = !!tab && !!session && [...e.dataTransfer.items].some((it) => it.kind === 'file' && isImageFile(it))
      const busy = !images && captureBusy
      e.dataTransfer.dropEffect = busy ? 'none' : 'copy'
      setDragging(busy ? null : images ? 'images' : 'capture')
      setDropNote(null)
    }} onDragLeave={(e) => {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(null)
    }} onDrop={(e) => {
      setDragging(null)
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      const all = [...e.dataTransfer.files]
      const images = all.filter(isImageFile)
      if (images.length && tab && session) {
        // Switch to the device conversation, where the composer shows the chips.
        usePackets.setState({ chat: false })
        selectDeviceChat()
        void attachImages(tab.tabId, images)
      } else if (images.length) {
        // No device conversation to attach them to: say so rather than treat a screenshot as a capture.
        setDropNote('Images can be attached in a device conversation. Open a session, then drop them again.')
      }
      if (images.length === all.length) return
      const rest = all.filter((f) => !isImageFile(f))
      if (captureBusy || !rest.length) return
      if (rest.length !== 1) { usePackets.setState({ chat: true, error: 'Attach one PCAP or PCAPNG at a time.' }); return }
      if (rest[0]) void attachCapture(rest[0])
    }}>
      {dragging && <div className="pointer-events-none absolute inset-1 z-10 grid place-items-center rounded-md border border-dashed border-accent bg-surface/95 text-sm font-medium text-fg">{dragging === 'images' ? `Drop images to ask about them${session ? ` (${session.name})` : ''}` : 'Drop a PCAP or PCAPNG'}</div>}
      <PanelHeader title={<PersonaMenu />} titleClassName="mr-auto min-w-0 flex-initial overflow-visible" className="@container gap-1 px-2">
        <Tooltip label="Attach packet capture"><Button variant="ghost" size="icon-sm" aria-label="Attach packet capture" disabled={captureBusy} onClick={() => void attachCapture()}><Paperclip /></Button></Tooltip>
        {settings?.aiConfigured && <ModelChip settings={settings} />}
        {settings && conversation === 'device' && (
          <Tooltip label={locks.readOnly ? `${READ_ONLY_ON} Managed by policy: your administrator turned it on.` : `${settings.aiReadOnly ? READ_ONLY_ON : READ_ONLY_OFF} Click to turn it ${settings.aiReadOnly ? 'off' : 'on'}.`}>
            <button
              data-testid="ai-readonly"
              aria-label={settings.aiReadOnly ? 'Read-only' : 'Changes allowed'}
              aria-disabled={locks.readOnly || undefined}
              onClick={() => void toggleReadOnly()}
              className={cn(
                'flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-2xs font-medium transition-colors duration-[var(--dur-fast)] hover:bg-hover active:bg-active',
                settings.aiReadOnly ? 'border-accent/35 text-accent' : 'border-warn/45 text-warn'
              )}
            >
              {settings.aiReadOnly ? <ShieldCheck className="size-3" /> : <ShieldAlert className="size-3" />}
              {/* Narrow (900 px): "Changes", so the model name beside it is not cut (review P1-7). */}
              {settings.aiReadOnly ? 'Read-only' : <>Changes<span className="hidden @[20.5rem]:inline">&nbsp;allowed</span></>}
            </button>
          </Tooltip>
        )}
        {conversation === 'device' && tab && entries.length > 0 && (
          <Tooltip label="New conversation">
            <Button variant="ghost" size="icon-sm" aria-label="New conversation" disabled={running} onClick={() => reset(tab.tabId)}>
              <RotateCcw />
            </Button>
          </Tooltip>
        )}
        {conversation === 'workspace' && workspaceHasTurns && (
          <Tooltip label="New workspace conversation">
            <Button variant="ghost" size="icon-sm" aria-label="New workspace conversation" disabled={workspaceBusy} onClick={() => void resetWorkspaceChat()}><RotateCcw /></Button>
          </Tooltip>
        )}
      </PanelHeader>
      {dropNote && <p role="status" data-testid="drop-note" className="border-b border-line px-3 py-1.5 text-xs text-fg-muted">{dropNote}</p>}
      {(session || captureId || captureChat) && <div className="flex min-w-0 border-b border-line px-3 py-1.5">
        <Segmented<'workspace' | 'device' | 'capture'>
          label="Assistant conversation scope" size="sm" value={conversation}
          className="max-w-full [&>button]:block [&>button]:min-w-0 [&>button]:truncate"
          items={[
            { value: 'workspace', label: 'Workspace' },
            ...(session ? [{ value: 'device' as const, label: session.name }] : []),
            ...(captureId || captureChat ? [{ value: 'capture' as const, label: 'Capture' }] : [])
          ]}
          onChange={(next) => {
            if (next === 'workspace') {
              usePackets.setState({ chat: false })
              useWorkspaceChat.setState({ scope: 'workspace' })
            }
            else if (next === 'device') selectDeviceChat()
            else usePackets.setState({ chat: true })
          }}
        />
      </div>}
      {settings?.aiConfigured && <TrustBar settings={settings} usage={conversation === 'device' ? thread?.usage : undefined} suggest={conversation === 'device' ? thread?.suggest : false} />}

      {captureChat ? <CaptureChat key={captureId} /> : conversation === 'workspace' || !tab || !session ? (
        <WorkspaceChat />
      ) : (
        <>
          <div ref={scroller} role="log" data-vt-thread="" aria-live="polite" aria-label="Assistant conversation" onKeyDown={stopOnEsc} className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
            {entries.length === 0 && (
              <div className="space-y-3 pt-1 animate-fade-in">
                {aiOpen && <ScreenQuestions key={tab.tabId} tabId={tab.tabId} name={session.name} />}
                {settings?.aiConfigured && !settings.aiIntroDismissed && <IntroCard />}
              </div>
            )}

            {entries.map((e, i) => {
              switch (e.kind) {
                case 'user':
                  return (
                    <div key={e.id} data-entry="user" className="border-t border-line pt-3 text-sm text-fg animate-fade-in first:border-0 first:pt-0">
                      <div className="mb-0.5 text-2xs font-medium text-fg-subtle">You</div>
                      {e.images && e.images.length > 0 && (
                        <div className="mb-1 flex flex-wrap gap-1.5" data-testid="user-images">
                          {e.images.map((src, n) => <img key={n} src={src} alt={`Attached image ${n + 1}`} className="h-16 max-w-28 rounded border border-line object-cover" />)}
                        </div>
                      )}
                      <UserText text={e.display ?? e.text} />
                      {e.selection && (
                        <div className="mt-1 flex items-center gap-1 text-2xs text-fg-subtle">
                          <Terminal className="size-3" /> with selected terminal output
                        </div>
                      )}
                    </div>
                  )
                case 'assistant':
                  return (
                    <div key={e.id} data-entry="assistant" className={cn('space-y-1.5 animate-fade-in', i > 0 && entries[i - 1]?.kind === 'user' && 'pt-2')}>
                      {(i === 0 || entries[i - 1]?.kind === 'user') && <div data-persona-label="" className="-mb-1 text-2xs font-medium text-fg-subtle">{e.persona?.name ?? persona.name}</div>}
                      {e.thinking && <ThinkingBlock text={e.thinking} live={running && i === entries.length - 1 && !e.text} />}
                      {e.text && (running && i === entries.length - 1 ? <StreamingAnswer text={e.text} /> : <Markdown text={e.text} tabId={tab.tabId} />)}
                    </div>
                  )
                case 'step':
                  // An approved card's own lines are shown in the card, not again as rows.
                  return folded.has(e.id) ? null : <StepRow key={e.id} s={e} device={session.name} attrs={{ 'data-step': e.status }} />
                case 'proposal':
                  return <ProposalCard key={e.id} e={e} tabId={tab.tabId} sessionName={session.name} />
                case 'suggestions':
                  return <SuggestionList key={e.id} e={e} tabId={tab.tabId} busy={running} readOnly={!!settings?.aiReadOnly} />
                case 'error':
                  if (isNoProvider(e.text))
                    return (
                      <div key={e.id} className="flex items-center gap-2 px-1 text-xs text-fg-muted animate-fade-in">
                        <Clock className="size-3.5 shrink-0 text-fg-subtle" /> Not sent: no model was connected yet. Ask again.
                      </div>
                    )
                  return (
                    <div key={e.id} role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 px-2.5 py-1.5 text-xs text-danger animate-fade-in">
                      <CircleAlert className="mt-px size-3.5 shrink-0" /> {e.text}
                    </div>
                  )
              }
            })}
            {/* From the first moment of a model request: a Thinking block that fills in when reasoning arrives (gone if none does). */}
            {running && thread?.run?.wait && !(last?.kind === 'assistant' && (last.text || last.thinking)) && phase === 'Thinking' && (
              <div className="animate-fade-in">
                <ThinkingBlock text="" live />
              </div>
            )}
            {waiting && (
              <div data-testid="ai-waiting" className="flex items-center gap-2 px-1 text-xs text-fg-muted animate-fade-in">
                <Clock className="size-3.5 shrink-0 text-fg-subtle" /> Waiting for a model. Connect one below and this question is sent.
              </div>
            )}
            {!running && lastRun && entries.at(-1)?.id === lastRun.entryId && <RunSummary text={runSummary(lastRun.ms, lastRun.steps, lastRun.model)} />}
          </div>
          {running && (
            <LiveStatus
              className="border-t border-line px-4"
              verb={silence ? silenceVerb(silence) : waitingVerb(phase, thread?.run?.wait?.provider, entries.slice(thread?.run?.from ?? 0))}
              since={phaseSince}
              hint={applying ? undefined : 'Esc to stop'}
            />
          )}

          <PlatformNotice tab={tab} />
          <PendingDeviceCheck tab={tab} platformKnown={session.platform !== 'auto'} busy={running || waiting} />
          <DeviceFindings tabId={tab.tabId} sessionName={session.name} />
          <div className="border-t border-line p-2">
            {notConfigured ? (
              <AiSetup pendingQuestion={waiting} />
            ) : (
              <div onKeyDown={stopOnEsc}>
                <AssistantComposer key={tab.tabId} tabId={tab.tabId} sessionName={session.name} running={running} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
