import type { AttachmentPreview } from '../attachments'
import type { Event } from '../protocol'
import { asTime, numericValue } from '../view'
import { parseReplyOptions, runId, type ReplyOption } from './plan'

export const logRoles = ['user', 'ai', 'tool', 'out', 'sys'] as const
const states = ['running', 'done', 'failed'] as const
const stepKinds = ['test', 'build', 'lint', 'install', 'github', 'git', 'search', 'edit', 'web', 'delegate', 'run'] as const
const backends = ['claude', 'codex', 'agy'] as const
export const discordPrefix = '【tc-livetail からの依頼】 '
export const activityType = (type: unknown) => type === 'log' || type === 'worker' || type === 'message' || type === 'step'
const string = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const choice = <T extends string>(values: readonly T[], value: unknown) => values.find((entry) => entry === value)
const positiveInteger = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
const nonNegative = (value: unknown) => {
  const number = numericValue(value)
  return number !== undefined && number >= 0 ? number : undefined
}

export type WorkLog = { type: 'log'; at: number; task: string; repo?: string; role: typeof logRoles[number]; text: string; truncated: boolean }
export type Worker = {
  type: 'worker'; at: number; task: string; repo?: string; id: string; n?: number; title?: string
  backend?: typeof backends[number]; model?: string; tier?: string; state: typeof states[number]
  limitMinutes?: number; elapsedMs?: number
}
export type Step = {
  type: 'step'; at: number; task: string; repo?: string; id: string
  kind: typeof stepKinds[number]; detail?: string; state: typeof states[number]; elapsedMs?: number
}
export type Message = {
  type: 'message'; at: number; id: string; from: 'user' | 'bot'; text: string
  task?: string; repo?: string; kind?: string; truncated: boolean; options?: readonly ReplyOption[]
}

export function parseActivity({ data }: Event): WorkLog | Worker | Message | Step | undefined {
  const { type } = data
  const at = asTime(data.at)
  if (at === undefined) return
  if (type === 'message') {
    const m = object(data.message)
    const id = string(m?.id)
    const from = choice(['user', 'bot'] as const, m?.from)
    const text = string(m?.text)
    if (id && from && text) {
      const options = from === 'bot' ? parseReplyOptions(m?.options, 'message') : undefined
      return { type, at, id, from, text, task: runId(m?.task) ? m.task : undefined,
        repo: string(m?.repo), kind: string(m?.kind), truncated: m?.truncated === true,
        ...(options ? { options } : {}) }
    }
    return
  }
  const task = data.task
  if (!runId(task)) return
  const repo = string(data.repo)
  if (type === 'log') {
    const role = choice(logRoles, data.role)
    const text = string(data.text)
    if (role && text) return { type, at, task, repo, role, text, truncated: data.truncated === true }
  }
  if (type === 'worker') {
    const w = object(data.worker)
    const id = string(w?.id)
    const state = choice(states, w?.state)
    if (id && state) return { type, at, task, repo, id, state, n: positiveInteger(w?.n), title: string(w?.title),
      backend: choice(backends, w?.backend), model: string(w?.model), tier: string(w?.tier),
      limitMinutes: positiveInteger(w?.limitMinutes), elapsedMs: nonNegative(w?.elapsedMs) }
  }
  if (type === 'step') {
    const step = object(data.step)
    const id = string(step?.id)
    const state = choice(states, step?.state)
    if (id && state) return { type, at, task, repo, id, state, kind: choice(stepKinds, step?.kind) ?? 'run',
      detail: string(step?.detail), elapsedMs: nonNegative(step?.elapsedMs) }
  }
}

const byTime = (a: { at: number }, b: { at: number }) => a.at - b.at
const logLimit = 300
const logTaskLimit = 500
const noLogs: readonly WorkLog[] = []
const noWorkers: readonly Worker[] = []
const noSteps: readonly Step[] = []
export class ActivityStore {
  private readonly logs = new Map<string, readonly WorkLog[]>()
  private readonly workers = new Map<string, Map<string, Worker>>()
  private readonly steps = new Map<string, { byId: Map<string, Step>; newest?: readonly Step[] }>()
  private readonly messages = new Map<string, Message>()
  private thread?: readonly Message[]

  append(events: readonly Event[]) {
    const logs = new Map<string, WorkLog[]>()
    for (const event of events) {
      if (!activityType(event.data.type)) continue
      const row = parseActivity(event)
      if (!row) continue
      if (row.type === 'message') {
        if (row.at < (this.messages.get(row.id)?.at ?? -Infinity)) continue
        this.messages.set(row.id, row)
        this.thread = undefined
      } else if (row.type === 'worker') {
        let workers = this.workers.get(row.task)
        if (!workers) this.workers.set(row.task, workers = new Map())
        if (row.at >= (workers.get(row.id)?.at ?? -Infinity)) workers.set(row.id, row)
      } else if (row.type === 'step') {
        let task = this.steps.get(row.task)
        if (!task) this.steps.set(row.task, task = { byId: new Map() })
        if (row.at < (task.byId.get(row.id)?.at ?? -Infinity)) continue
        task.byId.delete(row.id)
        task.byId.set(row.id, row)
        task.newest = undefined
      } else {
        let taskLogs = logs.get(row.task)
        if (!taskLogs) logs.set(row.task, taskLogs = [])
        taskLogs.push(row)
      }
    }
    for (const [task, rows] of logs) {
      const combined = [...this.logs.get(task) ?? [], ...rows].sort(byTime).slice(-logLimit)
      this.logs.delete(task)
      this.logs.set(task, combined)
      if (this.logs.size > logTaskLimit) this.logs.delete(this.logs.keys().next().value!)
    }
  }

  logsFor(task: string) { return this.logs.get(task) ?? noLogs }
  workersFor(task: string): readonly Worker[] {
    const workers = this.workers.get(task)
    return workers ? [...workers.values()].sort((a, b) => (a.n ?? Infinity) - (b.n ?? Infinity) || byTime(a, b)) : noWorkers
  }
  stepsFor(task: string): readonly Step[] {
    const steps = this.steps.get(task)
    return steps ? steps.newest ??= [...steps.byId.values()].sort(byTime).reverse() : noSteps
  }
  conversation() { return this.thread ??= [...this.messages.values()].sort(byTime) }
}

export type Submission = { at: number; text: string; files?: AttachmentPreview[] }
export type ConversationEntry = Submission & { key: string; message?: Message }
export function conversationEntries(messages: readonly Message[], submissions: readonly Submission[]): ConversationEntry[] {
  const unmatched = new Set(submissions)
  const entries = messages.map((message) => {
    const echoed = message.from === 'user' && message.text.startsWith(discordPrefix)
    const text = echoed ? message.text.slice(discordPrefix.length) : message.text
    let match: Submission | undefined
    if (message.from === 'user') {
      let closest = Infinity
      for (const submission of unmatched) {
        const lag = message.at - submission.at
        // A prefixed echo can be recorded after the Bot's intake queue drains.
        if (lag < -60_000 || (!echoed && lag > 5 * 60_000)) continue
        const distance = Math.abs(lag)
        const excerpt = text.replace(/\s*[.…]+$/, '').trim()
        const same = message.truncated && excerpt
          ? submission.text.trim().startsWith(excerpt) : submission.text.trim() === text.trim()
        if (same && distance < closest) {
          match = submission
          closest = distance
        }
      }
      if (match) unmatched.delete(match)
    }
    return { key: `discord:${message.id}`, at: message.at, text, message, files: match?.files }
  })
  return [...entries, ...submissions.flatMap((entry, index) => unmatched.has(entry) ? [{ ...entry, key: `local:${index}` }] : [])].sort(byTime)
}

// The first line of a request sent from a task's conversation. It lets the reply join that conversation
// even when the request is handled as a new task.
const replyHeader = /^\[Re: ([A-Za-z0-9._-]{1,200})\][^\n]*(?:\n|$)/
export function replyPrefix(task: string, label: string) {
  return `[Re: ${task}] ${Array.from(label.replace(/\s+/g, ' ').trim()).slice(0, 80).join('')}\n`
}
export const withoutReplyPrefix = (text: string) => text.replace(replyHeader, '')

export type Conversation = { task: string; title?: string; entries: ConversationEntry[] }
export function taskConversations(entries: readonly ConversationEntry[]) {
  const parents = new Map<string, string>()
  const target = (entry: ConversationEntry) => !entry.message || entry.message.from === 'user' ? replyHeader.exec(entry.text)?.[1] : undefined
  function rootOf(task: string) {
    for (let parent = parents.get(task); parent; parent = parents.get(task)) task = parent
    return task
  }
  for (const entry of entries) {
    const task = entry.message?.task
    const parent = target(entry)
    if (task && parent && !parents.has(task) && rootOf(parent) !== task) parents.set(task, parent)
  }
  const threads = new Map<string, Conversation>()
  for (const entry of entries) {
    const id = target(entry) ?? entry.message?.task
    if (!id) continue
    const task = rootOf(id)
    let thread = threads.get(task)
    if (!thread) threads.set(task, thread = { task, entries: [] })
    thread.entries.push(entry)
    if (!thread.title && entry.message?.from !== 'bot') thread.title = withoutReplyPrefix(entry.text).trim().split('\n', 1)[0] || undefined
  }
  return { threads, rootOf }
}

export function isResearchReply(message: Message, completedAt?: number) {
  return message.from === 'bot' && (message.kind === 'research_report'
    || (completedAt !== undefined && message.at >= completedAt && ['investigate', 'research'].includes(message.kind ?? '')))
}

export function researchDecisions() {
  const states = new Map<string, 'sending' | 'sent' | 'dismissed' | 'failed'>()
  return {
    state: (id: string) => states.get(id),
    dismiss(id: string) {
      if (!states.has(id)) states.set(id, 'dismissed')
    },
    async approve(id: string, send: () => Promise<void>) {
      if (states.has(id)) return
      states.set(id, 'sending')
      try {
        await send()
        states.set(id, 'sent')
      } catch {
        states.set(id, 'failed')
      }
    },
  }
}
