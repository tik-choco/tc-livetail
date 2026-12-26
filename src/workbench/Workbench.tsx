import type { ComponentChildren, ComponentType } from 'preact'
import { lazy, Suspense } from 'preact/compat'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useLocale, useT } from '../lib/i18n'
import { splitRequest } from '../requestParts'
import type { SendRequest } from '../attachments'
import { useWatchHistory, type ActivityHistory } from '../hooks/useActivityHistory'
import { HistoryNotice } from './HistoryNotice'
import type { Theme, ThemeMode } from '../hooks/useTheme'
import { ActivityStore, activityType, conversationEntries, isResearchReply, taskConversations } from './activity'
import { dash, eventKind, eventType, isUsage, latestTelemetry, milestoneOf, modelBadge, repositoryRecords, taskById, taskIssues, workbenchData, workbenchMetrics, type Task, type WorkbenchFrame } from './data'
import type { ChatTarget } from './ChatTabs'
import type { ScreenProps } from './screens'
import { LayoutMenu, narrow, useNarrow, usePanelLayout, usePanels } from './Panels'
import { Details } from './Details'
import { Icon, type IconName } from './Icon'
import { Overview, type InspectChild, type SystemNode } from './Overview'
import { useWorkbenchFormats } from './presentation'
import { representativeQuota } from './quota'
import { Records } from './Records'
import { Requests, type RequestProps } from './Requests'
import { TaskTree } from './TaskTree'
import { TaskView } from './TaskView'
import { activeModels, Telemetry } from './Telemetry'
import { planSource, Roadmap } from './Roadmap'
import { emptyPlan, type Plan } from './plan'
import { usePlanActions, type PlanTransport } from './usePlanActions'
import { AttentionList, AttentionSummary } from './attention/Attention'
import { useAttentionActions } from './attention/actions'
import { emptyAttention, type Attention } from './attention/record'
import './workbench.css'

type WorkbenchProps = {
  frame: WorkbenchFrame
  history?: ActivityHistory
  theme: Theme
  changeTheme: () => void
  controls: ComponentChildren
  themeMode?: ThemeMode
  connect?: () => void
  notice?: ComponentChildren
  requests: RequestProps
  plan?: Plan
  attention?: Attention
  planTransport?: PlanTransport
  planSession?: number
  planPreview?: boolean
}
const panels = [['tree', 'tasksTitle'], ['center', 'mainPanel'], ['telemetry', 'statusPanel']] as const
const views = ['overview', 'task', 'record'] as const
const pages = [
  ['progress', 'overview', 'plan.progressView'], ['plan', 'plan', 'plan.title'],
  ['review', 'eye', 'workbench.reviewView'], ['org', 'orgTree', 'workbench.orgView'],
  ['schedule', 'schedule', 'workbench.scheduleView'],
] as const
type Page = typeof pages[number][0] | 'attention'
const screens = import.meta.glob<Record<string, ComponentType<ScreenProps>>>(['./review/Review.tsx', './org/Org.tsx', './schedule/Schedule.tsx'])
function ScreenUnavailable() {
  const t = useT()
  return <p role="alert" class="wb-empty">{t('workbench.screenUnavailable')}</p>
}
function loadScreen(name: 'Review' | 'Org' | 'Schedule') {
  const load = screens[`./${name.toLowerCase()}/${name}.tsx`]
  return lazy<ComponentType<ScreenProps>>(async () => {
    if (!load) return ScreenUnavailable
    try { return (await load())[name] }
    catch { return ScreenUnavailable }
  })
}
const Review = loadScreen('Review')
const Org = loadScreen('Org')
const Schedule = loadScreen('Schedule')
type View = typeof views[number]
type Target = { task: Task; child?: Parameters<InspectChild>[1] } | { system: SystemNode }

export function Workbench(props: WorkbenchProps) {
  return <WorkbenchSession key={props.planSession} {...props} />
}

function WorkbenchSession(props: WorkbenchProps) {
  const { frame, history, requests, connect, theme, changeTheme, notice, plan = emptyPlan, planTransport, planPreview,
    attention = emptyAttention } = props
  const t = useT()
  const { locale } = useLocale()
  const [selectedPage, setPage] = useState<Page>(() => {
    const screen = new URLSearchParams(location.search).get('screen')
    return screen === 'attention' ? screen : pages.find(([name]) => name === screen)?.[0] ?? 'progress'
  })
  const page = selectedPage === 'attention' && !attention.index ? 'progress' : selectedPage
  const reviewingAttention = page === 'attention'
  const [selectedRun, setSelectedRun] = useState<string>()
  const planning = page === 'plan'
  const Screen = page === 'org' ? Org : page === 'review' ? Review : page === 'schedule' ? Schedule : undefined
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const layout = usePanelLayout()
  const planPanels = usePanelLayout(planSource)
  const { reveal } = layout
  // A narrow screen shows one panel at a time, so the chat always takes that place there.
  const single = useNarrow()
  const chatDocked = page === 'progress' && (single || !!layout.docked)
  const chatFloats = useRef(!chatDocked)
  useLayoutEffect(() => { chatFloats.current = !chatDocked })
  const [panel, setPanel] = useState<typeof panels[number][0]>('center')
  const transport = planTransport ?? { access: 'unavailable' as const, send: requests.send }
  const actions = usePlanActions(plan, transport)
  const attentionActions = useAttentionActions(attention, transport)
  const [reviewRepo, setReviewRepo] = useState<string>()
  const changedPage = useRef(false)
  const activeButton = useRef<HTMLButtonElement>(null)
  const focusAsks = useRef(false)
  useLayoutEffect(() => {
    if (focusAsks.current) {
      focusAsks.current = false
      const list = document.getElementById('plan-asks')
      list?.focus({ preventScroll: true })
    } else if (page === 'attention') document.getElementById('attention-title')?.focus({ preventScroll: true })
    else if (changedPage.current) activeButton.current?.focus({ preventScroll: true })
  }, [page])
  const askCount = plan.tasks.filter(({ ask }) => ask).length
  const attentionCount = attention.items.length + askCount
  useEffect(() => {
    if (!askCount) return
    const prefix = `(${askCount}) `
    document.title = prefix + document.title
    return () => {
      if (document.title.startsWith(prefix)) document.title = document.title.slice(prefix.length)
    }
  }, [askCount])
  const format = useWorkbenchFormats()
  function changePage(name: Page, run?: string) {
    const next = new URL(location.href)
    if (name !== 'progress') next.searchParams.set('screen', name)
    else next.searchParams.delete('screen')
    window.history.replaceState(window.history.state, '', next)
    changedPage.current = true
    setTarget(undefined)
    setChatOpen(false)
    setReviewRepo(undefined)
    if (run) {
      setSelected(undefined)
      setSelectedRun(run)
      showView('task')
    }
    setPage(name)
  }
  const attentionSummary = attention.index && <AttentionSummary index={attention.index} count={attentionCount} active={reviewingAttention}
    open={() => reviewingAttention ? document.getElementById('attention-title')?.focus() : changePage('attention')} />
  const themeLabel = `${t('settings.theme')} · ${t(`settings.${props.themeMode ?? theme}`)}`
  const navigation = <div class="wb-controls">
    {props.controls}
    <button type="button" class="wb-theme" title={themeLabel}
      aria-label={themeLabel} onClick={changeTheme}><Icon name="theme" /></button>
    <nav class="wb-workbench-nav" aria-label={t('plan.switchView')}>
      {pages.map(([name, icon, label]) => {
        const count = name === 'plan' ? askCount : 0
        const full = count ? `${t(label)} · ${t('plan.askCount', { count: format.count(count) })}` : t(label)
        return <button key={name} type="button" ref={page === name ? activeButton : undefined} aria-pressed={page === name}
          title={full} aria-label={full} onClick={() => {
            if (name !== page) changePage(name)
          }}><Icon name={icon} size={15} />{t(label)}{!!count && <span class="wb-badge" aria-hidden="true">{format.count(count)}</span>}</button>
      })}
    </nav>
  </div>
  const { model, settings, open, visible, series, start, end } = frame
  const closed = model.closed.between(start, end)
  const all = series.between(-Infinity, Infinity)
  const activity = useMemo(() => {
    if (frame.activity) return frame.activity
    const store = new ActivityStore()
    store.append(all.map(({ event }) => event))
    return store
  }, [all, frame.activity])
  const messages = activity.conversation()
  const data = useMemo(() => {
    const data = workbenchData({ model, settings, open, visible }, closed)
    // The store is mutable, so a changed conversation is what signals new titles.
    return messages.length ? { ...data, tasks: data.tasks.map((task) => activity.titled(task)) } : data
  }, [model, settings, open, visible, closed, activity, messages])
  const tasksByRun = useMemo(() => {
    const tasks = new Map(data.tasks.map((task) => [task.runId, task]))
    for (const { task: id } of messages) {
      if (!id || tasks.has(id)) continue
      const task = taskById(model, settings, id)
      if (task) tasks.set(id, activity.titled(task))
    }
    return tasks
  }, [data.tasks, messages, model, settings, activity])
  const runFor = (id: string) => tasksByRun.get(id) ?? taskById(model, settings, id)
  const request = requests.send
  const send = useCallback<SendRequest>(async (text, files = [], progress) => {
    const parts = splitRequest(text, '', files, locale)
    if (!parts.length) throw new Error('Invalid request length')
    for (const part of parts) {
      if (part.part === part.total && files.length) await request(part.text, files, progress)
      else await request(part.text)
    }
  }, [request, locale])
  const records = useMemo(() => repositoryRecords(all, model, settings), [all, model, settings])
  const conversations = useMemo(() => taskConversations(conversationEntries(messages, requests.entries), tasksByRun),
    [messages, requests.entries, tasksByRun])
  const workers = new Map([...tasksByRun.keys()].map((id) => [id, activity.workersFor(id)]))
  const telemetry = useMemo(() => latestTelemetry(all), [all])
  const active = useMemo(() => data.tasks.filter(({ status }) => status === 'run'), [data.tasks])
  const graphSteps = new Map(active.map(({ runId }) => [runId, activity.stepsFor(runId)]))
  const weakest = telemetry.quota?.providers.flatMap(({ name, windows }) => {
    const window = representativeQuota(windows)
    return window ? [{ provider: name, window }] : []
  }).sort((a, b) => a.window.remaining - b.window.remaining)[0]
  const balancer = weakest ? {
    provider: weakest.provider, window: format.quotaWindow(weakest.window.name),
    remaining: format.quotaRemaining(weakest.window.remaining), status: format.quotaStatus(weakest.window.remaining),
  } : telemetry.quota?.providers.length ? { remaining: format.quotaRemaining() } : undefined
  const providerActivity = new Map<string, { running: number; models: Map<string, number>; recent: Set<string> }>()
  function activityOf(backend?: string, model?: string) {
    const name = backend ?? model
    if (!name) return
    const key = modelBadge(name)
    let provider = providerActivity.get(key)
    if (!provider) providerActivity.set(key, provider = { running: 0, models: new Map(), recent: new Set() })
    if (model) provider.recent.add(model)
    return provider
  }
  function countModel(backend?: string, model?: string) {
    const provider = activityOf(backend, model)
    if (!provider) return
    provider.running++
    if (model) provider.models.set(model, (provider.models.get(model) ?? 0) + 1)
  }
  for (const task of active) {
    countModel(undefined, task.model)
    for (const worker of workers.get(task.runId) ?? []) {
      if (worker.state === 'running') countModel(worker.backend, worker.model)
    }
  }
  for (const task of data.tasks) {
    activityOf(undefined, task.model)
    for (const worker of workers.get(task.runId) ?? []) activityOf(worker.backend, worker.model)
  }
  const clock = Math.floor(end / 15_000) * 15_000
  const issues = useMemo(() => taskIssues(data.tasks, data.finished, clock, settings.entity.staleAfterMinutes), [data, clock, settings.entity.staleAfterMinutes])
  const metrics = useMemo(() => workbenchMetrics(data.tasks, data.total, data.finished), [data])
  const [view, setView] = useState<View>('overview')
  function showView(name: View) {
    setView(name)
    setPanel('center')
    reveal('main')
  }
  const [selected, setSelected] = useState<Task>()
  const [target, setTarget] = useState<Target>()
  const [chat, setChat] = useState<ChatTarget>({})
  function selectChat(target: ChatTarget) {
    setChat(target)
    setChatOpen(true)
    if (chatDocked) reveal('chat')
  }
  function openChat(target: ChatTarget = {}) {
    const thread = target.task && conversations.threads.get(conversations.rootOf(target.task))
    const repo = target.repo ?? (target.task ? (thread && thread.repo) || runFor(target.task)?.repo : undefined)
    selectChat({ ...target, repo })
    if (chatOpen) requestAnimationFrame(() => document.getElementById('chat-tab')?.focus({ preventScroll: true }))
  }
  function openTaskChat(task: Task, worker?: string) {
    const thread = conversations.threads.get(conversations.rootOf(task.runId))
    selectChat({ repo: thread?.repo ?? task.repo, task: thread || worker ? task.runId : undefined, worker })
  }
  const trigger = useRef<HTMLElement>()
  const heading = useRef<HTMLHeadingElement>(null)
  const inspect = useCallback((task: Task, element: HTMLElement) => {
    trigger.current = element
    reveal('detail')
    setTarget({ task })
    setSelected(task)
  }, [reveal])
  const inspectChild = useCallback<InspectChild>((task, child, element) => {
    trigger.current = element
    reveal('detail')
    setTarget({ task, child })
    setSelected(task)
  }, [reveal])
  const inspectSystem = useCallback((system: SystemNode, element: HTMLElement) => {
    trigger.current = element
    reveal('detail')
    setTarget({ system })
  }, [reveal])
  const close = useCallback(() => {
    setTarget(undefined)
    const element = trigger.current
    if (element?.isConnected) element.focus({ preventScroll: true })
    else heading.current?.focus({ preventScroll: true })
    trigger.current = undefined
  }, [])
  const taskFor = (task: Task | undefined) => task && (tasksByRun.get(task.runId)
    ?? (model.entityEvents(task.entity) === task.rows ? task : undefined))
  const current = selected ? taskFor(selected) : selectedRun ? tasksByRun.get(selectedRun) ?? taskById(model, settings, selectedRun) : undefined
  const shownTask = current ?? active[0] ?? data.tasks[0]
  const detailTask = target && 'task' in target ? taskFor(target.task) : undefined
  const child = target && 'task' in target ? target.child : undefined
  const graphHistory = useWatchHistory(history, requests.replaying ? [] : active.map(task => task.runId), 'step')
  const detailRun = detailTask && (!child || 'steps' in child) ? detailTask.runId : undefined
  const viewedRun = page === 'progress' && view === 'task' ? shownTask?.runId : undefined
  useWatchHistory(history, [detailRun, viewedRun].filter((id): id is string => id !== undefined), 'step')
  const logHistory = useWatchHistory(history, detailRun ? [detailRun] : [], 'log')
  const treeTask = detailTask ?? (view === 'task' && current && current.repo === chat.repo && !chat.owner ? current : undefined)
  const detailWorker = detailTask && child && 'worker' in child
    ? activity.workersFor(detailTask.runId).find(({ id }) => id === child.worker) : undefined
  const report = detailTask && child && 'report' in child
    ? { reply: messages.findLast((message) => message.task === detailTask.runId && isResearchReply(message, detailTask.entity.closed?.outcome === 'succeeded' ? detailTask.entity.closed.at : undefined)) } : undefined
  const systemId = target && 'system' in target ? target.system : undefined
  const system = useMemo(() => {
    if (!systemId) return
    const rows = visible.filter((row) => {
      if (activityType(row.event.data.type)) return false
      switch (systemId) {
        case 'discord': return ['intake', 'report'].includes(eventKind(row) ?? '') && isUsage(row, settings)
        case 'intake': return eventKind(row) === 'intake' && isUsage(row, settings)
        case 'queue': return ['queued', 'enqueued', 'waiting', 'waiting_dependency'].includes(eventType(row, settings) ?? '')
        default: return milestoneOf(row, settings) === systemId
      }
    })
    return { id: systemId, count: rows.length, rows: rows.slice(-30) }
  }, [visible, settings, systemId])

  const tiles: readonly [IconName, string, string][] = [
    ['run', t('workbench.run'), format.count(metrics.running)],
    ['wait', t('workbench.wait'), format.count(metrics.waiting)],
    ['success', t('workbench.successRate'), metrics.successRate === undefined ? dash : format.percent.format(metrics.successRate)],
    ['median', t('workbench.median'), format.elapsed(metrics.median)],
    ['cost', t('workbench.cost'), format.money(metrics.total)],
    ['perSuccess', t('workbench.perSuccess'), format.money(metrics.perSuccess)],
  ]

  const telemetryShown = !!(telemetry.host || telemetry.quota)
  const shownPanel = panel === 'telemetry' && !telemetryShown ? 'center' : panel
  const detailOpen = page === 'progress' && !!(detailTask || system)
  const sideOpen = detailOpen || (page === 'progress' && chatOpen)
  function closeSide() {
    if (!narrow()) return
    setTarget(undefined)
    setChatOpen(false)
  }
  const detailShown = useRef(detailOpen)
  useLayoutEffect(() => { detailShown.current = detailOpen })
  const toggleChat = useCallback((open: boolean) => {
    // Details cover the chat when only one panel fits, so bring the chat forward first.
    const covered = detailShown.current && narrow()
    if (covered) setTarget(undefined)
    setChatOpen(open || covered)
    if (open && !chatFloats.current) reveal('chat')
  }, [reveal])
  const names = {
    tasks: t('workbench.tasksTitle'), main: t('workbench.mainPanel'), quota: t('workbench.quota'),
    host: t('workbench.host'), detail: t('workbench.detailPanel'), chat: t('requests.thread'),
  }
  const { panes, boxes, overlay, live } = usePanels(layout, {
    tasks: !layout.closed.includes('tasks'), main: !layout.closed.includes('main'),
    quota: !!telemetry.quota && !layout.closed.includes('quota'), host: !!telemetry.host && !layout.closed.includes('host'),
    detail: detailOpen, chat: chatDocked && chatOpen,
  }, names)
  // Until it is moved, a floating chat opens beside details on the right instead of over them.
  const besideDetail = page === 'progress' && !chatDocked && !layout.maximized && boxes.detail && boxes.detail.x > .4 ? 1 - boxes.detail.x : undefined
  const layoutMenu = <LayoutMenu layout={layout} names={names}
    items={(['tasks', 'main', 'quota', 'host'] as const).filter((id) => id === 'quota' || id === 'host' ? telemetry[id] : true)} />
  const showTask = (id: string) => changePage('progress', id)
  const header = !planning && <>
    {!reviewingAttention && <h1 ref={heading} tabIndex={-1} class="wb-sr">{t(Screen ? pages.find(([name]) => name === page)![2] : 'workbench.title')}</h1>}
    <header class="wb-header">
      {attentionSummary}
      {(page === 'progress' || page === 'schedule') && <div class="wb-kpis">
        {tiles.map(([name, label, value]) => <div class="wb-kpi" key={name} title={label} role="group" aria-label={label} data-tone={name === 'success' ? 'end' : undefined}>
          <span><Icon name={name} size={13} />{label}</span><strong>{value}</strong>
        </div>)}
        <button type="button" class="wb-kpi" title={t('workbench.issues')} data-tone="blocked"
          aria-label={`${t('workbench.issues')} · ${format.count(issues.length)}`} onClick={() => {
            if (page !== 'progress') changePage('progress')
            showView('record')
            closeSide()
          }}>
          <span><Icon name="issues" size={13} />{t('workbench.issues')}</span><strong>{t('workbench.issueCount', { count: format.count(issues.length) })}</strong>
        </button>
        {!attention.index && !!askCount && <button type="button" class="wb-kpi wb-ask-kpi" data-tone="blocked"
          title={t('plan.askCount', { count: format.count(askCount) })} aria-label={t('plan.askCount', { count: format.count(askCount) })}
          onClick={() => { focusAsks.current = true; planPanels.reveal('asks'); changePage('plan') }}>
          <span><Icon name="plan" size={13} />{t('plan.askShort')}</span><strong>{t('workbench.issueCount', { count: format.count(askCount) })}</strong>
        </button>}
      </div>}
      {page === 'progress' && layoutMenu}
      {Screen && <div class="wb-toolbar" ref={setToolbar} />}
      {navigation}
      {notice && <div class="wb-notice">{notice}</div>}
    </header>
  </>
  const progress = page === 'progress' && <>
    <TaskTree tasks={data.tasks} now={clock} settings={settings.entity} openChat={openChat} workers={workers}
      pane={panes.tasks}
      chat={treeTask && !chat.task ? { task: treeTask.runId } : chat}
      selectTask={(task) => {
        openTaskChat(task)
        setSelected(task)
        setTarget(undefined)
        showView('task')
      }} selectWorker={(task, worker, element) => {
        openTaskChat(task, worker)
        inspectChild(task, { worker }, element)
      }} />
    <section class="wb-card wb-center" data-view={view} aria-label={t(`workbench.${view}`)} {...panes.main.root}>
      {panes.main.grip}{panes.main.tools}
      <nav class="wb-views" aria-label={t('workbench.title')}>{views.map((name) =>
        <button key={name} type="button" aria-pressed={view === name} title={t(`workbench.${name}`)}
          aria-label={t(`workbench.${name}`)} onClick={() => setView(name)}><Icon name={name} size={14} />{t(`workbench.${name}`)}</button>)}</nav>
      {!connect && <HistoryNotice status={view === 'overview' ? graphHistory : viewedRun ? history?.status(viewedRun, 'step') : undefined} />}
      {connect ? <div class="wb-connect">
        <Icon name="overview" size={28} /><h2>{t('workbench.connectionTitle')}</h2>
        <p>{t('workbench.connectionHint')}</p><button type="button" class="wb-approve" title={t('app.connect')} aria-label={t('app.connect')} onClick={connect}><Icon name="connect" /> {t('app.connect')}</button>
      </div> : view === 'overview' && <Overview data={data} active={active} now={clock} settings={settings.entity}
        metrics={metrics} selected={detailTask?.key} selectedChild={child} selectedSystem={systemId} inspect={inspect} inspectSystem={inspectSystem} inspectChild={inspectChild} workers={workers}
        steps={graphSteps} balancer={balancer && { ...balancer, models: activeModels(providerActivity) }} />}
      {!connect && view === 'task' && <TaskView task={shownTask} settings={settings} now={clock}
        workers={shownTask && workers.get(shownTask.runId)} steps={shownTask && activity.stepsFor(shownTask.runId)} inspectChild={inspectChild} />}
      {!connect && view === 'record' && <Records data={data} issues={issues} start={start} end={end} settings={settings} inspect={inspect} />}
    </section>
    <nav class="wb-panels" aria-label={t('workbench.panels')}>{panels.map(([name, label]) => (name !== 'telemetry' || telemetryShown) &&
      <button key={name} type="button" aria-pressed={!sideOpen && shownPanel === name}
        onClick={() => { setPanel(name); closeSide() }}>{t(`workbench.${label}`)}</button>)}</nav>
    <Telemetry {...telemetry} now={end} activity={providerActivity} quotaPane={panes.quota} hostPane={panes.host} showBalancer={(el) => inspectSystem('balancer', el)} />
    {overlay}
  </>
  return <>
    <div class="workbench" data-theme={theme} hidden={planning} data-screen={page}
      data-panel={shownPanel} data-side={sideOpen || undefined} data-live={live || undefined}
      style={besideDetail === undefined ? undefined : { '--beside': besideDetail }}>
      {header}
      {Screen ? <Suspense fallback={null}>
        <Screen key={`${page}:${reviewRepo ?? ''}`} repo={reviewRepo} frame={frame} history={history} activity={activity} tasks={tasksByRun} now={end} theme={theme} access={requests.access}
          send={send} attachments={requests.attachments} openChat={openChat} showTask={showTask} preview={!!planPreview} toolbar={toolbar} />
      </Suspense> : reviewingAttention
        ? <AttentionList attention={attention} plan={plan} planActions={actions} actions={attentionActions} count={attentionCount}
          demo={!!planPreview && transport.access === 'demo'} /> : progress}
      <div class="wb-side">
        {detailOpen && <Details key={detailWorker?.id ?? (report ? 'report' : detailTask?.key ?? system?.id)} task={detailTask} system={system}
          worker={detailWorker} report={report} settings={settings}
          logHistory={logHistory} stepHistory={detailRun ? history?.status(detailRun, 'step') : undefined}
          steps={detailTask && activity.stepsFor(detailTask.runId)} showSteps={child && 'steps' in child}
          logs={detailTask && activity.logsFor(detailTask.runId)} workerCount={detailTask && activity.workersFor(detailTask.runId).length}
          messages={systemId === 'discord' ? conversations.entries.filter((entry) => entry.message) : []}
          data={data} quota={telemetry.quota} providerActivity={providerActivity} metrics={metrics}
          epics={plan.epics} actions={actions} now={clock} close={close}
          pane={panes.detail}
          showTask={() => { showView('task'); closeSide(); close() }}
          showChat={detailTask && (() => {
            openChat({ repo: detailTask.repo, task: detailTask.repo ? undefined : detailTask.runId })
            close()
          })} />}
        <Requests key={requests.session} {...requests} messages={messages} tasks={tasksByRun} settings={settings.entity}
          inspect={Screen ? (task) => showTask(task.runId) : inspect} open={chatOpen} toggle={toggleChat} pane={chatDocked ? panes.chat : undefined}
          dock={page === 'progress' && !single ? layout.dock : undefined} clearance={8}
          chat={chat} openChat={selectChat} history={conversations} records={records}
          previewRepo={(repo) => { changePage('review'); setReviewRepo(repo) }} />
      </div>
    </div>
    <Roadmap active={planning} theme={theme} controls={planning ? navigation : null} attention={planning ? attentionSummary : null}
      notice={planning ? notice : undefined} layout={planPanels} plan={plan} actions={actions} preview={planPreview}
      runFor={runFor} showRun={showTask} />
  </>
}
