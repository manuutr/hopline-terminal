import { notifyError } from '../../lib/connect'
import { ConnectionDetails } from './ConnectionDetails'
import { providerLabel } from '../ai/setup-parts'
import { writeClipboard } from '../../lib/clipboard'
import { toast } from '../../lib/notify'
import { FocusedVitals } from '../liveness/StatusVitals'
import { ArrowUpCircle, Laptop, Loader2, Lock, LockOpen, Network, ShieldAlert, ShieldCheck, ShieldOff, TriangleAlert } from 'lucide-react'
import { FolderOpen, PanelsTopLeft } from 'lucide-react'
import { showOverview } from '../workspace/store'
import { closeFiles, openFiles, useFiles } from '../files/store'
import { closeDevice, openDevice, useDevice } from '../device/store'
import { Kbd, Tooltip } from '../../design'
import { panes } from '../../lib/layout'
import { activeTab, activeWorkspace, sessionById, useUi, type Tab } from '../../store'
import { detectedText, openSetPlatform, useTabPlatform } from '../sessions/PlatformDetect'
import { openSettings } from '../../lib/settings-nav'
import { openUnlock } from '../vault/UnlockDialog'
import { useShortcutMap } from '../../lib/actions'
import { READ_ONLY_OFF, READ_ONLY_ON } from '../../lib/read-only'
import { useTrust } from '../trust/store'
import { localOnlySource, localOnlyTooltip } from '@shared/local-only'
import { isRunning, useFleet } from '../fleet/store'
import { usePrivacy } from '../privacy/store'
import { UPDATE_READY_TEXT } from '@shared/privacy'
import { toggleLine, useSerialLines } from '../terminal/serial-lines'
import { cn } from '../../design'
import { TftpStatusItem } from '../tftp/TftpDialog'

/**
 * Every clickable status-bar item: quiet text, a hover and press fill; focus shows the global
 * :focus-visible ring. Colour only (no scale): the bar is chrome, not a toolbar.
 */
const item =
  'flex h-5 shrink-0 items-center gap-1 rounded-sm px-1 transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active disabled:pointer-events-none'

/**
 * A downloaded update (quiet: it installs when Hopline quits, never with sessions open), or a new
 * version this install cannot apply itself (deb/rpm, unsigned macOS): Settings has the Update
 * button where a matching installer exists, the release page otherwise.
 */
function UpdateItem(): React.JSX.Element | null {
  const u = usePrivacy((s) => s.update?.state)
  if (u?.kind === 'ready')
    return (
      <Tooltip label={`Hopline Terminal ${u.version} installs when you quit. It never restarts while sessions are open.`} side="top">
        <button data-testid="update-ready" className={item} onClick={() => openSettings('privacy')}>
          <ArrowUpCircle className="size-3" /> {UPDATE_READY_TEXT}
        </button>
      </Tooltip>
    )
  if (u?.kind === 'fetched')
    return (
      <Tooltip label="Downloaded and matching the release checksum. Open Settings to install it." side="top">
        <button data-testid="update-fetched" className={item} onClick={() => openSettings('privacy')}>
          <ArrowUpCircle className="size-3" /> Hopline Terminal {u.version} downloaded
        </button>
      </Tooltip>
    )
  if (u?.kind === 'available' && u.installer)
    return (
      <Tooltip label="Open Settings to download and install it." side="top">
        <button data-testid="update-available" className={item} onClick={() => openSettings('privacy')}>
          <ArrowUpCircle className="size-3" /> Hopline Terminal {u.version} available
        </button>
      </Tooltip>
    )
  if (u?.kind === 'available')
    return (
      <Tooltip label="Install it the way you installed Hopline Terminal (package manager or download)." side="top">
        <button data-testid="update-available" className={item} onClick={() => (u.url ? void window.hopline.links.open(u.url) : openSettings('privacy'))}>
          <ArrowUpCircle className="size-3" /> Hopline Terminal {u.version} available
        </button>
      </Tooltip>
    )
  return null
}

/**
 * A connected serial console: DTR and RTS as the port has them (click to toggle; the palette has
 * Toggle DTR and Toggle RTS too), and BREAK while one is being sent.
 */
function SerialLinesItem({ tab }: { tab: Tab }): React.JSX.Element | null {
  const lines = useSerialLines((s) => s.byTab[tab.tabId])
  if (!lines || tab.state !== 'connected') return null
  const line = (id: 'dtr' | 'rts', name: string) => (
    <Tooltip label={`${name} is ${lines[id] ? 'on' : 'off'}. Click to turn it ${lines[id] ? 'off' : 'on'}.`} side="top">
      <button
        data-serial-line={id}
        aria-pressed={lines[id]}
        aria-label={name}
        disabled={lines.brk}
        className={cn(item, 'font-mono', lines[id] ? 'text-fg-muted' : 'text-fg-subtle')}
        onClick={() => toggleLine(tab.tabId, id)}
      >
        <span aria-hidden className={cn('size-1.5 rounded-full border', lines[id] ? 'border-accent bg-accent' : 'border-fg-subtle')} />
        {id.toUpperCase()}
      </button>
    </Tooltip>
  )
  return (
    <span data-serial-lines className="flex items-center gap-2">
      ·{line('dtr', 'DTR')}
      {line('rts', 'RTS')}
      {lines.brk && (
        <span data-serial-break className="font-mono text-warn">
          BREAK
        </span>
      )}
    </span>
  )
}

/** The focused tab's platform: what was detected (click to change), or why the AI is blocked. */
function TabPlatformChip({ tab }: { tab: Tab }): React.JSX.Element | null {
  const p = useTabPlatform(tab)
  if (!p || p.state === 'pending') return null
  if (p.state === 'detecting')
    return (
      <span className="flex items-center gap-1">
        · <Loader2 className="size-3 animate-spin" /> detecting platform
      </span>
    )
  if (p.state === 'unknown')
    return (
      <button className={cn(item, 'text-warn hover:text-warn')} onClick={() => openSetPlatform(tab.sessionId)}>
        <ShieldOff className="size-3" /> Platform unknown — AI commands blocked · Set platform
      </button>
    )
  return (
    <span className="flex items-center gap-0.5">
      ·
      <Tooltip label="Change platform" side="top">
        <button className={item} onClick={() => openSetPlatform(tab.sessionId)}>
          {detectedText(p.platform, p.version)}
        </button>
      </Tooltip>
    </span>
  )
}

export function StatusBar(): React.JSX.Element {
  const sc = useShortcutMap()
  const filesOpen = useFiles((s) => s.open)
  const deviceOpen = useDevice((s) => s.open)
  const focusedTab = useUi(activeTab)
  const { settings, vault, sessions, quick } = useUi()
  const readOnlyLocked = useTrust((s) => s.policy.locks.readOnly)
  const policyLocalOnly = useTrust((s) => s.policy.locks.assistantLocalOnly)
  const policyName = useTrust((s) => (s.policy.state === 'active' ? s.policy.name : null))
  // Shown while a rule keeps the assistant on-device (main enforces it; this only says so).
  const localOnly = localOnlySource({ assistantLocalOnly: policyLocalOnly }, settings)
  // A fleet run keeps going (and spending tokens) when its view is closed (review P1-8): say so here,
  // and reopen the view on a click.
  const fleetAway = useFleet((s) => isRunning(s) && !s.open)
  // P1-14: an empty (launcher) pane is focused: describe the workspace's other live session instead.
  const ws = useUi(activeWorkspace)
  const fallback = useUi((s) => {
    if (focusedTab || !ws) return undefined
    const ids = new Set(panes(ws.root).map((p) => p.tabId))
    return s.tabs.find((t) => ids.has(t.tabId))
  })
  const tab = focusedTab ?? fallback
  const session = tab && sessionById({ sessions, quick }, tab.sessionId)
  const address = session ? (session.username ? session.username + '@' : '') + session.host + (session.protocol === 'serial' ? '' : ':' + session.port) : ''
  const copyAddress = async () => {
    try { await writeClipboard(address); toast.success('Connection address copied') }
    catch (err) { notifyError('Could not copy the connection address', err) }
  }
  const toggleReadOnly = async () => {
    if (!settings || readOnlyLocked) return
    try { useUi.getState().setSettings(await window.hopline.settings.update({ aiReadOnly: !settings.aiReadOnly })) }
    catch (err) { notifyError('Could not change read-only mode', err) }
  }
  const model = settings?.aiConfigured ? providerLabel(settings) : null
  return (
    <div className="status-bar flex h-6 shrink-0 items-center gap-3 border-t border-line bg-canvas px-2 text-2xs text-fg-subtle">
      {tab && session ? (
        <span className="flex items-center gap-1.5">
          <ConnectionDetails tab={tab} name={session.name} />
          {fallback && <span>(other pane)</span>}
          <Tooltip label="Copy address" side="top">
            <button className={cn(item, 'min-w-0 shrink font-mono')} aria-label={'Copy connection address ' + address} onClick={() => void copyAddress()}><span className="min-w-0 truncate">{address}</span></button>
          </Tooltip>
          {tab.logPath && (
            <Tooltip label={'Logging to ' + tab.logPath} side="top">
              <span>· logging</span>
            </Tooltip>
          )}
          <SerialLinesItem tab={tab} />
          <TabPlatformChip tab={tab} />
        </span>
      ) : (
        <span className="flex items-center gap-1.5">
          Empty pane · <Kbd keys={sc('session.switcher') ?? 'Mod+P'} /> to connect
        </span>
      )}
      <span className="flex-1" />
      {focusedTab && <FocusedVitals tab={focusedTab} />}
      {model && (
        <Tooltip label={model.title} side="top">
          <button className={cn(item, 'max-w-28')} aria-label={'AI model ' + model.text} onClick={() => openSettings('aiProvider')}><span className="min-w-0 truncate">{model.text}</span></button>
        </Tooltip>
      )}
      <Tooltip label="Session overview" side="top">
        <button onClick={showOverview} aria-label="Open session overview" className={item}>
          <PanelsTopLeft className="size-3" /><span className="hidden sm:inline">Overview</span>
        </button>
      </Tooltip>
      {focusedTab?.state === 'connected' && session?.protocol === 'ssh' && (
        <Tooltip label="Browse remote files" shortcut={sc('files.toggle')} side="top">
          <button aria-label="Browse remote files" aria-pressed={filesOpen} className={cn(item, 'aria-pressed:text-accent')} onClick={() => filesOpen ? closeFiles() : openFiles(focusedTab.tabId)}>
            <FolderOpen className="size-3" /> Files
          </button>
        </Tooltip>
      )}
      {focusedTab?.state === 'connected' && (
        <Tooltip label="Device panel: neighbors, change check, watch, notes" side="top">
          <button aria-label="Show the device panel" aria-pressed={deviceOpen} className={cn(item, 'aria-pressed:text-accent')} onClick={() => deviceOpen ? closeDevice() : openDevice(useDevice.getState().view, focusedTab.tabId)}>
            <Network className="size-3" /> Device
          </button>
        </Tooltip>
      )}
      <TftpStatusItem className={item} />
      <UpdateItem />
      {fleetAway && (
        <Tooltip label="A fleet investigation is still running and using tokens. Click to show it." side="top">
          <button data-testid="fleet-status-item" className={cn(item, 'text-accent hover:text-accent')} onClick={() => useFleet.getState().show()}>
            <Network className="size-3" /> Fleet · running
          </button>
        </Tooltip>
      )}
      {vault?.mode === 'session' && (
        <Tooltip label="Session-only vault: saved passwords and keys are forgotten when Hopline Terminal quits. Set a master password in Settings → Security." side="top">
          <button className={cn(item, 'text-warn hover:text-warn')} onClick={() => openSettings('vaultMode')}>
            <TriangleAlert className="size-3" /> secrets not saved
          </button>
        </Tooltip>
      )}
      {vault?.mode === 'master' && (
        <Tooltip label={vault.locked ? 'Vault locked: stored passwords and keys need your master password' : 'Lock the vault now'} side="top">
          <button
            aria-label={vault.locked ? 'Unlock vault' : 'Lock vault'}
            className={cn(item, vault.locked && 'text-warn hover:text-warn')}
            onClick={() => (vault.locked ? openUnlock() : void window.hopline.vault.lock())}
          >
            {vault.locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
            {vault.locked ? 'locked' : 'vault'}
          </button>
        </Tooltip>
      )}
      {localOnly && (
        <Tooltip label={localOnlyTooltip(localOnly, policyName)} side="top">
          <button data-testid="local-only-status" data-managed={localOnly === 'policy' || undefined} className={cn(item, 'text-fg-muted')} onClick={() => openSettings('aiLocalOnly')}>
            <Laptop className="size-3" />
            Local only
          </button>
        </Tooltip>
      )}
      {settings && (
        <div className="flex items-center">
          <Tooltip label={readOnlyLocked ? 'Managed by policy' : 'Toggle read-only mode'} side="top">
            <button aria-label="Toggle read-only mode" aria-pressed={settings.aiReadOnly} disabled={readOnlyLocked} onClick={() => void toggleReadOnly()} className={cn(item, 'w-6 justify-center px-0 text-fg-muted')}>
              {settings.aiReadOnly ? <ShieldCheck className="size-3" /> : <ShieldAlert className="size-3 text-warn" />}
            </button>
          </Tooltip>
        <Tooltip label={`${settings.aiReadOnly ? READ_ONLY_ON : READ_ONLY_OFF}${readOnlyLocked ? ' Managed by policy.' : ''}`} side="top">
          <button
            data-testid="read-only-status"
            data-managed={readOnlyLocked || undefined}
            className={cn(item, settings.aiReadOnly ? 'text-accent hover:text-accent' : 'text-warn hover:text-warn')}
            onClick={() => openSettings('aiReadOnly')}
          >
            {settings.aiReadOnly ? 'Read-only' : 'Changes allowed'}
          </button>
        </Tooltip>
        </div>
      )}
      <span className="flex items-center gap-1">
        <Kbd keys={sc('palette.open') ?? 'Mod+K'} /> commands
      </span>
    </div>
  )
}
