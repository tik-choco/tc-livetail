import { expect, test } from 'vitest'
import { collectLinks, httpLink } from '../src/links'
import { EntityModel, matchesEntityFilter } from '../src/entities'
import { entityHash, parseEntityHash } from '../src/entity-navigation'
import { outcomeTotals } from '../src/entity-metrics'
import { EventSeries } from '../src/event-series'
import { kpiChange, kpiTiles } from '../src/kpi-metrics'
import type { Event } from '../src/protocol'
import { settingsFrom } from '../src/view'

const at = (at: number, data: Event['data']) => ({ at, event: { at, data } })

test('links absolute HTTP and HTTPS values with a short label and a normalized destination', () => {
  expect(httpLink('HTTPS://EXAMPLE.COM:443/org/repo/pull/29?tab=checks#jobs')).toEqual({
    href: 'https://example.com/org/repo/pull/29?tab=checks#jobs',
    label: 'example.com/…/pull/29',
  })
  expect(httpLink('http://localhost:5173/')).toEqual({ href: 'http://localhost:5173/', label: 'localhost:5173' })
  expect(httpLink('https://example.com/with%20spaces')?.href).toBe('https://example.com/with%20spaces')
})

test('keeps unsafe schemes, relative paths and malformed absolute URLs as text', () => {
  for (const input of [
    '//example.com/path', '/jobs/29', 'https:example.com', 'https:///example.com', 'https:// example.com', 'ftp://example.com',
    'javascript:alert(1)', 'data:text/html,text', 'file:///tmp/log', 'https://example.com:99999',
    ' https://example.com', 'https://example.com/a\nb', 'https://example.com\\elsewhere', 'https://', false, null, {},
  ]) expect(httpLink(input), String(input)).toBeUndefined()
})

test('collects unique links from nested event values in chronological discovery order', () => {
  expect(collectLinks([
    { 'https://example.com/key': true, note: 'see https://example.com/other', review: ['https://example.com/pull/29'] },
    { change: { link: 'https://EXAMPLE.COM/pull/29', report: 'http://example.com/checks' }, next: 'javascript:alert(1)' },
  ])).toEqual(['https://example.com/pull/29', 'http://example.com/checks'])
})

test('indexes events through existing aliases with late events, equal timestamps and multiple files', () => {
  const settings = settingsFrom({ entity: { id: ['job', 'run'], actor: ['model'], detail: { fields: ['pr'] } } })
  const model = new EntityModel(settings)
  const queued = at(2, { job: 'a', type: 'queued', file: 'pipeline', model: 'first' })
  const started = at(4, { run: 'b', type: 'started', file: 'pipeline', model: 'second' })
  const linked = at(6, { job: 'a', run: 'b', type: 'finished', file: 'pipeline' })
  const late = at(1, { run: 'b', type: 'usage', file: 'usage' })
  const note = at(6, { run: 'b', type: 'comment', _file: 'reviews', pr: 'https://example.com/pull/29' })
  const unrelated = at(7, { job: 'c', type: 'started' })
  const withoutId = at(8, { type: 'usage', file: 'usage' })
  model.append([queued, started])
  expect(model.entityForEvent(queued.event)).not.toBe(model.entityForEvent(started.event))
  model.append([linked, late, note, unrelated, withoutId])
  const entity = model.findEntity('a')!
  expect(model.findEntity('b')).toBe(entity)
  expect(model.entityForEvent(started.event)).toBe(entity)
  expect(model.entityForEvent(withoutId.event)).toBeUndefined()
  expect([...model.entityAliases(entity)]).toEqual([{ field: 'job', id: 'a' }, { field: 'run', id: 'b' }])
  expect(model.entityEvents(entity).map(({ event }) => event)).toEqual([late, queued, started, linked, note].map(({ event }) => event))
  expect(entity.fields).toEqual(new Map([['model', 'second'], ['pr', 'https://example.com/pull/29']]))
  const indexed = model.entityEvents(entity)
  model.append([at(9, { run: 'b', type: 'usage' })])
  expect(model.entityEvents(entity)).toBe(indexed)
  expect(indexed).toHaveLength(6)
})

test('parses deep links with encoded IDs and supports scoped alias collisions', () => {
  expect(parseEntityHash(entityHash('repo/a #11+ 🧪'))).toEqual({ id: 'repo/a #11+ 🧪', key: undefined })
  for (const hash of ['', '#other=a', '#entity=', '#entity=%20', '#entity=%ZZ', '#entity=a&key=%ZZ']) {
    expect(parseEntityHash(hash)).toBeUndefined()
  }
  const model = new EntityModel(settingsFrom({ entity: { id: ['job', 'run'] } }))
  expect(model.findEntity('29')).toBeUndefined()
  model.append([at(1, { run: 29, type: 'started' }), at(2, { job: '29', type: 'started' })])
  const [run, job] = model.open
  expect(model.findEntity('29')).toBe(job)
  const target = parseEntityHash(entityHash(run.id, run.key))!
  expect(model.findEntity(target.id, target.key)).toBe(run)
})

test('replays flags from any linked event and groups or filters outcomes by flag presence', () => {
  const settings = settingsFrom({
    typeField: ['type', 'action'],
    entity: { id: ['job', 'run'], flags: {
      reviewed: { title: { en: 'Reviewed', ja: 'レビュー済み' }, filter: { type: ['review'], 'meta.origin': ['owner'] } },
    } },
    panels: [{ kind: 'outcomes', by: 'flag:reviewed', filter: { 'flag:reviewed': [true] } }],
  })
  const model = new EntityModel(settings)
  model.append([
    at(1, { job: 'a', type: 'started' }), at(2, { job: 'b', type: 'started' }),
    at(3, { job: 'a', type: 'finished' }), at(4, { job: 'b', type: 'failed' }),
    at(5, { run: 'review-1', action: 'review', meta: { origin: 'owner' } }),
    at(6, { job: 'b', action: 'review', meta: { origin: true } }),
    at(7, { job: 'a', run: 'review-1', type: 'linked' }),
  ])
  const closed = model.closed.between(0, 10)
  expect(closed[0].flags).toEqual(new Set(['reviewed']))
  expect(closed[1].flags.size).toBe(0)
  expect(matchesEntityFilter(closed[1], new Map([['flag:reviewed', [false]]]))).toBe(true)
  expect(matchesEntityFilter(closed[0], new Map([['flag:reviewed', ['true']]]))).toBe(false)
  const spec = settings.panels[0]
  if (spec.kind !== 'outcomes') throw new Error('Expected outcomes')
  expect([...outcomeTotals([], [], spec.by, closed).keys()]).toEqual(['true', 'false'])
  expect([...outcomeTotals([], [], spec.by, closed, spec.filter).keys()]).toEqual(['true'])
})

test('compares each KPI against the prior window and applies flags, filters and outcome lists', () => {
  const settings = settingsFrom({
    entity: {
      done: { succeeded: ['passed'], failed: ['failed'], parked: ['parked'], accepted: ['accepted'] },
      measures: { tokens: 'used' },
      flags: { reviewed: { filter: { origin: ['owner'] } } },
    },
    panels: [{ kind: 'kpi', tiles: [
      { metric: 'successRate' },
      { metric: 'successRate', by: 'flag:reviewed', successOutcomes: ['succeeded', 'accepted'], failureOutcomes: ['failed'] },
      { metric: 'closed' },
      { metric: 'medianDuration', better: 'higher' },
      { metric: 'measurePerSuccess', measure: 'tokens', filter: { 'flag:reviewed': [true] } },
      { metric: 'eventCount', filter: { type: ['passed'], 'flag:reviewed': [true] }, better: 'lower' },
    ] }],
  })
  const spec = settings.panels[0]
  if (spec.kind !== 'kpi') throw new Error('Expected KPI panel')
  const model = new EntityModel(settings)
  const events = [
    at(0, { id: 'a', type: 'started', origin: 'owner' }), at(2, { id: 'a', type: 'passed', used: 10 }),
    at(4, { id: 'b', type: 'started', origin: 'owner' }), at(8, { id: 'b', type: 'failed' }),
    at(8, { id: 'c', type: 'started', origin: 'owner' }), at(10, { id: 'c', type: 'passed', used: 6 }),
    at(11, { id: 'd', type: 'started', origin: 'owner' }), at(18, { id: 'd', type: 'accepted' }),
    at(12, { id: 'e', type: 'started' }), at(18, { id: 'e', type: 'parked' }),
    at(14, { id: 'f', type: 'started' }), at(20, { id: 'f', type: 'passed' }),
  ].sort((a, b) => a.at - b.at)
  model.append(events)
  const series = new EventSeries<(typeof events)[number]>(({ at }) => at)
  for (const item of events) series.add(item)
  const window = (start: number, end: number) => ({
    events: series.between(start, end), closed: model.closed.between(start, end),
  })
  const rows = kpiTiles(spec, window(10, 20), window(0, 9), model, settings)
  expect(rows.map(({ value, change }) => [value, change?.delta, change?.status])).toEqual([
    [1, 0.5, 'better'],
    [1, 0.5, 'better'],
    [1, undefined, undefined],
    [4, 2, 'better'],
    [6, 3, 'better'],
    [6, -4, 'better'],
    [1, 0, 'unchanged'],
  ])
  expect(kpiChange(2, 1, 'lower')).toEqual({ delta: 1, status: 'worse' })
  expect(kpiChange(undefined, 2, 'higher')).toBeUndefined()
})
