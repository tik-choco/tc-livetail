import { useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import { Icon } from '../Icon'
import { kindIcon, type ScheduleFormats } from './format'
import { Popover, type Anchor } from './Popover'
import { units, type Change, type Details, type effective, type Frequency, type Job } from './record'
import { firstRun } from './time'

type Draft = Required<Frequency>
const draftOf = ({ every, unit, time = '09:00', days = [1] }: Frequency): Draft => ({ every, unit, time, days: [...days].sort() })
const toFrequency = ({ every, unit, time, days }: Draft): Frequency =>
  ({ every, unit, ...unit !== 'hour' && { time }, ...unit === 'week' && { days } })
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const limits = [1, 3, 5, 10]
const floors = [10, 20, 40]
const withValue = (values: number[], value: number) => [...new Set([...values, value])].sort((a, b) => a - b)
function clean({ model, max, floor, note }: Details): Details {
  const text = note?.trim()
  return { ...model && { model }, ...max && { max }, ...floor !== undefined && { floor }, ...text && { note: text } }
}

/** Edits stay in the sheet and are sent together when it closes. */
export function Sheet({ job, state, repo, scope, anchor, models, format, now, timeZone, editable, runnable, close, run, reset }: {
  job: Job; state: ReturnType<typeof effective>; repo?: string; scope: string; anchor: Anchor; models: readonly string[]
  format: ScheduleFormats; now: number; timeZone: string; editable: boolean; runnable: boolean
  close: (changes: Change[]) => void; run: (changes: Change[]) => Promise<boolean>; reset: () => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(() => draftOf(state.frequency))
  const [details, setDetails] = useState(state.details)
  const [ran, setRan] = useState(false)
  const frequency = toFrequency(draft)
  const changed = !same(frequency, toFrequency(draftOf(state.frequency)))
  function changes(): Change[] {
    const target = { job: job.id, repo }
    const next = clean(details)
    return [
      ...changed ? [{ ...target, frequency }] : [],
      ...state.detailed && !same(next, clean(state.details)) ? [{ ...target, details: Object.keys(next).length ? next : null }] : [],
    ]
  }
  const edit = (change: Partial<Draft>) => setDraft((draft) => ({ ...draft, ...change }))
  const step = (by: number) => edit({ every: Math.min(99, Math.max(1, draft.every + by)) })
  const next = changed || !state.next ? firstRun(frequency, now, timeZone) : Date.parse(state.next)
  const finish = () => close(editable ? changes() : [])
  const hourly = draft.unit === 'hour'
  return <Popover anchor={anchor} label={job.name} className="sc-sheet" close={finish}>
    <header data-kind={job.kind}>
      <span class="sc-icon"><Icon name={kindIcon[job.kind]} size={20} /></span>
      <h2 class="wb-ellipsis">{job.name}</h2><span class="sc-chip wb-ellipsis" title={repo}>{scope}</span>
      <button type="button" class="sc-square" title={t('common.close')} aria-label={t('common.close')} onClick={finish}><Icon name="close" /></button>
    </header>
    <fieldset disabled={!editable}>
      <legend>{t('schedule.frequency')}</legend>
      <div class="sc-interval">
        <div class="sc-step">
          <button type="button" aria-label={t('schedule.less')} title={t('schedule.less')} onClick={() => step(-1)}><Icon name="minus" size={12} /></button>
          <input type="number" min={1} max={99} aria-label={t('schedule.interval')} value={draft.every}
            onInput={({ currentTarget }) => {
              const every = Number(currentTarget.value)
              if (Number.isInteger(every) && every >= 1 && every <= 99) edit({ every })
            }} onBlur={({ currentTarget }) => { currentTarget.value = String(draft.every) }} />
          <button type="button" aria-label={t('schedule.more')} title={t('schedule.more')} onClick={() => step(1)}><Icon name="plus" size={12} /></button>
        </div>
        <div class="sc-seg" role="group" aria-label={t('schedule.unit')}>{units.map((unit) =>
          <button key={unit} type="button" aria-pressed={draft.unit === unit} onClick={() => edit({ unit })}>{t(`schedule.unit_${unit}`)}</button>)}</div>
        <input type="time" required aria-label={t('schedule.time')} title={timeZone} data-hide={hourly || undefined} value={draft.time}
          onInput={({ currentTarget }) => { if (currentTarget.value) edit({ time: currentTarget.value.slice(0, 5) }) }} />
      </div>
      <div class="sc-days" role="group" aria-label={t('schedule.weekdays')} data-hide={draft.unit !== 'week' || undefined}>
        {format.weekdays.map((name, index) => {
          const on = draft.days.includes(index + 1)
          return <button key={name} type="button" aria-pressed={on} aria-label={format.weekdaysLong[index]} onClick={() => {
            const days = on ? draft.days.filter((day) => day !== index + 1) : [...draft.days, index + 1].sort()
            if (days.length) edit({ days })
          }}>{name}</button>
        })}
      </div>
    </fieldset>
    {state.detailed && <fieldset class="sc-details" disabled={!editable}>
      <legend>{t('schedule.details')}</legend>
      <label>{t('schedule.model')}<select value={details.model ?? ''} onChange={({ currentTarget }) => setDetails({ ...details, model: currentTarget.value || undefined })}>
        <option value="">{t('schedule.auto')}</option>
        {[...new Set([...models, ...details.model ? [details.model] : []])].map((model) => <option key={model}>{model}</option>)}
      </select></label>
      <label>{t('schedule.max')}<select value={details.max ?? 3} onChange={({ currentTarget }) => setDetails({ ...details, max: Number(currentTarget.value) })}>
        {withValue(limits, details.max ?? 3).map((n) => <option key={n} value={n}>{t('schedule.maxCount', { n })}</option>)}
      </select></label>
      <label>{t('schedule.floor')}<select value={details.floor ?? 20} onChange={({ currentTarget }) => setDetails({ ...details, floor: Number(currentTarget.value) })}>
        {withValue(floors, details.floor ?? 20).map((n) => <option key={n} value={n}>{t('schedule.floorStop', { n })}</option>)}
      </select></label>
      <label class="sc-wide">{t('schedule.note')}<input value={details.note ?? ''} maxLength={500} placeholder={t('schedule.noteHint')}
        onInput={({ currentTarget }) => setDetails({ ...details, note: currentTarget.value })} /></label>
    </fieldset>}
    <footer>
      <small>{t('schedule.next')}</small>
      <b title={timeZone}>{state.on || changed ? next !== undefined && format.at(next) : '—'}</b>
      <button type="button" data-hide={!state.own || undefined} disabled={!editable} onClick={reset}>{t('schedule.reset')}</button>
      <button type="button" class="wb-approve" disabled={!runnable || !state.on || ran} onClick={async () => {
        if (await run(editable ? changes() : [])) setRan(true)
      }}><Icon name={ran ? 'end' : 'run'} size={13} />{t(ran ? 'schedule.requested' : 'schedule.runNow')}</button>
    </footer>
  </Popover>
}
