import { useT } from '../../lib/i18n'
import { Icon } from '../Icon'
import { kindIcon, type ScheduleFormats } from './format'
import { anchorOf, type Anchor } from './Popover'
import { effective, rank, stages, type Change, type Job, type ScheduleRecord } from './record'
import { firstRun } from './time'

export function Switch({ on, label, disabled, busy, flip }: {
  on: boolean; label: string; disabled: boolean; busy: boolean; flip: () => void
}) {
  return <button type="button" class="sc-switch" role="switch" aria-checked={on} aria-label={label} title={label}
    disabled={disabled} aria-disabled={busy || undefined} onClick={() => { if (!busy) flip() }}><span /></button>
}

export function Jobs({ record, repo, now, estimate, format, editable, busy, opened, open, change }: {
  /** `estimate` fills in a next run the bot has not published yet. */
  record: ScheduleRecord; repo?: number; now: number; estimate: boolean; format: ScheduleFormats; editable: boolean; busy: boolean; opened?: string
  open: (job: Job, anchor: Anchor) => void; change: (change: Change, anchor: Anchor) => void
}) {
  const t = useT()
  const target = repo === undefined ? undefined : record.repos[repo]
  return <ul class="sc-list sc-jobs">{record.jobs.map((job) => {
    const state = effective(record, job, repo)
    const at = state.next ? Date.parse(state.next) : estimate ? firstRun(state.frequency, now, record.timeZone) : undefined
    const next = state.on && at !== undefined ? format.at(at, state.frequency.unit === 'hour') : '—'
    const limit = rank(record.limit ?? 'deploy')
    return <li key={job.id} class="sc-job" data-on={state.on} data-open={opened === job.id || undefined} data-kind={job.kind}>
      <Switch on={state.on} label={job.name} disabled={!editable} busy={busy}
        flip={() => change({ job: job.id, repo: target, on: !state.on }, { left: 0, right: 0, top: 0, bottom: 0 })} />
      <span class="sc-icon"><Icon name={kindIcon[job.kind]} size={18} /></span>
      <div class="sc-job-text">
        <h3 class="wb-ellipsis" title={job.name}>{job.name}</h3>
        <div>
          <span class="sc-last wb-ellipsis" title={state.last?.text}>
            {state.last ? <><i class="wb-dot" data-outcome={state.last.state} />{state.last.text}</> : '—'}</span>
          {!!state.runs.length && <span class="sc-runs" role="img" title={t('schedule.recent')}
            aria-label={`${t('schedule.recent')} · ${state.runs.map((run) => t(`schedule.outcome_${run}`)).join(' ')}`}>
            {state.runs.map((run, index) => <i key={index} class="wb-dot" data-outcome={run} />)}</span>}
        </div>
      </div>
      <button type="button" class="sc-frequency" aria-haspopup="dialog" aria-expanded={opened === job.id} title={record.timeZone}
        aria-label={`${t('schedule.changeFrequency')} · ${job.name} · ${format.frequency(state.frequency)}`}
        onClick={({ currentTarget }) => open(job, anchorOf(currentTarget))}>
        <span><strong class="wb-ellipsis">{format.frequency(state.frequency)}</strong><small>{next}</small></span><Icon name="chevron" size={12} />
      </button>
      <div class="sc-stages" role="group" aria-label={`${t('schedule.goal')} · ${job.name}`}>{stages.map((stage, index) => {
        const end = rank(state.goal)
        return <button key={stage} type="button" aria-pressed={index === end} data-in={index < end || undefined}
          data-live={(state.on && state.live === stage) || undefined} disabled={!editable || index > limit} aria-disabled={busy || undefined}
          onClick={({ currentTarget }) => {
            if (!busy && index !== end) change({ job: job.id, repo: target, goal: stage }, anchorOf(currentTarget))
          }}>{format.stage(stage, job.kind)}</button>
      })}</div>
    </li>
  })}</ul>
}
