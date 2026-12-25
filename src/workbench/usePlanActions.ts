import { useEffect, useRef, useState } from 'preact/hooks'
import type { Key } from '../lib/i18n/types'
import type { AttachmentLimits, SendRequest } from '../attachments'
import type { RequestAccess } from './Requests'
import { discussionTimeout, encodeLongAsk, encodePlanCommand, planLimits, proposalParents, type Plan, type PlanCommand } from './plan'

export type PlanTransport = { access: RequestAccess; send: SendRequest; attachments?: AttachmentLimits }

export function planReadOnly(plan: Plan, access: RequestAccess): Key | undefined {
  if (access === 'demo') return 'workbench.requestDemo'
  if (access === 'shared') return 'workbench.requestShared'
  if (access === 'unavailable') return 'plan.readOnly'
  if (!plan.index) return 'plan.unsupported'
}

function receipt(plan: Plan, command: PlanCommand) {
  const { op, id } = command
  const group = op.endsWith('Epic') || op === 'linkTask' || op === 'unlinkTask' ? 'epics'
    : op.endsWith('Objective') || op.endsWith('Kr') ? 'objectives' : op.endsWith('Task') ? 'tasks' : 'chats'
  const subject = 'objective' in command && (op === 'addKr' || op === 'editKr' || op === 'removeKr') ? command.objective : id
  const key = `${group}:${subject}`
  const rev = plan[group].find((item) => item.id === subject)?.rev ?? -1
  const indexRev = plan.index?.rev ?? -1
  const chat = plan.chats.find((chat) => chat.id === id)
  const thread = op === 'ask' ? command.thread : op === 'removeThread' ? id : chat?.thread
  const threadIds = op === 'removeThread' ? plan.chats.filter((chat) => chat.thread === id).map((chat) => chat.id) : []
  const at = Date.now()
  return {
    key: op === 'removeThread' ? `threads:${id}` : key, op, at, thread, task: 'task' in command ? command.task : undefined,
    reflected: (current: Plan) => {
      if (op === 'removeEpic' || op === 'removeObjective' || op === 'removeTask') {
        return !!current.index && current.index.rev > indexRev && !current.index[group]?.includes(id)
      }
      if (op === 'removeThread') {
        return !!current.index && current.index.rev > indexRev && threadIds.every((id) => !current.index!.chats.includes(id))
      }
      if (op === 'answerTask' && current.index && current.index.rev > indexRev && !current.index.tasks?.includes(id)) return true
      const item = current[group].find((item) => item.id === subject && item.rev > rev)
      if (!item) return false
      switch (command.op) {
        case 'addObjective': case 'addEpic': case 'addTask': case 'ask': case 'answerTask': return true
        case 'apply': return item.kind === 'chat' && item.state === 'applied'
        case 'dismiss': return item.kind === 'chat' && item.state === 'dismissed'
        case 'addKr': return item.kind === 'objective' && item.krs.some((kr) => kr.id === id)
        case 'removeKr': return item.kind === 'objective' && item.krs.every((kr) => kr.id !== id)
        case 'editKr': {
          const kr = item.kind === 'objective' && item.krs.find((kr) => kr.id === id)
          return !!kr && Object.entries(command).every(([field, value]) =>
            field === 'op' || field === 'objective' || (field === 'cur' && value === null && kr.cur === undefined)
            || kr[field as keyof typeof kr] === value)
        }
        case 'editObjective': return item.kind === 'objective' && item.title === command.title
        case 'startTask': return item.kind === 'task' && (item.state !== 'todo' || !!item.error)
        case 'removeEpic': case 'removeObjective': case 'removeTask': case 'removeThread': return false
        case 'linkTask': case 'unlinkTask': return item.kind === 'epic' && item.tasks.includes(command.task) === (op === 'linkTask')
        case 'editEpic': return item.kind === 'epic' && Object.entries(command).every(([field, value]) =>
          field === 'op' || item[field as keyof typeof item] === value)
        case 'editTask': return item.kind === 'task' && Object.entries(command).every(([field, value]) =>
          field === 'op' || item[field === 'kind' ? 'taskKind' : field as keyof typeof item] === value)
      }
    },
  }
}

type Receipt = ReturnType<typeof receipt>

export function usePlanActions(plan: Plan, { access, send, attachments }: PlanTransport) {
  const reason = planReadOnly(plan, access)
  const attachReason: Key | undefined = reason ?? (!attachments ? 'requests.noAttachments'
    : !plan.index?.files ? 'plan.noAttachments' : undefined)
  const lock = useRef(false)
  const attempts = useRef<number[]>([])
  const partial = useRef<{ id: string; sent: number }>()
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<Key>()
  const [pending, setPending] = useState<Receipt[]>([])
  const receipts = useRef<Receipt[]>([])
  const outstanding = (item: Receipt) => !item.reflected(plan)
    && !(item.op === 'ask' && item.thread && Date.now() - item.at >= discussionTimeout)
  const waiting = pending.filter(outstanding)
  useEffect(() => {
    const current = receipts.current
    const remaining = current.filter((item) => !item.reflected(plan))
    if (remaining.length !== current.length) {
      receipts.current = remaining
      setPending(remaining)
    }
  }, [plan, pending.length])

  async function submit(command: PlanCommand, files: readonly File[] = []) {
    if (reason || lock.current || (files.length && (command.op !== 'ask' || attachReason))) return false
    const payloads = command.op === 'ask' && command.thread && plan.index?.long
      ? encodeLongAsk(command, files) : [encodePlanCommand(command)].filter((payload) => payload !== undefined)
    if (!payloads.length) {
      setError('plan.invalid')
      return false
    }
    const next = receipt(plan, command)
    const { op } = command
    const waitingNow = receipts.current.filter(outstanding)
    if (waitingNow.some((item) => item.key === next.key || (next.task !== undefined && item.task === next.task)
      || (next.thread && item.thread === next.thread))) return false
    if ((op === 'removeThread' || op === 'addTask' || op === 'editTask' || op === 'removeTask' || op === 'startTask'
      || (op === 'ask' && (command.thread || command.draft)) || (op === 'apply' && command.only)) && !plan.index?.tasks) return false
    if (op === 'ask' && command.thread && (command.auto || typeof command.draft !== 'boolean')) return false
    if (op === 'ask' && command.thread) {
      const chats = plan.chats.filter((chat) => chat.thread === command.thread)
      if (chats.some((chat) => chat.state === 'pending' && Date.now() - chat.at < discussionTimeout)) return false
      if (command.draft && !chats.some((chat) => !chat.draft && chat.state === 'ready' && chat.reply.trim())) return false
    }
    if (op === 'startTask' && !plan.tasks.some((task) => task.id === command.id && task.state === 'todo')) return false
    if ((op === 'editTask' || op === 'removeTask') && !plan.tasks.some((task) => task.id === command.id && task.state !== 'starting')) return false
    if (op === 'answerTask' && (!plan.index?.answers || !plan.tasks.some((task) => task.id === command.id && task.ask))) return false
    if (op === 'apply' || op === 'dismiss') {
      const chat = plan.chats.find((chat) => chat.id === command.id)
      if (!chat || chat.state !== 'ready' || (chat.thread && (!plan.index?.tasks || !chat.draft))) return false
      if (op === 'apply' && (chat.thread || command.only)) {
        const only = new Set(command.only)
        const parents = proposalParents(chat.ops)
        if (!only.size || [...only].some((id) => !chat.ops.some((op) => op.id === id))
          || chat.ops.some((op, index) => only.has(op.id) && parents[index] && !only.has(parents[index]!))) return false
      }
    }
    const limit = op === 'addObjective' ? planLimits.objectives : op === 'addEpic' ? planLimits.epics
      : op === 'addTask' ? planLimits.tasks : planLimits.krs
    const count = op === 'addObjective' ? plan.index?.objectives.length : op === 'addEpic' ? plan.index?.epics.length
      : op === 'addTask' ? plan.index?.tasks?.length
      : op === 'addKr' ? plan.objectives.find(({ id }) => id === command.objective)?.krs.length : undefined
    const reservations = op === 'addKr' ? 0 : waitingNow.filter((item) => item.op === op).length
    if (count !== undefined && count + reservations >= limit) {
      setError('plan.capacity')
      return false
    }
    const now = Date.now()
    attempts.current = attempts.current.filter((at) => now - at < 60_000)
    // A retry keeps the command ID and resumes at the part that failed.
    const sent = partial.current?.id === command.id ? partial.current.sent : 0
    if (attempts.current.length + payloads.length - sent > 10) {
      setError('plan.rateLimit')
      return false
    }
    lock.current = true
    setSending(true)
    setError(undefined)
    try {
      for (let i = sent; i < payloads.length; i++) {
        if (!mounted.current) return false // The connection was replaced.
        attempts.current.push(Date.now())
        if (files.length && i === payloads.length - 1) await send(payloads[i], files)
        else await send(payloads[i])
        partial.current = { id: command.id, sent: i + 1 }
      }
      partial.current = undefined
      receipts.current = [...waitingNow, next]
      setPending(receipts.current)
      return true
    } catch {
      setError('requests.failed')
      return false
    } finally {
      lock.current = false
      setSending(false)
    }
  }

  return { reason, attachReason, attachments, sending, error, waiting, submit }
}
