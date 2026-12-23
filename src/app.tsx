import type { ComponentChildren } from 'preact'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { PairDialog } from './components/PairDialog'
import { SettingsPanel } from './components/SettingsPanel'
import { useActivityHistory } from './hooks/useActivityHistory'
import { useEvents } from './hooks/useEvents'
import { useLivetail } from './hooks/useLivetail'
import { useTheme } from './hooks/useTheme'
import { useFormats, useT } from './lib/i18n'
import type { Key } from './lib/i18n/types'
import { timeWindows, type TimeWindow } from './view'
import type { SharedView } from './share-invite'
import { Icon } from './workbench/Icon'
import { Workbench } from './workbench/Workbench'
import { requestAccess, useRequestHistory } from './workbench/Requests'

const windowLabels: Record<TimeWindow, Key> = {
  '5m': 'app.last5Minutes',
  '30m': 'app.last30Minutes',
  '1h': 'app.lastHour',
  '6h': 'app.last6Hours',
  '24h': 'app.last24Hours',
}

function Menu({ children }: { children: ComponentChildren }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('click', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div class="wb-menu" ref={menu}>
    <button type="button" id="menu-button" ref={trigger} aria-expanded={open} aria-controls="menu-panel"
      title={t('app.menu')} aria-label={t('app.menu')} onClick={() => setOpen(!open)}>
      <Icon name="menu" />{t('app.menu')}
    </button>
    <div id="menu-panel" hidden={!open} onClick={(event) => {
      if (event.target instanceof Element && event.target.closest('a,button')) close()
    }} onChange={close}>{children}</div>
  </div>
}

export function App({ shared }: { shared?: Promise<SharedView> } = {}) {
  const t = useT()
  const { number } = useFormats()
  const { theme, mode, setMode, cycle } = useTheme()
  useEffect(() => {
    function preventFileNavigation(event: DragEvent) {
      if (event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length) event.preventDefault()
    }
    document.addEventListener('dragover', preventFileNavigation)
    document.addEventListener('drop', preventFileNavigation)
    return () => {
      document.removeEventListener('dragover', preventFileNavigation)
      document.removeEventListener('drop', preventFileNavigation)
    }
  }, [])
  const [demo, setDemo] = useState(() => new URLSearchParams(location.search).has('demo'))
  const [dragging, setDragging] = useState(false)
  const [pairOpen, setPairOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const events = useEvents(demo)
  const closePaired = useCallback(() => setPairOpen(false), [])
  const live = useLivetail({
    append: events.append,
    updateView: events.updateView,
    finishReplay: events.finishReplay,
    onPaired: closePaired,
    resetEvents: events.reset,
  })
  const activityHistory = useActivityHistory(live.history, events.appendHistory)
  const requestHistory = useRequestHistory(live.request, live.requestSession)
  const changeMode = useCallback((value: boolean) => {
    setDragging(false)
    setDemo(value)
    const next = new URL(location.href)
    if (next.searchParams.has('demo') === value) return
    if (value) next.searchParams.set('demo', '')
    else next.searchParams.delete('demo')
    history.replaceState(null, '', next)
  }, [])

  const openingShare = useRef(true)
  const { reset } = events
  const { connectShared } = live
  useEffect(() => {
    let cancelled = false
    void shared?.then((view) => {
      if (cancelled || !openingShare.current || !view) return
      reset()
      changeMode(false)
      connectShared(view)
    })
    return () => { cancelled = true }
  }, [shared, connectShared, reset, changeMode])
  const { key, reason } = live.status
  const status = demo && key === 'status.disconnected' ? t('app.demoMode') : t(key, reason ? { reason: t(reason) } : undefined)
  const connecting = key === 'status.connectingHost' || key === 'status.reconnecting'
  const pending = connecting || key === 'status.findingHost' || key === 'status.waitingApprovals'
  const connected = key === 'status.connected' || key === 'status.shareConnected'
  const offerConnection = !demo && !connected && !pending && (key === 'status.disconnected' || !events.hasEvents)
  const url = new URL(location.href)
  if (demo) url.searchParams.delete('demo')
  else url.searchParams.set('demo', '')
  const destination = url.pathname + url.search + url.hash

  const { notice } = events
  const sample = notice !== undefined && 'sample' in notice && notice.sample
  const noticeText = !notice || sample ? '' : 'key' in notice ? t(notice.key)
    : notice.skipped ? t('demo.invalidLines', { source: notice.source, count: number.format(notice.skipped) }) : notice.source
  const showNotice = events.replayCount !== undefined || !!noticeText

  function openConnection() {
    void live.refreshPairs()
    setPairOpen(true)
  }
  const modeLabel = t(demo ? 'app.liveMode' : 'app.demoMode')
  const controls = <>
    <span id="status" class={`status ${pending ? 'pending' : ''} ${connected ? 'online' : ''} ${key === 'status.connected' ? 'wb-sr' : ''}`}
      role="status" aria-live="polite" title={status}>{status}</span>
    <Menu>
      <a id="mode-link" href={destination} title={modeLabel} aria-label={modeLabel} onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        openingShare.current = false
        live.stop()
        events.reset()
        changeMode(!demo)
      }}><Icon name="overview" />{modeLabel}</a>
      {live.shared && <button type="button" title={t('app.leaveSharedView')} aria-label={t('app.leaveSharedView')} onClick={() => {
        openingShare.current = false
        live.stop()
        events.reset()
      }}><Icon name="leave" />{t('app.leaveSharedView')}</button>}
      <button id="connect" type="button" title={t('app.connect')} aria-label={t('app.connect')} onClick={openConnection}>
        <Icon name="connect" />{t('app.connect')}
      </button>
      <button id="settings" type="button" title={t('settings.title')} aria-label={t('settings.title')} onClick={() => setSettingsOpen(true)}>
        <Icon name="balancer" />{t('settings.title')}
      </button>
      <label for="window"><Icon name="wait" />{t('app.timeWindow')}</label>
      <select id="window" title={t('app.timeWindow')} aria-label={t('app.timeWindow')}
        value={String(events.windowMs)} onChange={(event) => events.setWindowMs(Number(event.currentTarget.value))}>
        {(Object.keys(timeWindows) as TimeWindow[]).map((name) =>
          <option key={name} value={String(timeWindows[name])}>{t(windowLabels[name])}</option>)}
      </select>
      {demo && <label id="load" class="button file-button" for="log-file" title={t('demo.loadJsonl')}>
        <Icon name="report" />{t('demo.loadJsonl')}
        <input id="log-file" type="file" accept=".jsonl,.ndjson,application/x-ndjson,text/plain"
          title={t('demo.loadJsonl')} aria-label={t('demo.loadJsonl')} onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            if (file) void events.loadFile(file)
            event.currentTarget.value = ''
          }} />
      </label>}
    </Menu>
  </>
  const notices = <>
    <p id="notice" role="status" hidden={!noticeText}>{noticeText}</p>
    <p id="replay-progress" role="status">{events.replayCount === undefined ? ''
      : t('status.loadingHistory', { count: number.format(events.replayCount) })}</p>
  </>

  return <>
    <main id="drop-zone" class={dragging ? 'wb-shell dragging' : 'wb-shell'}
      onDragOver={(event) => {
        if (demo && event.dataTransfer?.types.includes('Files')) {
          setDragging(!event.defaultPrevented)
          event.preventDefault()
        }
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      }}
      onDrop={(event) => {
        setDragging(false)
        if (!demo || event.defaultPrevented) return
        event.preventDefault()
        const file = event.dataTransfer?.files[0]
        if (file) void events.loadFile(file)
      }}>
      <Workbench frame={events.frame} history={activityHistory} theme={theme} themeMode={mode} changeTheme={cycle}
        controls={controls} connect={offerConnection ? openConnection : undefined} notice={showNotice ? notices : undefined}
        requests={{ ...requestHistory, connected, replaying: events.replayCount !== undefined, attachments: live.attachments, access: requestAccess(demo, live.shared, live.canRequest), session: live.requestSession }}
        plan={events.plan} planSession={events.planSession} planPreview={demo && sample}
        planTransport={{ access: requestAccess(demo, live.shared, live.canRequest), send: live.request, attachments: live.attachments }} />
    </main>
    <PairDialog open={pairOpen} status={status} live={live} close={() => {
      live.cancelPairing()
      setPairOpen(false)
    }} onPair={(code) => live.startPairing(code, () => {
      openingShare.current = false
      events.reset()
      changeMode(false)
    })} onConnect={(pair) => {
      openingShare.current = false
      events.reset()
      changeMode(false)
      live.connect(pair)
      setPairOpen(false)
    }} onRemove={(pair) => { void live.remove(pair, events.reset) }} />
    <SettingsPanel open={settingsOpen} close={() => setSettingsOpen(false)} theme={mode} setTheme={setMode} />
  </>
}
