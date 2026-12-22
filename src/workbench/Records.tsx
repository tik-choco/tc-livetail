import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { Settings } from '../view'
import { costOf, dash, eventKind, eventType, text, type Task, type workbenchData } from './data'
import { minute, modelLabel, modelTitle } from './data'
import { failureName, repoName, taskIcon, useWorkbenchFormats } from './presentation'

export const Records = memo(function Records({ data, issues, start, end, settings, inspect }: {
  data: ReturnType<typeof workbenchData>
  issues: readonly Task[]
  start: number
  end: number
  settings: Settings
  inspect: (task: Task, trigger: HTMLElement) => void
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const period = Math.max(1, end - start)
  const lanes = useMemo(() => {
    const groups = new Map<string, { task: Task; left: number; right: number; track: number }[]>()
    const offset = (at: number) => Math.max(0, Math.min(100, (at - start) / period * 100))
    for (const task of data.tasks) {
      const last = task.entity.closed?.at ?? (task.status === 'end' ? task.latestWork?.at : end)
      const first = task.started ?? (task.duration !== undefined && last !== undefined ? last - task.duration : task.latestWork?.at)
      if (first === undefined || last === undefined || first > end || last < start) continue
      const left = Math.min(99, offset(first))
      const right = Math.max(left + 1, offset(last))
      const repo = task.repo ?? ''
      if (!groups.has(repo)) groups.set(repo, [])
      groups.get(repo)!.push({ task, left, right, track: 0 })
    }
    return [...groups].map(([repo, segments]) => {
      const tracks: number[] = []
      for (const item of segments.sort((a, b) => a.left - b.left || a.right - b.right)) {
        const free = tracks.findIndex((right) => right + .2 <= item.left)
        item.track = free === -1 ? tracks.length : free
        tracks[item.track] = item.right
      }
      return { repo, segments, height: tracks.length }
    })
  }, [data.tasks, start, end, period])
  const total = data.total ?? 0
  const relative = (step: number) => step === 4 ? t('workbench.now')
    : `−${format.elapsed(period * (4 - step) / 4)}`

  return <div class="wb-view wb-records">
    <section aria-label={t('workbench.timeline')} class="wb-period">
      {!lanes.length && <p class="wb-empty">{t('workbench.noEvents')}</p>}
      {lanes.map(({ repo, segments, height }) => <div class="wb-period-row" key={repo}>
        <span class="wb-ellipsis wb-mono" title={repo}>{repoName(repo) || t('workbench.unassigned')}</span>
        <div class="wb-period-track" style={{ height: `${6 + height * 14}px` }}>
          {segments.map(({ task, left, right, track }) => <button class="wb-segment" type="button" key={task.key} data-tone={taskIcon(task)}
            style={{ left: `${left}%`, width: `${right - left}%`, top: `${3 + track * 14}px` }}
            aria-label={t('workbench.details', { name: task.title })} title={task.title} aria-haspopup="dialog"
            onClick={(event) => inspect(task, event.currentTarget)} />)}
        </div>
      </div>)}
      {!!lanes.length && <div class="wb-period-labels wb-mono">
        {[0, 1, 2, 3, 4].map((step) => <time key={step} dateTime={new Date(start + period * step / 4).toISOString()}>
          {period >= minute ? relative(step) : format.time.format(start + period * step / 4)}</time>)}
      </div>}
    </section>
    <div class="wb-record-summary">
      <section aria-label={t('workbench.issues')} class="wb-issues">
        {!issues.length && <p class="wb-empty">{t('workbench.noIssues')}</p>}
        {issues.map((task) => {
          const issue = task.failed ? 'failed' : task.failure.blocked ? 'blocked' : task.type === 'interrupted' ? 'interrupted' : 'stalled'
          return <button type="button" key={task.key} data-tone={issue === 'failed' || issue === 'blocked' ? 'blocked' : 'halted'}
            aria-haspopup="dialog" onClick={(event) => inspect(task, event.currentTarget)}>
            <i class="wb-dot" /><span>
              <strong>{[repoName(task.repo), task.title].filter(Boolean).join(' · ')}</strong>
              <small>{[t(`workbench.${issue}`), failureName(task.failure.label, t), task.latestWork && format.time.format(task.latestWork.at)].filter(Boolean).join(' · ')}</small>
            </span>
          </button>
        })}
      </section>
      <section class="wb-costs" aria-label={t('workbench.costByKind')}>
        {!data.costs.length && <p class="wb-empty">{t('workbench.noCost')}</p>}
        {data.costs.map(([kind, amount]) => <div key={kind}>
          <p><span>{kind}</span><span class="wb-mono">{format.money(amount)}</span></p>
          <span class="wb-meter" aria-hidden="true"><span style={{ width: `${total ? amount / total * 100 : 0}%` }} /></span>
        </div>)}
      </section>
    </div>
    <div class="wb-table-wrap" tabIndex={0} role="region" aria-label={t('workbench.recent')}>
      <table class="wb-table">
        <thead><tr>{(['time', 'kind', 'repository', 'model', 'result', 'cost'] as const).map((key) =>
          <th key={key} scope="col">{t(`workbench.${key}`)}</th>)}</tr></thead>
        <tbody>{data.recent.map((row, index) => {
          const type = eventType(row, settings)
          const model = text(row.event.data.model)
          const result = text(row.event.data.result) ?? (type ? settings.entity.done.get(type) : undefined)
          const tone = result === 'failed' ? 'blocked' : result === 'succeeded' || result === 'success' ? 'end' : undefined
          return <tr key={index}>
            <td>{format.time.format(row.at)}</td><td>{type ?? eventKind(row) ?? dash}</td>
            <td>{text(row.event.data.repo) ?? dash}</td><td>{model ? <span title={modelTitle(model, t)}>{modelLabel(model)}</span> : dash}</td>
            <td data-tone={tone}>{result ?? dash}</td><td>{format.money(costOf(row))}</td>
          </tr>
        })}
          {!data.recent.length && <tr><td colSpan={6}>{t('workbench.noEvents')}</td></tr>}
        </tbody>
      </table>
    </div>
  </div>
})
