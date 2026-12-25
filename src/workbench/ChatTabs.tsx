import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { SendRequest } from '../attachments'
import { Dialog } from '../components/Dialog'
import { useT } from '../lib/i18n'
import { repoPrefix, type taskConversations } from './activity'
import type { RepositoryRecord, Task } from './data'
import { Icon } from './Icon'
import { repoName, useWorkbenchFormats } from './presentation'

export type ChatTarget = { repo?: string; task?: string; worker?: string; owner?: string }
export type ChatHistory = ReturnType<typeof taskConversations>

// Track IDs so simultaneous arrivals count separately and updates don't count twice.
export function useUnread(history: ChatHistory, shown: ChatHistory['entries'], session: number, open: boolean, replaying?: boolean) {
  const state = useRef({ session, ids: new Set<string>(), initial: true })
  if (state.current.session !== session) state.current = { session, ids: new Set<string>(), initial: true }
  const read = state.current
  const visible = open ? new Set(shown) : undefined
  const unread = new Set<string>()
  const seen: string[] = []
  let count = 0
  for (const entry of history.entries) {
    const message = entry.message
    if (message?.from !== 'bot' || read.ids.has(message.id)) continue
    if (read.initial || replaying || visible?.has(entry)) seen.push(message.id)
    else {
      count++
      unread.add('')
      const name = history.repoOf(entry)
      if (name) unread.add(name)
    }
  }
  useLayoutEffect(() => {
    for (const id of seen) read.ids.add(id)
    // The final replay batch may arrive together with the change to live mode.
    read.initial = !!replaying
  })
  return { count, unread }
}

/** Every project with any activity, latest first, after '' for all of them. */
export function useProjects(history: ChatHistory, records?: ReadonlyMap<string, RepositoryRecord>, tasks?: ReadonlyMap<string, Task>, repo?: string) {
  return useMemo(() => {
    const activity = new Map<string, number>()
    function track(name: string | undefined, at: number) {
      if (name) activity.set(name, Math.max(at, activity.get(name) ?? -Infinity))
    }
    records?.forEach(({ at }, name) => track(name, at))
    tasks?.forEach((task) => track(task.repo, task.latestWork?.at ?? task.entity.lastAt ?? 0))
    for (const entry of history.entries) track(history.repoOf(entry), entry.at)
    if (repo && !activity.has(repo)) activity.set(repo, 0)
    return ['', ...[...activity.keys()].sort((a, b) => activity.get(b)! - activity.get(a)!)]
  }, [history, records, tasks, repo])
}

export function ChatTabs({ tabs, repo, select, unread, open }: {
  tabs: readonly string[]
  repo?: string
  select: (chat: ChatTarget) => void
  unread: ReadonlySet<string>
  open: boolean
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const active = repo ?? ''
  const revealed = useRef<string>()
  const inView = useRef(true)
  useLayoutEffect(() => {
    if (!open) {
      revealed.current = undefined
      return
    }
    // Activity reorders the tabs. Follow the selected one unless the reader scrolled it out of view.
    if (revealed.current !== active) inView.current = true
    revealed.current = active
    const el = list.current
    const current = el?.querySelector<HTMLElement>('[aria-selected=true]')
    if (!el || !current) return
    const reveal = () => {
      if (!inView.current) return
      const right = current.offsetLeft + current.offsetWidth
      if (current.offsetLeft < el.scrollLeft) el.scrollLeft = current.offsetLeft
      else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [active, tabs, open])
  return <div class="wb-chat-tabs" role="tablist" ref={list} aria-label={t('workbench.repository')} onScroll={({ currentTarget: el }) => {
    const current = el.querySelector<HTMLElement>('[aria-selected=true]')
    if (current) inView.current = current.offsetLeft >= el.scrollLeft - 1
      && current.offsetLeft + current.offsetWidth <= el.scrollLeft + el.clientWidth + 1
  }} onKeyDown={(event) => {
    const index = tabs.indexOf(active)
    const next = event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined
    if (next === undefined) return
    event.preventDefault()
    event.currentTarget.querySelectorAll('button')[next].focus()
    select({ repo: tabs[next] || undefined })
  }}>
    {tabs.map((name, index) => {
      const title = name || t('requests.all')
      const hasUnread = unread.has(name)
      return <button key={name} role="tab" type="button" id={active === name ? 'chat-tab' : undefined}
        aria-controls="chat-panel" aria-selected={active === name} tabIndex={active === name ? 0 : -1}
        title={title} aria-label={hasUnread ? t('requests.unread', { name: title }) : title}
        onClick={() => select({ repo: name || undefined })}>
        {index ? <span class="wb-mono wb-ellipsis">{repoName(name)}</span> : <Icon name="web" />}
        {hasUnread && <span aria-hidden="true" class="wb-unread" />}
      </button>
    })}
  </div>
}

export function ReleaseStrip({ repo, record, available, send, preview }: {
  repo: string; record?: RepositoryRecord; available: boolean; send: SendRequest; preview?: () => void
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<'sending' | 'failed'>()
  const sending = useRef(false)
  const count = record?.pending.size ?? 0
  const summary = count ? t('requests.pending', { count: format.count(count) })
    : t(record?.main ? 'requests.released' : 'requests.noRecord')
  const disabled = !available || !count || status === 'sending'
  const release = t('requests.release')
  const title = t('requests.releaseTitle', { repo })
  const confirm = t('requests.confirmRelease')
  async function approve() {
    if (disabled || sending.current) return
    sending.current = true
    setStatus('sending')
    try {
      await send(repoPrefix(repo) + t('requests.releaseRequest'))
      setOpen(false)
      setStatus(undefined)
    } catch {
      setStatus('failed')
    } finally {
      sending.current = false
    }
  }
  return <div class="wb-release">
    <div class="wb-ellipsis">
      <div class="wb-mono wb-ellipsis" title={repo}>{repo}</div>
      <small role="status" title={summary}>{!open && status ? t(`requests.${status}`) : summary}</small>
    </div>
    {preview && <button type="button" title={t('requests.previewApp')} aria-label={t('requests.previewApp')} onClick={preview}>
      <Icon name="run" size={15} />{t('requests.previewApp')}</button>}
    <button type="button" class={disabled ? undefined : 'wb-approve'} disabled={disabled} title={release} aria-label={release} aria-haspopup="dialog"
      onClick={() => { setStatus(undefined); setOpen(true) }}><Icon name="rocket" size={15} />{release}</button>
    {open && <Dialog id="release-dialog" open title={title} close={() => setOpen(false)}
      heading={<><span class="wb-rocket"><Icon name="rocket" size={22} /></span>{title}</>}>
      <p>{t('requests.releaseDescription')}</p>
      <dl>
        <dt>{t('requests.changes')}</dt>
        <dd>develop → main · {t('workbench.taskCount', { count: format.count(count) })}
          <ul>{record && [...record.pending].map((entity) => <li key={entity.key}>{entity.label ?? entity.id}</li>)}</ul>
        </dd>
        <dt>{t('requests.checks')}</dt><dd>{t('requests.checkDetails')}</dd>
      </dl>
      <p role="status">{status && t(`requests.${status}`)}</p>
      <div class="dialog-actions">
        <button type="button" disabled={status === 'sending'} title={t('common.cancel')} aria-label={t('common.cancel')} onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </button>
        <button type="button" class="wb-approve" title={confirm} aria-label={confirm} disabled={disabled} onClick={() => void approve()}>
          {confirm}
        </button>
      </div>
    </Dialog>}
  </div>
}
