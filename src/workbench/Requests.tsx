import { memo } from 'preact/compat'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { preview, type AttachmentLimits, type SendRequest } from '../attachments'
import { AttachmentChips, RequestForm } from '../components/RequestForm'
import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { conversationEntries, conversationText, isResearchReply, replyPrefix, repoPrefix, researchFollowUps, taskConversations, type Message, type Submission } from './activity'
import { ChatTabs, ReleaseStrip, useProjects, useUnread, type ChatHistory, type ChatTarget } from './ChatTabs'
import { excerpt, QuotedMessage, ReplyButton } from './MessageReply'
import type { Pane } from './Panels'
import { ProjectSearch } from './ProjectSearch'
import { ResizeGrips } from './ResizeGrips'
import { useFloatingWindow } from './useFloatingWindow'
import { useStickyScroll } from './useStickyScroll'
import { CopyMessage } from './CopyMessage'
import type { RepositoryRecord, Task } from './data'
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
  connected?: boolean
  replaying?: boolean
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
  ['continue', 'continue', 'continue'], ['merge', 'main', 'mergeLabel'],
  ['investigate', 'research', 'investigateLabel'], ['progress', 'progress', 'progressLabel'],
] as const satisfies readonly [string, IconName, string][]

export const Requests = memo(function Requests({ access, session, attachments, connected, replaying, send, entries,
  messages = [], tasks, settings, inspect, chat, openChat, history, records, open = true, toggle, previewRepo, pane, dock, clearance }: RequestProps & {
  messages?: readonly Message[]
  tasks?: ReadonlyMap<string, Task>
  settings?: EntitySettings
  inspect?: (task: Task, element: HTMLElement) => void
  history?: ChatHistory
  records?: ReadonlyMap<string, RepositoryRecord>
  previewRepo?: (repo: string) => void
  open?: boolean
  toggle?: (open: boolean) => void
  /** Set while the chat is docked among the panels. Without it the chat floats. */
  pane?: Pane
  dock?: (docked: boolean) => void
  clearance?: number
  chat?: ChatTarget
  openChat?: (target: ChatTarget) => void
}) {
  const t = useT()
  const { time } = useFormats()
  const format = useWorkbenchFormats()
  const button = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => {
    toggle?.(false)
    button.current?.focus({ preventScroll: true })
  }, [toggle])
  const floating = useFloatingWindow(close, open && !!toggle, clearance)
  const { windowRef, handle, style, grips } = floating
  const { maximized, toggleMax } = pane ?? floating
  useLayoutEffect(() => {
    if (open && toggle) windowRef.current?.querySelector<HTMLElement>('#chat-tab')?.focus({ preventScroll: true })
  }, [open, toggle, windowRef])
  const replies = useMemo(researchFollowUps, [session])
  const replySelection = useReplySelection(session)
  const latestReply = messages.findLast((message) => message.from === 'bot')
  const reports = new Map<string, string>()
  for (const message of messages) {
    const closed = message.task ? tasks?.get(message.task)?.entity.closed : undefined
    if (isResearchReply(message, closed?.outcome === 'succeeded' ? closed.at : undefined)) reports.set(researchThreadKey(message), message.id)
  }
  const [localTarget, setLocalTarget] = useState<ChatTarget>({})
  const select = openChat ?? setLocalTarget
  const conversations = useMemo(() => history ?? taskConversations(conversationEntries(messages, entries), tasks),
    [history, messages, entries, tasks])
  const { threads, rootOf, repoOf } = conversations
  const { task, repo } = chat ?? localTarget
  const projects = useProjects(conversations, records, tasks, repo)
  const root = task && rootOf(task)
  const selected = root && (threads.has(root) || tasks?.has(root)) ? root : undefined
  const chatTitle = (id: string) => threads.get(id)?.title ?? tasks?.get(id)?.title ?? id
  const chatRepo = (id: string) => threads.get(id)?.repo ?? tasks?.get(id)?.repo
  const chatLabel = (id: string, repo = chatRepo(id)) => [repo, chatTitle(id)].filter(Boolean).join(' · ')
  const routeTo = (task?: string) => (repo ? repoPrefix(repo) : '') + (task ? replyPrefix(task, chatLabel(task)) : '')
  const prefix = routeTo(selected)
  const sendHere: SendRequest = (text, ...rest) => send(prefix + text, ...rest)
  const shown = useMemo(() => selected ? threads.get(selected)?.entries ?? []
    : repo ? conversations.entries.filter((entry) => repoOf(entry) === repo) : conversations.entries,
  [conversations, repo, repoOf, selected, threads])
  const { count, unread } = useUnread(conversations, shown, session, open, replaying)
  const [page, setPage] = useState<{ chat?: string; repo?: string; limit: number }>({ limit: pageSize })
  const limit = page.chat === selected && page.repo === repo ? page.limit : pageSize
  const view = JSON.stringify([repo, selected])
  const scroll = useStickyScroll<HTMLDivElement>({ view, open, stick: access !== 'demo', jump: access !== 'demo' || !!(selected || repo) })
  const first = useRef<{ view: string; key?: string }>()
  // New messages must not push out the ones being read further up.
  const held = !scroll.following() && first.current?.view === view
    ? shown.findIndex(({ key }) => key === first.current?.key) : -1
  const latest = Math.max(0, shown.length - limit)
  const older = held < 0 ? latest : Math.min(latest, held)
  useLayoutEffect(() => { first.current = { view, key: shown[older]?.key } })
  const olderLabel = t('workbench.olderMessages', { count: format.count(older) })
  const chats = useMemo(() => [...threads.values()].filter((thread) => !repo || thread.repo === repo)
    .sort((a, b) => b.entries.at(-1)!.at - a.entries.at(-1)!.at), [threads, repo])
  const [, update] = useState(0)
  const redraw = () => update((value) => value + 1)
  const reason = access === 'demo' ? t('workbench.requestDemo')
    : access === 'shared' ? t('workbench.requestShared')
    : access === 'unavailable' ? t('workbench.requestUnavailable') : undefined

  const attachReason = access === 'demo' ? t('requests.attachDemo')
    : access === 'shared' ? t('requests.attachShared')
    : access === 'unavailable' && !connected ? t('requests.attachDisconnected')
    : access !== 'available' || !attachments ? t('requests.noAttachments') : undefined
  const choose = t('workbench.chooseChat')
  const back = t('workbench.recentChat')
  const renderThread = (reply: (quote: string, prefix: string) => void, busy: boolean) => <>
    <div class="wb-chat-bar">
      <ChatTabs tabs={projects} repo={repo} select={select}
        unread={unread} open={open} />
      {(!!chats.length || selected) && <label class="wb-history" title={choose}>
        <Icon name="history" />
        <select value={selected ?? ''} title={choose} aria-label={choose} onChange={({ currentTarget }) => select({ repo, task: currentTarget.value || undefined })}>
          <option value="">{back}</option>
          {selected && !threads.has(selected) && <option value={selected}>{chatLabel(selected, repoName(chatRepo(selected)))}</option>}
          {chats.map(({ task, entries }) => <option key={task} value={task}>
            {`${Array.from(chatLabel(task, repoName(chatRepo(task)))).slice(0, 70).join('')} (${format.count(entries.length)})`}
          </option>)}
        </select>
      </label>}
    </div>
    {repo && <ReleaseStrip key={repo} repo={repo} record={records?.get(repo)} available={access === 'available'} send={send}
      preview={previewRepo && tasks && [...tasks.values()].some((task) => task.repo === repo) ? () => previewRepo(repo) : undefined} />}
    {selected && <div class="wb-chat-title">
      <button type="button" title={back} aria-label={back} onClick={() => select({ repo })}><Icon name="left" /></button>
      <strong class="wb-ellipsis" title={chatLabel(selected)}>{chatTitle(selected)}</strong>
    </div>}
    <div id="chat-panel" role="tabpanel" aria-labelledby="chat-tab">
      <div class="wb-thread" ref={scroll.ref} role="log" aria-label={t('requests.label')} tabIndex={0}
        onScroll={scroll.onScroll}>
        {older > 0 && <button type="button" class="wb-older" title={olderLabel} aria-label={olderLabel} onClick={() => {
          scroll.hold()
          setPage({ chat: selected, repo, limit: shown.length - older + pageSize })
        }}><Icon name="collapse" /> {olderLabel}</button>}
        {shown.slice(older).map((entry) => {
          const { key, at, message, files } = entry
          const task = message?.task ? tasks?.get(message.task) : undefined
          const from = message?.from ?? 'user'
          const destination = repoOf(entry)
          const researchKey = message && researchThreadKey(message)
          const report = researchKey && reports.get(researchKey) === message?.id
          const state = report ? replies.state(researchKey) : undefined
          const displayText = conversationText(entry)
          const taskState = settings && task?.status === 'run' ? format.stage(settings, task.research ? 'research' : task.stage) : task && t(`workbench.${task.status}`)
          return <div class="wb-message" key={key} data-from={from}>
            <div class="wb-message-time"><time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
              <CopyMessage text={displayText} showLabel />
              <ReplyButton disabled={busy} reply={() => reply(excerpt(displayText), routeTo(message?.task ?? selected))} />
            </div>
            {from === 'bot' ? <Markdown text={displayText} /> : <p><QuotedMessage text={displayText} /></p>}
            {files && <AttachmentChips files={files} />}
            {access === 'available' && !!message?.options?.length && <ReplyOptions id={message.id} options={message.options}
              selection={replySelection} send={sendHere} disabled={message !== latestReply} reportFailure withIcon />}
            {!message && <small>{t('requests.accepted')}</small>}
            {report && <small>{t('workbench.researchComplete')}</small>}
            {report && destination && access === 'available' && state !== 'sent' && <div class="wb-message-actions">
              <button type="button" title={t('workbench.proceed')} aria-label={t('workbench.proceed')} disabled={state === 'sending'} onClick={() => {
                const sent = replies.proceed(researchKey, () => sendHere(t('workbench.proceedRequest', { repo: destination })))
                redraw()
                void sent.then(redraw)
              }}><Icon name="run" /> {t(state === 'sending' ? 'requests.sending' : 'workbench.proceed')}</button>
            </div>}
            {state === 'failed' && <small role="status">{t('requests.failed')}</small>}
            {message?.task && <div class="wb-message-links">
              {task && inspect && <button type="button" class="wb-message-task" data-tone={taskIcon(task)}
                title={task.title} aria-label={t('workbench.details', { name: task.title })}
                onClick={(event) => inspect(task, event.currentTarget)}><Icon name={taskIcon(task)} size={13} />{repoName(destination) || task.title} · {taskState}</button>}
              {!task && destination && <small>{repoName(destination)}</small>}
              {!selected && <button type="button" class="wb-message-chat" title={t('workbench.taskChat')} aria-label={t('workbench.taskChat')}
                onClick={() => select({ repo, task: message.task })}><Icon name="discord" size={13} /></button>}
            </div>}
          </div>
        })}
      </div>
    </div>
  </>
  const form = <RequestForm key={session} open={open} available={access === 'available'} request={send} attachments={attachments}
    prefix={prefix} route={view} attachReason={attachReason}
    placeholder={selected ? t('workbench.taskChatPlaceholder') : repo
      ? t('workbench.repoPlaceholder', { repo: repoName(repo)! }) : t('workbench.requestPlaceholder')} reason={reason}
    shortcuts={quick.map(([key, name, label]) => ({ text: t(`workbench.${key}`), label: t(`workbench.${label}`), icon: <Icon name={name} size={16} /> }))}>
    {renderThread}
  </RequestForm>
  if (!toggle) return form
  const label = t(open ? 'requests.closeChat' : 'requests.openChat')
  const dockLabel = t(pane ? 'workbench.floatChat' : 'workbench.dockChat')
  const maxLabel = t(maximized ? 'workbench.restore' : 'workbench.maximize')
  return <>
    <button type="button" class="wb-chat-toggle" ref={button} aria-expanded={open} aria-controls="wb-chat"
      title={label} aria-label={label} aria-describedby={!open && count ? 'wb-chat-count' : undefined}
      onClick={() => open ? close() : toggle(true)}>
      <Icon name={open ? 'close' : 'discord'} size={24} />
      {!open && count > 0 && <span id="wb-chat-count" aria-label={t('requests.unreadCount', { count })}>{format.count(count)}</span>}
    </button>
    <section class="wb-card wb-chat-window" ref={windowRef} id="wb-chat" role="dialog" aria-label={t('requests.thread')}
      hidden={!open} {...(pane?.root ?? { style, 'data-max': maximized || undefined })}>
      {pane ? pane.grip : !maximized && open && <ResizeGrips {...grips} minHeight={340} />}
      <header {...(pane?.header
        ?? { ...handle, role: 'group', title: t('plan.moveWindow'), 'aria-label': t('plan.moveWindow'), tabIndex: maximized ? undefined : 0 })}>
        {!pane && <Icon name="grip" />}
        <ProjectSearch projects={projects} repo={repo} unread={unread} select={(repo) => {
          select({ repo })
          const next = windowRef.current?.querySelector<HTMLElement>('#request-text:not([disabled])')
          ;(next ?? windowRef.current?.querySelector<HTMLElement>('#chat-tab'))?.focus({ preventScroll: true })
        }} />
        {dock && <button type="button" class="wb-chat-dock" onClick={() => dock(!pane)} title={dockLabel} aria-label={dockLabel}>
          <Icon name={pane ? 'overlay' : 'dock'} />
        </button>}
        <button type="button" onClick={toggleMax} title={maxLabel} aria-label={maxLabel} aria-pressed={maximized}>
          <Icon name={maximized ? 'restore' : 'maximize'} />
        </button>
        <button type="button" title={t('common.close')} aria-label={t('common.close')} onClick={close}><Icon name="close" /></button>
      </header>
      {form}
    </section>
  </>
})
