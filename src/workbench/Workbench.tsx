import type { ComponentChildren } from 'preact'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { Theme } from '../hooks/useTheme'
import { ActivityStore, activityType, isResearchReply, researchFollowUps } from './activity'
import { dash, eventKind, eventType, isUsage, latestTelemetry, milestoneOf, modelBadge, taskById, taskIssues, workbenchData, workbenchMetrics, type Task, type WorkbenchFrame } from './data'
import { Details } from './Details'
import { Icon, type IconName } from './Icon'
import { Overview, type InspectChild, type SystemNode } from './Overview'
import { useWorkbenchFormats } from './presentation'
import { representativeQuota } from './quota'
import { Records } from './Records'
import { Requests, type RequestProps } from './Requests'
import { useReplySelection } from './ReplyOptions'
import { TaskTree } from './TaskTree'
import { TaskView } from './TaskView'
import { Telemetry } from './Telemetry'
import { Roadmap } from './Roadmap'
import { emptyPlan, type Plan } from './plan'
import { usePlanActions, type PlanTransport } from './usePlanActions'
import './workbench.css'

type WorkbenchProps = {
  frame: WorkbenchFrame
  theme: Theme
  changeTheme: () => void
  controls: ComponentChildren
  planControls?: ComponentChildren
  connect?: () => void
  notice?: ComponentChildren
  requests: RequestProps
  plan?: Plan
  planTransport?: PlanTransport
  planSession?: number
  planPreview?: boolean
}
const views = ['overview', 'task', 'record'] as const
type View = typeof views[number]
type Target = { task: Task; child?: Parameters<InspectChild>[1] } | { system: SystemNode }

export function Workbench(props: WorkbenchProps) {
  return <WorkbenchSession key={props.planSession} {...props} />
}

function WorkbenchSession(props: WorkbenchProps) {
  const { theme, changeTheme, notice, plan = emptyPlan, planTransport, planPreview } = props
  const t = useT()
  const [page, setPage] = useState(() => new URLSearchParams(location.search).get('screen') === 'plan' ? 'plan' : 'progress')
  const [selectedRun, setSelectedRun] = useState<string>()
  const planning = page === 'plan'
  const actions = usePlanActions(plan, planTransport ?? { access: 'unavailable', send: props.requests.send })
  const followUps = useMemo(researchFollowUps, [props.requests.session])
  const replySelection = useReplySelection(props.requests.session)
  const changedPage = useRef(false)
  const activeButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (changedPage.current) activeButton.current?.focus({ preventScroll: true })
  }, [page])
  function changePage(name: 'plan' | 'progress', run?: string) {
    const next = new URL(location.href)
    if (name === 'plan') next.searchParams.set('screen', 'plan')
    else next.searchParams.delete('screen')
    history.replaceState(history.state, '', next)
    changedPage.current = true
    setSelectedRun(run)
    setPage(name)
  }
  const runFor = (id: string) => taskById(props.frame.model, props.frame.settings, id)
  const navigation = <>
    <button type="button" class="wb-theme" title={t('settings.theme')}
      aria-label={`${t('settings.theme')} · ${t(`settings.${theme}`)}`} onClick={changeTheme}><Icon name="theme" /></button>
    <nav class="wb-workbench-nav" aria-label={t('plan.switchView')}>
      {(['progress', 'plan'] as const).map((name) => <button key={name} type="button" ref={page === name ? activeButton : undefined} aria-pressed={page === name}
        title={t(name === 'plan' ? 'plan.title' : 'plan.progressView')}
        aria-label={t(name === 'plan' ? 'plan.title' : 'plan.progressView')} onClick={() => {
          if (name !== page) changePage(name)
        }}><Icon name={name === 'plan' ? 'plan' : 'overview'} size={15} /></button>)}
    </nav>
  </>
  return <>
    {!planning && <Progress {...props} navigation={navigation} actions={actions} followUps={followUps}
      replySelection={replySelection} selectedRun={selectedRun} />}
    <Roadmap active={planning} theme={theme} controls={planning ? <><div class="wb-controls">{props.planControls ?? props.controls}</div>{navigation}</> : null}
      notice={planning ? notice : undefined} plan={plan} actions={actions} preview={planPreview}
      runFor={runFor} showRun={(id) => changePage('progress', id)} />
  </>
}

function Progress({ frame, theme, controls, connect, notice, requests, navigation, plan = emptyPlan, actions, followUps, replySelection, selectedRun }: WorkbenchProps & {
  navigation: ComponentChildren
  actions: ReturnType<typeof usePlanActions>
  followUps: ReturnType<typeof researchFollowUps>
  replySelection: ReturnType<typeof useReplySelection>
  selectedRun?: string
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const { model, settings, open, visible, series, start, end } = frame
  const closed = model.closed.between(start, end)
  const all = series.between(-Infinity, Infinity)
  const data = useMemo(() => workbenchData({ model, settings, open, visible }, closed), [model, settings, open, visible, closed])
  const activity = useMemo(() => {
    if (frame.activity) return frame.activity
    const store = new ActivityStore()
    store.append(all.map(({ event }) => event))
    return store
  }, [all, frame.activity])
  const messages = activity.conversation()
  const tasksByRun = useMemo(() => {
    const tasks = new Map(data.tasks.map((task) => [task.runId, task]))
    for (const { task: id } of messages) {
      if (!id || tasks.has(id)) continue
      const task = taskById(model, settings, id)
      if (task) tasks.set(id, task)
    }
    return tasks
  }, [data.tasks, messages, model, settings])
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
  const providerActivity = new Map<string, { running: number; models: Set<string> }>()
  function countModel(backend?: string, model?: string) {
    const name = backend ?? model
    if (!name) return
    const key = modelBadge(name)
    let provider = providerActivity.get(key)
    if (!provider) providerActivity.set(key, provider = { running: 0, models: new Set() })
    provider.running++
    if (model) provider.models.add(model)
  }
  if (telemetry.quota) for (const task of active) {
    countModel(undefined, task.model)
    for (const worker of workers.get(task.runId) ?? []) {
      if (worker.state === 'running') countModel(worker.backend, worker.model)
    }
  }
  const clock = Math.floor(end / 15_000) * 15_000
  const issues = useMemo(() => taskIssues(data.tasks, data.finished, clock, settings.entity.staleAfterMinutes), [data, clock, settings.entity.staleAfterMinutes])
  const metrics = useMemo(() => workbenchMetrics(data.tasks, data.total, data.finished), [data])
  const [view, setView] = useState<View>(selectedRun ? 'task' : 'overview')
  const [selected, setSelected] = useState<Task>()
  const [target, setTarget] = useState<Target>()
  const [chat, setChat] = useState<string>()
  const trigger = useRef<HTMLElement>()
  const heading = useRef<HTMLHeadingElement>(null)
  const inspect = useCallback((task: Task, element: HTMLElement) => {
    trigger.current = element
    setTarget({ task })
    setSelected(task)
  }, [])
  const inspectChild = useCallback<InspectChild>((task, child, element) => {
    trigger.current = element
    setTarget({ task, child })
    setSelected(task)
  }, [])
  const inspectSystem = useCallback((system: SystemNode, element: HTMLElement) => {
    trigger.current = element
    setTarget({ system })
  }, [])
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
  const detailTask = target && 'task' in target ? taskFor(target.task) : undefined
  const child = target && 'task' in target ? target.child : undefined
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

  return <div class="workbench" data-theme={theme}>
    <h1 ref={heading} tabIndex={-1} class="wb-sr">{t('workbench.title')}</h1>
    <header class="wb-header">
      <div class="wb-kpis">
        {tiles.map(([name, label, value]) => <div class="wb-kpi" key={name} title={label} role="group" aria-label={label} data-tone={name === 'success' ? 'end' : undefined}>
          <Icon name={name} size={13} /><strong>{value}</strong>
        </div>)}
        <button type="button" class="wb-kpi" title={t('workbench.issues')} data-tone="blocked"
          aria-label={`${t('workbench.issues')} · ${format.count(issues.length)}`} onClick={() => setView('record')}>
          <Icon name="issues" size={13} /><strong>{t('workbench.issueCount', { count: format.count(issues.length) })}</strong>
        </button>
      </div>
      <div class="wb-controls">
        {controls}
        {navigation}
      </div>
      {notice && <div class="wb-notice">{notice}</div>}
    </header>
    <TaskTree tasks={data.tasks} now={clock} settings={settings.entity} selected={current?.key} inspect={inspect} workers={workers} inspectChild={inspectChild} />
    <section class="wb-card wb-center" data-view={view} aria-label={t(`workbench.${view}`)}>
      <nav class="wb-views" aria-label={t('workbench.title')}>{views.map((name) =>
        <button key={name} type="button" aria-pressed={view === name} title={t(`workbench.${name}`)}
          aria-label={t(`workbench.${name}`)} onClick={() => setView(name)}><Icon name={name} size={14} /></button>)}</nav>
      {connect ? <div class="wb-connect">
        <Icon name="overview" size={28} /><h2>{t('workbench.connectionTitle')}</h2>
        <p>{t('workbench.connectionHint')}</p><button type="button" class="wb-approve" onClick={connect}>{t('app.connect')}</button>
      </div> : view === 'overview' && <Overview data={data} active={active} now={clock} settings={settings.entity}
        metrics={metrics} selected={detailTask?.key} selectedChild={child} selectedSystem={systemId} inspect={inspect} inspectSystem={inspectSystem} inspectChild={inspectChild} workers={workers}
        steps={graphSteps} balancer={balancer} />}
      {!connect && view === 'task' && <TaskView task={current} settings={settings} now={clock}
        workers={current && workers.get(current.runId)} steps={current && activity.stepsFor(current.runId)} inspectChild={inspectChild} />}
      {!connect && view === 'record' && <Records data={data} issues={issues} start={start} end={end} settings={settings} inspect={inspect} />}
      {(detailTask || system) && <Details key={detailWorker?.id ?? (report ? 'report' : detailTask?.key ?? system?.id)} task={detailTask} system={system}
        worker={detailWorker} report={report} settings={settings}
        steps={detailTask && activity.stepsFor(detailTask.runId)}
        logs={detailTask && activity.logsFor(detailTask.runId)} workerCount={detailTask && activity.workersFor(detailTask.runId).length}
        messages={messages} data={data} quota={telemetry.quota} providerActivity={providerActivity} metrics={metrics}
        epics={plan.epics} actions={actions} now={clock} close={close} showTask={() => { setView('task'); close() }}
        showChat={detailTask && (() => { setChat(detailTask.runId); close() })} />}
    </section>
    <Requests key={requests.session} {...requests} messages={messages} tasks={tasksByRun} settings={settings.entity} inspect={inspect}
      followUps={followUps} replySelection={replySelection} chat={chat} openChat={setChat} />
    <Telemetry {...telemetry} now={end} activity={providerActivity} />
  </div>
}
