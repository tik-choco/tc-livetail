import { useWatchHistory, type HistoryStatus } from '../../hooks/useActivityHistory'
import { useMemo, useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import type { Step } from '../activity'
import { repositoryRecords, type RepositoryRecord, type Task } from '../data'
import { Icon } from '../Icon'
import { repoName } from '../presentation'
import { ResizeGrips } from '../ResizeGrips'
import type { ScreenProps } from '../screens'
import { sampleReview } from './demo'
import { Feedback } from './Feedback'
import { Preview } from './Preview'
import { parseReview, type ReviewRecord } from './record'
import { useSubmission } from './submission'
import { Tests } from './Tests'
import './review.css'

function projects(tasks: ReadonlyMap<string, Task>) {
  const repos = new Map<string, { task: Task; finished?: Task }>()
  const at = (task: Task) => task.entity.closed?.at ?? task.latestWork?.at ?? task.started ?? 0
  for (const task of tasks.values()) {
    if (!task.repo) continue
    const current = repos.get(task.repo)
    const latest = !current || at(task) > at(current.task) ? task : current.task
    const finished = task.entity.closed && (!current?.finished || at(task) > at(current.finished)) ? task : current?.finished
    repos.set(task.repo, { task: latest, finished })
  }
  return repos
}

function PanelHeading({ side, folded, toggle }: { side: 'left' | 'right'; folded: boolean; toggle: () => void }) {
  const t = useT()
  const name = t(side === 'left' ? 'review.apps' : 'workbench.reviewView')
  const label = t(folded ? 'workbench.expandGroup' : 'workbench.collapseGroup', { name })
  return <h2>
    <span><Icon name={side === 'left' ? 'all' : 'checklist'} />{name}</span>
    <button class="rv-fold" title={label} aria-label={label} aria-expanded={!folded} onClick={toggle}>
      <Icon name={(side === 'left') !== folded ? 'left' : 'right'} />
    </button>
  </h2>
}

export function Review(screen: ScreenProps) {
  const t = useT()
  const { frame, activity, tasks, preview } = screen
  const rows = frame.series.between(-Infinity, Infinity)
  const records = useMemo(() => {
    const records = new Map<string, ReviewRecord>()
    for (const { event: { data } } of rows) {
      if (data.type !== 'review') continue
      const r = parseReview(data.review)
      if (r && r.rev > (records.get(r.repo)?.rev ?? 0)) records.set(r.repo, r)
    }
    if (preview) records.set(sampleReview.repo, sampleReview)
    return records
  }, [rows, preview])
  const delivery = useMemo(() => repositoryRecords(rows, frame.model, frame.settings), [rows, frame.model, frame.settings])
  const apps = useMemo(() => projects(tasks), [tasks])
  const initialRepo = preview && apps.has(sampleReview.repo) ? sampleReview.repo : apps.keys().next().value
  const [selected, select] = useState(screen.repo ?? initialRepo)
  const [left, setLeft] = useState(268)
  const [right, setRight] = useState(340)
  const [foldLeft, setFoldLeft] = useState(false)
  const [foldRight, setFoldRight] = useState(false)
  const repo = selected && apps.has(selected) ? selected : initialRepo
  if (selected !== repo) select(repo)
  useWatchHistory(screen.history, [...apps.values()].map(({ task }) => task.runId), 'step')
  if (!repo) return <div class="wb-empty">{t('review.empty')}</div>
  const steps = (task: Task) => activity.stepsFor(task.runId).filter(s => ['test', 'build', 'lint'].includes(s.kind))
  const { task } = apps.get(repo)!
  return <div class="rv" style={{ '--rv-left': (foldLeft ? 48 : left) + 'px', '--rv-right': (foldRight ? 48 : right) + 'px' }}>
    <aside class="wb-card rv-list" data-folded={foldLeft || undefined}>
      <PanelHeading side="left" folded={foldLeft} toggle={() => setFoldLeft(!foldLeft)} />
      <div>{[...apps].map(([name, app]) => {
        const history = screen.history?.status(app.task.runId, 'step')
        const failed = history ? 0 : steps(app.task).filter(s => s.state === 'failed').length
        const record = delivery.get(name)
        const count = record?.pending.size ?? 0
        const status = history ? t(history === 'loading' ? 'status.loadingActivity' : 'status.activityFailed') : failed ? t('review.failed', { count: failed }) : count ? t('review.pending', { count })
          : Number.isFinite(record?.releasedAt) ? t('review.clean') : t('requests.noRecord')
        const title = (app.finished ?? app.task).title
        return <button key={name} title={name + ' · ' + title} aria-pressed={name === repo} onClick={() => select(name)}>
          <strong class="wb-mono wb-ellipsis">{repoName(name)}</strong>
          <small data-tone={failed || history === 'failed' ? 'blocked' : count ? 'working' : 'queued'}>{status}</small>
          <span class="wb-ellipsis">{title}</span>
        </button>
      })}</div>
      {!foldLeft && <ResizeGrips directions={['e']} minWidth={204} onSize={box => setLeft(box.width)} reset={() => setLeft(268)} />}
    </aside>
    <Application key={repo} repo={repo} task={task} record={records.get(repo)} delivery={delivery.get(repo)}
      steps={steps(task)} history={screen.history?.status(task.runId, 'step')} screen={screen} setRight={setRight} folded={foldRight} toggle={() => setFoldRight(!foldRight)} />
  </div>
}

function Application({ repo, task, record, delivery, steps, history, screen, setRight, folded, toggle }: {
  repo: string; task: Task; record?: ReviewRecord; screen: ScreenProps; setRight: (value: number) => void
  delivery?: RepositoryRecord; steps: Step[]; history?: HistoryStatus; folded: boolean; toggle: () => void
}) {
  const request = useSubmission(screen)
  const current = record?.task === task.runId ? record : undefined
  return <>
    <section class="wb-card rv-center" aria-label={repo}>
      <Preview repo={repo} record={record} demo={screen.preview} request={request} unpublished={delivery?.pending.size ?? 0} />
      <Tests key={task.runId} repo={repo} request={request} steps={history ? [] : steps} history={history} flows={current?.flows} sample={current === sampleReview} />
    </section>
    <aside class="wb-card rv-side" data-folded={folded || undefined}>
      <div class="rv-feedback">
        <PanelHeading side="right" folded={folded} toggle={toggle} />
        <Feedback task={task} record={current}
          repo={repo} request={request} screen={screen} delivery={delivery} />
      </div>
      {!folded && <ResizeGrips directions={['w']} minWidth={305} onSize={box => setRight(box.width)} reset={() => setRight(340)} />}
    </aside>
  </>
}
