import { requestFits } from '../../attachments'
import { distinct, label, list, object, revision, uint } from '../review/guards'

export const stages = ['review', 'work', 'test', 'develop', 'main', 'deploy'] as const
export type Stage = typeof stages[number]
export const kinds = ['pr', 'bug', 'deps', 'docs', 'test', 'refactor', 'other'] as const
export const units = ['hour', 'day', 'week'] as const
const outcomes = ['done', 'failed', 'waiting', 'unchanged'] as const
const operations = ['save', 'run', 'accept', 'dismiss'] as const
export type Kind = typeof kinds[number]
export type Outcome = typeof outcomes[number]
export type Frequency = { every: number; unit: typeof units[number]; time?: string; days?: number[] }
export type Details = { model?: string; max?: number; floor?: number; note?: string }
type Result = { next?: string; live?: Stage; last?: { state: Outcome; text: string }; runs?: Outcome[] }
/** Repositories are indexes into `repos`. A listed project is covered unless `on` is false. */
export type Project = Result & { repo: number; on?: boolean; frequency?: Frequency; goal?: Stage; details?: Details }
export type Job = Result & {
  id: string; kind: Kind; name: string; on: boolean; custom?: boolean
  frequency: Frequency; goal: Stage; projects: Project[]
}
export type Proposal = {
  id: string; kind: Kind; name: string; repo: number; reason: string; total: string; series: number[]
  events?: { at: string; text: string }[]
} & ({ frequency: Frequency; goal: Stage } | { stop: string })
export type ScheduleRecord = {
  rev: number; commands: string[]; timeZone: string; repos: string[]; custom?: number[]; models?: string[]
  /** The furthest stage this bot may reach without a person. */
  limit?: Stage
  jobs: Job[]; proposals?: Proposal[]
}

export const rank = (stage: Stage) => stages.indexOf(stage)
/** Reaching these stages needs an explicit approval. */
export const guarded = (stage: Stage) => rank(stage) > rank('develop')

const includes = (values: readonly unknown[], item: unknown) => values.includes(item)
const optional = (v: unknown, valid: (v: unknown) => boolean) => v === undefined || valid(v)
const flag = (v: unknown) => typeof v === 'boolean'
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_-]{1,64}$/i.test(v)
const repoName = (v: unknown) => typeof v === 'string' && v.length <= 140 && /^[\w.-]+\/[\w.-]+$/.test(v)
const stage = (v: unknown): v is Stage => includes(stages, v)
const instant = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) && Number.isFinite(Date.parse(v))
const unique = (values: unknown[]) => new Set(values).size === values.length
const within = (v: unknown, min: number, max: number) => uint(v, max) && v >= min
function zone(v: unknown) {
  if (typeof v !== 'string' || !/^[A-Za-z][\w+/-]{0,63}$/.test(v)) return false
  try { return !!new Intl.DateTimeFormat('en', { timeZone: v }) } catch { return false }
}

export function isFrequency(v: unknown): v is Frequency {
  if (!object(v, 'every unit time days') || !within(v.every, 1, 99) || !includes(units, v.unit)) return false
  const timed = typeof v.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.time)
  if (v.unit === 'hour') return v.time === undefined && v.days === undefined
  if (v.unit === 'day') return timed && v.days === undefined
  return timed && list(v.days, 7, day => within(day, 1, 7)) && v.days.length > 0 && unique(v.days)
}
export function isDetails(v: unknown): v is Details {
  return object(v, 'model max floor note') && optional(v.model, m => label(m, 80)) && optional(v.max, n => within(n, 1, 99))
    && optional(v.floor, n => uint(n, 100)) && optional(v.note, n => label(n, 500))
}
const result = (v: Record<string, unknown>) => optional(v.next, instant) && optional(v.live, stage)
  && optional(v.last, last => object(last, 'state text') && includes(outcomes, last.state) && label(last.text, 80))
  && optional(v.runs, runs => list(runs, 10, run => includes(outcomes, run)))

export function parseSchedule(r: unknown): ScheduleRecord | undefined {
  if (!object(r, 'rev commands timeZone repos custom models limit jobs proposals') || !revision(r.rev)
    || !distinct(r.commands, operations.length, c => includes(operations, c)) || !zone(r.timeZone)
    || !distinct(r.repos, 64, repoName) || !optional(r.limit, stage)
    || !optional(r.models, m => distinct(m, 32, name => label(name, 80)))) return
  const count = r.repos.length
  const repo = (v: unknown) => uint(v) && v < count
  if (!optional(r.custom, c => list(c, 64, repo) && unique(c))
    || !list(r.jobs, 16, job => object(job, 'id kind name on custom frequency goal projects next live last runs')
      && id(job.id) && includes(kinds, job.kind) && label(job.name, 80) && flag(job.on) && optional(job.custom, flag)
      && isFrequency(job.frequency) && stage(job.goal) && result(job)
      && list(job.projects, 64, p => object(p, 'repo on frequency goal details next live last runs') && repo(p.repo)
        && optional(p.on, flag) && optional(p.frequency, isFrequency) && optional(p.goal, stage)
        && optional(p.details, isDetails) && result(p))
      && unique((job.projects as Project[]).map(p => p.repo)))) return
  const jobs = r.jobs as Job[]
  if (!unique(jobs.map(job => job.id))) return
  if (!optional(r.proposals, proposals => list(proposals, 16, p =>
    object(p, 'id kind name repo reason total series events frequency goal stop') && id(p.id) && includes(kinds, p.kind)
    && label(p.name, 80) && repo(p.repo) && label(p.reason, 120) && label(p.total, 40)
    && list(p.series, 14, n => uint(n, 9999)) && p.series.length === 14
    && optional(p.events, e => list(e, 5, row => object(row, 'at text') && instant(row.at) && label(row.text, 120)))
    && (p.stop !== undefined ? p.frequency === undefined && p.goal === undefined && jobs.some(job => job.id === p.stop)
      // A suggestion alone never reaches a stage that needs approval.
      : isFrequency(p.frequency) && stage(p.goal) && !guarded(p.goal)))
    && unique((proposals as Proposal[]).map(p => p.id)))) return
  return r as ScheduleRecord
}

/** What applies to one project, or to all of them when `repo` is undefined. */
export function effective(record: ScheduleRecord, job: Job, repo?: number) {
  const project = repo === undefined ? undefined : job.projects.find(p => p.repo === repo)
  const active = job.projects.filter(p => p.on !== false).length
  const result: Result = repo === undefined ? job : project ?? {}
  return {
    on: job.on && (repo === undefined ? active > 0 : !!project && project.on !== false),
    frequency: project?.frequency ?? job.frequency, goal: project?.goal ?? job.goal,
    details: project?.details ?? {}, active, next: result.next, live: result.live, last: result.last, runs: result.runs ?? [],
    own: repo === undefined ? !!job.custom : !!(project?.frequency || project?.goal || project?.details),
    detailed: repo !== undefined && !!record.custom?.includes(repo),
  }
}
export const hasOwn = (record: ScheduleRecord, repo?: number) => (repo !== undefined && !!record.custom?.includes(repo))
  || record.jobs.some(job => effective(record, job, repo).own)

/** `repo` limits a change to one project. Null returns a value to automatic. */
export type Change = { repo: string; mode: 'auto' | 'custom' } | {
  job: string; repo?: string; on?: boolean; frequency?: Frequency | null; goal?: Stage | null; details?: Details | null
  approved?: true
}
export type Operation = { op: 'save'; changes: Change[] } | { op: 'run'; job: string; repo?: string; changes?: Change[] }
  | { op: 'accept'; id: string } | { op: 'dismiss'; id: string }

/** The furthest guarded stage these changes would newly allow. The bot makes the same check. */
export function needsApproval(record: ScheduleRecord, changes: readonly Change[]): Stage | undefined {
  let highest: Stage | undefined
  for (const change of changes) {
    if (!('job' in change) || change.goal === undefined) continue
    const job = record.jobs.find(({ id }) => id === change.job)
    if (!job) continue
    const repo = change.repo === undefined ? undefined : record.repos.indexOf(change.repo)
    // The automatic goal of a whole job never passes develop.
    const goal = change.goal ?? (repo === undefined ? 'develop' : job.goal)
    if (guarded(goal) && rank(goal) > rank(effective(record, job, repo).goal)
      && (!highest || rank(goal) > rank(highest))) highest = goal
  }
  return highest
}

function validChange(record: ScheduleRecord, change: Change) {
  if (change.repo !== undefined && !record.repos.includes(change.repo)) return false
  if ('mode' in change) return change.mode === 'auto' || change.mode === 'custom'
  const { frequency, goal, details, on } = change
  return record.jobs.some(({ id }) => id === change.job)
    && [frequency, goal, details, on].some(value => value !== undefined)
    && (!frequency || isFrequency(frequency)) && (!goal || rank(goal) <= rank(record.limit ?? 'deploy'))
    && (!details || (change.repo !== undefined && isDetails(details)))
}

export function scheduleCommand(record: ScheduleRecord | undefined, action: Operation) {
  if (!record?.commands.includes(action.op)) return
  if (action.op === 'accept' || action.op === 'dismiss') {
    if (!record.proposals?.some(({ id }) => id === action.id)) return
  } else {
    const { changes } = action
    if (action.op === 'save' ? !changes?.length : changes && !record.commands.includes('save')) return
    if (action.op === 'run' && (!record.jobs.some(({ id }) => id === action.job)
      || (action.repo !== undefined && !record.repos.includes(action.repo)))) return
    if (changes?.some(change => !validChange(record, change))
      || needsApproval(record, changes?.filter(change => 'job' in change && !change.approved) ?? [])) return
  }
  const { op, ...rest } = action
  const payload = JSON.stringify({ tcSchedule: 1, op, rev: record.rev, ...rest })
  return [...payload].length <= 4000 && requestFits(payload, []) ? payload : undefined
}

function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const next = { ...value }
  for (const key of keys) delete next[key]
  return next
}

/** The record as it will look once the bot accepts the action, for the demo and while waiting for the bot.
    Only the demo knows the `automatic` values that a reset returns to. */
export function applySchedule(record: ScheduleRecord, action: Operation, automatic: readonly Job[] = []): ScheduleRecord {
  if (action.op === 'dismiss' || action.op === 'accept') {
    const proposal = record.proposals?.find(({ id }) => id === action.id)
    const next = { ...record, proposals: record.proposals?.filter(({ id }) => id !== action.id) }
    if (!proposal || action.op === 'dismiss') return next
    if ('stop' in proposal) return applyChange(next, { job: proposal.stop, repo: record.repos[proposal.repo], on: false })
    const { id, kind, name, frequency, goal, repo } = proposal
    // A proposal for an existing job changes how often it runs for that project.
    if (record.jobs.some(job => job.id === id)) return applyChange(next, { job: id, repo: record.repos[repo], on: true, frequency })
    return { ...next, jobs: [...record.jobs, { id, kind, name, on: true, frequency, goal, projects: [{ repo }] }] }
  }
  return (action.changes ?? []).reduce((record, change) => applyChange(record, change, automatic), record)
}

function applyChange(record: ScheduleRecord, change: Change, automatic: readonly Job[] = []): ScheduleRecord {
  const repo = change.repo === undefined ? undefined : record.repos.indexOf(change.repo)
  if ('mode' in change) {
    const custom = record.custom?.filter(index => index !== repo) ?? []
    return { ...record, custom: change.mode === 'custom' && repo !== undefined ? [...custom, repo] : custom }
  }
  return { ...record, jobs: record.jobs.map(job => {
    if (job.id !== change.job) return job
    const { on, frequency, goal } = change
    if (repo === undefined) {
      let next = { ...job, ...frequency && { frequency, custom: true }, ...goal && { goal, custom: true } }
      const auto = automatic.find(({ id }) => id === job.id)
      if (frequency === null) next = { ...next, custom: false, frequency: auto?.frequency ?? job.frequency }
      if (goal === null) next = { ...next, custom: false, goal: auto?.goal ?? 'develop' }
      // The next runs of the job and of every project that follows it are unknown now.
      if (frequency !== undefined) next = { ...omit(next, 'next'), projects: job.projects.map(p => p.frequency ? p : omit(p, 'next') as Project) }
      if (on === undefined) return next
      // Turning on a job that covers nothing covers every project.
      const covered = job.projects.some(p => p.on !== false)
      return { ...next, on, projects: on && !covered
        ? record.repos.map((_, repo) => ({ ...job.projects.find(p => p.repo === repo), repo, on: true })) : next.projects }
    }
    const old = job.projects.find(p => p.repo === repo)
    let project: Project = { ...old, repo, ...!old && { on: false } }
    if (on !== undefined) project.on = on
    for (const key of ['frequency', 'goal', 'details'] as const) {
      const value = change[key]
      if (value === null) project = omit(project, key) as Project
      else if (value) Object.assign(project, { [key]: value })
    }
    if (frequency !== undefined) project = omit(project, 'next') as Project
    const others = job.projects.filter(p => p.repo !== repo)
    // Turning on a stopped job from one project starts it there only.
    return { ...job, on: job.on || !!on,
      projects: [...on && !job.on ? others.map(p => ({ ...p, on: false })) : others, project] }
  }) }
}
