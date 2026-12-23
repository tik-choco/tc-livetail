import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, test, vi } from 'vitest'
import { ActivityHistory } from '../src/hooks/useActivityHistory'
import { useEvents } from '../src/hooks/useEvents'
import { historyPage, streamBatch, streamView, type Event } from '../src/protocol'
import { ActivityStore } from '../src/workbench/activity'

test('validates negotiated jumps, live batches and independent history positions', () => {
  const metadata = { t: 'view', stream: 'test-stream', cursor: 1, gap: false, replay_until: 900 }
  const legacy = streamView(metadata)
  const current = streamView({ ...metadata, deferred_from: 0, replay_window: 8 })
  expect(legacy?.deferredFrom).toBeUndefined()
  expect(current?.deferredFrom).toBe(0)
  expect(() => streamView({ ...metadata, deferred_from: 2 })).toThrow('history bounds')

  const skipped = { t: 'events', cursor: 900, events: [] }
  expect(() => streamBatch(skipped, 1, legacy?.replayUntil)).toThrow('stream cursor')
  expect(streamBatch(skipped, 1, current?.replayUntil, true)).toEqual({ cursor: 900, events: [] })
  expect(() => streamBatch({ ...skipped, cursor: 901 }, 1, current?.replayUntil, true)).toThrow('stream cursor')
  expect(() => streamBatch(skipped, 900, undefined, true)).toThrow('stream cursor')

  const log = { at: 1, data: { at: 1_800_000_000_000, type: 'log', task: 'run-1', role: 'sys', text: 'same' } }
  const live = streamBatch({ t: 'events', cursor: 901, events: [log] }, 900, undefined, true)
  expect(live.events[0].position).toBe(901)
  expect(() => streamBatch({ ...skipped, events: [log] }, 1, 900, true)).toThrow('deferred event')
  const response = { t: 'history_page', next: 899, gap: false, events: [[901, log], [900, log]] }
  expect(historyPage(response, 0, 901, 'run-1', 'log').events.map(event => event.position)).toEqual([901, 900])
  expect(() => historyPage(response, 0, 900, 'run-1', 'log')).toThrow('history position')
  expect(() => historyPage(response, 0, 901, 'run', 'log')).toThrow('history match')
  expect(() => historyPage({ ...response, next: 900 }, 0, 901, 'run-1', 'log')).toThrow('continuation')

  const store = new ActivityStore()
  store.append(live.events)
  const page = historyPage(response, 0, 901, 'run-1', 'log')
  store.append(page.events)
  store.append(page.events)
  expect(store.logsFor('run-1').map(row => row.position)).toEqual([900, 901])
})

test('older pages cannot replace a newer step at the same timestamp', () => {
  const store = new ActivityStore()
  const at = 1_800_000_000_000
  const step = (position: number, state: string): Event =>
    ({ at, position, data: { at, task: 'run', type: 'step', step: { id: 'check', kind: 'test', state } } })
  store.append([step(12, 'done')])
  store.append([step(11, 'running'), step(12, 'done')])
  expect(store.stepsFor('run')).toMatchObject([{ position: 12, state: 'done' }])
})

test('shares requests among consumers and keeps at most four pages in flight', async () => {
  const finish: (() => void)[] = []
  const page = vi.fn(async (_task: string, _kind: 'step' | 'log', before: number) => {
    await new Promise<void>((resolve) => finish.push(resolve))
    return { events: [], gap: false, next: before === 100 ? 50 : undefined }
  })
  const append = vi.fn()
  const history = new ActivityHistory({ from: 0, through: 100, page }, append, vi.fn())
  const unwatch = history.watch(['one', 'two', 'three', 'four', 'five'], 'step')
  const detail = history.watch(['one'], 'step')
  expect(page).toHaveBeenCalledTimes(4)
  expect(history.status('one', 'step')).toBe('loading')
  finish.shift()?.()
  await vi.waitFor(() => expect(page).toHaveBeenLastCalledWith('five', 'step', 100))
  finish.shift()?.()
  await vi.waitFor(() => expect(page).toHaveBeenLastCalledWith('one', 'step', 50))
  expect(page.mock.calls.filter(([task, , before]) => task === 'one' && before === 100)).toHaveLength(1)
  history.stop()
  unwatch?.()
  detail?.()
  finish.splice(0).forEach(resolve => resolve())
  await Promise.resolve()
  expect(append).toHaveBeenCalledTimes(2)
})

test.each([true, false])('publishes replay incrementally only for private views (%s)', async (privateView) => {
  vi.useFakeTimers()
  const root = document.createElement('div')
  function Probe() {
    const events = useEvents(false)
    return <div ref={() => { driver = events }}>{events.replayCount ?? 'done'}:{events.frame.series.between(0, Infinity).length}:{events.frame.visible.length}</div>
  }
  let driver!: ReturnType<typeof useEvents>
  try {
    act(() => render(<Probe />, root))
    const event = { at: Date.now() - 22 * 3_600_000, data: { type: 'working', task: 'run-1' } }
    act(() => driver.updateView({}, false, true, privateView))
    act(() => driver.append([event]))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(root.textContent).toBe(privateView ? '1:1:1' : '0:0:0')

    act(() => driver.append([event]))
    act(() => driver.append([event]))
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(root.textContent).toBe(privateView ? '1:1:1' : '0:0:0')
    act(() => driver.append([], true))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(root.textContent).toBe('done:3:0')
  } finally {
    act(() => render(null, root))
    vi.useRealTimers()
  }
})
