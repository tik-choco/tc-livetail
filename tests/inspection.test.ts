import { expect, test } from 'vitest'
import { EntityModel } from '../src/entities'
import type { Event } from '../src/protocol'
import { settingsFrom } from '../src/view'

const at = (at: number, data: Event['data']) => ({ at, event: { at, data } })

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

test('keeps IDs scoped to their configured fields and resolves the higher-priority field first', () => {
  const model = new EntityModel(settingsFrom({ entity: { id: ['job', 'run'] } }))
  expect(model.findEntity('29')).toBeUndefined()
  model.append([at(1, { run: 29, type: 'started' }), at(2, { job: '29', type: 'started' })])
  const [run, job] = model.open
  expect(run.id).toBe(job.id)
  expect(run.key).not.toBe(job.key)
  expect(model.findEntity('29')).toBe(job)
})

test('replays flags from any linked event', () => {
  const settings = settingsFrom({
    typeField: ['type', 'action'],
    entity: { id: ['job', 'run'], flags: {
      reviewed: { title: { en: 'Reviewed', ja: 'レビュー済み' }, filter: { type: ['review'], 'meta.origin': ['owner'] } },
    } },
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
})
