import { memo } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { ResizeGrips, type usePanelSize } from './ResizeGrips'
import { useT } from '../lib/i18n'
import type { EntitySettings } from '../view'
import type { Worker } from './activity'
import type { ChatTarget } from './ChatTabs'
import { filterTasks, groupTasks, modelBadge, modelTitle, type Task, type TaskFilter } from './data'
import { Icon } from './Icon'
import { phaseLabel, repoName, taskElapsed, taskIcon, useWorkbenchFormats, workerElapsed, workerName, workerPreview, workerTone } from './presentation'

const filters = ['all', 'run', 'wait', 'end'] as const

const dockKey = 'tc-livetail.panel.dock'
export function useTaskDock() {
  const [state, setState] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(dockKey) ?? '{}')
      return { right: saved.right === true, collapsed: saved.collapsed === true }
    } catch { return { right: false, collapsed: false } }
  })
  useEffect(() => {
    try { localStorage.setItem(dockKey, JSON.stringify(state)) } catch { /* Storage may be unavailable. */ }
  }, [state])
  return {
    ...state,
    dock: (right: boolean) => setState((current) => ({ ...current, right })),
    collapse: (collapsed: boolean) => setState((current) => ({ ...current, collapsed })),
  }
}

export const TaskTree = memo(function TaskTree({ tasks, settings, now, chat, openChat, selectTask, workers, selectWorker,
  right, dock, collapsed, collapse, grips }: {
  grips: ReturnType<typeof usePanelSize>['grips']
  tasks: readonly Task[]
  settings: EntitySettings
  now: number
  chat: ChatTarget
  openChat: (target: ChatTarget) => void
  workers: ReadonlyMap<string, readonly Worker[]>
  selectWorker: (task: Task, worker: string, trigger: HTMLElement) => void
  selectTask: (task: Task) => void
} & ReturnType<typeof useTaskDock>) {
  const t = useT()
  const side = t(right ? 'workbench.dockLeft' : 'workbench.dockRight')
  const action = t(collapsed ? 'workbench.expandGroup' : 'workbench.collapseGroup', { name: t('workbench.tasksTitle') })
  const drag = useRef<number>()
  const [drop, setDrop] = useState<'left' | 'right'>()
  const format = useWorkbenchFormats()
  const [filter, setFilter] = useState<TaskFilter>('all')
  const [query, setQuery] = useState('')
  const [defaultOpen, setDefaultOpen] = useState(true)
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [allWorkers, setAllWorkers] = useState<Record<string, boolean>>({})
  const groups = useMemo(() => groupTasks(filterTasks(tasks, filter, query)), [tasks, filter, query])
  const expanded = (key: string) => overrides[key] ?? defaultOpen
  const toggle = (key: string) => setOverrides((previous) => ({ ...previous, [key]: !expanded(key) }))
  const setAll = (value: boolean) => {
    setOverrides({})
    setDefaultOpen(value)
  }
  function group(key: string, name: string, label: string, count: string, target: ChatTarget, current: boolean) {
    const title = name || t('workbench.unassigned')
    const action = t(expanded(key) ? 'workbench.collapseGroup' : 'workbench.expandGroup', { name: title })
    return <div class="wb-tree-group">
      <button type="button" class="wb-group-toggle" title={action} aria-label={action} aria-expanded={expanded(key)}
        onClick={() => toggle(key)}><Icon name={expanded(key) ? 'chevron' : 'right'} size={12} /></button>
      <button type="button" class="wb-group-name" title={title} aria-current={current ? 'true' : undefined}
        onClick={() => openChat(target)}><b class="wb-ellipsis">{label || title}</b><small>{count}</small></button>
    </div>
  }
  return <aside class="wb-tree wb-card" aria-label={t('workbench.projects')}>
    <header class="wb-tree-header" onPointerDown={(event) => {
      if (event.button || (event.target as Element).closest('button')) return
      drag.current = event.clientX
      event.currentTarget.setPointerCapture(event.pointerId)
    }} onPointerMove={(event) => {
      if (drag.current !== undefined && Math.abs(event.clientX - drag.current) > 6) setDrop(event.clientX > innerWidth / 2 ? 'right' : 'left')
    }} onPointerUp={(event) => {
      if (drag.current !== undefined && Math.abs(event.clientX - drag.current) > 6) dock(event.clientX > innerWidth / 2)
      drag.current = undefined
      setDrop(undefined)
    }} onLostPointerCapture={() => { drag.current = undefined; setDrop(undefined) }}>
      <Icon name="grip" /><strong>{t('workbench.tasksTitle')}</strong>
      <button type="button" class="wb-dock" aria-label={side} title={side} onClick={() => dock(!right)}><Icon name="dock" /></button>
      <button type="button" class="wb-collapse" aria-label={action} title={action} aria-expanded={!collapsed}
        onClick={() => collapse(!collapsed)}><Icon name={right !== collapsed ? 'right' : 'left'} /></button>
    </header>
    {drop && <div class="wb-drop-side" data-side={drop} aria-hidden="true" />}
    {!collapsed && <ResizeGrips {...grips} directions={[right ? 'w' : 'e']} />}
    <input type="search" value={query} aria-label={t('workbench.filter')} placeholder={t('workbench.filter')}
      onInput={(event) => setQuery(event.currentTarget.value)} />
    <div class="wb-filters">{filters.map((name) => <button type="button" key={name} aria-pressed={filter === name}
      title={t(`workbench.${name}`)} aria-label={t(`workbench.${name}`)} onClick={() => setFilter(name)}>
      <Icon name={name} size={13} />{t(`workbench.${name}`)}
    </button>)}</div>
    <div class="wb-tree-actions">
      <button type="button" title={t('workbench.expandAll')} aria-label={t('workbench.expandAll')} onClick={() => setAll(true)}><Icon name="expand" /></button>
      <button type="button" title={t('workbench.collapseAll')} aria-label={t('workbench.collapseAll')} onClick={() => setAll(false)}><Icon name="collapse" /></button>
    </div>
    <div class="wb-tree-scroll" onKeyDown={(event) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      const buttons = [...event.currentTarget.querySelectorAll('button')]
      const current = buttons.indexOf(event.target as HTMLButtonElement)
      if (current < 0) return
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : current + (event.key === 'ArrowDown' ? 1 : -1)
      event.preventDefault()
      buttons[index]?.focus()
    }}>
      {groups.size === 0 && <p class="wb-empty">{t('workbench.noTasks')}</p>}
      <ul>{[...groups].map(([owner, repos]) => {
        const key = `owner:${owner}`
        return <li key={owner}>
          {group(key, owner, owner, t('workbench.repoCount', { count: repos.size }), { owner }, chat.owner === owner)}
          {expanded(key) && <ul>{[...repos].map(([repo, items]) => {
            const key = `repo:${repo}`
            return <li key={repo}>
              {group(key, repo, repoName(repo) ?? '', format.count(items.length), { repo: repo || undefined },
                !!repo && chat.repo === repo && !chat.task)}
              {expanded(key) && <ul>{items.map((task) => {
                const icon = taskIcon(task)
                const model = task.model && modelBadge(task.model)
                const phase = task.status === 'run' ? phaseLabel(task.type, t) : undefined
                const stage = phase ?? format.stage(settings, task.stage)
                const description = `${t(`workbench.${task.status}`)} · ${stage}`
                const elapsed = format.elapsed(taskElapsed(task, now)).replace(/\s/g, '')
                const current = chat.task === task.runId
                const children = workers.get(task.runId) ?? []
                const workerKey = `task:${task.key}`
                const open = overrides[workerKey] ?? (current || defaultOpen)
                const expandedWorkers = allWorkers[task.key] ?? false
                const { visible, remaining } = workerPreview(children, expandedWorkers)
                const workersLabel = `${task.title} · ${t('workbench.workerCount')}`
                const moreLabel = expandedWorkers ? t('workbench.fewerWorkers') : t('workbench.moreWorkers', { count: format.count(remaining) })
                return <li key={task.key}><div class="wb-tree-task">
                  {!!children.length && <button type="button" class="wb-worker-toggle" aria-expanded={open}
                    aria-label={workersLabel} title={workersLabel}
                    onClick={() => setOverrides((previous) => ({ ...previous, [workerKey]: !open }))}>
                    <Icon name={open ? 'chevron' : 'right'} size={12} />
                  </button>}
                  <button type="button" class="wb-task-row" title={`${task.title} · ${description} · ${elapsed}`} aria-label={task.title}
                    aria-current={current && !chat.worker ? 'true' : undefined} aria-description={description}
                    data-tone={icon} onClick={() => selectTask(task)}>
                    <span class="wb-ellipsis">{task.title}</span>
                    {task.status !== 'end' && <small>{task.status === 'wait' ? t('workbench.wait') : elapsed}</small>}
                    <span class="wb-stage-icon" title={description} aria-hidden="true"><Icon name={icon} size={13} /></span>
                    {model && <span class="wb-model" data-model={model} title={modelTitle(task.model!, t)}>{model}</span>}
                  </button>
                </div>
                  {open && !!children.length && <ul>{visible.map((worker) => {
                    const backend = worker.backend && modelBadge(worker.backend)
                    const name = [workerName(worker, t), worker.title].filter(Boolean).join(' ')
                    const state = t(`workbench.worker_${worker.state}`)
                    return <li key={`worker:${worker.id}`}><button type="button" class="wb-worker-row" data-tone={workerTone(worker, now)}
                      title={`${name} · ${state}`} aria-label={name} aria-current={current && chat.worker === worker.id ? 'true' : undefined}
                      aria-description={state}
                      aria-haspopup="dialog" onClick={(event) => selectWorker(task, worker.id, event.currentTarget)}>
                      <span class="wb-ellipsis">{name}</span>
                      <small>{worker.state === 'running' ? workerElapsed(worker, now, format).replace(/\s/g, '') : state}</small>
                      <Icon name={worker.state === 'running' ? 'worker' : worker.state === 'done' ? 'end' : 'blocked'} size={13} />
                      {backend && <span class="wb-model" data-model={backend}>{backend}</span>}
                    </button></li>
                  })}
                    {remaining > 0 && <li key="worker-preview"><button type="button" class="wb-worker-more" aria-expanded={expandedWorkers}
                      aria-label={moreLabel} aria-description={task.title} title={moreLabel}
                      onClick={() => setAllWorkers((previous) => ({ ...previous, [task.key]: !previous[task.key] }))}>
                      <Icon name={expandedWorkers ? 'collapse' : 'expand'} size={13} />{moreLabel}
                    </button></li>}
                  </ul>}
                </li>
              })}</ul>}
            </li>
          })}</ul>}
        </li>
      })}</ul>
    </div>
  </aside>
})
