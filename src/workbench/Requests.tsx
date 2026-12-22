import { memo } from 'preact/compat'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { preview, type AttachmentLimits, type SendRequest } from '../attachments'
import { AttachmentChips, RequestForm } from '../components/RequestForm'
import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { conversationEntries, isResearchReply, replyPrefix, researchDecisions, taskConversations, withoutReplyPrefix, type Message, type Submission } from './activity'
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

const pageSize = 12

const quick = [
  ['continue', 'continue'], ['merge', 'main'], ['investigate', 'research'], ['progress', 'progress'],
] as const satisfies readonly [string, IconName][]

export const Requests = memo(function Requests({ access, session, attachments, send, entries, messages = [], tasks, settings, inspect, decisions, replySelection, chat, openChat }: RequestProps & {
  messages?: readonly Message[]
  tasks?: ReadonlyMap<string, Task>
  settings?: EntitySettings
  inspect?: (task: Task, element: HTMLElement) => void
  decisions?: ReturnType<typeof researchDecisions>
  replySelection?: ReturnType<typeof useReplySelection>
  chat?: string
  openChat?: (task?: string) => void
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
  const conversation = useMemo(() => conversationEntries(messages, entries), [messages, entries])
  const { threads, rootOf } = useMemo(() => taskConversations(conversation), [conversation])
  const root = chat && rootOf(chat)
  const selected = root && openChat && (threads.has(root) || tasks?.has(root)) ? root : undefined
  const chatTitle = (id: string) => threads.get(id)?.title ?? tasks?.get(id)?.title ?? id
  const chatRepo = (id: string) => tasks?.get(id)?.repo ?? threads.get(id)?.entries.find(({ message }) => message?.repo)?.message?.repo
  const chatLabel = (id: string, repo = chatRepo(id)) => [repo, chatTitle(id)].filter(Boolean).join(' · ')
  const prefix = selected ? replyPrefix(selected, chatLabel(selected)) : ''
  const sendHere: SendRequest = (text, ...rest) => send(prefix + text, ...rest)
  const shown = selected ? threads.get(selected)?.entries ?? [] : conversation
  const [page, setPage] = useState<{ chat?: string; limit: number }>({ limit: pageSize })
  const limit = page.chat === selected ? page.limit : pageSize
  const older = Math.max(0, shown.length - limit)
  const fromBottom = useRef<number>()
  const chats = useMemo(() => [...threads.values()].sort((a, b) => b.entries.at(-1)!.at - a.entries.at(-1)!.at), [threads])
  useLayoutEffect(() => {
    const el = thread.current
    if (el && fromBottom.current !== undefined) el.scrollTop = el.scrollHeight - fromBottom.current
    fromBottom.current = undefined
  }, [limit])
  useLayoutEffect(() => {
    follow.current = true
    if (thread.current && selected) thread.current.scrollTop = thread.current.scrollHeight
  }, [selected])
  const [, update] = useState(0)
  const redraw = () => update((value) => value + 1)
  useEffect(() => {
    if (thread.current && follow.current && access !== 'demo') thread.current.scrollTop = thread.current.scrollHeight
  }, [entries, messages, access, selected])
  const reason = access === 'demo' ? t('workbench.requestDemo')
    : access === 'shared' ? t('workbench.requestShared')
    : access === 'unavailable' ? t('workbench.requestUnavailable') : undefined

  return <aside class="wb-card wb-requests" aria-label={t('requests.label')}>
    {openChat && (!!chats.length || selected) && <div class="wb-chat-bar">
      {selected && <button type="button" title={t('workbench.recentChat')} aria-label={t('workbench.recentChat')}
        onClick={() => openChat(undefined)}><Icon name="left" /></button>}
      <select value={selected ?? ''} aria-label={t('workbench.chooseChat')} onChange={({ currentTarget }) => openChat(currentTarget.value || undefined)}>
        <option value="">{t('workbench.recentChat')}</option>
        {selected && !threads.has(selected) && <option value={selected}>{chatLabel(selected, repoName(chatRepo(selected)))}</option>}
        {chats.map(({ task, entries }) => <option key={task} value={task}>
          {`${Array.from(chatLabel(task, repoName(chatRepo(task)))).slice(0, 70).join('')} (${format.count(entries.length)})`}
        </option>)}
      </select>
    </div>}
    <div class="wb-thread" ref={thread} role="log" aria-label={t('requests.label')} tabIndex={0}
      onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
      {older > 0 && <button type="button" class="wb-older" onClick={() => {
        const el = thread.current
        fromBottom.current = el ? el.scrollHeight - el.scrollTop : undefined
        setPage({ chat: selected, limit: limit + pageSize })
      }}>{t('workbench.olderMessages', { count: format.count(older) })}</button>}
      {!messages.length && <p class="wb-reply"><Icon name="discord" />{t('workbench.reply')}</p>}
      {shown.slice(older).map(({ key, at, text, message, files }) => {
        const task = message?.task ? tasks?.get(message.task) : undefined
        const from = message?.from ?? 'user'
        const repo = task?.repo ?? message?.repo
        const researchKey = message && researchThreadKey(message)
        const approval = researchKey && reports.get(researchKey) === message?.id && repo
        const state = approval && researchKey ? replies.state(researchKey) : undefined
        const displayText = withoutReplyPrefix(text) + (message?.truncated && !/[….]$/.test(text) ? '…' : '')
        const taskState = settings && task?.status === 'run' ? format.stage(settings, task.research ? 'research' : task.stage) : task && t(`workbench.${task.status}`)
        return <div class="wb-message" key={key} data-from={from}>
          <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
          {from === 'bot' ? <Markdown text={displayText} /> : <p>{displayText}</p>}
          {files && <AttachmentChips files={files} />}
          {access === 'available' && !!message?.options?.length && <ReplyOptions id={message.id} options={message.options}
            selection={replySelection ?? ownReplySelection} send={sendHere} disabled={message !== latestReply} reportFailure />}
          {!message && <small>{t('requests.accepted')}</small>}
          {approval && researchKey && repo && (!state || state === 'sending') && <div class="wb-message-actions">
            <button type="button" class="wb-approve" disabled={access !== 'available' || !!state} onClick={() => {
              const sent = replies.approve(researchKey, () => sendHere(t('workbench.proceedRequest', { repo })))
              redraw()
              void sent.then(redraw)
            }}>{t(state === 'sending' ? 'requests.sending' : 'workbench.proceed')}</button>
            <button type="button" disabled={!!state} onClick={() => { replies.dismiss(researchKey); redraw() }}>
              {t('workbench.skipReply')}
            </button>
          </div>}
          {state === 'failed' && <small role="status">{t('requests.failed')}</small>}
          {message?.task && <div class="wb-message-links">
            {task && inspect && <button type="button" class="wb-message-task" data-tone={taskIcon(task)}
              onClick={(event) => inspect(task, event.currentTarget)}><i class="wb-dot" />{repoName(repo) || task.title} · {taskState}</button>}
            {!task && repo && <small>{repoName(repo)}</small>}
            {openChat && !selected && <button type="button" class="wb-message-chat" title={t('workbench.taskChat')} aria-label={t('workbench.taskChat')}
              onClick={() => openChat(message.task)}><Icon name="discord" size={13} /></button>}
          </div>}
        </div>
      })}
    </div>
    <RequestForm key={session} available={access === 'available'} request={send} attachments={attachments}
      prefix={prefix}
      placeholder={t(selected ? 'workbench.taskChatPlaceholder' : 'workbench.requestPlaceholder')} reason={reason}
      shortcuts={quick.map(([key, name]) => ({ text: t(`workbench.${key}`), icon: <Icon name={name} /> }))} />
  </aside>
})
