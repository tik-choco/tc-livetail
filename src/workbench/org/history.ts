import type { ActivityHistory } from '../../hooks/useActivityHistory'
import type { TimedEvent } from '../../entities'
import type { ActivityStore } from '../activity'
import { costOf, eventType, isUsage, milestoneOf, text, workbenchData, workbenchMetrics, type Task, type WorkbenchFrame } from '../data'

export const roles = ['intake', 'lead', 'worker', 'guru', 'develop'] as const
export type Role = typeof roles[number]
export type Occurrence = { at: number; task: Task; detail: string; role: Role }
export type Problem = { key: string; name: string; events: Occurrence[] }
const day = 86_400_000
const week = day * 7

export function groupIssues(tasks: readonly Task[], activity: ActivityStore, start = -Infinity, end = Infinity, history?: ActivityHistory) {
  const groups = new Map<string, Problem>()
  function add(kind: string, name: string, event: Occurrence) {
    if (event.at < start || event.at > end) return
    const key = kind + ':' + name
    let group = groups.get(key)
    if (!group) groups.set(key, group = { name, key, events: [] })
    group.events.push(event)
  }
  for (const source of tasks) {
    const task = activity.titled(source)
    const { entity, failure, runId } = task
    const lost = entity.expired || entity.closed?.outcome === 'lost'
    const at = entity.closed?.at ?? task.latestWork?.at
    if (at !== undefined && (task.failed || failure.blocked || lost)) {
      const role = task.stage === 'verifying' ? 'guru' : task.stage === 'develop' ? 'develop' : 'lead'
      add('task', failure.label || (lost ? 'lost' : failure.blocked ? 'blocked' : 'failed'),
        { task, at, role, detail: task.title })
    }
    for (const worker of activity.workersFor(runId)) {
      if (worker.state === 'failed') add('worker', worker.backend ?? 'worker',
        { task, at: worker.at, detail: worker.title ?? worker.id, role: 'worker' })
    }
    // A failed check is normal while editing. It is a problem only if the run neither succeeded
    // nor passed a later check of the same kind.
    if (entity.closed?.outcome === 'succeeded' || history?.status(runId, 'step')) continue
    const passed = new Set<string>()
    for (const step of activity.stepsFor(runId)) { // Newest first
      // A step belongs to the run. It carries no worker ID.
      // Searches and ad hoc commands often exit nonzero while exploring.
      if (step.state === 'done') passed.add(step.kind)
      if (step.state === 'failed' && !passed.has(step.kind) && ['test', 'build', 'lint'].includes(step.kind)) add('step', step.kind,
        { task, at: step.at, detail: step.detail ?? step.kind, role: 'lead' })
    }
  }
  for (const g of groups.values()) g.events.sort((a, b) => b.at - a.at)
  return [...groups.values()].sort((a, b) => b.events.length - a.events.length || b.events[0].at - a.events[0].at)
}

export function observed(tasks: readonly Task[], rows: readonly TimedEvent[], settings: WorkbenchFrame['settings'], activity: ActivityStore) {
  const counts = new Map<Role, Set<string>>()
  const models = new Map<Role, Set<string>>()
  const runs = new Map<string, Set<string>>()
  const workers = new Map<string, number>()
  function add(role: Role, id: string, model?: string) {
    if (!counts.has(role)) counts.set(role, new Set())
    counts.get(role)!.add(id)
    if (!model) return
    if (!models.has(role)) models.set(role, new Set())
    models.get(role)!.add(model)
    if (!runs.has(model)) runs.set(model, new Set())
    runs.get(model)!.add(id)
  }
  for (const task of tasks) {
    add('lead', task.runId, task.model)
    for (const worker of activity.workersFor(task.runId)) {
      add('worker', JSON.stringify([task.runId, worker.id]), worker.model)
      const agent = worker.backend ?? worker.model ?? 'worker'
      workers.set(agent, (workers.get(agent) ?? 0) + 1)
    }
  }
  for (const row of rows) {
    const data = row.event.data
    const id = text(data.task)
    const model = text(data.model)
    if (isUsage(row, settings)) {
      const key = id ?? 'usage:' + row.at + ':' + data.kind
      if (data.kind === 'intake') add('intake', key, model)
      else if (data.kind === 'guru') add('guru', key, model)
      else if (id && model) add('lead', id, model)
    } else if (id) {
      if (eventType(row, settings) === 'checking') add('guru', id)
      if (milestoneOf(row, settings) === 'develop') add('develop', id)
    }
  }
  return { counts, models, runs, workers }
}
export type Observed = ReturnType<typeof observed>

// Rolling UTC intervals end at the frame clock. A missing day is never a zero.
export function historyFor(frame: WorkbenchFrame) {
  const { end, series, settings, model } = frame
  const rows = series.between(-Infinity, end)
  const first = rows.find(r => (model.entityForEvent(r.event) || isUsage(r, settings)))?.at
  const start = Math.max(first ?? end, end - week + 1)
  const visible = series.between(start, end)
  const { tasks } = workbenchData({ ...frame, visible }, model.closed.between(start, end))
  // Bucket once so daily charts don't rebuild every task or evict the live series windows.
  const buckets = Array.from({ length: 7 }, (_, i) => ({
    to: end - (6 - i) * day, list: [] as Task[], total: undefined as number | undefined,
  }))
  const bucket = (at: number) => buckets[6 - Math.floor((end - at) / day)]
  const closed = tasks.filter(t => t.entity.closed && t.entity.closed.at >= start && t.entity.closed.at <= end)
  for (const task of closed) bucket(task.entity.closed!.at).list.push(task)
  let cost: number | undefined
  for (const row of visible) {
    const amount = costOf(row)
    if (amount === undefined || !isUsage(row, settings)) continue
    const b = bucket(row.at)
    b.total = (b.total ?? 0) + amount
    cost = (cost ?? 0) + amount
  }
  function metrics(list: Task[], total?: number) {
    const { successRate, median, perSuccess } = workbenchMetrics(list, total, new Set(list.map(t => t.entity)))
    const complete = list.filter(t => t.entity.closed?.outcome === 'succeeded').length
    return { successRate, median, perSuccess, complete }
  }
  const current = first !== undefined ? metrics(closed, cost) : undefined
  let previous
  if (first !== undefined && first <= end - 2 * week) {
    const from = end - 2 * week + 1
    const to = end - week
    const finished = model.closed.between(from, to)
    const data = workbenchData({ model, settings, open: [], visible: series.between(from, to) }, finished)
    previous = metrics(data.tasks.filter(t => data.finished.has(t.entity)), data.total)
  }
  const days = buckets.filter(b => first !== undefined && first <= b.to - day)
    .map(b => ({ to: b.to, values: metrics(b.list, b.total) }))
  return { tasks, visible, start, end, current, previous, days }
}
export type History = ReturnType<typeof historyFor>

export function issueDays(problem: Problem, history: History) {
  const { start, end } = history
  return Array.from({ length: 7 }, (_, index) => end - (6 - index) * day)
    .filter(to => to >= start)
    .map(to => ({ to, value: problem.events.filter(e => e.at > to - day && e.at <= to).length }))
}
