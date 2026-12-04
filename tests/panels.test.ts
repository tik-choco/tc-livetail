import { expect, test } from 'vitest'
import { jsonl } from '../src/demo'
import { EntityModel, entityValue, isStale, visitDurations } from '../src/entities'
import { outcomeMatrix, outcomeOrder, outcomeTotals } from '../src/entity-metrics'
import { breakdownTotals, rateTotals } from '../src/event-metrics'
import { EventSeries } from '../src/event-series'
import { formatsFor } from '../src/lib/i18n'
import { versionEvents, versionMarkers, versionMetrics } from '../src/version-metrics'
import { atPath, eventTime, eventValue, localizedTitle, matchesFilter, settingsFrom, topCounts } from '../src/view'
import type { Event } from '../src/protocol'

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
  expect(entityValue(original, 'label')).toBe('Build docs')
  expect(entityValue(original, 'repo')).toBe('reference')
  expect(entityValue(original, 'job.family')).toBe('preview')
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
  expect(model.completed.get('running')?.between(0, 1_000)).toHaveLength(1)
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
  const visits = model.completed.get('running')!.between(2_999, 3_000)
  expect(visitDurations(visits)).toEqual({ median: 1_000, p90: 1_000 })
  expect(model.completed.get('running')!.between(3_001, 4_000)).toHaveLength(0)
  expect(visitDurations([1, 2, 3, 9].map((end) => ({ stage: 'review', start: 0, end })))).toEqual({ median: 2.5, p90: 9 })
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
  expect(isStale(entity, 500_000, 2)).toBe(false)
})

test('detects stale jobs using current-stage age', () => {
  const model = new EntityModel(settings)
  ingest(model, event(1_000, { kind: 'enqueue', run: 'job' }))
  const [entity] = model.open
  expect(isStale(entity, 121_000 - 1, 2)).toBe(false)
  expect(isStale(entity, 121_000, 2)).toBe(true)
  ingest(model, event(122_000, { kind: 'start', run: 'job' }))
  expect(isStale(entity, 122_001, 2)).toBe(false)
})

test('ANDs exact scalar matches and supports dotted fields and configured type', () => {
  const configured = settingsFrom({ typeField: 'kind', panels: [{
    kind: 'breakdown', by: 'error.category', filter: { type: ['failure', 'retry'], 'checks.ok': [false], attempts: [2] },
  }] })
  const [panel] = configured.panels
  const input = event(1_000, { kind: 'failure', checks: { ok: false }, attempts: 2 })
  expect(matchesFilter(input, panel.filter, configured)).toBe(true)
  expect(matchesFilter(event(1_000, { ...input.data, attempts: '2' }), panel.filter, configured)).toBe(false)
  expect(matchesFilter(event(1_000, { ...input.data, kind: 'success' }), panel.filter, configured)).toBe(false)
  expect(atPath({}, '__proto__.constructor')).toBeUndefined()
  expect(topCounts(['test', 'build', 'test'])).toEqual([['test', 2], ['build', 1]])
  expect(jsonl('{"type":"queued"}\n[]\nbroken').skipped).toBe(2)
})

test('ignores invalid pieces and falls back to a usable layout', () => {
  for (const invalid of [null, 2, [], { panels: false }, { panels: [null, { kind: 'unknown' }] }]) {
    expect(settingsFrom(invalid).panels.map(({ kind }) => kind)).toEqual(['active', 'stages', 'timeline', 'rate', 'breakdown', 'latest'])
  }
  const configured = settingsFrom({
    time: ['at'], typeField: 'meta..kind', entity: { id: [null], stages: [false], staleAfterMinutes: -1 },
    panels: [{ kind: 'rate', title: false, bucketMinutes: Infinity, filter: { type: 'fail', valid: [{}] } }, { kind: 'unknown' }],
  })
  expect(configured).toMatchObject({ typeField: ['type'], time: undefined, entity: { id: ['id'], staleAfterMinutes: 30 } })
  expect(configured.panels).toEqual([{ kind: 'rate', by: 'type', title: undefined, sum: undefined, bucketMinutes: 5, filter: new Map() }])
})

test('adapts legacy keys to the default panels', () => {
  const legacy = settingsFrom({
    typeField: 'kind', groupBy: 'service', duration: { start: 'begin', end: ['end', 'error'], idField: 'task' },
    failures: { type: 'error', path: 'result.category' },
  })
  expect(legacy.entity).toMatchObject({
    id: ['task'], fields: ['service'], stages: [{ name: 'running', on: ['begin'] }],
    done: new Map([['end', 'succeeded'], ['error', 'failed']]),
  })
  expect(legacy.panels.find(({ kind }) => kind === 'breakdown')).toMatchObject({
    by: 'result.category', filter: new Map([['type', ['error']]]),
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

test('resolves the first present event type path for filters and entity transitions', () => {
  const view = settingsFrom({
    typeField: ['meta.type', 'action'],
    panels: [{ kind: 'latest', filter: { type: ['started'] } }],
  })
  const first = at(1, { id: 1, action: 'started' })
  const second = at(2, { id: 1, meta: { type: 'failed' }, action: 'started' })
  expect(matchesFilter(first.event, view.panels[0].filter, view)).toBe(true)
  expect(matchesFilter(second.event, view.panels[0].filter, view)).toBe(false)
  expect(eventValue(event(1, { meta: { type: null }, action: 'started' }), 'type', view)).toBeNull()
  const model = new EntityModel(view)
  model.append([first, second])
  expect(model.closed.between(0, 200_000)[0].closed?.outcome).toBe('failed')
})

test('sums numeric paths in breakdowns and rate buckets with matching filters', () => {
  const view = settingsFrom({ panels: [
    { kind: 'breakdown', sum: 'usage.total', by: 'tool', filter: { type: ['usage'] } },
    { kind: 'rate', sum: 'usage.total', by: 'tool', bucketMinutes: 5, filter: { type: ['usage'] } },
  ] })
  const events = [
    at(1, { type: 'usage', tool: 'build', usage: { total: 1_200_000 } }),
    at(2, { type: 'usage', tool: 'checks', usage: { total: -200_000 } }),
    at(3, { type: 'usage', tool: 'checks', usage: { total: '500000' } }),
    at(4, { type: 'usage', tool: 'build', usage: { total: Infinity } }),
    at(5, { type: 'report', tool: 'build', usage: { total: 50 } }),
    at(6, { type: 'usage', tool: 'build', usage: { total: 300_000 } }),
  ]
  const [breakdown, rate] = view.panels
  if (breakdown.kind !== 'breakdown' || rate.kind !== 'rate') throw new Error('Expected aggregation panels')
  expect(breakdownTotals(events, breakdown, view, 'Unspecified')).toEqual([['build', 1_500_000], ['checks', -200_000]])
  expect(rateTotals(events, rate, view, 'Unspecified')).toMatchObject({
    keys: ['build', 'checks'], buckets: new Map([[0, [1_200_000, -200_000]], [300_000, [300_000, 0]]]),
    total: 1_300_000, positive: 1_200_000, negative: 200_000, peak: 1_000_000,
  })
  expect(formatsFor('en').compact.format(1_200_000)).toBe('1.2M')
  expect(formatsFor('ja').compact.format(1_200_000)).toBe('120万')
})

test('sums every linked record through aliases before and after an entity closes', () => {
  const view = settingsFrom({ entity: { id: ['job', 'run'], measures: { tokens: 'total', input: 'usage.input' } } })
  const model = new EntityModel(view)
  model.append([
    at(1, { job: 'a', type: 'started', total: 2 }),
    at(2, { run: 'b', type: 'usage', total: 3, usage: { input: 8 } }),
    at(3, { job: 'a', run: 'b', type: 'finished', total: 5 }),
    at(4, { run: 'b', type: 'usage', total: 7 }),
    at(5, { run: 'b', type: 'usage', total: '9' }),
    at(6, { run: 'other', type: 'usage', total: 100 }),
  ])
  const [entity] = model.closed.between(0, Infinity)
  expect(entity.measures).toEqual(new Map([['tokens', 17], ['input', 8]]))
})

test('expires at the inactivity deadline and replaces a synthetic close when a terminal record arrives', () => {
  const view = settingsFrom({ entity: { id: ['job', 'run'], staleAfterMinutes: 1, expireAfterMinutes: 3 } })
  const model = new EntityModel(view)
  model.append([
    at(1, { type: 'started', job: 'a', run: 'b' }),
    at(3, { type: 'usage', run: 'b' }),
  ])
  const [entity] = model.open
  expect(isStale(entity, 4 * 60_000, 1)).toBe(true)
  expect(model.expire(6 * 60_000 - 1)).toBe(false)
  expect(model.expire(6 * 60_000)).toBe(true)
  expect(entity.closed).toEqual({ at: 6 * 60_000, outcome: 'lost' })
  model.append([at(5, { type: 'usage', run: 'b' })])
  expect(model.open.has(entity)).toBe(true)
  expect(model.expire(8 * 60_000)).toBe(true)
  model.append([at(9, { type: 'finished', run: 'b' })])
  expect(model.closed.between(0, Infinity)).toEqual([entity])
  expect(entity.closed).toEqual({ at: 9 * 60_000, outcome: 'succeeded' })
  expect(visitDurations(model.completed.get('running')!.between(0, Infinity)).median).toBe(8 * 60_000)
})

test('rolls up configured outcomes alongside open and lost by entity field', () => {
  const view = settingsFrom({
    entity: { done: { succeeded: ['finished'], parked: ['parked'], skipped: [] }, expireAfterMinutes: 3, measures: { tokens: 'total' } },
    panels: [{ kind: 'outcomes', by: 'family', measure: 'tokens' }],
  })
  const model = new EntityModel(view)
  model.append([
    at(1, { id: 'a', type: 'started', family: 'build' }),
    at(2, { id: 'b', type: 'started', family: 'build', total: 60 }),
    at(3, { id: 'b', type: 'finished', total: 30 }),
    at(4, { id: 'c', type: 'started', family: 'build', total: 15 }),
    at(5, { id: 'a', type: 'usage', total: 45 }),
    at(5, { id: 'd', type: 'started', family: 'deploy', total: 120 }),
    at(6, { id: 'd', type: 'parked' }),
  ])
  model.expire(6 * 60_000)
  expect(outcomeOrder(view.entity)).toEqual(['succeeded', 'parked', 'skipped', 'open', 'lost'])
  expect(outcomeTotals(model.open, ['tokens'], 'family', model.closed.between(0, Infinity))).toEqual(new Map([
    ['build', new Map([
      ['open', { count: 1, totals: [15] }],
      ['succeeded', { count: 1, totals: [90] }],
      ['lost', { count: 1, totals: [45] }],
    ])],
    ['deploy', new Map([['parked', { count: 1, totals: [120] }]])],
  ]))
})

test('keeps one outcome row per populated group with active columns and measure totals', () => {
  const groups: ReturnType<typeof outcomeTotals> = new Map([
    [undefined, new Map([['parked', { count: 1, totals: [2] }]])],
    ['empty', new Map([['skipped', { count: 0, totals: [0] }]])],
    ['build', new Map([
      ['succeeded', { count: 2, totals: [30] }],
      ['failed', { count: 1, totals: [12] }],
      ['parked', { count: 1, totals: [7] }],
      ['lost', { count: 1, totals: [5] }],
      ['open', { count: 1, totals: [9] }],
    ])],
  ])
  const matrix = outcomeMatrix(groups, ['succeeded', 'failed', 'parked', 'skipped', 'open', 'lost'], 1)
  expect(matrix.outcomes).toEqual(['succeeded', 'failed', 'parked', 'open', 'lost'])
  expect(matrix.rows).toEqual([
    { group: 'build', counts: new Map([['succeeded', 2], ['failed', 1], ['parked', 1], ['lost', 1], ['open', 1]]),
      measures: [{ total: 63, perSuccess: 15, notSucceeded: 24 }] },
    { group: undefined, counts: new Map([['parked', 1]]), measures: [{ total: 2, perSuccess: undefined, notSucceeded: 2 }] },
  ])
})

test('projects version notes and marks and compares outcomes, durations, usage and failure values', () => {
  const view = settingsFrom({
    entity: { expireAfterMinutes: 5, measures: { tokens: 'total' } },
    panels: [{
      kind: 'versions', field: 'build.rev', short: 4, measure: 'tokens', failureBy: 'error.cause',
      marks: { by: 'action', filter: { file: ['changes'] }, note: 'reason' },
      notes: { text: 'subject', filter: { type: ['version_note'] } },
    }],
  })
  const [spec] = view.panels
  if (spec.kind !== 'versions') throw new Error('Expected a versions panel')
  const first = { build: { rev: 'a123456' } }
  const next = { build: { rev: 'b234567' } }
  const events = [
    at(0, { ...first, type: 'version_note', subject: 'Initial build' }),
    at(1, { ...first, file: 'changes', action: 'promote' }),
    at(2, { ...first, id: 'success', type: 'started' }),
    at(2, { ...first, id: 'second-success', type: 'started' }),
    at(3, { ...first, id: 'second-success', type: 'finished', total: 100 }),
    at(4, { ...first, id: 'failure', type: 'started' }),
    at(5, { ...next, id: 'success', type: 'finished', total: 120 }),
    at(6, { ...first, id: 'failure', type: 'failed', error: { cause: 'timeout' }, total: 800 }),
    at(7, { ...next, type: 'version_note', subject: 'Revised build' }),
    at(8, { ...next, id: 'silent', type: 'started' }),
    at(9, { ...first, file: 'changes', action: 'rollback', reason: 'x'.repeat(300) }),
    at(10, { ...first, id: 'failure', type: 'usage', error: { cause: 'unrelated' } }),
    at(11, { id: 'unversioned', type: 'usage' }),
    at(12, { ...next, id: 'unversioned', type: 'started' }),
  ]
  const model = new EntityModel(view)
  model.append(events)
  model.expire(13 * 60_000)
  const versions = versionEvents(events, view, spec)
  const [revised, original] = versionMetrics(versions, [...model.open], model.closed.between(0, Infinity), spec)
  expect(original).toMatchObject({
    version: 'a123456', first: 60_000, last: 600_000, note: 'Initial build', started: 3, successRate: 2 / 3,
    outcomes: new Map([['succeeded', 2], ['failed', 1]]),
    median: 120_000, p90: 180_000, perSuccess: 110, topFailure: ['timeout', 1],
  })
  expect(original.marks).toEqual([{ at: 60_000, action: 'promote' },
    { at: 540_000, action: 'rollback', note: `${'x'.repeat(160)}…` }])
  expect(revised).toMatchObject({ started: 1, note: 'Revised build', successRate: 0, outcomes: new Map([['lost', 1]]), median: 300_000 })
  expect(versionMarkers(versions).map(([time]) => time)).toEqual([60_000, 300_000, 540_000])
})

test('merges unique version prefixes for entities, notes and marks while excluding note timestamps', () => {
  const view = settingsFrom({ panels: [{
    kind: 'versions', filter: { type: ['started', 'finished'] },
    marks: { by: 'action', filter: { file: ['changes'] } },
    notes: { text: 'subject', filter: { type: ['version_note'] } },
  }] })
  const [spec] = view.panels
  if (spec.kind !== 'versions') throw new Error('Expected a versions panel')
  const full = 'e900e0d' + '1'.repeat(33)
  const other = 'abcde123'
  const events = [
    at(1, { version: full, type: 'version_note', subject: 'Build cache' }),
    at(2, { version: 'e900e0d', file: 'changes', action: 'promote' }),
    at(3, { version: 'e900e0d', type: 'started', id: 'first' }),
    at(4, { version: full, type: 'finished', id: 'first' }),
    at(5, { version: full, type: 'started', id: 'second' }),
    at(6, { version: other, file: 'changes', action: 'rollback' }),
    at(7, { version: 'e900e0d1', type: 'version_note', subject: 'Update build cache' }),
    at(8, { version: 'only-note', type: 'version_note', subject: 'Unseen version' }),
    at(9, { version: full, type: 'version_note' }),
  ]
  const model = new EntityModel(view)
  model.append(events)
  const versions = versionEvents(events, view, spec)
  const rows = versionMetrics(versions, [...model.open], model.closed.between(0, Infinity), spec)
  expect(rows.map(({ version }) => version)).toEqual([other, full])
  expect(rows[1]).toMatchObject({
    first: 120_000, last: 300_000, note: 'Update build cache', started: 2,
    outcomes: new Map([['open', 1], ['succeeded', 1]]), marks: [{ at: 120_000, action: 'promote' }],
  })
  expect(versionMarkers(versions).map(([time]) => time)).toEqual([120_000, 360_000])
})

test('keeps short identifiers under seven characters and ambiguous version prefixes separate', () => {
  const view = settingsFrom({ panels: [{ kind: 'versions' }] })
  const [spec] = view.panels
  if (spec.kind !== 'versions') throw new Error('Expected a versions panel')
  const ids = ['e900e0', 'e900e0d', 'e900e0d1', 'e900e0d2']
  const versions = versionEvents(ids.map((version, i) => at(i, { version })), view, spec)
  expect([...versions.keys()]).toEqual(ids)
  expect([...versionEvents([at(0, { version: 'abcdef' }), at(1, { version: 'abcdefgh' })], view, spec).keys()])
    .toEqual(['abcdef', 'abcdefgh'])
})

test('accepts time window options from the selector and ignores malformed defaults', () => {
  for (const [window, milliseconds] of [['5m', 300_000], ['30m', 1_800_000], ['1h', 3_600_000], ['6h', 21_600_000], ['24h', 86_400_000]]) {
    expect(settingsFrom({ window }).windowMs).toBe(milliseconds)
  }
  for (const window of [undefined, null, '15m', 'toString', 3_600_000]) {
    expect(settingsFrom({ window }).windowMs).toBeUndefined()
  }
})

test('selects a localized panel title with English and remaining-language fallbacks', () => {
  const [panel] = settingsFrom({ panels: [{ kind: 'active', title: { en: 'Open jobs', ja: '進行中のジョブ' } }] }).panels
  expect(localizedTitle(panel.title, 'ja')).toBe('進行中のジョブ')
  expect(localizedTitle(panel.title, 'zh')).toBe('Open jobs')
  expect(localizedTitle({ zh: '进行中的任务' }, 'en')).toBe('进行中的任务')
  expect(localizedTitle('Open jobs', 'ja')).toBe('Open jobs')
})

test('projects a 24,000-event window with alias-linked usage and multiple versions', () => {
  const view = settingsFrom({
    entity: { id: ['job', 'run'], measures: { tokens: 'total' } },
    panels: [{ kind: 'versions', measure: 'tokens' }],
  })
  const [spec] = view.panels
  if (spec.kind !== 'versions') throw new Error('Expected a versions panel')
  const events = Array.from({ length: 8_000 }, (_, job) => {
    const version = `build-${Math.floor(job / 2_000)}`
    return [
      at(job, { job, run: job, version, type: 'started' }),
      at(job + 1, { run: job, type: 'usage', total: 2 }),
      at(job + 2, { run: job, version, type: 'finished' }),
    ]
  }).flat()
  const series = new EventSeries<(typeof events)[number]>(({ at }) => at)
  for (const item of events) series.add(item)
  const window = series.between(0, Infinity)
  const model = new EntityModel(view)
  model.append(window)
  const versions = versionEvents(window, view, spec)
  const rows = versionMetrics(versions, [], model.closed.between(0, Infinity), spec)
  expect(rows.map(({ started, successRate, perSuccess }) => [started, successRate, perSuccess]))
    .toEqual(Array.from({ length: 4 }, () => [2_000, 1, 2]))
})
