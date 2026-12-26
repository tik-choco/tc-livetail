import type { ComponentChildren } from 'preact'
import { useCallback, useRef, useState } from 'preact/hooks'
import { Dialog } from '../components/Dialog'
import { useFormats, useT } from '../lib/i18n'
import type { Theme } from '../hooks/useTheme'
import { Icon } from './Icon'
import { PanelCard, useNarrow, useScreenPanels, type LayoutSource, type PanelLayoutState } from './Panels'
import { planLayout, planPanelIds } from './panelLayout'
import { PlanAsks } from './PlanAsks'
import { PlanDiscussion, type DiscussionContext, type DiscussionEntry } from './PlanDiscussion'
import { EpicEditor, ObjectiveCard, PlanButton, planId } from './PlanEditors'
import { PlanTasks } from './PlanTasks'
import { epicTaskCounts, objectiveProgress, planLimits, quarterKey, quarterOf, quarterSpan, updatedByAi, type Plan, type PlanCommand, type TaskDefinition } from './plan'
import type { PlanActions } from './PlanEditors'
import type { Task } from './data'
import './roadmap.css'

const colors = [1, 2, 3, 2, 1, 3]

export const planSource: LayoutSource = { key: 'tc-livetail.plan.layout', ids: planPanelIds, initial: () => planLayout }

export function Roadmap({ active, theme, controls, notice, attention, layout, plan, actions, preview, runFor, showRun }: {
  active: boolean; theme: Theme; controls: ComponentChildren; notice?: ComponentChildren; attention?: ComponentChildren; layout: PanelLayoutState
  plan: Plan; actions: PlanActions; preview?: boolean
  runFor: (id: string) => Task | undefined; showRun: (id: string) => void
}) {
  const t = useT()
  const { number } = useFormats()
  const [start, setStart] = useState(() => quarterOf(new Date()))
  const [sort, setSort] = useState('default')
  const [query, setQuery] = useState('')
  const [chatOpen, setChatOpen] = useState(() => matchMedia('(min-width: 1001px)').matches)
  const [entry, setEntry] = useState<DiscussionEntry>()
  const [contexts, setContexts] = useState(new Map<string, DiscussionContext>())
  const [editEpic, setEditEpic] = useState<string>()
  const [deletion, setDeletion] = useState<{ command: PlanCommand; label: string }>()
  const chatToggle = useRef<HTMLButtonElement>(null)
  const chatTrigger = useRef<HTMLElement>()
  const closeChat = useCallback(() => {
    setChatOpen(false)
    if (!document.activeElement?.closest('#plan-discussion')) return
    const trigger = chatTrigger.current
    if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus({ preventScroll: true })
    else chatToggle.current?.focus({ preventScroll: true })
  }, [])
  const order = (id: string) => (plan.index?.objectives.indexOf(id) ?? -1) + 1
  const color = (id: string) => colors[(order(id) - 1) % colors.length] ?? 0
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
  const currentEpic = plan.epics.find(({ id }) => id === editEpic)
  const remove = (command: PlanCommand, label: string) => setDeletion({ command, label })
  const definitionsSupported = !!plan.index?.tasks
  const demo = !!preview && definitionsSupported
  const canDiscuss = definitionsSupported && (!actions.reason || demo)
  const canViewDiscussions = !actions.reason || demo || plan.chats.length > 0
  const chatVisible = chatOpen && canViewDiscussions
  const discussionLabel = t(canDiscuss && !demo ? 'plan.beginDiscussion' : 'plan.viewDiscussions')
  // A narrow screen shows one panel at a time, so the chat always takes that place there.
  const single = useNarrow()
  const docked = single || !!layout.docked
  const labels = { asks: t('plan.asks'), roadmap: t('plan.roadmap'), objectives: t('plan.objectives'),
    definitions: t('plan.unassignedTasks'), discussion: t('plan.discussion') }
  const { panes, overlay, menu } = useScreenPanels(layout, labels, {
    asks: plan.tasks.some(({ ask }) => ask), definitions: definitionsSupported, discussion: chatVisible && docked,
  })
  function showChat(next: DiscussionEntry) {
    chatTrigger.current = document.activeElement as HTMLElement
    setEntry(next)
    setChatOpen(true)
    if (docked) layout.reveal('discussion')
  }
  function newDiscussion() {
    showChat({ id: planId(), focus: 'composer' })
  }
  function openDiscussion(title: string, text: string, objective?: string) {
    if (demo) {
      const chat = plan.chats.find((chat) => chat.thread && !chat.draft && chat.objective === objective)
      showChat({ id: chat?.thread || undefined, focus: 'heading' })
      return
    }
    const id = planId()
    setContexts((current) => new Map(current).set(id, { title, text, objective }))
    showChat({ id, focus: 'composer' })
  }
  const discussTask = (task: TaskDefinition) => openDiscussion(task.title,
    t('plan.contextTask', { title: task.title, id: task.id, repo: task.repo }),
    plan.epics.find(({ id }) => id === task.epic)?.objective)
  const taskProps = { epics: plan.epics, actions, active, demo, feedback, discuss: discussTask, remove, runFor, showRun }
  const updated = updatedByAi(plan.chats)
  const byEpic = new Map<string, TaskDefinition[]>()
  for (const task of plan.tasks) {
    const parent = plan.index?.epics.includes(task.epic) ? task.epic : ''
    const list = byEpic.get(parent) ?? []
    list.push(task)
    byEpic.set(parent, list)
  }

  return <div class="workbench roadmap" data-screen="plan" data-theme={theme} hidden={!active}>
    <h1 class="wb-sr">{t('plan.title')}</h1>
    <header class="plan-header">
      <div class="plan-header-status">
        {actions.error && <p class="plan-error" role="status">{t(actions.error)}</p>}
        {status && <p class="plan-muted" role="status">{status}</p>}
        {!plan.index && actions.reason === 'plan.readOnly' && <p class="plan-muted">{t('plan.unsupported')}</p>}
      </div>
      {active && menu}
      {controls}
      <div class="plan-chat-actions">
        <PlanButton icon="plus" label={t('plan.addObjective')}
          aria-describedby={actions.reason ? 'plan-action-reason' : undefined}
          disabled={!!actions.reason || (!definitionsSupported && objectiveFull)} aria-controls="plan-discussion" onClick={newDiscussion} />
        {canViewDiscussions && <button ref={chatToggle} type="button" class="plan-primary" aria-expanded={chatVisible}
          aria-controls="plan-discussion"
          aria-label={t(chatVisible ? 'plan.closeChat' : 'plan.discussion')}
          title={t(chatVisible ? 'plan.closeChat' : 'plan.discussion')}
          onClick={() => chatVisible ? closeChat() : showChat({ ...entry, focus: 'heading' })}>
          <Icon name={chatVisible ? 'close' : 'discord'} size={20} />
        </button>}
      </div>
      {notice && <div class="plan-notices">{notice}</div>}
      {attention}
    </header>
    <PlanAsks pane={panes.asks} active={active} plan={plan} actions={actions} demo={demo} />
    <PanelCard pane={panes.roadmap} icon="calendar" title={labels.roadmap} className="plan-roadmap">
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
          const total = t('workbench.taskCount', { count: number.format(counts.total) })
          const countLabel = definitionsSupported ? `${total} · ${t('plan.epicTaskCounts', values)}` : total
          return [<div class="plan-timeline-row" key={epic.id}>
            <span class="plan-epic-label" title={epic.title}>
              <span class="wb-ellipsis">{epic.title}</span>
              <small class="plan-epic-mobile-status">{t(`plan.${epic.status}`)}</small>
            </span>
            <button type="button" class="plan-epic-bar" data-color={color(epic.objective)}
              style={{ '--start': span.column, '--end': span.end }} aria-expanded={editEpic === epic.id}
              title={`${epic.title} · ${epic.from} – ${epic.to} · ${t(`plan.${epic.status}`)} · ${countLabel}`}
              aria-label={`${epic.title} · ${t(`plan.${epic.status}`)} · ${countLabel}`} onClick={() => setEditEpic(editEpic === epic.id ? undefined : epic.id)}>
              <span class="plan-epic-status wb-ellipsis">
                {!!order(epic.objective) && `O${order(epic.objective)} · `}
                {t(`plan.${epic.status}`)}
              </span>
              <small class="wb-mono">{total}</small>
            </button>
          </div>]
        })}
      </div>
      {currentEpic && <div class="plan-epic-detail">
        <div class="plan-epic-detail-heading">
          <p><strong>{currentEpic.title}</strong> · {currentEpic.from} – {currentEpic.to} · {t(`plan.${currentEpic.status}`)}</p>
          {canDiscuss && <button type="button" onClick={() => openDiscussion(currentEpic.title,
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
    </PanelCard>
    <PanelCard pane={panes.objectives} icon="plan" title={labels.objectives} className="plan-objectives">
      <div class="plan-filters">
        {canViewDiscussions && <button type="button" class="plan-discussion-entry" title={discussionLabel} aria-label={discussionLabel}
          aria-expanded={chatVisible} aria-controls="plan-discussion" onClick={() => showChat({ ...entry, focus: 'heading' })}>
          <Icon name="discord" />{t('plan.discussion')}
        </button>}
        {plan.objectives.length > 0 && <>
          <input type="search" value={query} aria-label={t('plan.filter')} placeholder={t('plan.filter')}
            onInput={(event) => setQuery(event.currentTarget.value)} />
          <label>{t('plan.sort')} <select value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
            <option value="default">{t('plan.defaultOrder')}</option>
            <option value="asc">{t('plan.ascending')}</option>
            <option value="desc">{t('plan.descending')}</option>
          </select></label>
        </>}
      </div>
      {!plan.objectives.length && (canDiscuss && !demo ? <div class="wb-card plan-empty">
        <h2>{t('plan.discussionPrompt')}</h2>
        <button class="plan-primary" type="button" onClick={newDiscussion}>{t('plan.beginDiscussion')}</button>
      </div> : <p class="plan-muted">{t('plan.empty')}</p>)}
      {!!plan.objectives.length && !filtered.length && <p class="plan-muted">{t('plan.noMatches')}</p>}
      <div class="plan-cards">
        {filtered.map((objective) => <ObjectiveCard key={objective.id} objective={objective} color={color(objective.id)} order={order(objective.id)}
          taskCount={plan.epics.reduce((sum, epic) => sum + (epic.objective === objective.id
            ? epicTaskCounts(epic, byEpic.get(epic.id) ?? []).total : 0), 0)}
          discuss={canDiscuss ? () => openDiscussion(objective.title, t('plan.contextObjective', { title: objective.title, id: objective.id }), objective.id) : undefined}
          updated={updated.get(objective.id)} actions={actions} remove={remove} />)}
      </div>
    </PanelCard>
    {definitionsSupported && <PanelCard pane={panes.definitions} icon="task" title={labels.definitions} className="plan-unassigned"
      extra={<small class="wb-mono">{number.format(byEpic.get('')?.length ?? 0)}</small>}>
      <PlanTasks {...taskProps} tasks={byEpic.get('') ?? []} />
    </PanelCard>}
    {active && overlay}
    <PlanDiscussion pane={docked ? panes.discussion : undefined} dock={single ? undefined : layout.dock} active={active} open={chatVisible} close={closeChat} plan={plan} actions={actions}
      entry={entry} select={setEntry} context={entry?.id ? contexts.get(entry.id) : undefined}
      clearContext={(id) => setContexts((current) => {
        const next = new Map(current)
        next.delete(id)
        return next
      })} feedback={feedback} demo={demo} objectiveFull={objectiveFull} />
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
