import { createPortal } from 'preact/compat'
import { useMemo, useRef, useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import { Icon } from '../Icon'
import { Menu } from '../Menu'
import { usePanelLayout, usePanels } from '../Panels'
import { scheduleLayout, schedulePanelIds } from '../panelLayout'
import { useSubmission } from '../review/submission'
import type { ScreenProps } from '../screens'
import { sampleSchedule } from './demo'
import { useScheduleFormats } from './format'
import { Jobs, Switch } from './Jobs'
import { Popover, type Anchor } from './Popover'
import { Proposals } from './Proposals'
import { applySchedule, effective, hasOwn, needsApproval, parseSchedule, scheduleCommand,
  type Change, type Job, type Operation, type ScheduleRecord, type Stage } from './record'
import { Sheet } from './Sheet'
import './schedule.css'

// The header and the panels share the width, less the padding of the screen.
const layoutSource = { key: 'tc-livetail.schedule.layout', ids: schedulePanelIds, initial: () => scheduleLayout(innerWidth - 40) }
const none: ScheduleRecord = { rev: 0, commands: [], timeZone: 'UTC', repos: [], jobs: [] }

export function Schedule(screen: ScreenProps) {
  const { frame, now, preview, toolbar } = screen
  const t = useT()
  const request = useSubmission(screen)
  const [initial] = useState(() => preview ? sampleSchedule(now) : undefined)
  const [sample, setSample] = useState(initial)
  const rows = frame.series.between(-Infinity, Infinity)
  const latest = useMemo(() => {
    if (preview) return
    let latest: ScheduleRecord | undefined
    for (const { event: { data } } of rows) {
      if (data.type !== 'schedule') continue
      const record = parseSchedule(data.schedule)
      if (record && record.rev > (latest?.rev ?? 0)) latest = record
    }
    return latest
  }, [preview, rows])
  const source = sample ?? latest
  const [sent, setSent] = useState<{ action: Operation; rev: number }>()
  const waiting = !!sent && !!source && source.rev <= sent.rev
  // Show the requested state until the bot publishes the result.
  const record = useMemo(() => source && waiting ? applySchedule(source, sent.action) : source, [source, waiting, sent])
  const shown = record ?? none
  const [project, setProject] = useState<string>()
  const index = project === undefined ? -1 : shown.repos.indexOf(project)
  const repo = index < 0 ? undefined : index
  const target = repo === undefined ? undefined : project
  const [sheet, setSheet] = useState<{ job: string; anchor: Anchor }>()
  const [ask, setAsk] = useState<{ job: string; stage: Stage; changes: Change[]; anchor: Anchor }>()
  const proposalList = useRef<HTMLDivElement>(null)
  const format = useScheduleFormats(now, shown.timeZone)
  const blocked = !preview && !!request.reason
  const can = (op: Operation['op']) => !blocked && shown.commands.includes(op)
  const editable = can('save')

  async function perform(action: Operation) {
    if (!source || waiting || (!preview && request.reason)) return false
    const text = scheduleCommand(source, action)
    if (!text) return false
    if (preview) {
      setSample({ ...applySchedule(source, action, initial?.jobs), rev: source.rev + 1 })
      return true
    }
    setSent({ action, rev: source.rev })
    const accepted = await request.submit(text)
    if (!accepted) setSent(undefined)
    return accepted
  }
  function save(changes: Change[], anchor?: Anchor) {
    if (!changes.length) return
    const stage = needsApproval(shown, changes)
    const [first] = changes
    if (stage && anchor && 'job' in first) setAsk({ job: first.job, stage, changes, anchor })
    else void perform({ op: 'save', changes })
  }

  const labels = { projects: t('schedule.projects'), proposals: t('schedule.proposals'), jobs: t('schedule.jobs') }
  const layout = usePanelLayout(layoutSource)
  const { panes, overlay } = usePanels(layout, {
    projects: !layout.closed.includes('projects'), proposals: !layout.closed.includes('proposals'), jobs: !layout.closed.includes('jobs'),
  }, labels)
  const short = (name: string) => {
    const base = name.slice(name.indexOf('/') + 1)
    return shown.repos.filter((other) => other.endsWith(`/${base}`)).length > 1 ? name : base
  }
  const proposals = (shown.proposals ?? []).filter((proposal) => repo === undefined || proposal.repo === repo)
  const states = shown.jobs.map((job) => effective(shown, job, repo))
  const active = states.filter(({ on }) => on).length
  const custom = repo !== undefined && !!shown.custom?.includes(repo)
  const jobNamed = (id?: string) => shown.jobs.find((job) => job.id === id)
  const sheetJob = jobNamed(sheet?.job)
  const sheetState = sheetJob && effective(shown, sheetJob, repo)
  const message = preview ? undefined : request.reason ?? (waiting && request.status !== t('requests.sending') ? t('review.waiting') : waiting ? request.status
    : request.status === t('requests.failed') ? request.status : record && !record.commands.includes('save') ? t('schedule.readOnly') : undefined)
  const empty = <p class="sc-empty">{t('schedule.missing')}</p>

  function resetJob(job: Job, anchor: Anchor) {
    setSheet(undefined)
    save([{ job: job.id, repo: target, frequency: null, goal: null, ...target !== undefined && { details: null } }], anchor)
  }
  return <>
    {toolbar && createPortal(<Menu id="layout" icon="dock" label={t('workbench.layout')} compact stay>
      {schedulePanelIds.map((id) => <label key={id}><input type="checkbox" checked={!layout.closed.includes(id)}
        onChange={({ currentTarget }) => currentTarget.checked ? layout.reveal(id) : layout.hide(id)} />{labels[id]}</label>)}
      <button type="button" onClick={layout.reset}><Icon name="history" />{t('workbench.resetLayout')}</button>
    </Menu>, toolbar)}
    <section class="wb-card sc-panel" aria-label={labels.projects} {...panes.projects.root}>
      {panes.projects.grip}{panes.projects.tools}
      <div class="sc-scroll sc-projects">{[undefined, ...shown.repos].map((name, position) => {
        const of = name === undefined ? undefined : position - 1
        const count = shown.proposals?.filter((proposal) => of === undefined || proposal.repo === of).length
        const running = shown.jobs.filter((job) => effective(shown, job, of).on).length
        return <button key={name ?? ''} type="button" aria-pressed={repo === of} title={name} onClick={() => setProject(name)}>
          <span class="wb-ellipsis">{name === undefined ? t('schedule.all') : short(name)}</span>
          {hasOwn(shown, of) && <i class="sc-own" role="img" title={t('schedule.custom')} aria-label={t('schedule.custom')} />}
          {!!count && <b title={labels.proposals} aria-label={`${labels.proposals} ${count}`}>{count}</b>}
          <small title={t('schedule.active')} aria-label={`${t('schedule.active')} ${running}`}>{running}</small>
        </button>
      })}</div>
    </section>
    <section class="wb-card sc-panel" aria-label={labels.proposals} {...panes.proposals.root}>
      {panes.proposals.grip}{panes.proposals.tools}
      <div class="sc-scroll" ref={proposalList} tabIndex={-1}>
        {record ? <Proposals proposals={proposals} format={format} can={can} busy={waiting} act={(action) => {
          void perform(action)
          // The pressed card leaves the list.
          proposalList.current?.focus({ preventScroll: true })
        }} /> : empty}
      </div>
    </section>
    <section class="wb-card sc-panel" aria-label={labels.jobs} {...panes.jobs.root}>
      {panes.jobs.grip}
      {record && <div class="sc-bar">
        <Switch on={active > 0} label={t('schedule.toggleAll')} disabled={!editable || !shown.jobs.length} busy={waiting}
          flip={() => save(shown.jobs.filter((_, i) => states[i].on === active > 0).map((job) => ({ job: job.id, repo: target, on: !active })))} />
        <span class="sc-count">{active} / {shown.jobs.length}</span>
        <span class="sc-chip">{t('schedule.guard')}</span>
        <small class="wb-ellipsis" role="status" title={message}>{message}</small>
        {target !== undefined && <div class="sc-seg" role="group" aria-label={t('schedule.details')}>
          {(['auto', 'custom'] as const).map((mode) => <button key={mode} type="button" aria-pressed={custom === (mode === 'custom')}
            disabled={!editable} aria-disabled={waiting || undefined} onClick={() => {
              if (!waiting && custom !== (mode === 'custom')) save([{ repo: target, mode }])
            }}>{t(`schedule.${mode}`)}</button>)}
        </div>}
      </div>}
      {panes.jobs.tools}
      <div class="sc-scroll">
        {record ? <Jobs record={shown} repo={repo} now={now} estimate={preview || waiting} format={format} editable={editable} busy={waiting} opened={sheet?.job}
          open={(job, anchor) => setSheet({ job: job.id, anchor })} change={(change, anchor) => save([change], anchor)} /> : empty}
      </div>
    </section>
    {overlay}
    {sheet && sheetJob && sheetState && <Sheet key={sheetJob.id} job={sheetJob} state={sheetState} repo={target} anchor={sheet.anchor}
      scope={target === undefined ? `${sheetState.active} / ${shown.repos.length}` : short(target)}
      models={shown.models ?? []} format={format} now={now} timeZone={shown.timeZone}
      editable={editable && !waiting} runnable={can('run') && !waiting}
      close={(changes) => { setSheet(undefined); save(changes) }}
      run={(changes) => perform({ op: 'run', job: sheetJob.id, repo: target, ...changes.length && { changes } })}
      reset={() => resetJob(sheetJob, sheet.anchor)} />}
    {ask && <Popover anchor={ask.anchor} label={jobNamed(ask.job)?.name ?? ''} alert className="sc-ask" close={() => setAsk(undefined)}>
      <h2>{jobNamed(ask.job)?.name}</h2>
      <p>{t(ask.stage === 'deploy' ? 'schedule.confirmDeploy' : 'schedule.confirmMain')}</p>
      <div class="sc-actions">
        <button type="button" onClick={() => setAsk(undefined)}>{t('schedule.cancel')}</button>
        <button type="button" class="wb-approve" onClick={() => {
          setAsk(undefined)
          save(ask.changes.map((change) => 'job' in change ? { ...change, approved: true as const } : change))
        }}>{t('schedule.allow')}</button>
      </div>
    </Popover>}
  </>
}
