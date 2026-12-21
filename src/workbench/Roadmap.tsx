import type { ComponentChildren } from 'preact'
import { useCallback, useRef, useState } from 'preact/hooks'
import { Dialog } from '../components/Dialog'
import { useFormats, useT } from '../lib/i18n'
import type { Theme } from '../hooks/useTheme'
import { Icon } from './Icon'
import { PlanChat } from './PlanChat'
import { PlanDiscussion, type DiscussionEntry } from './PlanDiscussion'
import { EpicEditor, ObjectiveCard, ObjectiveEditor, PlanButton, planId } from './PlanEditors'
import { PlanTasks } from './PlanTasks'
import { epicTaskCounts, objectiveProgress, planLimits, quarterKey, quarterOf, quarterSpan, type Plan, type PlanCommand, type TaskDefinition } from './plan'
import type { PlanActions } from './PlanEditors'
import type { Task } from './data'
import './roadmap.css'

const colors = [1, 2, 3, 2, 1, 3]

export function Roadmap({ active, theme, controls, notice, plan, actions, preview, runFor, showRun }: {
  active: boolean; theme: Theme; controls: ComponentChildren; notice?: ComponentChildren
  plan: Plan; actions: PlanActions; preview?: boolean
  runFor: (id: string) => Task | undefined; showRun: (id: string) => void
}) {
  const t = useT()
  const { number } = useFormats()
  const [start, setStart] = useState(() => quarterOf(new Date()))
  const [sort, setSort] = useState('default')
  const [query, setQuery] = useState('')
  const [chatOpen, setChatOpen] = useState(false)
  const [discussionOpen, setDiscussionOpen] = useState(false)
  const [entry, setEntry] = useState<DiscussionEntry>()
  const [adding, setAdding] = useState(false)
  const [editEpic, setEditEpic] = useState<string>()
  const [deletion, setDeletion] = useState<{ command: PlanCommand; label: string }>()
  const chatToggle = useRef<HTMLButtonElement>(null)
  const discussionTrigger = useRef<HTMLElement>()
  const closeChat = useCallback(() => {
    setChatOpen(false)
    setAdding(false)
    chatToggle.current?.focus({ preventScroll: true })
  }, [])
  const closeDiscussion = useCallback(() => {
    setDiscussionOpen(false)
    const trigger = discussionTrigger.current
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    else chatToggle.current?.focus({ preventScroll: true })
  }, [])
  const order = (id: string) => (plan.index?.objectives.indexOf(id) ?? -1) + 1
  const color = (id: string) => colors[(order(id) - 1) % colors.length]
  const filtered = plan.objectives.filter(({ title, krs }) =>
    [title, ...krs.map(({ text }) => text)].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())))
  if (sort !== 'default') filtered.sort((a, b) => {
    const first = objectiveProgress(a)
    const second = objectiveProgress(b)
    if (first === undefined) return second === undefined ? 0 : 1
    if (second === undefined) return -1
    return (sort === 'asc' ? 1 : -1) * (first - second)
  })
  const status = actions.sending ? t('requests.sending')
    : actions.waiting.some((item) => item.op !== 'ask' || !item.thread) ? t('plan.waiting') : undefined
  const feedback = actions.error ? t(actions.error) : status
  const disabled = !!actions.reason || actions.sending
  const objectiveFull = (plan.index?.objectives.length ?? 0) >= planLimits.objectives
  const epicFull = (plan.index?.epics.length ?? 0) >= planLimits.epics
  const showReason = actions.reason
  const currentEpic = plan.epics.find(({ id }) => id === editEpic)
  const remove = (command: PlanCommand, label: string) => setDeletion({ command, label })
  const definitionsSupported = !!plan.index?.tasks
  const demo = !!preview && definitionsSupported
  const canDiscuss = definitionsSupported && (!actions.reason || demo)
  const canViewDiscussions = canDiscuss || (definitionsSupported && plan.chats.some((chat) => chat.thread))
  const chatVisible = discussionOpen || chatOpen
  function openDiscussion(context?: string, objective?: string) {
    if (!canViewDiscussions) return
    if (!discussionOpen) discussionTrigger.current = document.activeElement as HTMLElement
    if (context && !demo) setEntry({ id: planId(), context, objective })
    else if (!entry && !plan.chats.some((chat) => chat.thread)) setEntry({ id: planId() })
    else if (context && demo) {
      const chat = plan.chats.find((chat) => chat.thread && !chat.draft && chat.objective === objective)
      if (chat) setEntry({ id: chat.thread })
    }
    setChatOpen(false)
    setDiscussionOpen(true)
  }
  const discussTask = (task: TaskDefinition) => openDiscussion(
    t('plan.contextTask', { title: task.title, id: task.id, repo: task.repo }),
    plan.epics.find(({ id }) => id === task.epic)?.objective)
  const taskProps = { epics: plan.epics, actions, active, demo, feedback, discuss: discussTask, remove, runFor, showRun }
  const byEpic = new Map<string, TaskDefinition[]>()
  for (const task of plan.tasks) {
    const parent = plan.index?.epics.includes(task.epic) ? task.epic : ''
    const list = byEpic.get(parent) ?? []
    list.push(task)
    byEpic.set(parent, list)
  }

  return <div class="workbench roadmap" data-theme={theme} hidden={!active}>
    <h1 class="wb-sr">{t('plan.title')}</h1>
    <header class="plan-header">
      <div class="plan-header-status">
        {actions.error && <p class="plan-error" role="status">{t(actions.error)}</p>}
        {status && <p class="plan-muted" role="status">{status}</p>}
        {showReason && <p class="plan-muted">{t(showReason)}</p>}
        {!plan.index && showReason === 'plan.readOnly' && <p class="plan-muted">{t('plan.unsupported')}</p>}
      </div>
      {canViewDiscussions && <button type="button" class="plan-primary plan-discussion-entry"
        aria-expanded={discussionOpen} aria-controls="plan-discussion" onClick={() => openDiscussion()}>
        <Icon name="discord" />{t(actions.reason && !demo ? 'plan.viewDiscussions' : 'plan.beginDiscussion')}
      </button>}
      {controls}
    </header>
    {notice && <div class="plan-notices">{notice}</div>}
    <section class="wb-card plan-roadmap" aria-label={t('plan.roadmap')}>
      <div class="plan-timeline">
        <div class="plan-quarter-nav" aria-label={t('plan.quarters')}>
          <PlanButton class="plan-back" icon="left" label={t('plan.previousQuarter')} disabled={start === 0} onClick={() => setStart(start - 1)} />
          <PlanButton icon="right" label={t('plan.nextQuarter')} disabled={start >= 9999 * 4} onClick={() => setStart(start + 1)} />
        </div>
        {Array.from({ length: 4 }, (_, i) => <div class="plan-quarter wb-mono" key={i}>{quarterKey(start + i).replace('Q', ' Q')}</div>)}
        {plan.epics.flatMap((epic) => {
          const span = quarterSpan(epic.from, epic.to, start)
          if (!span) return []
          const counts = epicTaskCounts(epic, byEpic.get(epic.id) ?? [])
          const values = { count: number.format(counts.definitions), started: number.format(counts.started) }
          const countLabel = definitionsSupported ? t('plan.epicTaskCounts', values)
            : t('workbench.taskCount', { count: number.format(epic.tasks.length) })
          return [<div class="plan-timeline-row" key={epic.id}>
            <span class="plan-epic-label" title={epic.title}>
              <span class="wb-ellipsis">{epic.title}</span>
              {definitionsSupported && <small class="plan-epic-mobile-status">{t(`plan.${epic.status}`)}</small>}
            </span>
            <button type="button" class="plan-epic-bar" data-color={color(epic.objective)}
              data-definitions={definitionsSupported || undefined}
              style={{ '--start': span.column, '--end': span.end }} aria-expanded={editEpic === epic.id}
              title={`${epic.title} · ${epic.from} – ${epic.to} · ${t(`plan.${epic.status}`)} · ${countLabel}`}
              aria-label={`${epic.title} · ${t(`plan.${epic.status}`)} · ${countLabel}`} onClick={() => setEditEpic(editEpic === epic.id ? undefined : epic.id)}>
              <span class="plan-epic-status wb-ellipsis">
                {!!order(epic.objective) && <span class="plan-epic-order">O{order(epic.objective)} · </span>}
                {t(`plan.${epic.status}`)}
              </span>
              <small class="wb-mono">{definitionsSupported ? <>
                <span class="plan-count-wide">{countLabel}</span>
                <span class="plan-count-compact" aria-hidden="true"><Icon name="plan" size={10} />{values.count}<Icon name="run" size={10} />{values.started}</span>
              </> : countLabel}</small>
            </button>
          </div>]
        })}
      </div>
      {currentEpic && <div class="plan-epic-detail">
        <div class="plan-epic-detail-heading">
          <p><strong>{currentEpic.title}</strong> · {currentEpic.from} – {currentEpic.to} · {t(`plan.${currentEpic.status}`)}</p>
          {canDiscuss && <button type="button" onClick={() => openDiscussion(
            t('plan.contextEpic', { title: currentEpic.title, id: currentEpic.id }), currentEpic.objective)}>{t('plan.discussThis')}</button>}
        </div>
        {!actions.reason && <div class="plan-epic-edit-row">
          <EpicEditor key={currentEpic.id} epic={currentEpic} start={start} full={false}
            objectives={plan.objectives} actions={actions} close={() => setEditEpic(undefined)} />
          <PlanButton icon="trash" label={t('plan.removeEpic')} disabled={disabled}
            onClick={() => remove({ op: 'removeEpic', id: currentEpic.id }, currentEpic.title)} />
        </div>}
        {definitionsSupported && <PlanTasks key={currentEpic.id} {...taskProps} epic={currentEpic} tasks={byEpic.get(currentEpic.id) ?? []} />}
      </div>}
      <EpicEditor objectives={plan.objectives} start={start} full={epicFull} actions={actions} />
    </section>
    <section class="plan-objectives" aria-label={t('plan.objectives')}>
      {plan.objectives.length > 0 && <div class="plan-filters">
        <input type="search" value={query} aria-label={t('plan.filter')} placeholder={t('plan.filter')}
          onInput={(event) => setQuery(event.currentTarget.value)} />
        <label>{t('plan.sort')} <select value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
          <option value="default">{t('plan.defaultOrder')}</option>
          <option value="asc">{t('plan.ascending')}</option>
          <option value="desc">{t('plan.descending')}</option>
        </select></label>
      </div>}
      {!plan.objectives.length && <p class="plan-muted">{t(canDiscuss ? 'plan.discussionEmpty' : 'plan.empty')}</p>}
      {!!plan.objectives.length && !filtered.length && <p class="plan-muted">{t('plan.noMatches')}</p>}
      <div class="plan-cards">
        {filtered.map((objective) => <ObjectiveCard key={objective.id} objective={objective} color={color(objective.id)} order={order(objective.id)}
          taskCount={plan.epics.reduce((sum, epic) => sum + (epic.objective === objective.id
            ? epicTaskCounts(epic, byEpic.get(epic.id) ?? []).started : 0), 0)}
          discuss={canDiscuss ? () => openDiscussion(t('plan.contextObjective', { title: objective.title, id: objective.id }), objective.id) : undefined}
          actions={actions} remove={remove} />)}
      </div>
    </section>
    {definitionsSupported && <PlanTasks {...taskProps} tasks={byEpic.get('') ?? []} />}
    {definitionsSupported && <PlanDiscussion active={active} open={discussionOpen && canViewDiscussions} close={closeDiscussion}
      plan={plan} actions={actions} entry={entry} select={setEntry} feedback={feedback} demo={demo}
      showLegacy={plan.chats.some((chat) => !chat.thread) ? () => { setDiscussionOpen(false); setChatOpen(true) } : undefined} />}
    <PlanChat active={active} open={chatOpen} close={closeChat} objectives={plan.objectives} chats={plan.chats.filter((chat) => !chat.thread)}
      actions={actions} feedback={feedback}
      creating={adding && !definitionsSupported ? <div class="plan-add-objective">
        <strong>{t('plan.addObjective')}</strong>
        <ObjectiveEditor actions={actions} close={() => setAdding(false)} />
      </div> : undefined} />
    {definitionsSupported && <Dialog id="plan-create-objective" className="plan-confirm" open={adding && active}
      title={t('plan.addObjective')} close={() => setAdding(false)}>
      {adding && <ObjectiveEditor actions={actions} close={() => setAdding(false)} />}
      {feedback && <p role="status">{feedback}</p>}
    </Dialog>}
    <div class="plan-floating-actions">
      <PlanButton icon="plus" label={t(objectiveFull ? 'plan.limit' : 'plan.addObjective', { count: planLimits.objectives })}
        disabled={disabled || objectiveFull} aria-expanded={adding} onClick={() => {
          setAdding(!adding)
          if (!definitionsSupported) setChatOpen(true)
        }} />
      {(!definitionsSupported || canViewDiscussions || plan.chats.some((chat) => !chat.thread)) &&
        <button ref={chatToggle} type="button" class="plan-primary" aria-expanded={chatVisible}
          aria-controls={canViewDiscussions && !chatOpen ? 'plan-discussion' : 'plan-chat'}
          aria-label={t(chatVisible ? 'plan.closeChat' : canViewDiscussions ? 'plan.discussion' : 'plan.chat')}
          title={t(chatVisible ? 'plan.closeChat' : canViewDiscussions ? 'plan.discussion' : 'plan.chat')}
          onClick={() => chatOpen ? closeChat() : discussionOpen ? closeDiscussion() : canViewDiscussions ? openDiscussion() : setChatOpen(true)}>
          <Icon name={chatVisible ? 'close' : 'discord'} size={22} />
        </button>}
    </div>
    <Dialog id="plan-remove" className="plan-confirm" open={!!deletion && active} title={t('plan.confirmRemove')} close={() => setDeletion(undefined)}>
      {deletion && <>
        <p>{t('plan.removePrompt', { title: deletion.label })}</p>
        <div class="plan-row-actions">
          <button type="button" autoFocus onClick={() => setDeletion(undefined)}>{t('common.close')}</button>
          <button type="button" disabled={disabled} onClick={() => {
            void actions.submit(deletion.command).then((ok) => { if (ok) setDeletion(undefined) })
          }}>{t('plan.remove')}</button>
        </div>
        {feedback && <p role="status">{feedback}</p>}
      </>}
    </Dialog>
  </div>
}
