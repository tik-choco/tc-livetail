import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { Dashboard } from './components/Dashboard'
import { PairDialog } from './components/PairDialog'
import { RequestForm } from './components/RequestForm'
import { SettingsPanel } from './components/SettingsPanel'
import { useEvents } from './hooks/useEvents'
import { useLivetail } from './hooks/useLivetail'
import { useTheme } from './hooks/useTheme'
import { useFormats, useT } from './lib/i18n'
import type { Key } from './lib/i18n/types'
import { timeWindows, type TimeWindow } from './view'
import { demoEntityId } from './demo'
import { defaultLayout } from './default-layout'
import type { SharedView } from './share-invite'
import { Workbench } from './workbench/Workbench'
import { requestAccess, useRequestHistory } from './workbench/Requests'

const windowLabels: Record<TimeWindow, Key> = {
  '5m': 'app.last5Minutes',
  '30m': 'app.last30Minutes',
  '1h': 'app.lastHour',
  '6h': 'app.last6Hours',
  '24h': 'app.last24Hours',
}

export function App({ shared }: { shared?: Promise<SharedView> } = {}) {
  const t = useT()
  const { number } = useFormats()
  const { theme, setTheme } = useTheme()
  const [demo, setDemo] = useState(() => new URLSearchParams(location.search).has('demo'))
  const [dragging, setDragging] = useState(false)
  const [pairOpen, setPairOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [workbenchDemo] = useState(() => new URLSearchParams(location.search).get('layout') === 'workbench' || defaultLayout === 'workbench')
  const events = useEvents(demo, workbenchDemo)
  const workbench = events.frame.settings.layout === 'workbench'
  const closePaired = useCallback(() => setPairOpen(false), [])
  const live = useLivetail({
    append: events.append,
    updateView: events.updateView,
    finishReplay: events.finishReplay,
    onPaired: closePaired,
    resetEvents: events.reset,
  })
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
  const showConnection = !demo && connecting && !events.hasEvents
  // The waiting screen shows this status, so the header keeps only the live region for announcements.
  const url = new URL(location.href)
  if (demo) url.searchParams.delete('demo')
  else url.searchParams.set('demo', '')
  const destination = url.pathname + url.search + url.hash

  const { notice } = events
  let noticeText = ''
  if (notice && 'key' in notice) noticeText = t(notice.key)
  else if (notice) {
    const source = notice.sample ? t('demo.demoSample') : notice.source
    noticeText = notice.skipped ? t('demo.invalidLines', { source, count: number.format(notice.skipped) }) : source
  }

  const showWorkbenchNotice = events.replayCount !== undefined
    || !!noticeText && !(demo && notice && 'sample' in notice && notice.sample && !notice.skipped)
  function openConnection() {
    void live.refreshPairs()
    setPairOpen(true)
  }
  const connectionControls = <>
    <button id="connect" class="primary" type="button" onClick={openConnection}>{t('app.connect')}</button>
    <button id="settings" type="button" onClick={() => setSettingsOpen(true)}>{t('settings.title')}</button>
  </>
  const actions = <>
    <a id="mode-link" href={destination} onClick={(event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      openingShare.current = false
      live.stop()
      events.reset()
      changeMode(!demo)
    }}>{t(demo ? 'app.liveMode' : 'app.demoMode')}</a>
    <span id="status" class={showConnection && !workbench ? 'visually-hidden' : `status ${pending ? 'pending' : ''} ${connected ? 'online' : ''}`}
      role="status" aria-live="polite">{status}</span>
    {live.shared && <button type="button" onClick={() => {
      openingShare.current = false
      live.stop()
      events.reset()
    }}>{t('app.leaveSharedView')}</button>}
    {connectionControls}
  </>
  const toolbar = <div class="toolbar">
    <label for="window">{t('app.timeWindow')}</label>
    <select id="window" value={String(events.windowMs)} onChange={(event) => events.setWindowMs(Number(event.currentTarget.value))}>
      {(Object.keys(timeWindows) as TimeWindow[]).map((name) =>
        <option key={name} value={String(timeWindows[name])}>{t(windowLabels[name])}</option>)}
    </select>
    {demo && <label id="load" class="button file-button" for="log-file">
      <span>{t('demo.loadJsonl')}</span>
      <input id="log-file" type="file" accept=".jsonl,.ndjson,application/x-ndjson,text/plain"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file) void events.loadFile(file)
          event.currentTarget.value = ''
        }} />
    </label>}
  </div>
  const notices = <>
    <p id="notice" role="status" hidden={!noticeText}>{noticeText}</p>
    <p id="replay-progress" role="status">{events.replayCount === undefined ? ''
      : t('status.loadingHistory', { count: number.format(events.replayCount) })}</p>
  </>

  return <>
    {!workbench && <header class="top">
      <a class="wordmark" href="./"><span class="mark" aria-hidden="true">∿</span> {t('app.brand')}</a>
      <div class="top-actions">
        {actions}
      </div>
    </header>}
    <main id="drop-zone" class={[workbench && 'wb-shell', dragging && 'dragging'].filter(Boolean).join(' ') || undefined}
      onDragOver={(event) => {
        if (demo && event.dataTransfer?.types.includes('Files')) {
          event.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      }}
      onDrop={(event) => {
        if (!demo) return
        event.preventDefault()
        setDragging(false)
        const file = event.dataTransfer?.files[0]
        if (file) void events.loadFile(file)
      }}>
      {workbench
        ? <Workbench frame={events.frame} theme={theme} changeTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          controls={<>{actions}{toolbar}</>} planControls={connectionControls} connect={offerConnection ? openConnection : undefined} notice={showWorkbenchNotice ? notices : undefined}
          requests={{ ...requestHistory, attachments: live.attachments, access: requestAccess(demo, live.shared, live.canRequest), session: live.requestSession }}
          plan={events.plan} planSession={events.planSession} planPreview={demo && notice !== undefined && 'sample' in notice && notice.sample}
          planTransport={{ access: requestAccess(demo, live.shared, live.canRequest), send: live.request }} />
        : <div class="phase-stack">
          <div id="dashboard" class={showConnection ? 'phase' : 'phase current'}
            inert={showConnection} aria-hidden={showConnection ? true : undefined}>
            <div class="intro">
              <div>
                <h1 tabIndex={-1}>{t('app.eventStream')}</h1>
                <p>{t('app.intro')}</p>
              </div>
              {toolbar}
            </div>
            {notices}
            {!demo && !live.shared && <RequestForm key={live.requestSession} available={live.canRequest} attachments={live.attachments} request={live.request} />}
            <Dashboard {...events.frame} demoEntity={demo && notice && 'sample' in notice && notice.sample ? demoEntityId : undefined} />
          </div>
          <section id="connection" class={showConnection ? 'phase current connection' : 'phase connection'}
            inert={!showConnection} aria-hidden={showConnection ? undefined : true}>
            <h1 id="connection-heading">{status}</h1>
          </section>
        </div>}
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
    <SettingsPanel open={settingsOpen} close={() => setSettingsOpen(false)} theme={theme} setTheme={setTheme} />
  </>
}
