import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import contract from '../docs/bot-contract.md?raw'
import { EntityModel, type TimedEvent } from '../src/entities'
import { EventSeries } from '../src/event-series'
import { settingsFrom } from '../src/view'
import { ActivityStore } from '../src/workbench/activity'
import { parseLayout, scheduleLayout, schedulePanelIds, computeLayout } from '../src/workbench/panelLayout'
import { sampleSchedule } from '../src/workbench/schedule/demo'
import { applySchedule, effective, needsApproval, parseSchedule, scheduleCommand, type ScheduleRecord } from '../src/workbench/schedule/record'
import { Schedule } from '../src/workbench/schedule/Schedule'
import { firstRun } from '../src/workbench/schedule/time'
import type { ScreenProps } from '../src/workbench/screens'

// Thursday 12:30 in Tokyo.
const now = Date.parse('2026-12-24T03:30:00Z')
const sample = sampleSchedule(now)
const section = contract.split('\n## Schedule\n')[1]
const example = JSON.parse(section.split('```json\n')[1].split('```')[0]).schedule
const job = (record: ScheduleRecord, id: string) => record.jobs.find((job) => job.id === id)!

function screen(records: unknown[], extra: Partial<ScreenProps> = {}) {
  const settings = settingsFrom({})
  const model = new EntityModel(settings)
  const series = new EventSeries<TimedEvent>((row) => row.at)
  for (const schedule of records) series.add({ at: now, event: { at: now, data: { type: 'schedule', schedule } } })
  const frame = { settings, model, start: now - 86400000, end: now, visible: [], open: [], series }
  return { frame, tasks: new Map(), activity: new ActivityStore(), now, send: vi.fn(async () => {}), access: 'available', theme: 'light',
    preview: false, openChat: vi.fn(), showTask: vi.fn(), ...extra } satisfies ScreenProps
}
const show = (props: ScreenProps) => act(() => { render(<Schedule {...props} />, document.body) })
afterEach(() => { act(() => render(null, document.body)); localStorage.clear() })
const all = (selector: string) => [...document.querySelectorAll<HTMLButtonElement>(selector)]
const click = (element: HTMLElement) => act(async () => { element.click() })
const stage = (row: number, index: number) => all('.sc-job')[row].querySelectorAll<HTMLButtonElement>('.sc-stages button')[index]

test('accepts the documented record and rejects invalid ones as a whole', () => {
  expect(parseSchedule(example)).toEqual(example)
  expect(parseSchedule(sample)).toEqual(sample)
  expect(JSON.stringify(sample).length).toBeLessThan(7900)
  const [first] = sample.jobs
  const [proposal] = sample.proposals!
  const withJob = (change: object) => ({ ...sample, jobs: [{ ...first, ...change }], proposals: [] })
  for (const bad of [null, { ...sample, commands: ['shell'] }, { ...sample, timeZone: 'Mars/Base' }, { ...sample, token: 'x' },
    { ...sample, repos: ['no-owner'] }, { ...sample, custom: [9] }, { ...sample, jobs: [first, first] },
    withJob({ frequency: { every: 0, unit: 'hour' } }), withJob({ frequency: { every: 1, unit: 'hour', time: '03:00' } }),
    withJob({ frequency: { every: 1, unit: 'day', time: '24:00' } }), withJob({ frequency: { every: 1, unit: 'week', time: '03:00', days: [] } }),
    withJob({ projects: [{ repo: 5 }] }), withJob({ projects: [{ repo: 1 }, { repo: 1 }] }), withJob({ goal: 'moon' }),
    { ...sample, proposals: [{ ...proposal, goal: 'main' }] }, { ...sample, proposals: [{ ...proposal, stop: 'docs' }] }]) {
    expect(parseSchedule(bad)).toBeUndefined()
  }
})

test('the documented commands match what the browser sends', () => {
  const lines = section.split('```jsonl\n')[1].split('```')[0].trim().split('\n')
  for (const line of lines) {
    const { tcSchedule: _, rev: __, ...action } = JSON.parse(line)
    expect(scheduleCommand(example, action)).toBe(line)
  }
})

test('main and deploy need an approval, also when a value falls back to them', () => {
  const change = { job: 'bug', goal: 'main' as const }
  expect(needsApproval(sample, [change])).toBe('main')
  expect(scheduleCommand(sample, { op: 'save', changes: [change] })).toBeUndefined()
  expect(scheduleCommand(sample, { op: 'save', changes: [{ ...change, approved: true }] })).toContain('"approved":true')
  expect(scheduleCommand({ ...sample, limit: 'develop' }, { op: 'save', changes: [{ ...change, approved: true }] })).toBeUndefined()
  expect(needsApproval(sample, [{ job: 'bug', goal: 'test' }])).toBeUndefined()
  let record = applySchedule(sample, { op: 'save', changes: [{ job: 'bug', repo: sample.repos[0], goal: 'test' }, { ...change, approved: true }] })
  expect(effective(record, job(record, 'bug'), 0).goal).toBe('test')
  expect(effective(record, job(record, 'bug'), 1).goal).toBe('main')
  expect(needsApproval(record, [{ job: 'bug', repo: sample.repos[0], goal: null }])).toBe('main')
  record = applySchedule(record, { op: 'save', changes: [{ job: 'bug', goal: null }] })
  expect(job(record, 'bug').goal).toBe('develop')
})

test('project values take precedence, and switching a project off leaves the others on', () => {
  const [first, second] = sample.repos
  const weekly = { every: 1, unit: 'week' as const, time: '04:00', days: [2] }
  const record = applySchedule(sample, { op: 'save', changes: [
    { job: 'bug', repo: first, frequency: { every: 2, unit: 'hour' } }, { job: 'bug', frequency: weekly }, { job: 'bug', repo: second, on: false },
  ] })
  const bug = job(record, 'bug')
  expect(effective(record, bug, 0)).toMatchObject({ on: true, frequency: { every: 2, unit: 'hour' }, own: true })
  expect(effective(record, bug, 4)).toMatchObject({ on: true, frequency: weekly, next: undefined })
  expect(effective(record, bug, 1).on).toBe(false)
  expect(effective(record, bug)).toMatchObject({ on: true, active: 2 })
  const off = applySchedule(record, { op: 'save', changes: [{ job: 'bug', on: false }] })
  const one = applySchedule(off, { op: 'save', changes: [{ job: 'bug', repo: second, on: true }] })
  expect(sample.repos.map((_, repo) => effective(one, job(one, 'bug'), repo).on)).toEqual([false, true, false, false, false])
  const stopped = applySchedule(sample, { op: 'accept', id: 'stop-docs' })
  expect(effective(stopped, job(stopped, 'docs')).on).toBe(false)
  const restarted = applySchedule(stopped, { op: 'save', changes: [{ job: 'docs', on: true }] })
  expect(effective(restarted, job(restarted, 'docs')).active).toBe(5)
})

test('the first run uses the wall clock of the schedule time zone', () => {
  const run = (frequency: Parameters<typeof firstRun>[0], at = now, zone = 'Asia/Tokyo') => new Date(firstRun(frequency, at, zone)!).toISOString()
  expect(run({ every: 1, unit: 'hour' })).toBe('2026-12-24T04:00:00.000Z')
  expect(run({ every: 1, unit: 'hour' }, now, 'Asia/Kolkata')).toBe('2026-12-24T04:30:00.000Z')
  expect(run({ every: 1, unit: 'day', time: '12:30' })).toBe('2026-12-25T03:30:00.000Z')
  expect(run({ every: 1, unit: 'day', time: '22:00' })).toBe('2026-12-24T13:00:00.000Z')
  expect(run({ every: 1, unit: 'week', time: '04:00', days: [1] })).toBe('2026-12-27T19:00:00.000Z')
  expect(run({ every: 1, unit: 'week', time: '12:00', days: [4] })).toBe('2026-12-31T03:00:00.000Z')
  // Across the start of daylight saving time.
  expect(run({ every: 1, unit: 'day', time: '09:00' }, Date.parse('2026-03-07T20:00:00Z'), 'America/New_York')).toBe('2026-03-08T13:00:00.000Z')
})

test('panels start 200 and 560 pixels wide and restore only their own layout', () => {
  const start = scheduleLayout(1400)
  const { boxes } = computeLayout(start.tree, new Set(schedulePanelIds), { w: 1414, h: 800 })
  expect(schedulePanelIds.map((id) => Math.round(boxes[id]!.w * 1414 - 14))).toEqual([200, 560, 612])
  expect(parseLayout(JSON.stringify(start), schedulePanelIds, start)).toEqual(start)
  expect(parseLayout(JSON.stringify(start))).not.toEqual(start)
})

test('sends one change at a time and waits for the next revision', async () => {
  const props = screen([sample])
  show(props)
  await click(all('.sc-job .sc-switch')[1])
  expect(props.send).toHaveBeenCalledWith('{"tcSchedule":1,"op":"save","rev":1,"changes":[{"job":"bug","on":false}]}')
  expect(all('.sc-job')[1].dataset.on).toBe('false')
  await click(all('.sc-job .sc-switch')[0])
  expect(props.send).toHaveBeenCalledTimes(1)
  // The bot refused the change.
  show({ ...props, frame: screen([sample, { ...sample, rev: 2 }]).frame })
  expect(all('.sc-job')[1].dataset.on).toBe('true')
  await click(all('.sc-job .sc-switch')[0])
  expect(props.send).toHaveBeenLastCalledWith(expect.stringContaining('"rev":2'))
})

test('a failed send restores the previous value', async () => {
  show(screen([sample], { send: vi.fn(async () => { throw new Error('offline') }) }))
  await click(stage(1, 2))
  await vi.waitFor(() => expect(stage(1, 3).getAttribute('aria-pressed')).toBe('true'))
  expect(document.querySelector('.sc-bar [role=status]')!.textContent).toBeTruthy()
})

test('nothing is sent for main until it is allowed', async () => {
  const props = screen([sample])
  show(props)
  await click(stage(0, 4))
  expect(props.send).not.toHaveBeenCalled()
  await click(all('.sc-ask button')[0])
  expect(document.querySelector('.sc-ask')).toBeNull()
  expect(props.send).not.toHaveBeenCalled()
  await click(stage(0, 4))
  await click(all('.sc-ask .wb-approve')[0])
  expect(props.send).toHaveBeenCalledWith('{"tcSchedule":1,"op":"save","rev":1,"changes":[{"job":"pr","goal":"main","approved":true}]}')
})

test('frequency edits are sent when the sheet closes, and running now includes them', async () => {
  const props = screen([sample])
  show(props)
  await click(all('.sc-projects button')[1])
  await click(all('.sc-frequency')[1])
  await click(all('.sc-interval .sc-seg button')[2])
  await click(all('.sc-days button')[2])
  // The last weekday cannot be removed.
  await click(all('.sc-days button')[0])
  await click(all('.sc-days button')[2])
  expect(all('.sc-days button').map((day) => day.getAttribute('aria-pressed')).indexOf('true')).toBe(2)
  expect(props.send).not.toHaveBeenCalled()
  await click(all('.sc-sheet header button')[0])
  expect(props.send).toHaveBeenCalledWith('{"tcSchedule":1,"op":"save","rev":1,"changes":[{"job":"bug","repo":"example/screen-share","frequency":{"every":1,"unit":"week","time":"03:00","days":[3]}}]}')
  const next = screen([{ ...sample, rev: 2 }], { send: props.send })
  show(next)
  await click(all('.sc-frequency')[0])
  await click(all('.sc-step button')[1])
  await click(all('.sc-sheet footer .wb-approve')[0])
  expect(props.send).toHaveBeenLastCalledWith('{"tcSchedule":1,"op":"run","rev":2,"job":"pr","repo":"example/screen-share","changes":[{"job":"pr","repo":"example/screen-share","frequency":{"every":2,"unit":"hour"}}]}')
  await click(all('.sc-sheet header button')[0])
  expect(props.send).toHaveBeenCalledTimes(2)
})

test('operations the bot does not advertise are disabled', async () => {
  show(screen([{ ...sample, commands: ['dismiss'], limit: 'develop' }]))
  expect(all('.sc-switch, .sc-stages button').every((button) => button.disabled)).toBe(true)
  expect(all('.sc-proposal .wb-approve').every((button) => button.disabled)).toBe(true)
  expect(all('.sc-proposal .sc-square').some((button) => button.disabled)).toBe(false)
  await click(all('.sc-frequency')[0])
  expect(all('.sc-sheet fieldset')[0].disabled).toBe(true)
  expect(all('.sc-sheet footer .wb-approve')[0].disabled).toBe(true)
  show(screen([{ ...sample, limit: 'develop' }]))
  expect(all('.sc-job')[0].querySelectorAll('.sc-stages button:disabled')).toHaveLength(2)
})

test('a bot without schedules shows no controls', () => {
  show(screen([{ ...sample, rev: 0 }]))
  expect(all('.sc-switch, .sc-job, .sc-proposal')).toHaveLength(0)
  expect(all('.sc-empty')).toHaveLength(2)
})

test('the demo applies changes locally, filters by project and resets to automatic', async () => {
  const props = screen([], { preview: true, access: 'demo' })
  show(props)
  expect(all('.sc-projects button').map((button) => button.querySelector('small')!.textContent)).toEqual(['4', '3', '3', '3', '2', '2'])
  await click(all('.sc-proposal .wb-approve')[0])
  expect(all('.sc-job')).toHaveLength(5)
  expect(all('.sc-proposal')).toHaveLength(2)
  await click(all('.sc-projects button')[3])
  expect(all('.sc-proposal')).toHaveLength(1)
  await click(all('.sc-bar .sc-seg button')[1])
  expect(all('.sc-projects button')[3].querySelector('.sc-own')).not.toBeNull()
  await click(all('.sc-frequency')[0])
  expect(document.querySelector('.sc-details')).not.toBeNull()
  await click(all('.sc-sheet header button')[0])
  await click(all('.sc-projects button')[0])
  const label = () => all('.sc-frequency strong')[1].textContent
  const before = label()
  await click(all('.sc-frequency')[1])
  await click(all('.sc-interval .sc-seg button')[0])
  await click(all('.sc-sheet header button')[0])
  expect(label()).not.toBe(before)
  await click(all('.sc-frequency')[1])
  await click(all('.sc-sheet footer button')[0])
  expect(label()).toBe(before)
  expect(props.send).not.toHaveBeenCalled()
})
