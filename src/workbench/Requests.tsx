import { memo } from 'preact/compat'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { preview, type AttachmentLimits, type SendRequest } from '../attachments'
import { AttachmentChips, RequestForm } from '../components/RequestForm'
import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { conversationEntries, isResearchReply, researchDecisions, type Message, type Submission } from './activity'
import type { Task } from './data'
import { repoName, taskIcon, useWorkbenchFormats } from './presentation'
import type { EntitySettings } from '../view'
import { Icon, type IconName } from './Icon'
import { ReplyOptions, useReplySelection } from './ReplyOptions'

export type RequestAccess = 'available' | 'demo' | 'shared' | 'unavailable'

export function requestAccess(demo: boolean, shared: boolean, canRequest: boolean): RequestAccess {
  return shared ? 'shared' : demo ? 'demo' : canRequest ? 'available' : 'unavailable'
}

export interface RequestProps {
  access: RequestAccess
  session: number
  attachments?: AttachmentLimits
  send: SendRequest
  entries: readonly Submission[]
}

export function useRequestHistory(request: SendRequest, session = 0) {
  const [history, setHistory] = useState<{ session: number; entries: Submission[] }>({ session, entries: [] })
  if (history.session !== session) setHistory({ session, entries: [] })
  const send = useCallback<SendRequest>(async (text, files, progress) => {
    const at = Date.now()
    if (files?.length) await request(text, files, progress)
    else await request(text)
    const entry = { text, at, files: files?.map(preview) }
    setHistory((previous) => previous.session === session
      ? { session, entries: [...previous.entries, entry] } : previous)
  }, [request, session])
  return { entries: history.entries, send }
}

function researchThreadKey(message: Message) {
  return message.task ? `task:${message.task}` : `message:${message.id}`
}

const quick = [
  ['continue', 'continue'], ['merge', 'main'], ['investigate', 'research'], ['progress', 'progress'],
] as const satisfies readonly [string, IconName][]

export const Requests = memo(function Requests({ access, session, attachments, send, entries, messages = [], tasks, settings, inspect, decisions, replySelection }: RequestProps & {
  messages?: readonly Message[]
  tasks?: ReadonlyMap<string, Task>
  settings?: EntitySettings
  inspect?: (task: Task, element: HTMLElement) => void
  decisions?: ReturnType<typeof researchDecisions>
  replySelection?: ReturnType<typeof useReplySelection>
}) {
  const t = useT()
  const { time } = useFormats()
  const format = useWorkbenchFormats()
  const thread = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [ownDecisions] = useState(researchDecisions)
  const replies = decisions ?? ownDecisions
  const ownReplySelection = useReplySelection(session)
  const latestReply = messages.findLast((message) => message.from === 'bot')
  const reports = new Map<string, string>()
  for (const message of messages) {
    const closed = message.task ? tasks?.get(message.task)?.entity.closed : undefined
    if (isResearchReply(message, closed?.outcome === 'succeeded' ? closed.at : undefined)) reports.set(researchThreadKey(message), message.id)
  }
  const [, update] = useState(0)
  const redraw = () => update((value) => value + 1)
  useEffect(() => {
    if (thread.current && follow.current && access !== 'demo') thread.current.scrollTop = thread.current.scrollHeight
  }, [entries, messages, access])
  const reason = access === 'demo' ? t('workbench.requestDemo')
    : access === 'shared' ? t('workbench.requestShared')
    : access === 'unavailable' ? t('workbench.requestUnavailable') : undefined

  return <aside class="wb-card wb-requests" aria-label={t('requests.label')}>
    <div class="wb-thread" ref={thread} role="log" aria-label={t('requests.label')} tabIndex={0}
      onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
      {!messages.length && <p class="wb-reply"><Icon name="discord" />{t('workbench.reply')}</p>}
      {conversationEntries(messages, entries).map(({ key, at, text, message, files }) => {
        const task = message?.task ? tasks?.get(message.task) : undefined
        const from = message?.from ?? 'user'
        const repo = task?.repo ?? message?.repo
        const researchKey = message && researchThreadKey(message)
        const approval = researchKey && reports.get(researchKey) === message?.id && repo
        const state = approval && researchKey ? replies.state(researchKey) : undefined
        const displayText = text + (message?.truncated && !/[….]$/.test(text) ? '…' : '')
        const taskState = settings && task?.status === 'run' ? format.stage(settings, task.research ? 'research' : task.stage) : task && t(`workbench.${task.status}`)
        return <div class="wb-message" key={key} data-from={from}>
          <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
          {from === 'bot' ? <Markdown text={displayText} /> : <p>{displayText}</p>}
          {files && <AttachmentChips files={files} />}
          {access === 'available' && !!message?.options?.length && <ReplyOptions id={message.id} options={message.options}
            selection={replySelection ?? ownReplySelection} send={send} disabled={message !== latestReply} reportFailure />}
          {!message && <small>{t('requests.accepted')}</small>}
          {approval && researchKey && repo && (!state || state === 'sending') && <div class="wb-message-actions">
            <button type="button" class="wb-approve" disabled={access !== 'available' || !!state} onClick={() => {
              const sent = replies.approve(researchKey, () => send(t('workbench.proceedRequest', { repo })))
              redraw()
              void sent.then(redraw)
            }}>{t(state === 'sending' ? 'requests.sending' : 'workbench.proceed')}</button>
            <button type="button" disabled={!!state} onClick={() => { replies.dismiss(researchKey); redraw() }}>
              {t('workbench.skipReply')}
            </button>
          </div>}
          {state === 'failed' && <small role="status">{t('requests.failed')}</small>}
          {task && inspect && <button type="button" class="wb-message-task" data-tone={taskIcon(task)}
            onClick={(event) => inspect(task, event.currentTarget)}><i class="wb-dot" />{repoName(repo) || task.title} · {taskState}</button>}
          {!task && message?.task && repo && <small>{repoName(repo)}</small>}
        </div>
      })}
    </div>
    <RequestForm key={session} available={access === 'available'} request={send} attachments={attachments}
      placeholder={t('workbench.requestPlaceholder')} reason={reason}
      shortcuts={quick.map(([key, name]) => ({ text: t(`workbench.${key}`), icon: <Icon name={name} /> }))} />
  </aside>
})
