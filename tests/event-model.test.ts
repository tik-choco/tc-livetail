import { expect, test } from 'vitest'
import { durationStats, EntityModel } from '../src/entities'
import { EventSeries } from '../src/event-series'
import { jsonl } from '../src/lib/jsonl'
import type { Event } from '../src/protocol'
import { atPath, eventTime, eventValue, localizedTitle, settingsFrom } from '../src/view'

const settings = settingsFrom({
  typeField: 'kind',
  time: 'meta.time',
  entity: {
    id: ['identity.request', 'run'],
    label: 'title',
    fields: ['repo', 'job.family'],
    stages: [
      { name: 'queued', on: ['enqueue'] },
      { name: 'running', on: ['start', 'heartbeat'] },
      { name: 'review', on: ['ready'] },
    ],
    done: { succeeded: ['finish'], failed: ['fail'], parked: ['pause'] },
    staleAfterMinutes: 2,
  },
})
const event = (at: number, data: Event['data']): Event => ({ at, data })
const ingest = (model: EntityModel, input: Event) => model.append([{ event: input, at: eventTime(input, settings) }])

test('links both aliases when seen together and keeps the latest non-empty fields', () => {
  const model = new EntityModel(settings)
  ingest(model, event(1_000, { kind: 'enqueue', identity: { request: 'req' }, repo: 'docs', title: 'Build docs' }))
  const original = [...model.open][0]
  ingest(model, event(2_000, { kind: 'start', identity: { request: 'req' }, run: 'job' }))
  ingest(model, event(3_000, { kind: 'ready', run: 'job', job: { family: 'preview' }, title: '' }))
  ingest(model, event(4_000, { kind: 'note', identity: { request: 'req' }, repo: 'reference', job: { family: null } }))
  expect([...model.open]).toEqual([original])
  expect(original.id).toBe('req')
  expect(original.label).toBe('Build docs')
  expect(original.fields.get('repo')).toBe('reference')
  expect(original.fields.get('job.family')).toBe('preview')
  expect(original.current).toEqual({ start: 3_000, stage: 'review' })
})

test('unions existing groups transitively and repairs their completed stage visits', () => {
  const model = new EntityModel(settings)
  ingest(model, event(100, { kind: 'enqueue', identity: { request: 'shared' } }))
  ingest(model, event(200, { kind: 'start', run: 'shared' }))
  ingest(model, event(300, { kind: 'finish', run: 'shared' }))
  expect(model.open.size).toBe(1)
  expect(model.closed.between(0, 1_000)).toHaveLength(1)
  model.append([
    event(400, { kind: 'note', identity: { request: 'shared' }, run: 'shared' }),
    event(500, { kind: 'note', identity: { request: 'linked' }, run: 'shared' }),
    event(600, { kind: 'note', identity: { request: 'linked' }, repo: 'toolkit' }),
  ].map((input) => ({ event: input, at: eventTime(input, settings) })))
  expect(model.open.size).toBe(0)
  const closed = model.closed.between(0, 1_000)
  expect(closed).toHaveLength(1)
  expect(closed[0].fields.get('repo')).toBe('toolkit')
  expect(closed[0].visits).toEqual([
    { stage: 'queued', start: 100, end: 200 },
    { stage: 'running', start: 200, end: 300 },
  ])
})

test('uses the event time, repairs late transitions and does not restart repeated visits', () => {
  const model = new EntityModel(settings)
  const id = { identity: { request: 42 } }
  ingest(model, event(9_000, { ...id, kind: 'start', meta: { time: 2 } }))
  ingest(model, event(2_500, { ...id, kind: 'heartbeat', meta: { time: 'invalid' } }))
  ingest(model, event(3_000, { ...id, kind: 'ready' }))
  ingest(model, event(9_000, { ...id, kind: 'enqueue', meta: { time: '1970-01-01T00:00:01Z' }, title: 'First' }))
  ingest(model, event(4_000, { ...id, kind: 'start' }))
  const entity = [...model.open][0]
  expect(entity.started).toBe(1_000)
  expect(entity.visits).toEqual([
    { stage: 'queued', start: 1_000, end: 2_000 },
    { stage: 'running', start: 2_000, end: 3_000 },
    { stage: 'review', start: 3_000, end: 4_000 },
    { stage: 'running', start: 4_000 },
  ])
  expect(durationStats([1, 2, 3, 9])).toEqual({ median: 2.5, p90: 9 })
})

test.each([['finish', 'succeeded'], ['fail', 'failed'], ['pause', 'parked']])('closes on %s with outcome %s', (kind, outcome) => {
  const model = new EntityModel(settings)
  ingest(model, event(1_000, { kind: 'start', run: 'job' }))
  ingest(model, event(5_000, { kind, run: 'job' }))
  ingest(model, event(6_000, { kind: 'start', run: 'job', title: 'Release' }))
  expect(model.open.size).toBe(0)
  const [entity] = model.closed.between(0, 10_000)
  expect(entity.closed).toEqual({ at: 5_000, outcome })
  expect(entity.visits).toEqual([{ stage: 'running', start: 1_000, end: 5_000 }])
  expect(entity.label).toBe('Release')
})

test('reopens a run that did not succeed when it returns to the first stage', () => {
  const rows = [[1_000, 'enqueue'], [2_000, 'start'], [3_000, 'fail'], [6_000, 'enqueue'], [7_000, 'start'], [9_000, 'finish']] as const
  const model = new EntityModel(settings)
  for (const [time, kind] of rows.slice(0, 4)) ingest(model, event(time, { kind, run: 'job' }))
  expect(model.closed.between(0, 10_000)).toEqual([])
  expect([...model.open][0].current).toEqual({ stage: 'queued', start: 6_000 })
  for (const [time, kind] of rows.slice(4)) ingest(model, event(time, { kind, run: 'job' }))
  // Records that arrive out of order give the same result.
  const reversed = new EntityModel(settings)
  for (const [time, kind] of rows.toReversed()) ingest(reversed, event(time, { kind, run: 'job' }))
  for (const { open, closed } of [model, reversed]) {
    expect(open.size).toBe(0)
    const [entity, ...others] = closed.between(0, 10_000)
    expect(others).toEqual([])
    expect(entity.closed).toEqual({ at: 9_000, outcome: 'succeeded' })
    expect(entity.visits).toEqual([
      { stage: 'queued', start: 1_000, end: 2_000 },
      { stage: 'running', start: 2_000, end: 3_000 },
      { stage: 'queued', start: 6_000, end: 7_000 },
      { stage: 'running', start: 7_000, end: 9_000 },
    ])
  }
  ingest(model, event(9_500, { kind: 'enqueue', run: 'job' }))
  expect(model.open.size).toBe(0)
})

test('a late progress event does not reopen a run when only one stage is configured', () => {
  const single = settingsFrom({ entity: { id: ['run'], stages: [{ name: 'running', on: ['start', 'heartbeat'] }], done: { failed: ['fail'] } } })
  const model = new EntityModel(single)
  model.append(['start', 'fail', 'heartbeat'].map((type, i) => ({ at: i + 1, event: event(i + 1, { type, run: 'job' }) })))
  expect(model.open.size).toBe(0)
  expect(model.closed.between(0, 10)[0].closed).toEqual({ at: 2, outcome: 'failed' })
})

test('adapts legacy keys to entity settings', () => {
  const legacy = settingsFrom({
    typeField: 'kind', groupBy: 'service', duration: { start: 'begin', end: ['end', 'error'], idField: 'task' },
    failures: { type: 'error', path: 'result.category' },
  })
  expect(legacy.entity).toMatchObject({
    id: ['task'], fields: ['service'], stages: [{ name: 'running', on: ['begin'] }],
    done: new Map([['end', 'succeeded'], ['error', 'failed']]),
  })
})

test('indexes time windows including out-of-order events and reuses an unchanged slice', () => {
  const series = new EventSeries<Event>(({ at }) => at)
  const rows = [event(1, {}), event(2, {}), event(3, {})]
  for (const index of [0, 2, 1]) series.add(rows[index])
  expect(series.between(2, 3)).toEqual(rows.slice(1))
  const indexed = series.between(2, 3)
  series.between(0, 4)
  expect(series.between(2, 4)).toBe(indexed)
  series.remove(rows[1])
  expect(series.between(2, 3)).toEqual([rows[2]])
})

const at = (minute: number, data: Event['data']) => {
  const item = event(minute * 60_000, data)
  return { event: item, at: item.at }
}

test('resolves the first present event type path for entity transitions', () => {
  const view = settingsFrom({
    typeField: ['meta.type', 'action'],
  })
  const first = at(1, { task: 1, action: 'started' })
  const second = at(2, { task: 1, meta: { type: 'failed' }, action: 'started' })
  expect(eventValue(first.event, 'type', view)).toBe('started')
  expect(eventValue(second.event, 'type', view)).toBe('failed')
  expect(eventValue(event(1, { meta: { type: null }, action: 'started' }), 'type', view)).toBeNull()
  const model = new EntityModel(view)
  model.append([first, second])
  expect(model.closed.between(0, 200_000)[0].closed?.outcome).toBe('failed')
})

test('expires at the inactivity deadline and replaces a synthetic close when a terminal record arrives', () => {
  const view = settingsFrom({ entity: { id: ['job', 'run'], staleAfterMinutes: 1, expireAfterMinutes: 3 } })
  const model = new EntityModel(view)
  model.append([
    at(1, { type: 'started', job: 'a', run: 'b' }),
    at(3, { type: 'usage', run: 'b' }),
  ])
  const [entity] = model.open
  expect(model.expire(6 * 60_000 - 1)).toBe(false)
  expect(model.expire(6 * 60_000)).toBe(true)
  expect(entity.closed).toEqual({ at: 6 * 60_000, outcome: 'lost' })
  model.append([at(5, { type: 'usage', run: 'b' })])
  expect(model.open.has(entity)).toBe(true)
  expect(model.expire(8 * 60_000)).toBe(true)
  model.append([at(9, { type: 'finished', run: 'b' })])
  expect(model.closed.between(0, Infinity)).toEqual([entity])
  expect(entity.closed).toEqual({ at: 9 * 60_000, outcome: 'succeeded' })
  expect(entity.visits).toEqual([{ stage: 'working', start: 60_000, end: 9 * 60_000 }])
})

test('accepts time window options from the selector and ignores malformed defaults', () => {
  for (const [window, milliseconds] of [['5m', 300_000], ['30m', 1_800_000], ['1h', 3_600_000], ['6h', 21_600_000], ['24h', 86_400_000]]) {
    expect(settingsFrom({ window }).windowMs).toBe(milliseconds)
  }
  for (const window of [undefined, null, '15m', 'toString', 3_600_000]) {
    expect(settingsFrom({ window }).windowMs).toBeUndefined()
  }
})

test('reads only own properties at an event path', () => {
  expect(atPath({}, '__proto__.constructor')).toBeUndefined()
})

test('falls back for invalid view fields', () => {
  const defaults = settingsFrom({})
  for (const invalid of [null, 2, [], { panels: false }, { panels: [null, { kind: 'unknown' }] }]) {
    expect(settingsFrom(invalid)).toEqual(defaults)
  }
  expect(settingsFrom({
    time: ['at'], typeField: 'meta..kind', entity: { id: [null], stages: [false], staleAfterMinutes: -1 },
  })).toEqual(defaults)
})

test('ignores legacy dashboard settings and uses workbench defaults', () => {
  const settings = settingsFrom({
    panels: [{ kind: 'active', columns: ['repo'] }],
    layout: 'standard',
    entity: {
      flags: { retryable: { filter: { type: ['failed'] } } },
      measures: { tokens: 'usage.total' },
      actor: ['model'],
      detail: { fields: ['pr'] },
    },
  })
  expect(settings).toEqual(settingsFrom({}))
  expect(settings.entity.id).toEqual(['task'])
  expect(settings.entity.label).toBe('name')
})

test('counts invalid JSONL lines and keeps event timestamps', () => {
  expect(jsonl('{"type":"queued","timestamp":"1970-01-01T00:01:00Z"}\n[]\nbroken')).toEqual({
    events: [{ at: 60_000, data: { type: 'queued', timestamp: '1970-01-01T00:01:00Z' } }],
    skipped: 2,
  })
})

test('parses localized stage titles with fallback to English and then any translation', () => {
  const { entity } = settingsFrom({ entity: { stages: [
    { name: 'queued', on: ['queue'], title: { en: 'Waiting', ja: '待機中' } },
    { name: 'working', on: ['run'], title: 'Executing' },
    { name: 'review', on: ['review'], title: { en: '', ja: 1 } },
    { name: 'waiting', on: ['wait'], title: { zh: '等待中' } },
  ] } })
  expect(localizedTitle(entity.stages[0].title, 'ja')).toBe('待機中')
  expect(localizedTitle(entity.stages[0].title, 'zh')).toBe('Waiting')
  expect(localizedTitle(entity.stages[1].title, 'zh')).toBe('Executing')
  expect(entity.stages[2].title).toBeUndefined()
  expect(localizedTitle(entity.stages[3].title, 'en')).toBe('等待中')
})

test('projects a 24,000-event window with alias-linked usage', () => {
  const settings = settingsFrom({ entity: { id: ['job', 'run'] } })
  const events = Array.from({ length: 8_000 }, (_, job) => [
    at(job, { job, run: job, type: 'started' }),
    at(job + 1, { run: job, type: 'usage' }),
    at(job + 2, { run: job, type: 'finished' }),
  ]).flat()
  const series = new EventSeries<(typeof events)[number]>(({ at }) => at)
  for (const item of events) series.add(item)
  const model = new EntityModel(settings)
  model.append(series.between(0, Infinity))
  const closed = model.closed.between(0, Infinity)
  expect(closed).toHaveLength(8_000)
  expect(closed.every((entity) => entity.closed?.outcome === 'succeeded' && model.entityEvents(entity).length === 3)).toBe(true)
})
