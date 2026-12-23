import { useEffect, useRef, useState } from 'preact/hooks'
import type { TimedEvent } from '../entities'
import { useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import type { Settings } from '../view'
import { conversationText, type ConversationEntry, type Message, type Step, type Worker, type WorkLog } from './activity'
import { dash, modelLabel, modelTitle, nonNegative, text, type latestTelemetry, type Task, type workbenchData, type workbenchMetrics } from './data'
import { Icon, type IconName } from './Icon'
import type { SystemNode } from './Overview'
import { runId, type Epic } from './plan'
import type { PlanActions } from './PlanEditors'
import { outcomeName, phaseLabel, taskElapsed, taskIcon, useWorkbenchFormats, workerElapsed, workerName, workerTone } from './presentation'
import { StepList } from './StepList'
import { Allocation, type ProviderActivity } from './Telemetry'
import { EventList } from './TaskView'
import { ResizeGrips } from './ResizeGrips'
import { useFloatingWindow } from './useFloatingWindow'
import { rowKey, useStickyScroll } from './useStickyScroll'

import { historyStatus, type HistoryStatus } from '../hooks/useActivityHistory'
import { HistoryNotice } from './HistoryNotice'

const roleIcons = { user: 'discord', ai: 'intake', tool: 'working', out: 'out', sys: 'queue' } as const

export function Details({ task, worker, report, system, settings, now, close, showTask, showChat, logs, steps, showSteps, workerCount, messages,
  data, metrics, quota, providerActivity, epics, actions, logHistory, stepHistory }: {
  task?: Task
  worker?: Worker
  report?: { reply?: Message }
  system?: { id: SystemNode; rows: readonly TimedEvent[]; count: number }
  settings: Settings
  now: number
  close: () => void
  showTask: () => void
  showChat?: () => void
  logHistory?: HistoryStatus
  stepHistory?: HistoryStatus
  logs?: readonly WorkLog[]
  steps?: readonly Step[]
  showSteps?: boolean
  workerCount?: number
  messages: readonly ConversationEntry[]
  data: ReturnType<typeof workbenchData>
  metrics: ReturnType<typeof workbenchMetrics>
  quota: ReturnType<typeof latestTelemetry>['quota']
  providerActivity: ProviderActivity
  epics: readonly Epic[]
  actions: PlanActions
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const { windowRef, grips, handle, maximized, style, toggleMax } = useFloatingWindow(close)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [linksOpen, setLinksOpen] = useState(false)
  const canLink = task && !worker && !report && epics.some(({ canLink }) => canLink) && runId(task.runId)
  const hasSteps = !!(task && !worker && !report && steps?.length)
  useEffect(() => { closeButton.current?.focus({ preventScroll: true }) }, [])
  const scroll = useStickyScroll<HTMLDivElement>({ view: '', stick: !!logs?.length && !worker && !report && task?.status === 'run' })

  const id = system?.id ?? 'queue'
  const title = worker ? workerName(worker, t) : report ? t('workbench.researchReport') : task?.title
    ?? (id === 'discord' || id === 'intake' || id === 'queue' || id === 'balancer' ? t(`workbench.${id}`) : t(`workbench.milestone_${id}`))
  const icon: IconName = worker ? 'worker' : report ? 'report' : task ? taskIcon(task) : id
  const tone = worker ? workerTone(worker, now) : icon
  const rawStage = text(task?.latestWork?.event.data.stage)
  const stageName = task?.entity.closed ? outcomeName(task.entity.closed.outcome, t)
    : phaseLabel(task?.type, t) ?? format.stage(settings.entity, task?.research ? 'research' : task?.stage)
  const elapsed = format.elapsed(task && taskElapsed(task, now))
  const last = logs?.at(-1)?.at ?? task?.latestWork?.at
  const recent = system?.rows.at(-1)
  const next = data.tasks.findLast(({ status }) => status === 'wait')
  const intakeTimes = id === 'intake' ? system?.rows.flatMap(({ event }) => {
    const seconds = nonNegative(event.data.seconds)
    return seconds === undefined ? [] : [seconds * 1000]
  }) ?? [] : []
  const deliveryCount = id === 'develop' || id === 'main' || id === 'deploy' ? data.delivery.get(id)?.size : undefined
  const latest = recent ? [format.time.format(recent.at), text(recent.event.data.repo)].filter(Boolean).join(' · ') : dash
  const state = report?.reply ? t('workbench.researchComplete') : t('workbench.researchDraft')
  const values: [string, string][] = worker ? [
    [t('workbench.content'), worker.title ?? dash], [t('workbench.elapsed'), workerElapsed(worker, now, format)],
    [t('workbench.state'), t(`workbench.worker_${worker.state}`)], [t('workbench.model'), worker.model ? modelTitle(worker.model, t) : worker.backend ?? dash],
  ] : report ? [[t('workbench.state'), state]] : task ? [
    [t('workbench.stage'), rawStage && rawStage !== task.stage ? `${stageName} · ${rawStage}` : stageName],
    [t('workbench.elapsed'), task.budget ? `${elapsed} / ${format.elapsed(task.budget * 1000)}` : elapsed],
    [t('workbench.turns'), format.count(task.turns)], [t('workbench.cost'), format.money(task.cost)],
    [t('workbench.branch'), task.branch ?? dash], [t('workbench.workerCount'), format.count(workerCount)],
  ] : id === 'balancer' ? [] : id === 'queue' ? [
    [t('workbench.run'), format.count(metrics.running)], [t('workbench.wait'), format.count(metrics.waiting)],
    [t('workbench.next'), next?.repo ?? next?.title ?? dash],
  ] : id === 'discord' && messages.length ? [
    [t('workbench.role_user'), format.count(messages.filter(({ message }) => message?.from === 'user').length)],
    [t('workbench.replyCount'), format.count(messages.filter(({ message }) => message?.from === 'bot').length)],
  ] : id === 'intake' ? [
    [t('workbench.intake'), format.count(data.intake)], [t('workbench.recent'), latest],
    [t('workbench.cost'), format.money(data.costs.find(([kind]) => kind === 'intake')?.[1])],
    [t('workbench.avgTime'), intakeTimes.length ? format.elapsed(intakeTimes.reduce((sum, value) => sum + value, 0) / intakeTimes.length) : dash],
  ] : [
    [t('workbench.recent'), latest], [t('workbench.delivered'), format.count(deliveryCount)],
  ]
  const subtitle = task ? [worker?.repo ?? task.repo, worker?.backend ?? (!report && task.model && modelLabel(task.model)), worker?.model && modelLabel(worker.model), worker?.tier].filter(Boolean).join(' · ')
    : id === 'balancer' ? t('settings.auto') : id === 'discord' ? t('workbench.discordCaption')
    : t('workbench.eventCount', { count: format.count(system?.count) })

  return <section ref={windowRef} class="wb-detail wb-card" role="dialog" aria-labelledby="wb-detail-title"
    data-max={maximized || undefined} data-system={system?.id} style={style}>
    {!maximized && <ResizeGrips {...grips} />}
    <header role="group" {...handle} tabIndex={maximized ? undefined : 0} aria-label={t('plan.moveWindow')}>
      <span class="wb-detail-icon" data-tone={tone}><Icon name={icon} size={16} /></span>
      <div class="wb-detail-heading">
        <h2 class="wb-ellipsis" id="wb-detail-title" title={title}>{title}</h2>
        <p class="wb-ellipsis" title={task?.model && !worker && !report ? modelTitle(task.model, t) : subtitle}>{subtitle}</p>
      </div>
      {task && showChat && <button type="button" title={t(task.repo ? 'workbench.repoChat' : 'workbench.taskChat')} aria-label={t(task.repo ? 'workbench.repoChat' : 'workbench.taskChat')} onClick={showChat}><Icon name="discord" /></button>}
      {task && <button type="button" title={t('workbench.task')} aria-label={t('workbench.task')} onClick={showTask}><Icon name="task" /></button>}
      {canLink && <button type="button" title={t('plan.roadmap')} aria-label={t('plan.roadmap')} aria-expanded={linksOpen}
        onClick={() => setLinksOpen(!linksOpen)}><Icon name="plan" /></button>}
      <button type="button" title={t(maximized ? 'workbench.restore' : 'workbench.maximize')} aria-pressed={maximized}
        aria-label={t(maximized ? 'workbench.restore' : 'workbench.maximize')} onClick={toggleMax}>
        <Icon name={maximized ? 'restore' : 'maximize'} />
      </button>
      <button ref={closeButton} type="button" title={t('common.close')} aria-label={t('common.close')} onClick={close}><Icon name="close" /></button>
    </header>
    {values.length > 0 && <dl>{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {canLink && linksOpen && <TaskLinks task={task.runId} epics={epics.filter(({ canLink }) => canLink)} actions={actions} />}
    {hasSteps && task && steps && <details class="wb-detail-steps" open={showSteps || !logs?.length}>
      <summary>{t('workbench.actions')}</summary>
      <StepList steps={steps} task={task} now={now} />
    </details>}
    <div class="wb-detail-log" ref={scroll.ref} tabIndex={0} role={logs?.length && !worker && !report ? 'log' : 'region'}
      aria-label={t(id === 'balancer' ? 'workbench.quota' : 'workbench.activity')}
      onScroll={scroll.onScroll}>
      <HistoryNotice status={historyStatus(logHistory, stepHistory)} />
      {id === 'balancer' ? <Allocation data={quota} activity={providerActivity} />
        : worker ? worker.state === 'running' && <Activity time={worker.at} />
        : report ? report.reply ? <Markdown class="wb-report-text" text={report.reply.text} /> : last !== undefined && <Activity time={last} />
        : logs?.length ? <ol class="wb-work-log">{logs.map((entry) => <li key={rowKey(entry)} data-role={entry.role}>
          <span class="wb-log-icon" title={t(`workbench.role_${entry.role}`)} aria-label={t(`workbench.role_${entry.role}`)}>
            <Icon name={roleIcons[entry.role]} size={13} />
          </span>
          <div><time dateTime={new Date(entry.at).toISOString()}>{format.time.format(entry.at)}</time>
            <p>{entry.text}{entry.truncated && !/[….]$/.test(entry.text) && '…'}</p>
          </div>
        </li>)}</ol>
        : id === 'discord' && messages.length && !task ? <ol class="wb-work-log">{messages.map((entry) =>
          <li key={entry.key} data-role={entry.message?.from === 'bot' ? 'ai' : 'user'}>
            <span class="wb-log-icon"><Icon name={entry.message?.from === 'bot' ? 'intake' : 'discord'} /></span>
            <div><time>{format.time.format(entry.at)}</time><p>{conversationText(entry)}</p></div>
          </li>)}</ol>
        : !logHistory && <EventList rows={task?.rows ?? system?.rows ?? []} settings={settings} detail />}
      {task?.status === 'run' && !worker && !report && last !== undefined && <Activity time={last} />}
    </div>
  </section>
}

function Activity({ time }: { time: number }) {
  const t = useT()
  const format = useWorkbenchFormats()
  return <p class="wb-last-activity"><i aria-hidden="true" />{t('workbench.lastActivity', { time: format.time.format(time) })}</p>
}

function TaskLinks({ task, epics, actions }: { task: string; epics: readonly Epic[]; actions: PlanActions }) {
  const t = useT()
  const [selected, setSelected] = useState('')
  const linked = epics.filter((epic) => epic.tasks.includes(task))
  const item = epics.find(({ id }) => id === selected)
  const pending = (id: string) => actions.sending || actions.waiting.some(({ key, task: waitingTask }) => waitingTask === task || key === `epics:${id}`)
  return <div class="wb-task-links">
    {!!linked.length && <ul>{linked.map((epic) => <li key={epic.id}>
      <span>{epic.title}</span><button type="button" disabled={!!actions.reason || pending(epic.id)}
        aria-label={`${t('workbench.unlinkTask')} · ${epic.title}`} onClick={() => {
          void actions.submit({ op: 'unlinkTask', id: epic.id, task })
        }}><Icon name="close" /></button>
    </li>)}</ul>}
    {!actions.reason && <div>
      <select value={selected} aria-label={t('workbench.epicPick')} onChange={(event) => setSelected(event.currentTarget.value)}>
        <option value="">{t('workbench.epicPick')}</option>
        {epics.filter((epic) => !epic.tasks.includes(task)).map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
      </select>
      <button type="button" disabled={!item || item.tasks.includes(task) || pending(selected)} onClick={() => {
        void actions.submit({ op: 'linkTask', id: selected, task })
      }}>{t('workbench.linkTask')}</button>
    </div>}
    {(actions.error || actions.waiting.length > 0) && <p role="status">{t(actions.error ?? 'plan.waiting')}</p>}
  </div>
}
