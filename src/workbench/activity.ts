import { readPart } from '../requestParts'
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

export type WorkLog = { type: 'log'; at: number; task: string; repo?: string; role: typeof logRoles[number]; text: string; truncated: boolean; position?: number }
export type Worker = {
  type: 'worker'; at: number; task: string; repo?: string; id: string; n?: number; title?: string
  backend?: typeof backends[number]; model?: string; tier?: string; state: typeof states[number]
  limitMinutes?: number; elapsedMs?: number
}
export type Step = {
  type: 'step'; at: number; task: string; repo?: string; id: string
  kind: typeof stepKinds[number]; detail?: string; state: typeof states[number]; elapsedMs?: number; position?: number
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

const kindTitles = new Set(['実装', '修正', '調査', '回答', 'デプロイ', '公開ブランチに反映', 'main に反映'])
function requestTitle(text: string) {
  const body = withoutReplyPrefix(text).replace(quoteLine, '')
  const line = (readPart(body)?.body ?? body).trim().split(/\r?\n/, 1)[0].trim()
  const characters = Array.from(line)
  return characters.length > 120 ? characters.slice(0, 120).join('') + '…' : line
}

const byTime = (a: { at: number }, b: { at: number }) => a.at - b.at
const byPosition = (a: { at: number; position?: number }, b: { at: number; position?: number }) =>
  byTime(a, b) || (a.position ?? 0) - (b.position ?? 0)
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
  private titles?: Map<string, string>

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
        this.titles = undefined
      } else if (row.type === 'worker') {
        let workers = this.workers.get(row.task)
        if (!workers) this.workers.set(row.task, workers = new Map())
        if (row.at >= (workers.get(row.id)?.at ?? -Infinity)) workers.set(row.id, row)
      } else if (row.type === 'step') {
        let task = this.steps.get(row.task)
        if (!task) this.steps.set(row.task, task = { byId: new Map() })
        row.position = event.position
        const previous = task.byId.get(row.id)
        if (previous && (byPosition(row, previous) < 0 || (row.position !== undefined && row.position === previous.position))) continue
        task.byId.delete(row.id)
        task.byId.set(row.id, row)
        task.newest = undefined
      } else {
        row.position = event.position
        let taskLogs = logs.get(row.task)
        if (!taskLogs) logs.set(row.task, taskLogs = [])
        taskLogs.push(row)
      }
    }
    for (const [task, rows] of logs) {
      const seen = new Set<number>()
      const combined = [...this.logs.get(task) ?? [], ...rows].filter(({ position }) => {
        if (position === undefined) return true
        if (seen.has(position)) return false
        seen.add(position)
        return true
      }).sort(byPosition).slice(-logLimit)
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
    return steps ? steps.newest ??= [...steps.byId.values()].sort(byPosition).reverse() : noSteps
  }
  conversation() { return this.thread ??= [...this.messages.values()].sort(byTime) }
  // The Bot names every run after its kind. The opening request tells runs apart.
  titled<T extends { runId: string; title: string }>(task: T): T {
    if (!kindTitles.has(task.title) && task.title !== task.runId) return task
    if (!this.titles) {
      this.titles = new Map()
      for (const message of this.conversation()) {
        if (message.from !== 'user' || !message.task || this.titles.has(message.task)) continue
        const title = requestTitle(messageBody(message))
        if (title) this.titles.set(message.task, title)
      }
    }
    const title = this.titles.get(task.runId)
    return title ? { ...task, title } : task
  }
}

function messageBody(message: Message) {
  return message.from === 'user' && message.text.startsWith(discordPrefix) ? message.text.slice(discordPrefix.length) : message.text
}

export type Submission = { at: number; text: string; files?: AttachmentPreview[] }
export type ConversationEntry = Submission & { key: string; message?: Message }
export const quoteLine = /^> ([^\r\n]+)\r?\n/
export function conversationText({ message, text }: ConversationEntry) {
  const body = message?.from === 'bot' ? text : withoutReplyPrefix(text)
  return message?.truncated && !/[….]$/.test(body) ? body + '…' : body
}

export function conversationEntries(messages: readonly Message[], submissions: readonly Submission[]): ConversationEntry[] {
  const unmatched = new Set(submissions)
  const entries: ConversationEntry[] = []
  const confirmed = new Map<Submission, ConversationEntry>()
  for (const message of messages) {
    const text = messageBody(message)
    const echoed = text !== message.text
    let match: Submission | undefined
    if (message.from === 'user') {
      const destination = repoHeader.exec(text)?.[1] ?? message.repo
      const echo = withoutRepoPrefix(text).trim()
      const stripped = readPart(echo) || quoteLine.test(echo)
      const excerpt = echo.replace(/\s*[.…]+$/, '').trim()
      let closest = Infinity
      for (const submission of unmatched) {
        const lag = message.at - submission.at
        // A prefixed echo can be recorded after the Bot's intake queue drains.
        if (lag < -60_000 || (!echoed && lag > 5 * 60_000)) continue
        const distance = Math.abs(lag)
        const repo = repoHeader.exec(submission.text)?.[1]
        if (repo && destination && repo !== destination) continue
        const sent = (stripped ? withoutReplyPrefix(submission.text) : withoutRepoPrefix(submission.text)).trim()
        const same = message.truncated && excerpt ? sent.startsWith(excerpt) : sent === echo
        if (same && distance < closest) {
          match = submission
          closest = distance
        }
      }
      if (match) unmatched.delete(match)
    }
    const prefix = match && !repoHeader.test(text) ? repoHeader.exec(match.text)?.[0] ?? '' : ''
    // Preserve full local content and ordering even if echoes arrive late or truncated.
    const body = match && withoutReplyPrefix(match.text)
    const local = body && (readPart(body) || quoteLine.test(body)) ? match : undefined
    const entry = { key: `discord:${message.id}`, at: local?.at ?? message.at, text: local?.text ?? prefix + text,
      message: local && message.truncated ? { ...message, truncated: false } : message, files: match?.files }
    if (local) confirmed.set(local, entry)
    else entries.push(entry)
  }
  // Preserve submission order across pending and echoed parts with equal timestamps.
  submissions.forEach((submission, index) => {
    const echoed = confirmed.get(submission)
    if (echoed) entries.push(echoed)
    else if (unmatched.has(submission)) entries.push({ ...submission, key: `local:${index}` })
  })
  return joinParts(entries.sort(byTime))
}

function joinParts(entries: ConversationEntry[]) {
  const result: ConversationEntry[] = []
  const open = new Map<string, { entry: ConversationEntry; next: number }>()
  for (const entry of entries) {
    const body = withoutReplyPrefix(entry.text)
    const part = entry.message?.from !== 'bot' && readPart(body)
    if (!part) {
      result.push(entry)
      continue
    }
    const prefix = entry.text.slice(0, entry.text.length - body.length)
    const key = prefix + part.total
    const previous = open.get(key)
    if (previous?.next === part.part) {
      previous.entry.text += part.body
      previous.entry.message ??= entry.message
      previous.entry.files ??= entry.files
      previous.next++
    } else {
      entry.text = prefix + part.body
      result.push(entry)
      open.set(key, { entry, next: part.part + 1 })
    }
    if (part.part === part.total) open.delete(key)
  }
  return result
}

const repoHeader = /^\[repo: ([^\]\r\n]+)\]\r?\n/
export function repoPrefix(repo: string) {
  return `[repo: ${repo.replace(/[\]\r\n]/g, '')}]\n`
}
export const withoutRepoPrefix = (text: string) => text.replace(repoHeader, '')

// The reply header follows the optional repository line. It lets the reply join that conversation
// even when the request is handled as a new task.
const replyHeader = /^\[Re: ([A-Za-z0-9._-]{1,200})\][^\n]*(?:\n|$)/
export function replyPrefix(task: string, label: string) {
  return `[Re: ${task}] ${Array.from(label.replace(/\s+/g, ' ').trim()).slice(0, 80).join('')}\n`
}
export const withoutReplyPrefix = (text: string) => withoutRepoPrefix(text).replace(replyHeader, '')

export type Conversation = { task: string; title?: string; repo?: string; entries: ConversationEntry[] }
export function taskConversations(entries: readonly ConversationEntry[], tasks?: ReadonlyMap<string, { repo?: string }>) {
  const parents = new Map<string, string>()
  const target = (entry: ConversationEntry) => !entry.message || entry.message.from === 'user' ? replyHeader.exec(withoutRepoPrefix(entry.text))?.[1] : undefined
  const directRepo = ({ message, text }: ConversationEntry) => message?.repo
    ?? (message?.from !== 'bot' ? repoHeader.exec(text)?.[1] : undefined)
    ?? (message?.task ? tasks?.get(message.task)?.repo : undefined)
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
    if (!thread.title && entry.message?.from !== 'bot') thread.title = withoutReplyPrefix(entry.text).replace(quoteLine, '').trim().split('\n', 1)[0] || undefined
  }
  for (const thread of threads.values()) {
    const root = thread.entries.find((entry) => entry.message?.task === thread.task && directRepo(entry))
    thread.repo = (root && directRepo(root)) ?? tasks?.get(thread.task)?.repo ?? thread.entries.map(directRepo).find(Boolean)
  }
  function repoOf(entry: ConversationEntry) {
    const id = target(entry) ?? entry.message?.task
    return (id && threads.get(rootOf(id))?.repo) || directRepo(entry)
  }
  return { entries, threads, rootOf, repoOf }
}

export function isResearchReply(message: Message, completedAt?: number) {
  return message.from === 'bot' && (message.kind === 'research_report'
    || (completedAt !== undefined && message.at >= completedAt && ['investigate', 'research'].includes(message.kind ?? '')))
}

export function researchFollowUps() {
  const states = new Map<string, 'sending' | 'sent' | 'failed'>()
  return {
    state: (id: string) => states.get(id),
    async proceed(id: string, send: () => Promise<void>) {
      const state = states.get(id)
      if (state === 'sending' || state === 'sent') return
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
