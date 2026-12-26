import type { useT } from '../lib/i18n'
import { activityType } from './activity'
import type { EventSeries } from '../event-series'
import type { ActivityStore } from './activity'
import { durationStats, type Entity, type EntityModel, type TimedEvent } from '../entities'
import { asTime, eventValue, numericValue, type Settings } from '../view'

export const dash = '—'
export const minute = 60_000
export const telemetryAge = 5 * minute
export const milestones = ['develop', 'main', 'deploy'] as const
export type Milestone = typeof milestones[number]
export type TaskStatus = 'run' | 'wait' | 'end'
export type TaskFilter = TaskStatus | 'all'

export const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined
export const nonNegative = (value: unknown) => {
  const number = numericValue(value)
  return number !== undefined && number >= 0 ? number : undefined
}
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
const percent = (value: unknown) => {
  const number = nonNegative(value)
  return number !== undefined && number <= 100 ? number : undefined
}
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {}
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
export const eventType = (row: TimedEvent, settings: Settings) => text(eventValue(row.event, 'type', settings))
export const eventKind = (row: TimedEvent) => text(row.event.data.kind)
export function isUsage(row: TimedEvent, settings: Settings) {
  const kind = eventKind(row)
  if (!kind || text(row.event.data.type)) return false
  const type = eventType(row, settings)
  return !type || (type === kind && (row.event.data.file === 'usage'
    || (!settings.entity.done.has(kind) && !settings.entity.stages.some(({ on }) => on.includes(kind)))))
}
export const costOf = (row: TimedEvent) => nonNegative(row.event.data.costUsd)

const waits = new Set(['queued', 'enqueued', 'waiting', 'waiting_dependency', 'interrupted', 'review', 'approval'])
const workTypes = new Set(['started', 'preparing', 'recovering', 'working', 'verifying', 'checking', 'fixing', 'publishing', 'releasing', 'deploying'])

export function modelBadge(model: string) {
  if (/claude|opus|sonnet|haiku|fable/i.test(model)) return 'CL'
  if (/gpt|codex/i.test(model)) return 'CX'
  if (/gemini|antigravity|^agy$/i.test(model)) return 'AG'
  return Array.from(model.trim()).slice(0, 2).join('').toUpperCase()
}

// What Claude Code's aliases resolve to on the Anthropic API. Update these when a new model is released:
// https://code.claude.com/docs/en/model-config
const aliasVersions: Record<string, string> = { opus: 'Opus 5.6', sonnet: 'Sonnet 5.6', haiku: 'Haiku 5.5', fable: 'Fable 5.2' }

// "claude-opus-5-6" becomes "Opus 5.6". An alias such as "opus" stays unchanged because it has no version.
function recordedLabel(model: string) {
  const name = model.trim().replace(/^.*\/(?=.)/, '')
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?![\d.])/i.exec(name) ?? []
  if (family) return `${family[0].toUpperCase()}${family.slice(1)} ${[major, minor].filter(Boolean).join('.')}`
  const [, oldMajor, oldMinor, oldFamily] = /^claude-(\d+)(?:[-.](\d{1,2}))?-([a-z]+)/i.exec(name) ?? []
  if (oldFamily) return `${oldFamily[0].toUpperCase()}${oldFamily.slice(1)} ${[oldMajor, oldMinor].filter(Boolean).join('.')}`
  return name
}
const hasModelVersion = (model: string) => /\d/.test(recordedLabel(model))
export function estimatedVersion(model: string): string | undefined {
  const alias = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:\[1m\])?$/i.exec(recordedLabel(model))?.[1]
  return alias && aliasVersions[alias.toLowerCase()]
}
// The question mark tells an estimate from a recorded version.
export function modelLabel(model: string) {
  const estimate = estimatedVersion(model)
  return estimate ? `${estimate}?` : recordedLabel(model)
}
export function modelTitle(model: string, t: ReturnType<typeof useT>) {
  const label = recordedLabel(model)
  const estimate = estimatedVersion(model)
  return estimate ? t('workbench.modelEstimated', { model: label, version: estimate })
    : !hasModelVersion(model) ? t('workbench.modelUnversioned', { model: label })
    : label === model ? model : `${label} · ${model}`
}

// Work events may name an alias while the usage record of the same task names the model that ran.
function withVersion(model: string | undefined, versioned: ReadonlySet<string>) {
  if (!model || hasModelVersion(model)) return model
  const alias = recordedLabel(model).toLowerCase()
  return [...versioned].findLast((name) => recordedLabel(name).toLowerCase().startsWith(`${alias} `)) ?? model
}

export function milestoneOf(row: TimedEvent, settings: Settings): Milestone | undefined {
  switch (eventType(row, settings)) {
    case 'publishing': return 'develop'
    case 'releasing': return 'main'
    case 'deploying': return 'deploy'
  }
  return milestones.find((name) => name === row.event.data.stage)
}

export type RepositoryRecord = { at: number; main: boolean; releasedAt: number; pending: Set<Entity> }

// Delivery is relative to the last recorded main/deploy, even outside the selected time window.
export function repositoryRecords(rows: readonly TimedEvent[], model: EntityModel, settings: Settings) {
  const repositories = new Map<string, RepositoryRecord>()
  const names = new Map<Entity, string>()
  for (const { event } of rows) {
    const repo = text(event.data.repo)
    const entity = repo && model.entityForEvent(event)
    if (entity && repo) names.set(entity, repo)
  }
  for (const row of rows) {
    const entity = model.entityForEvent(row.event)
    const milestone = milestoneOf(row, settings)
    if (!entity && !milestone) continue
    const repo = text(row.event.data.repo) ?? (entity && names.get(entity))
    if (!repo) continue
    let record = repositories.get(repo)
    if (!record) repositories.set(repo, record = { at: row.at, main: false, releasedAt: -Infinity, pending: new Set() })
    record.at = row.at
    if (milestone === 'main' || milestone === 'deploy') {
      record.main ||= milestone === 'main'
      record.releasedAt = row.at
      record.pending.clear()
    } else if (milestone === 'develop' && entity?.closed && !entity.expired && row.at > record.releasedAt) {
      record.pending.add(entity)
    }
  }
  return repositories
}

export function failureInfo(row?: TimedEvent) {
  const failure = record(row?.event.data.failure)
  return {
    blocked: failure.blocked === true,
    label: [text(failure.class), text(failure.code)].filter(Boolean).join(' · '),
  }
}

function taskFrom(entity: Entity, model: EntityModel, settings: Settings, stages: ReadonlySet<string>) {
  const indexed = model.entityEvents(entity)
  const rows = indexed.some(({ event }) => activityType(event.data.type))
    ? indexed.filter(({ event }) => !activityType(event.data.type)) : indexed
  let repo = text(entity.fields.get('repo'))
  let modelName: string | undefined
  let workModel: string | undefined
  const versioned = new Set<string>()
  let latestWork: TimedEvent | undefined
  let firstWork: number | undefined
  let terminal: TimedEvent | undefined
  let branch: string | undefined
  let budget: number | undefined
  let research = false
  let cost: number | undefined
  let turns: number | undefined
  let title = text(entity.label)
  for (const row of rows) {
    const data = row.event.data
    repo = text(data.repo) ?? repo
    const rowModel = text(data.model)
    modelName = rowModel ?? modelName
    if (rowModel && hasModelVersion(rowModel)) {
      versioned.delete(rowModel)
      versioned.add(rowModel)
    }
    if (!entity.label) title = text(data.name) ?? title
    const type = eventType(row, settings)
    if (isUsage(row, settings)) {
      const amount = costOf(row)
      if (amount !== undefined) cost = (cost ?? 0) + amount
      const count = nonNegative(data.turns)
      if (count !== undefined) turns = (turns ?? 0) + count
    } else if (type && (stages.has(type) || settings.entity.done.has(type) || waits.has(type) || workTypes.has(type))) {
      branch = text(data.branch) ?? branch
      budget = nonNegative(data.budgetSeconds) ?? budget
      research ||= data.kind === 'investigate'
      latestWork = row
      workModel = rowModel ?? workModel
      if (!settings.entity.done.has(type)) firstWork ??= row.at
      if (settings.entity.done.has(type) && !terminal && row.at === entity.closed?.at) terminal = row
    }
  }
  const type = latestWork && eventType(latestWork, settings)
  const failure = failureInfo(terminal ?? latestWork)
  const status: TaskStatus = entity.closed ? 'end'
    : failure.blocked || waits.has(type ?? '') || (!workTypes.has(type ?? '') && waits.has(entity.current?.stage ?? '')) ? 'wait' : 'run'
  const stage = entity.current?.stage ?? entity.visits.at(-1)?.stage
  const declaredDuration = nonNegative(terminal?.event.data.durationMs)
  const started = entity.started ?? firstWork
  const duration = declaredDuration ?? (entity.closed && started !== undefined ? entity.closed.at - started : undefined)
  return {
    entity, key: entity.key, runId: text(latestWork?.event.data.task) ?? entity.id, research: research || stage === 'research' || stage === 'investigating', budget, title: title ?? entity.id, repo, model: withVersion(workModel ?? modelName, versioned),
    stage, type, status, branch, cost, turns, started, duration, rows, latestWork,
    milestone: latestWork && milestoneOf(latestWork, settings),
    failed: entity.closed?.outcome === 'failed',
    failure,
    stalledAt: entity.current?.start ?? latestWork?.at,
  }
}

export type Task = ReturnType<typeof taskFrom>

export function taskById(model: EntityModel, settings: Settings, id: string) {
  const entity = model.findEntity(id)
  if (!entity) return
  const stages = new Set(settings.entity.stages.flatMap(({ on }) => on))
  return taskFrom(entity, model, settings, stages)
}

export interface WorkbenchFrame {
  activity?: ActivityStore
  settings: Settings
  model: EntityModel
  open: readonly Entity[]
  start: number
  end: number
  visible: readonly TimedEvent[]
  series: EventSeries<TimedEvent>
}

export function workbenchData({ model, settings, open, visible }: Pick<WorkbenchFrame, 'model' | 'settings' | 'open' | 'visible'>,
  closed: readonly Entity[]) {
  const entities = new Set([...open, ...closed])
  const finished = new Set(closed)
  let total: number | undefined
  const costs = new Map<string, number>()
  const delivery = new Map<Milestone, Set<Entity>>(milestones.map((name) => [name, new Set()]))
  let intake = 0
  let intakeModel: string | undefined
  const latest: TimedEvent[] = []
  for (const row of visible) {
    const type = eventType(row, settings)
    if (activityType(row.event.data.type) || ['host', 'quota', 'plan', 'attention'].includes(text(row.event.data.type) ?? '')) continue
    latest.push(row)
    const entity = model.entityForEvent(row.event)
    const usage = isUsage(row, settings)
    if (entity && !usage) {
      entities.add(entity)
      if (type && settings.entity.done.has(type) && entity.closed?.at === row.at) finished.add(entity)
    }
    const milestone = milestoneOf(row, settings)
    if (entity && milestone) delivery.get(milestone)?.add(entity)
    if (!usage) continue
    const kind = eventKind(row)!
    if (kind === 'intake') {
      intake++
      intakeModel = text(row.event.data.model) ?? intakeModel
    }
    const amount = costOf(row)
    if (amount === undefined) continue
    total = (total ?? 0) + amount
    costs.set(kind, (costs.get(kind) ?? 0) + amount)
  }
  const stages = new Set(settings.entity.stages.flatMap(({ on }) => on))
  const tasks = [...entities]
    .map((entity) => taskFrom(entity, model, settings, stages))
    .filter((task) => task.entity.current || task.entity.closed || waits.has(task.type ?? '') || workTypes.has(task.type ?? ''))
    .sort((a, b) => (b.latestWork?.at ?? 0) - (a.latestWork?.at ?? 0))
  return {
    tasks, total, finished, intake, intakeModel, delivery, recent: latest.slice(-30).reverse(),
    costs: [...costs].sort((a, b) => b[1] - a[1]),
  }
}

export function taskIssues(tasks: readonly Task[], finished: ReadonlySet<Entity>, end: number, staleAfterMinutes: number) {
  return tasks.filter(({ entity, failed, failure, type, stalledAt }) => {
    if (entity.closed) return finished.has(entity) && (failed || entity.expired || failure.blocked)
    return failure.blocked || type === 'interrupted'
      || (stalledAt !== undefined && end - stalledAt >= staleAfterMinutes * minute)
  })
}

export function workbenchMetrics(tasks: readonly Task[], total: number | undefined, finished: ReadonlySet<Entity>) {
  const closed = tasks.filter(({ entity }) => finished.has(entity))
  const successes = closed.filter(({ entity }) => entity.closed?.outcome === 'succeeded').length
  const failures = closed.filter(({ entity, failed }) => entity.closed?.outcome !== 'succeeded'
    && (failed || entity.closed?.outcome === 'lost')).length
  return {
    running: tasks.filter(({ status }) => status === 'run').length,
    waiting: tasks.filter(({ status }) => status === 'wait').length,
    successRate: successes + failures ? successes / (successes + failures) : undefined,
    median: durationStats(closed.flatMap(({ duration }) => duration === undefined ? [] : [duration])).median,
    total,
    perSuccess: successes && total !== undefined ? total / successes : undefined,
  }
}

export function filterTasks(tasks: readonly Task[], filter: TaskFilter, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return tasks.filter((task) => (filter === 'all' || task.status === filter)
    && words.every((word) => [task.title, task.repo, task.entity.id].some((value) => value?.toLowerCase().includes(word))))
}

export function groupTasks(tasks: readonly Task[]) {
  const groups = new Map<string, Map<string, Task[]>>()
  for (const task of tasks) {
    const repo = task.repo ?? ''
    const slash = repo.indexOf('/')
    const owner = slash > 0 ? repo.slice(0, slash) : ''
    if (!groups.has(owner)) groups.set(owner, new Map())
    const repos = groups.get(owner)!
    if (!repos.has(repo)) repos.set(repo, [])
    repos.get(repo)!.push(task)
  }
  return groups
}

export function latestTelemetry(events: readonly TimedEvent[]) {
  const latest: Partial<Record<'host' | 'quota', TimedEvent>> = {}
  for (const row of events) {
    const { data } = row.event
    if (data.type !== 'host' && data.type !== 'quota') continue
    const at = asTime(data.at) ?? row.at
    if (at >= (latest[data.type]?.at ?? -Infinity)) latest[data.type] = { event: row.event, at }
  }
  return {
    host: latest.host && parseHost(latest.host),
    quota: latest.quota && parseQuota(latest.quota),
  }
}

function capacity(value: unknown, part: 'used' | 'free') {
  const data = record(value)
  const amount = nonNegative(data[part])
  const total = nonNegative(data.total)
  return {
    amount, total,
    ratio: amount !== undefined && total && amount <= total ? (part === 'free' ? 1 - amount / total : amount / total) : undefined,
  }
}

function parseHost({ at, event: { data } }: TimedEvent) {
  const top = record(data.top)
  return {
    at,
    cpu: percent(data.cpu),
    cores: array(data.cores).map(percent),
    processes: integer(data.processes),
    running: integer(data.running),
    uptime: nonNegative(data.uptime),
    procs: array(data.procs).flatMap((proc) => {
      const fields = record(proc)
      const pid = integer(fields.pid)
      const command = text(fields.command)
      return pid && command ? [{ pid, command, cpu: nonNegative(fields.cpu), mem: percent(fields.mem),
        seconds: nonNegative(fields.seconds), task: text(fields.task) }] : []
    }),
    load: array(data.load).slice(0, 3).map(nonNegative),
    mem: capacity(data.mem, 'used'),
    swap: capacity(data.swap, 'used'),
    disks: array(data.disks).flatMap((disk) => {
      const entry = record(disk)
      const name = text(entry.name)
      return name ? [{ name, ...capacity(entry, 'free') }] : []
    }),
    top: { command: text(top.command), cpu: nonNegative(top.cpu) },
  }
}

function parseQuota({ at, event: { data } }: TimedEvent) {
  return {
    at,
    providers: array(data.providers).flatMap((provider) => {
      const entry = record(provider)
      const rawName = text(entry.name)
      if (!rawName) return []
      const name = /^agy$/i.test(rawName) ? 'Antigravity' : rawName
      const windows = array(entry.windows).flatMap((window) => {
        const data = record(window)
        const name = text(data.name)
        return name ? [{ name, usedPercent: numericValue(data.usedPercent), resetsAt: text(data.resetsAt) }] : []
      })
      const share = percent(entry.share)
      const model = text(entry.model)
      const running = integer(entry.running)
      return [{ name, windows, ...share !== undefined && { share }, ...model && { model },
        ...entry.paused === true && { paused: true }, ...running !== undefined && { running } }]
    }),
  }
}
