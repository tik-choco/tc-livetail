import { memo } from 'preact/compat'
import { useMemo, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { EntitySettings } from '../view'
import type { Worker } from './activity'
import type { InspectChild } from './Overview'
import { filterTasks, groupTasks, modelBadge, type Task, type TaskFilter } from './data'
import { Icon } from './Icon'
import { phaseLabel, repoName, taskElapsed, taskIcon, useWorkbenchFormats, workerElapsed, workerName, workerTone } from './presentation'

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
          <button type="button" class="wb-tree-group" aria-expanded={expanded(key)} onClick={() => toggle(key)}>
            <Icon name={expanded(key) ? 'chevron' : 'right'} size={12} />
            <b>{owner || t('workbench.unassigned')}</b><small>{t('workbench.repoCount', { count: repos.size })}</small>
          </button>
          {expanded(key) && <ul>{[...repos].map(([repo, items]) => {
            const key = `repo:${repo}`
            return <li key={repo}>
              <button type="button" class="wb-tree-group wb-repo" aria-expanded={expanded(key)} onClick={() => toggle(key)}>
                <Icon name={expanded(key) ? 'chevron' : 'right'} size={12} />
                <b title={repo}>{repoName(repo) || t('workbench.unassigned')}</b><small>{format.count(items.length)}</small>
              </button>
              {expanded(key) && <ul>{items.map((task) => {
                const icon = taskIcon(task)
                const model = task.model && modelBadge(task.model)
                const phase = task.status === 'run' ? phaseLabel(task.type, t) : undefined
                const stage = phase ?? format.stage(settings, task.stage)
                const children = workers.get(task.runId) ?? []
                const workerKey = `task:${task.key}`
                const open = overrides[workerKey] ?? (selected === task.key || defaultOpen)
                return <li key={task.key}><div class="wb-tree-task" data-current={selected === task.key || undefined}>
                  {!!children.length && <button type="button" class="wb-worker-toggle" aria-expanded={open}
                    aria-label={`${task.title} · ${t('workbench.workerCount')}`}
                    onClick={() => setOverrides((previous) => ({ ...previous, [workerKey]: !open }))}>
                    <Icon name={open ? 'chevron' : 'right'} size={12} />
                  </button>}
                  <button type="button" class="wb-task-row" title={phase ? `${task.title} · ${phase}` : task.title}
                  aria-current={selected === task.key ? 'true' : undefined} aria-description={stage}
                  aria-haspopup="dialog" data-tone={icon} data-status={task.status}
                  onClick={(event) => inspect(task, event.currentTarget)}>
                  <i class="wb-dot" aria-label={t(`workbench.${task.status}`)} />
                  <span class="wb-ellipsis">{task.title}</span>
                  <small>{format.elapsed(taskElapsed(task, now))}</small>
                  <span class="wb-stage-icon" title={stage} aria-hidden="true"><Icon name={icon} size={13} /></span>
                  {model && <span class="wb-model" data-model={model} title={task.model}>{model}</span>}
                </button></div>
                  {open && !!children.length && <ul>{children.map((worker) => {
                    const backend = worker.backend && modelBadge(worker.backend)
                    const name = [workerName(worker, t), worker.title].filter(Boolean).join(' ')
                    return <li key={worker.id}><button type="button" class="wb-worker-row" data-tone={workerTone(worker, now)}
                      title={name} aria-haspopup="dialog" onClick={(event) => inspectChild(task, { worker: worker.id }, event.currentTarget)}>
                      <i class="wb-dot" /><span class="wb-ellipsis">{name}</span>
                      <small>{worker.state === 'running' ? workerElapsed(worker, now, format) : t(`workbench.worker_${worker.state}`)}</small>
                      {backend && <span class="wb-model" data-model={backend}>{backend}</span>}
                    </button></li>
                  })}</ul>}
                </li>
              })}</ul>}
            </li>
          })}</ul>}
        </li>
      })}</ul>
    </div>
  </aside>
})
