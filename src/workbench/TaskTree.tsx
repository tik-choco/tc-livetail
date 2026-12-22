import { memo } from 'preact/compat'
import { useMemo, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { EntitySettings } from '../view'
import type { Worker } from './activity'
import type { InspectChild } from './Overview'
import { filterTasks, groupTasks, modelBadge, type Task, type TaskFilter } from './data'
import { Icon } from './Icon'
import { modelTitle, phaseLabel, repoName, taskElapsed, taskIcon, useWorkbenchFormats, workerElapsed, workerName, workerPreview, workerTone } from './presentation'

const filters = ['all', 'run', 'wait', 'end'] as const

export const TaskTree = memo(function TaskTree({ tasks, settings, now, selected, inspect, workers, inspectChild }: {
  tasks: readonly Task[]
  settings: EntitySettings
  now: number
  selected?: string
  workers: ReadonlyMap<string, readonly Worker[]>
  inspectChild: InspectChild
  inspect: (task: Task, trigger: HTMLElement) => void
}) {
  const t = useT()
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
  return <aside class="wb-tree wb-card" aria-label={t('workbench.projects')}>
    <input type="search" value={query} aria-label={t('workbench.filter')} placeholder={t('workbench.filter')}
      onInput={(event) => setQuery(event.currentTarget.value)} />
    <div class="wb-filters">{filters.map((name) => <button type="button" key={name} aria-pressed={filter === name}
      title={t(`workbench.${name}`)} aria-label={t(`workbench.${name}`)} onClick={() => setFilter(name)}>
      <Icon name={name} size={13} />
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
          <button type="button" class="wb-tree-group" title={owner || t('workbench.unassigned')} aria-expanded={expanded(key)} onClick={() => toggle(key)}>
            <Icon name={expanded(key) ? 'chevron' : 'right'} size={12} />
            <b>{owner || t('workbench.unassigned')}</b><small>{t('workbench.repoCount', { count: repos.size })}</small>
          </button>
          {expanded(key) && <ul>{[...repos].map(([repo, items]) => {
            const key = `repo:${repo}`
            return <li key={repo}>
              <button type="button" class="wb-tree-group wb-repo" title={repo || t('workbench.unassigned')} aria-expanded={expanded(key)} onClick={() => toggle(key)}>
                <Icon name={expanded(key) ? 'chevron' : 'right'} size={12} />
                <b title={repo}>{repoName(repo) || t('workbench.unassigned')}</b><small>{format.count(items.length)}</small>
              </button>
              {expanded(key) && <ul>{items.map((task) => {
                const icon = taskIcon(task)
                const model = task.model && modelBadge(task.model)
                const phase = task.status === 'run' ? phaseLabel(task.type, t) : undefined
                const stage = phase ?? format.stage(settings, task.stage)
                const description = `${t(`workbench.${task.status}`)} · ${stage}`
                const children = workers.get(task.runId) ?? []
                const workerKey = `task:${task.key}`
                const open = overrides[workerKey] ?? (selected === task.key || defaultOpen)
                const expandedWorkers = allWorkers[task.key] ?? false
                const { visible, remaining } = workerPreview(children, expandedWorkers)
                const workersLabel = `${task.title} · ${t('workbench.workerCount')}`
                const moreLabel = expandedWorkers ? t('workbench.fewerWorkers') : t('workbench.moreWorkers', { count: format.count(remaining) })
                return <li key={task.key}><div class="wb-tree-task" data-current={selected === task.key || undefined}>
                  {!!children.length && <button type="button" class="wb-worker-toggle" aria-expanded={open}
                    aria-label={workersLabel} title={workersLabel}
                    onClick={() => setOverrides((previous) => ({ ...previous, [workerKey]: !open }))}>
                    <Icon name={open ? 'chevron' : 'right'} size={12} />
                  </button>}
                  <button type="button" class="wb-task-row" title={`${task.title} · ${description}`}
                    aria-current={selected === task.key ? 'true' : undefined} aria-description={description}
                    aria-haspopup="dialog" data-tone={icon}
                    onClick={(event) => inspect(task, event.currentTarget)}>
                    <span class="wb-ellipsis">{task.title}</span>
                    <small>{format.elapsed(taskElapsed(task, now))}</small>
                    <span class="wb-stage-icon" title={description} aria-hidden="true"><Icon name={icon} size={13} /></span>
                    {model && <span class="wb-model" data-model={model} title={modelTitle(task.model!, t)}>{model}</span>}
                  </button>
                </div>
                  {open && !!children.length && <ul>{visible.map((worker) => {
                    const backend = worker.backend && modelBadge(worker.backend)
                    const name = [workerName(worker, t), worker.title].filter(Boolean).join(' ')
                    const state = t(`workbench.worker_${worker.state}`)
                    return <li key={`worker:${worker.id}`}><button type="button" class="wb-worker-row" data-tone={workerTone(worker, now)}
                      title={`${name} · ${state}`} aria-description={worker.state === 'running' ? state : undefined}
                      aria-haspopup="dialog" onClick={(event) => inspectChild(task, { worker: worker.id }, event.currentTarget)}>
                      <Icon name="worker" size={13} /><span class="wb-ellipsis">{name}</span>
                      <small>{worker.state === 'running' ? workerElapsed(worker, now, format) : state}</small>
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
