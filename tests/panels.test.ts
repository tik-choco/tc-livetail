import { expect, test } from 'vitest'
import { jsonl } from '../src/demo'
import { buckets } from '../src/panels/activity'
import { distribution } from '../src/panels/duration'
import { failures } from '../src/panels/failures'
import { matches } from '../src/panels/latest'
import { atPath, inWindow, jobs, settingsFrom, topCounts } from '../src/view'

const { events } = jsonl([
  '{"timestamp":2,"kind":"end","task":"a","result":{"class":"timeout"},"group":"east"}',
  '{"timestamp":1,"kind":"begin","task":"a","group":"east"}',
  '{"timestamp":3,"kind":"begin","task":"a","group":"west"}',
  '{"timestamp":4,"kind":"end","task":"b","result":{"class":"timeout"},"group":"east"}',
].join('\n'))
const settings = settingsFrom({
  typeField: 'kind', groupBy: 'group', duration: { start: 'begin', end: 'end', idField: 'task' },
  failures: { type: 'end', path: 'result.class' },
})
const view = { settings, start: 1_000, end: 3_000 }

test('counts types, bins activity, and filters failures in the window', () => {
  expect(topCounts(inWindow(events, view).map((event) => String(event.data.kind)))).toEqual([['begin', 2], ['end', 1]])
  expect(buckets(events, view, 2)).toEqual([1, 2])
  expect(failures(events, view)).toEqual([['timeout', 1]])
})

test('matches jobs with nested field settings, durations, and ongoing counts', () => {
  expect(jobs(events, settings)).toEqual({ active: 1, durations: [{ at: 2_000, ms: 1_000 }] })
  expect(distribution([0, 1_000, 5_000, 10_000, 30_000, 60_000])).toEqual([1, 1, 1, 1, 1, 1])
})

test('filters latest events and rejects inherited fields', () => {
  expect(matches(events[0], 'end', 'type:END')).toBe(true)
  expect(matches(events[0], 'end', 'west')).toBe(false)
  expect(matches(events[0], 'end', 'timeout')).toBe(true)
  expect(atPath({}, '__proto__.constructor')).toBeUndefined()
  expect(jsonl('{"type":"queued"}\n[]\nbroken').skipped).toBe(2)
})
