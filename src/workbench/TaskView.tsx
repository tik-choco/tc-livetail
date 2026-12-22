import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import type { TimedEvent, Visit } from '../entities'
import { useT } from '../lib/i18n'
import type { Settings } from '../view'
import type { Step, Worker } from './activity'
import type { InspectChild } from './Overview'
import { ModelName } from './ModelName'
import { costOf, dash, eventKind, eventType, failureInfo, isUsage, milestones, modelLabel, nonNegative, text, type Task } from './data'
import { Icon } from './Icon'
import { failureName, outcomeName, phaseLabel, stageIcon, useWorkbenchFormats, workerElapsed, workerName } from './presentation'
import { StepList } from './StepList'
import { rowKey } from './useStickyScroll'

const standardSteps = ['research', 'review', 'working', 'verifying', ...milestones] as const
const stageGroups = new Map<string, string>([
  ...standardSteps.map((stage): [string, string] => [stage, stage]),
  ['queued', 'queued'], ['waiting', 'waiting'], ['investigating', 'research'], ['approval', 'review'],
  ['preparing', 'working'], ['running', 'working'], ['recovering', 'working'],
  ['checking', 'verifying'], ['fixing', 'verifying'], ['publishing', 'develop'],
  ['releasing', 'main'], ['deploying', 'deploy'],
])

function taskSteps(task: Task | undefined, settings: Settings) {
  const configured = settings.entity.stages.map(({ name }) => name)
  const standard = configured.every((stage) => stageGroups.has(stage))
  const phase = (stage: string) => {
    if (!standard) return stage
    const target = stageGroups.get(stage) ?? stage
    return task?.research && target === 'working' ? 'research' : target
  }
  const visits = new Map<string, Visit>()
  for (const visit of task?.entity.visits ?? []) {
    const stage = phase(visit.stage)
    const previous = visits.get(stage)
    const start = previous?.start ?? visit.start
    visits.set(stage, { stage, start, end: visit.end })
  }
  return {
    visits, steps: standard ? standardSteps : configured,
    current: task?.entity.current && phase(task.entity.current.stage),
    position: task?.stage && phase(task.stage),
    standard,
  }
}

export const TaskView = memo(function TaskView({ task, settings, now, workers = [], steps: actions = [], inspectChild }: {
  task?: Task; settings: Settings; now: number; workers?: readonly Worker[]; steps?: readonly Step[]; inspectChild?: InspectChild
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const { visits, steps, current: currentStep, position: taskStep, standard } = useMemo(() => taskSteps(task, settings), [task, settings])
  if (!task) return <p class="wb-empty wb-view">{t('workbench.selectTask')}</p>

  const { entity } = task
  const position = steps.findIndex((name) => name === taskStep)
  const interrupted = task.type === 'interrupted' || task.failure.blocked || (entity.closed && entity.closed.outcome !== 'succeeded')
  return <div class="wb-view wb-task-view">
    <header class="wb-task-heading">
      {task.repo && <span class="wb-mono">{task.repo}</span>}
      <h2>{task.title}</h2>
      {task.model && <ModelName model={task.model} />}
      {task.branch && <span class="wb-mono"><Icon name="main" /> {task.branch}</span>}
    </header>
    <div class="wb-stage-scroll" tabIndex={0} role="region" aria-label={t('workbench.stage')}>
      <ol class="wb-steps">
        {steps.map((name, index) => {
          const visit = visits.get(name)
          const current = currentStep === name
          const isInterrupted = interrupted && taskStep === name
          const state = isInterrupted ? 'interrupted' : current ? 'current' : visit ? 'passed' : index < position ? 'skipped' : 'upcoming'
          const icon = isInterrupted ? 'halted' : stageIcon(name)
          const caption = [name === 'working' ? task.model && modelLabel(task.model) : undefined, current ? phaseLabel(task.type, t) : undefined,
            current ? text(task.latestWork?.event.data.stage) : undefined].filter(Boolean).join(' · ')
          return <li key={name} data-step={state} data-tone={icon} aria-current={current ? 'step' : undefined}>
            <span class="wb-step-icon"><Icon name={icon} size={20} /></span>
            <strong>{standard && milestones.some((stage) => stage === name) ? name : format.stage(settings.entity, name)}</strong>
            <time dateTime={visit ? new Date(visit.start).toISOString() : undefined}>{visit ? format.time.format(visit.start) : dash}</time>
            <small>{visit ? <>{caption && `${caption} · `}<span class="wb-nowrap">
              {format.elapsed(Math.max(0, (visit.end ?? now) - visit.start))}
            </span></> : t(`workbench.${state}`)}</small>
            {icon === 'working' && !!workers.length && <div class="wb-step-workers">{workers.map((worker) =>
              <button type="button" key={worker.id} aria-haspopup="dialog" onClick={(event) => inspectChild?.(task, { worker: worker.id }, event.currentTarget)}>
                <span>{[workerName(worker, t), worker.title].filter(Boolean).join(' ')}</span>
                <small>{[worker.model ? modelLabel(worker.model) : worker.backend, worker.state === 'running' ? workerElapsed(worker, now, format)
                  : t(`workbench.worker_${worker.state}`)].filter(Boolean).join(' · ')}</small>
              </button>)}</div>}
          </li>
        })}
        {(!standard || (entity.closed && entity.closed.outcome !== 'succeeded')) && <li data-step={entity.closed ? 'passed' : 'upcoming'} data-tone={interrupted ? 'halted' : 'end'}>
          <span class="wb-step-icon"><Icon name={interrupted ? 'halted' : 'end'} size={20} /></span>
          <strong>{entity.closed ? outcomeName(entity.closed.outcome, t) : t('workbench.end')}</strong>
          <time dateTime={entity.closed ? new Date(entity.closed.at).toISOString() : undefined}>
            {entity.closed ? format.time.format(entity.closed.at) : dash}
          </time>
          <small>{entity.closed ? format.elapsed(task.duration) : t('workbench.upcoming')}</small>
        </li>}
      </ol>
    </div>
    {!!actions.length && <StepList key={task.key} steps={actions} task={task} now={now} />}
    <EventList rows={task.rows} settings={settings} />
  </div>
})

export const EventList = memo(function EventList({ rows, settings, detail = false }: {
  rows: readonly TimedEvent[]
  settings: Settings
  detail?: boolean
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  if (!rows.length) return <p class="wb-empty">{t('workbench.noEvents')}</p>
  return <ol class={detail ? 'wb-events wb-detail-events' : 'wb-events'} aria-label={t('workbench.recent')}>
    {rows.map((row) => {
      const { data } = row.event
      const usage = isUsage(row, settings)
      const type = usage ? undefined : eventType(row, settings)
      const kind = eventKind(row)
      const stage = settings.entity.stages.find(({ on }) => type && on.includes(type))?.name
      const outcome = type && settings.entity.done.get(type)
      const label = outcome ? outcomeName(outcome, t)
        : stage ? format.stage(settings.entity, stage)
        : type ?? kind ?? t('workbench.event')
      const rawStage = text(data.stage)
      const failure = failureInfo(row)
      const count = (key: 'attempt' | 'input' | 'output') => {
        const value = nonNegative(data[key])
        return value === undefined ? undefined : t(`workbench.${key}`, { count: format.count(value) })
      }
      const seconds = nonNegative(data.seconds)
      const duration = usage && seconds !== undefined ? seconds * 1000 : nonNegative(data.durationMs)
      const annotation = [type !== label ? type : undefined, rawStage !== stage ? rawStage : undefined,
        type ? kind : undefined, text(data.model), text(data.result),
        usage && costOf(row) !== undefined ? format.money(costOf(row)) : undefined,
        duration !== undefined && Number.isFinite(duration) ? format.elapsed(duration) : undefined,
        count('attempt'), data.verified === true ? t('workbench.verified') : undefined,
        data.background === true ? t('workbench.background') : undefined,
        usage ? count('input') : undefined, usage ? count('output') : undefined,
        failureName(failure.label, t) || undefined].filter(Boolean).join(' · ')
      const icon = usage ? 'intake' : outcome === 'succeeded' ? 'end'
        : failure.blocked || outcome === 'failed' ? 'blocked' : stageIcon(stage ?? type)
      return <li key={rowKey(row)}>
        {detail && <span class="wb-stage-icon" data-tone={icon}><Icon name={icon} /></span>}
        <time dateTime={new Date(row.at).toISOString()}>{format.time.format(row.at)}</time>
        <span class="wb-event-label">{label}{annotation && <small>{annotation}</small>}</span>
      </li>
    })}
  </ol>
})
