import { requestFits } from '../attachments'
import type { Event } from '../protocol'
import { asTime } from '../view'

export const planLimits = { title: 160, text: 160, discussion: 2000, longDiscussion: 30_000, unit: 20, source: 200,
  goal: 500, done: 500, objectives: 30, krs: 10, epics: 100, tasks: 300, chats: 330 }
export const discussionTimeout = 10 * 60_000
export const epicStatuses = ['todo', 'doing', 'review', 'done'] as const
export const taskKinds = ['investigate', 'implement'] as const
const taskStates = ['todo', 'starting', 'started', 'review', 'done'] as const
export const askCategories = ['publish', 'release', 'cost', 'access', 'safety', 'privacy', 'destructive', 'external', 'owner'] as const
export type TaskAsk = { reason: string; category: typeof askCategories[number]; options?: readonly ReplyOption[] }
export type TaskEvaluation = { evidence: string; met: boolean; run: string
  remaining: readonly { title: string; goal: string; done: string }[] }
export const answerTextLimit = 500
const waitingTitle = '判断待ち: '
export const isWaitingTitle = (title: string) => title.startsWith(waitingTitle)
export const askTitle = (title: string) => isWaitingTitle(title) ? title.slice(waitingTitle.length) : title
const chatStates = ['pending', 'ready', 'applied', 'dismissed', 'failed'] as const
export type KrFields = { text: string; base: number; cur?: number | null; target: number; unit: string; source: string }
export type EpicFields = { title: string; objective: string; from: string; to: string; status: typeof epicStatuses[number] }
type Revision = { rev: number }
export type Kr = KrFields & { id: string }
export type Objective = Revision & { kind: 'objective'; id: string; title: string; krs: Kr[] }
export type Epic = Revision & { kind: 'epic'; id: string; tasks: string[]; canLink?: true } & EpicFields
export type TaskFields = { epic: string; repo: string; title: string; goal: string; done: string; kind: typeof taskKinds[number] }
export type TaskDefinition = Revision & Omit<TaskFields, 'kind'> & {
  kind: 'task'; id: string; taskKind: TaskFields['kind']; state: typeof taskStates[number]; run: string; error: string; ask?: TaskAsk; evaluation?: TaskEvaluation
}
// The other parts of a split task record may carry nothing but the evaluation.
type TaskFragment = Revision & { kind: 'task'; id: string; fragment: true; evaluation?: TaskEvaluation }
export type ReplyOption = { label: string; text: string }
export type Chat = Revision & { kind: 'chat'; id: string; at: number; objective: string; text: string; reply: string
  state: typeof chatStates[number]; auto: boolean; ops: Proposal[]; thread: string; draft: boolean; refs: string[]
  options?: readonly ReplyOption[] }
type Index = Revision & { kind: 'index'; objectives: string[]; epics: string[]; chats: string[]; tasks?: string[]; files?: true; long?: true; answers?: true }
type Item = Objective | Epic | Chat | TaskDefinition
type RecordPart = Index | Exclude<Item, Chat> | (Chat & { legacy?: true }) | TaskFragment
type Id = { id: string }

export type PlanCommand = Id & (
  | { op: 'addObjective' | 'editObjective'; title: string }
  | { op: 'removeObjective' | 'removeEpic' | 'dismiss' | 'removeThread' | 'removeTask' | 'startTask' }
  | { op: 'apply'; only?: string[] }
  | ({ op: 'addKr'; objective: string } & KrFields)
  | ({ op: 'editKr'; objective: string } & Partial<KrFields>)
  | { op: 'removeKr'; objective: string }
  | ({ op: 'addEpic' } & EpicFields)
  | ({ op: 'editEpic' } & Partial<EpicFields>)
  | { op: 'linkTask' | 'unlinkTask'; task: string }
  | { op: 'ask'; objective?: string; text: string; auto: boolean; thread?: string; draft?: boolean }
  | ({ op: 'addTask' } & TaskFields)
  | ({ op: 'editTask' } & Partial<TaskFields>)
  | { op: 'answerTask'; choice: 'approve' | 'decline'; text?: string }
)
const proposalOps = ['addObjective', 'editObjective', 'addKr', 'editKr', 'addEpic', 'editEpic', 'addTask', 'editTask'] as const
export type Proposal = Extract<PlanCommand, { op: typeof proposalOps[number] }>

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
export const runId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(value)
const objectiveId = (value: unknown): value is string => value === '' || id(value)
const repoName = (value: unknown): value is string => typeof value === 'string'
  && /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(value)
  && value.split('/').every((part) => part !== '.' && part !== '..')
function fileRef(value: unknown): value is string {
  if (!planText(value, 200)) return false
  const split = value.indexOf(': ')
  if (split < 0 || !repoName(value.slice(0, split))) return false
  const path = value.slice(split + 2)
  return path !== '~' && !/[\\\r\n\0]/.test(path) && path.split('/').every((part) => part && part !== '.' && part !== '..')
}
export const planText = (value: unknown, max: number, blank = false): value is string =>
  typeof value === 'string' && value.length <= max * 2 && (blank || !!value.trim()) && [...value].length <= max
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const status = (value: unknown): value is Epic['status'] => epicStatuses.some((entry) => entry === value)

function planTime(value: unknown) {
  if (typeof value !== 'string') return
  const at = asTime(value)
  if (at === undefined || Number(value.slice(11, 13)) >= 24) return
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  return day <= new Date(Date.UTC(year < 100 ? year + 400 : year, month, 0)).getUTCDate() ? at : undefined
}

export function quarterOf(date: Date) {
  return date.getFullYear() * 4 + Math.floor(date.getMonth() / 3)
}

export function quarterNumber(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9]{4}Q[1-4]$/.test(value)) return undefined
  return Number(value.slice(0, 4)) * 4 + Number(value.slice(-1)) - 1
}

export function quarterKey(quarter: number) {
  return `${String(Math.floor(quarter / 4)).padStart(4, '0')}Q${quarter % 4 + 1}`
}

export function quarterSpan(from: string, to: string, start: number) {
  const first = quarterNumber(from)
  const last = quarterNumber(to)
  if (first === undefined || last === undefined || first > last || last < start || first > start + 3) return
  return { column: Math.max(first - start, 0) + 2, end: Math.min(last - start, 3) + 3 }
}

// Marks what the AI changed within the last day, so the label does not outlive its use.
export function updatedByAi(chats: readonly Chat[], now = Date.now()) {
  const updated = new Map<string, Set<string>>()
  for (const { state, at, ops } of chats) {
    if (state !== 'applied' || now - at >= 24 * 60 * 60_000) continue
    for (const op of ops) {
      if (op.op === 'addObjective' || op.op === 'editObjective') {
        if (!updated.has(op.id)) updated.set(op.id, new Set())
      } else if (op.op === 'addKr' || op.op === 'editKr') {
        const krs = updated.get(op.objective) ?? new Set()
        krs.add(op.id)
        updated.set(op.objective, krs)
      }
    }
  }
  return updated
}

export function krProgress({ base, cur, target }: KrFields) {
  if (cur == null) return
  if (target === base) return cur >= target ? 1 : 0
  const delta = target - base
  const distance = cur - base
  // Halving the operands keeps extreme finite values from overflowing.
  const ratio = Number.isFinite(delta) && Number.isFinite(distance)
    ? distance / delta : (cur / 2 - base / 2) / (target / 2 - base / 2)
  return Math.max(0, Math.min(1, ratio))
}

export function objectiveProgress({ krs }: Objective) {
  let total = 0
  let measured = 0
  for (const kr of krs) {
    const progress = krProgress(kr)
    if (progress !== undefined) {
      total += progress
      measured++
    }
  }
  return measured ? total / measured : undefined
}

const fields = {
  title: (value: unknown) => planText(value, planLimits.title),
  text: (value: unknown) => planText(value, planLimits.text),
  base: finite, cur: (value: unknown) => value === null || finite(value), target: finite,
  unit: (value: unknown) => planText(value, planLimits.unit, true),
  source: (value: unknown) => planText(value, planLimits.source, true),
  objective: objectiveId,
  from: (value: unknown) => quarterNumber(value) !== undefined,
  to: (value: unknown) => quarterNumber(value) !== undefined,
  status, task: runId,
  auto: (value: unknown) => typeof value === 'boolean',
  draft: (value: unknown) => typeof value === 'boolean',
  thread: id, epic: objectiveId, repo: repoName,
  goal: (value: unknown) => planText(value, planLimits.goal),
  done: (value: unknown) => planText(value, planLimits.done),
  kind: (value: unknown) => taskKinds.some((kind) => kind === value),
  choice: (value: unknown) => value === 'approve' || value === 'decline',
  only: (value: unknown) => Array.isArray(value) && value.length <= 100 && value.every(id),
}
type Field = keyof typeof fields
const requiredKrKeys = ['text', 'base', 'target', 'unit', 'source'] as const
const commandLimit = 4_000
const maxAskParts = 9
const krKeys = [...requiredKrKeys, 'cur'] as const
const epicKeys = ['title', 'objective', 'from', 'to', 'status'] as const
const taskKeys = ['epic', 'repo', 'title', 'goal', 'done', 'kind'] as const
const schemas: Record<PlanCommand['op'], { required: readonly Field[]; optional?: readonly Field[] }> = {
  addObjective: { required: ['title'] },
  editObjective: { required: ['title'] },
  removeObjective: { required: [] },
  addKr: { required: ['objective', ...requiredKrKeys], optional: ['cur'] },
  editKr: { required: ['objective'], optional: krKeys },
  removeKr: { required: ['objective'] },
  addEpic: { required: epicKeys },
  editEpic: { required: [], optional: epicKeys },
  removeEpic: { required: [] },
  linkTask: { required: ['task'] },
  unlinkTask: { required: ['task'] },
  ask: { required: ['text', 'auto'], optional: ['objective', 'thread', 'draft'] },
  removeThread: { required: [] },
  apply: { required: [], optional: ['only'] },
  dismiss: { required: [] },
  addTask: { required: taskKeys },
  editTask: { required: [], optional: taskKeys },
  removeTask: { required: [] },
  startTask: { required: [] },
  answerTask: { required: ['choice'], optional: ['text'] },
}

function validCommand(value: Record<string, unknown>, textLimit = planLimits.discussion) {
  const { op } = value
  if (!id(value.id) || typeof op !== 'string' || !Object.hasOwn(schemas, op)) return false
  const { required, optional = [] } = schemas[op as PlanCommand['op']]
  const keys = [...required, ...optional]
  if (!required.every((key) => Object.hasOwn(value, key))
    || !Object.keys(value).every((key) => key === 'op' || key === 'id' || keys.includes(key as Field))
    || !keys.every((key) => !Object.hasOwn(value, key) || (key === 'text' && op === 'ask' && id(value.thread)
      ? planText(value.text, textLimit) : key === 'text' && op === 'answerTask'
        ? planText(value.text, answerTextLimit) : fields[key](value[key])))) return false
  if (op.endsWith('Kr') && !id(value.objective)) return false
  if (op === 'editKr' || op === 'editEpic' || op === 'editTask') {
    if (!optional.some((key) => Object.hasOwn(value, key))) return false
  }
  return typeof value.from !== 'string' || typeof value.to !== 'string' || value.from <= value.to
}

export function encodePlanCommand(command: PlanCommand) {
  if (!validCommand(command)) return
  const payload = JSON.stringify({ tcPlan: 1, ...command })
  return [...payload].length <= commandLimit ? payload : undefined
}

// Splits a long threaded question into self-contained commands. The Bot joins
// their text in order. Every part leaves room for the attachment metadata.
export function encodeLongAsk(command: Extract<PlanCommand, { op: 'ask' }>, files: readonly File[] = []) {
  if (!command.thread || !validCommand(command, planLimits.longDiscussion)) return []
  const fits = (payload: string) => [...payload].length <= commandLimit && requestFits(payload, files)
  const whole = JSON.stringify({ tcPlan: 1, ...command })
  if (fits(whole)) return [whole]
  const encode = (text: string, part: number, parts: number) => JSON.stringify({ tcPlan: 1, ...command, text, part, parts })
  const pieces: string[] = []
  const chars = [...command.text]
  for (let start = 0; start < chars.length;) {
    if (pieces.length === maxAskParts) return []
    let lo = 0
    let hi = Math.min(commandLimit, chars.length - start)
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (fits(encode(chars.slice(start, start + mid).join(''), maxAskParts, maxAskParts))) lo = mid
      else hi = mid - 1
    }
    if (!lo) return []
    pieces.push(chars.slice(start, start += lo).join(''))
  }
  return pieces.map((text, index) => encode(text, index + 1, pieces.length))
}

function entries<T>(value: unknown, limit: number, parse: (item: unknown) => T | undefined) {
  if (!Array.isArray(value)) return
  return value.slice(0, limit).flatMap((item) => {
    const result = parse(item)
    return result === undefined ? [] : [result]
  })
}

const replyOptionLimit = 4

export function parseReplyOptions(value: unknown, context: 'message' | 'plan') {
  const options = entries(value, replyOptionLimit, (item) => {
    const option = record(item)
    if (!option || !planText(option.label, 40) || !planText(option.text, 500)) return
    if (context === 'message' && option.text.trimStart().startsWith('{"tcPlan"')) return
    return { label: option.label, text: option.text }
  })
  return options?.length ? options : undefined
}

function parseAsk(value: unknown): TaskAsk | undefined {
  const ask = record(value)
  const category = askCategories.find((entry) => entry === ask?.category)
  if (!ask || !category || !planText(ask.reason, 300)) return
  if (!Object.hasOwn(ask, 'options')) return { reason: ask.reason, category }
  const options = parseReplyOptions(ask.options, 'plan')
  // Falling back to a bare approval would drop the choice the Bot asked for.
  if (!options || options.length < 2) return
  return { reason: ask.reason, category, options }
}

function parseEvaluation(value: unknown): TaskEvaluation | undefined {
  const evaluation = record(value)
  if (!evaluation) return
  const { evidence, met, run, remaining } = evaluation
  if (typeof evidence !== 'string' || typeof met !== 'boolean' || typeof run !== 'string' || !Array.isArray(remaining)) return
  const rest = remaining.flatMap((value) => {
    const item = record(value)
    return item && typeof item.title === 'string' && typeof item.goal === 'string' && typeof item.done === 'string'
      ? [{ title: item.title, goal: item.goal, done: item.done }] : []
  })
  if (rest.length === remaining.length) return { evidence, met, run, remaining: rest }
}

function unique<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>()
  return items.filter((item) => {
    const value = key(item)
    if (seen.has(value)) return false
    seen.add(value)
    return true
  })
}

function readPart(p: Record<string, unknown>): RecordPart | undefined {
  const { rev, kind } = p
  if (!revision(rev)) return
  if (kind === 'index') {
    const ids = (value: unknown, max: number) => entries(value, max, (item) => id(item) ? item : undefined)
    const objectives = ids(p.objectives, planLimits.objectives)
    const epics = ids(p.epics, planLimits.epics)
    const chats = ids(p.chats, planLimits.chats)
    const tasks = ids(p.tasks, planLimits.tasks)
    if (objectives && epics && chats && (tasks || !Object.hasOwn(p, 'tasks'))) {
      return { kind, rev, objectives, epics, chats, ...(tasks ? { tasks } : {}), ...(p.files === true ? { files: true } : {}),
        ...(p.long === true ? { long: true } : {}), ...(p.answers === true ? { answers: true } : {}) }
    }
    return
  }
  if (!id(p.id)) return
  const common = { rev, id: p.id }
  if (kind === 'objective' && planText(p.title, planLimits.title)) {
    const krs = entries(p.krs, planLimits.krs, (item) => {
      const k = record(item)
      if (!k || !id(k.id) || !requiredKrKeys.every((key) => fields[key](k[key]))
        || (Object.hasOwn(k, 'cur') && !fields.cur(k.cur))) return
      return k as Kr
    })
    if (krs) return { ...common, kind, title: p.title, krs }
  }
  if (kind === 'epic' && epicKeys.every((key) => fields[key](p[key])) && String(p.from) <= String(p.to)) {
    return { ...common, kind, title: p.title, objective: p.objective, from: p.from, to: p.to, status: p.status,
      ...Array.isArray(p.tasks) ? { tasks: [...new Set(p.tasks.filter(runId))], canLink: true } : { tasks: [] } } as Epic
  }
  if (kind === 'task') {
    const evaluation = parseEvaluation(p.evaluation)
    const extra = evaluation ? { evaluation } : {}
    if (p.state === undefined && p.parts !== undefined) return { ...common, kind, fragment: true, ...extra }
    const state = taskStates.find((entry) => entry === p.state)
    const taskKind = taskKinds.find((entry) => entry === p.taskKind)
    if (state && taskKind && objectiveId(p.epic) && repoName(p.repo) && planText(p.title, planLimits.title)
      && planText(p.goal, planLimits.goal) && planText(p.done, planLimits.done)
      && (state === 'started' || state === 'review' ? runId(p.run) : p.run === '' || (state === 'done' && runId(p.run)))
      && (state === 'review' ? planText(p.error, 2000) : p.error === '' || (state === 'todo' && planText(p.error, 2000)))) {
      const ask = state === 'todo' || state === 'review' ? parseAsk(p.ask) : undefined
      return { ...common, kind, epic: p.epic, repo: p.repo, title: p.title, goal: p.goal, done: p.done,
        taskKind, state, run: p.run as string, error: p.error as string, ...(ask ? { ask } : {}), ...extra }
    }
  }
  if (kind === 'chat') {
    const at = planTime(p.at)
    const state = chatStates.find((entry) => entry === p.state)
    const { thread = '', draft = false, refs: rawRefs = [] } = p
    const refs = entries(rawRefs, 10, (value) => fileRef(value) ? value : undefined)
    const ops = entries(p.ops, 100, (item) => {
      const op = record(item)
      if (op && proposalOps.some((kind) => kind === op.op) && validCommand(op)) return op as Proposal
    })
    if (at !== undefined && state && objectiveId(p.objective) && objectiveId(thread) && typeof draft === 'boolean'
      && planText(p.text, thread ? planLimits.longDiscussion : planLimits.text, true)
      && planText(p.reply, 4_000, true) && typeof p.auto === 'boolean' && refs && ops
      && (!thread || (!p.auto && (draft || state !== 'dismissed')))) {
      const options = thread && p.draft === false && (state === 'ready' || state === 'applied') ? parseReplyOptions(p.options, 'plan') : undefined
      return { ...common, kind, at, state, objective: p.objective, text: p.text, reply: p.reply,
        auto: p.auto, thread, draft, refs, ops: thread && !draft && state !== 'applied' ? [] : ops,
        ...(options ? { options } : {}),
        ...(!Object.hasOwn(p, 'thread') && !Object.hasOwn(p, 'refs') ? { legacy: true } : {}) }
    }
  }
}

function assemble(parts: RecordPart[]): RecordPart | undefined {
  const first = parts[0]
  if (first.kind === 'index') {
    const indices = parts as Index[]
    if (indices.some((p) => !!p.tasks !== !!first.tasks)) return
    return { ...first,
      objectives: [...new Set(indices.flatMap((p) => p.objectives))].slice(0, planLimits.objectives),
      epics: [...new Set(indices.flatMap((p) => p.epics))].slice(0, planLimits.epics),
      chats: [...new Set(indices.flatMap((p) => p.chats))].slice(0, planLimits.chats),
      ...(first.tasks ? { tasks: [...new Set(indices.flatMap((p) => p.tasks ?? []))].slice(0, planLimits.tasks) } : {}),
    }
  }
  if (first.kind === 'objective') {
    const rows = parts as Objective[]
    if (rows.some((p) => p.title !== first.title)) return
    return { ...first, krs: unique(rows.flatMap((p) => p.krs), (p) => p.id).slice(0, planLimits.krs) }
  }
  if (first.kind === 'chat') {
    const rows = parts as (Chat & { legacy?: true })[]
    if (rows.some((p) => p.at !== first.at || p.state !== first.state || p.objective !== first.objective
      || p.auto !== first.auto || p.thread !== first.thread || p.draft !== first.draft)) return
    const repeated = !first.thread && rows.every((p) => !p.refs.length && p.text === first.text && p.reply === first.reply)
    if (rows.some((p) => p.legacy) && !repeated) return
    const text = repeated ? first.text : rows.map((p) => p.text).join('')
    const reply = repeated ? first.reply : rows.map((p) => p.reply).join('')
    if (!planText(text, first.thread ? planLimits.longDiscussion : planLimits.text) || !planText(reply, 4_000, true)) return
    const { legacy: _legacy, options: _options, ...chat } = first
    const options = reply.trim() ? rows.flatMap((p) => p.options ?? []).slice(0, replyOptionLimit) : []
    return { ...chat, text, reply, refs: [...new Set(rows.flatMap((p) => p.refs))].slice(0, 10),
      ...(options.length ? { options } : {}),
      ops: rows.flatMap((p) => p.ops).slice(0, 100) }
  }
  if (first.kind === 'epic') {
    const rows = parts as Epic[]
    if (rows.some((row) => epicKeys.some((key) => row[key] !== first[key]))) return
    return { ...first, tasks: [...new Set(rows.flatMap(({ tasks }) => tasks))] }
  }
  if (first.kind === 'task') {
    const rows = parts as (TaskDefinition | TaskFragment)[]
    const full = rows.filter((row): row is TaskDefinition => !('fragment' in row))
    if (full.length !== 1) return
    const evaluation = rows.find((row) => row.evaluation)?.evaluation
    return { ...full[0], ...(evaluation ? { evaluation } : {}) }
  }
}

export type Plan = { index?: Index; objectives: readonly Objective[]; epics: readonly Epic[];
  chats: readonly Chat[]; tasks: readonly TaskDefinition[] }
export const emptyPlan: Plan = { objectives: [], epics: [], chats: [], tasks: [] }

export function proposalParent(op: Proposal) {
  if ('objective' in op && op.objective) return { kind: 'objective', id: op.objective } as const
  if ('epic' in op && op.epic) return { kind: 'epic', id: op.epic } as const
}

export function proposalParents(ops: readonly Proposal[]) {
  const objectives = new Set(ops.flatMap((op) => op.op === 'addObjective' ? [op.id] : []))
  const epics = new Set(ops.flatMap((op) => op.op === 'addEpic' ? [op.id] : []))
  return ops.map((op) => {
    const parent = proposalParent(op)
    if (parent && (parent.kind === 'objective' ? objectives : epics).has(parent.id)) return parent.id
  })
}

export function selectProposal(ops: readonly Proposal[], selected: ReadonlySet<string>, id: string, checked: boolean) {
  const next = new Set(selected)
  const parents = proposalParents(ops)
  const queue = [id]
  const visited = new Set<string>()
  for (const key of queue) {
    if (visited.has(key)) continue
    visited.add(key)
    if (checked) next.add(key)
    else next.delete(key)
    ops.forEach((op, index) => {
      const parent = parents[index]
      if (checked && op.id === key && parent) queue.push(parent)
      if (!checked && parent === key) queue.push(op.id)
    })
  }
  return next
}

export function epicTaskCounts(epic: Epic, definitions: readonly TaskDefinition[]) {
  const started = new Set([...epic.tasks, ...definitions.flatMap(({ run }) => run ? [run] : [])]).size
  return { definitions: definitions.length, started, total: started + definitions.filter(({ run }) => !run).length }
}

export class PlanStore {
  private readonly latest = new Map<string, RecordPart>()
  private readonly parts = new Map<string, Map<number, { count: number; rows: Map<number, RecordPart> }>>()
  snapshot = emptyPlan

  append(events: readonly Event[]) {
    let changed = false
    for (const { data } of events) {
      if (data.type !== 'plan' || planTime(data.at) === undefined) continue
      const raw = record(data.plan)
      const part = raw && readPart(raw)
      if (!part) continue
      const key = part.kind === 'index' ? part.kind : `${part.kind}:${part.id}`
      if ((this.latest.get(key)?.rev ?? -1) >= part.rev) continue
      const complete = this.collect(key, part, raw)
      if (!complete) continue
      this.latest.set(key, complete)
      const batches = this.parts.get(key)
      if (batches) {
        for (const rev of batches.keys()) if (rev <= complete.rev) batches.delete(rev)
        if (!batches.size) this.parts.delete(key)
      }
      changed = true
    }
    if (!changed) return
    const index = this.latest.get('index') as Index | undefined
    if (!index) return
    const resolve = <T extends Item>(ids: string[], kind: T['kind']) => ids.flatMap((id) => {
      const item = this.latest.get(`${kind}:${id}`) as T | undefined
      return item ? [item] : []
    })
    this.snapshot = { index, objectives: resolve<Objective>(index.objectives, 'objective'),
      epics: resolve<Epic>(index.epics, 'epic'), chats: resolve<Chat>(index.chats, 'chat'),
      tasks: resolve<TaskDefinition>(index.tasks ?? [], 'task') }
  }

  private collect(key: string, part: RecordPart, raw: Record<string, unknown>) {
    if (raw.part === undefined && raw.parts === undefined) return assemble([part])
    const { part: number, parts: count } = raw
    if (!revision(number) || !revision(count) || number < 1 || count < 2 || number > count || count > 240) return
    let batches = this.parts.get(key)
    if (!batches) this.parts.set(key, batches = new Map())
    let batch = batches.get(part.rev)
    if (!batch) batches.set(part.rev, batch = { count, rows: new Map() })
    if (batch.count !== count) return
    batch.rows.set(number, part)
    if (batch.rows.size === count) {
      const ordered = Array.from({ length: count }, (_, index) => batch.rows.get(index + 1)!)
      return assemble(ordered)
    }
  }
}
