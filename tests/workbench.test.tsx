import { useLayoutEffect } from 'preact/hooks'
import { useEvents } from '../src/hooks/useEvents'
import { ActivityStore, conversationEntries, discordPrefix, replyPrefix } from '../src/workbench/activity'
import { render } from 'preact'
import { afterEach, expect, test, vi } from 'vitest'
import { EntityModel } from '../src/entities'
import { EventSeries } from '../src/event-series'
import { LocaleProvider } from '../src/lib/i18n'
import type { Event } from '../src/protocol'
import { settingsFrom } from '../src/view'
import { filterTasks, groupTasks, latestTelemetry, minute, modelBadge, modelLabel, taskIssues, workbenchData, workbenchMetrics, type WorkbenchFrame } from '../src/workbench/data'
import { workbenchDemoEvents, workbenchDemoView } from '../src/workbench/demo'
import { Requests, requestAccess, useRequestHistory } from '../src/workbench/Requests'
import { Workbench } from '../src/workbench/Workbench'
import { PlanStore } from '../src/workbench/plan'
import { providerPaused, remainingPercent, representativeQuota } from '../src/workbench/quota'
import { graphStep, stepElapsed, stepState } from '../src/workbench/steps'

const now = Date.parse('2026-12-20T01:00:00Z')

const event = (minutesAgo: number, data: Event['data']): Event => ({ at: now - minutesAgo * minute, data })
const work = (task: string, repo: string, name: string, model: string) => ({ task, repo, name, model })

function frameFor(events: readonly Event[], input: unknown = {}): WorkbenchFrame {
  const settings = settingsFrom(input)
  const model = new EntityModel(settings)
  const visible = events.map((event) => ({ event, at: event.at })).sort((a, b) => a.at - b.at)
  const series = new EventSeries<(typeof visible)[number]>(({ at }) => at)
  for (const row of visible) series.add(row)
  model.append(visible)
  model.expire(now)
  return { settings, model, start: now - 60 * minute, end: now, open: [...model.open], visible, series }
}

function mount(element: Parameters<typeof render>[0], locale = 'en') {
  localStorage.setItem('tc-livetail:locale', locale)
  render(<LocaleProvider>{element}</LocaleProvider>, document.body)
}

function mountWorkbench(frame: WorkbenchFrame, locale?: string) {
  mount(<Workbench frame={frame} theme="dark" changeTheme={vi.fn()} controls={null}
    requests={{ session: 0, access: 'demo', send: vi.fn(), entries: [] }} />, locale)
}

afterEach(() => {
  render(null, document.body)
  localStorage.clear()
  vi.useRealTimers()
  history.replaceState(null, '', '/tc-livetail/')
})

test('uses workbench defaults and honors explicit entity settings', () => {
  const settings = settingsFrom({
    time: 'timestamp', entity: {
      id: ['ticket'], label: 'title',
      stages: [{ name: 'acceptance', on: ['testing'] }], done: { succeeded: ['accepted'] },
    },
  })
  expect(settings.time).toBe('timestamp')
  expect(settings.entity.id).toEqual(['ticket'])
  expect(settings.entity.stages.map(({ name }) => name)).toEqual(['acceptance'])
  expect(settings.entity.done.get('accepted')).toBe('succeeded')
  const defaults = settingsFrom({})
  expect(defaults.time).toBe('at')
  expect(defaults.entity.id).toEqual(['task'])
  expect(defaults.entity.label).toBe('name')
  expect(defaults.entity.stages.map(({ name }) => name)).toEqual(['queued', 'working', 'verifying', 'waiting', 'develop', 'main', 'deploy'])
  expect(defaults.entity.done.get('done')).toBe('succeeded')
  expect(defaults.entity.done.get('cancelled')).toBe('cancelled')
  for (const layout of ['workbench', 'standard', undefined, false, [], 'Workbench', { name: 'workbench' }]) {
    expect(settingsFrom({ layout })).toEqual(settingsFrom({}))
  }
})

test('filters by task, owner or repository combined with lifecycle state', () => {
  const frame = frameFor([
    event(20, { ...work('one', 'owner/web', 'Review search', 'claude-sonnet'), type: 'checking' }),
    event(10, { ...work('two', 'owner/api', 'Review sync', 'gpt-5-codex'), type: 'waiting_dependency' }),
    event(5, { ...work('three', 'team/app', 'Review search', 'gemini-3'), type: 'done' }),
  ])
  const { tasks } = workbenchData(frame, [])
  expect(filterTasks(tasks, 'all', '  OWNER review  ').map(({ entity }) => entity.id)).toEqual(['two', 'one'])
  expect(filterTasks(tasks, 'wait', 'api').map(({ title }) => title)).toEqual(['Review sync'])
  expect(filterTasks(tasks, 'end', 'search').map(({ title }) => title)).toEqual(['Review search'])
  expect(filterTasks(tasks, 'run', 'team')).toEqual([])
  expect([...groupTasks(tasks).get('owner')!.keys()]).toEqual(['owner/api', 'owner/web'])
  expect(['claude-sonnet', 'gpt-5', 'Gemini', 'Llama'].map(modelBadge)).toEqual(['CL', 'CX', 'AG', 'LL'])
})

test('aggregates window cost and configured outcomes, including jobs closed without a start', () => {
  const frame = frameFor([
    event(50, { task: 'ok', type: 'started' }),
    event(45, { task: 'ok', kind: 'work', turns: 4, costUsd: 2 }),
    event(40, { task: 'ok', type: 'done' }),
    event(30, { task: 'failed', type: 'failed', durationMs: 20 * minute, failure: { code: 'deadline' } }),
    event(29, { task: 'failed', kind: 'fix', costUsd: 1 }),
    event(27, { task: 'cancelled', type: 'cancelled' }),
    event(22, { task: 'queued', type: 'waiting_dependency' }),
    event(2, { task: 'working', type: 'working' }),
    event(1, { kind: 'intake', costUsd: 3 }),
    event(1, { kind: 'report', costUsd: '100' }),
    event(0, { task: 'working', type: 'working', costUsd: 500 }),
  ])
  const data = workbenchData(frame, frame.model.closed.between(frame.start, frame.end))
  expect(workbenchMetrics(data.tasks, data.total, data.finished)).toEqual({
    running: 1, waiting: 1, successRate: .5, median: 15 * minute, total: 6, perSuccess: 6,
  })
  expect(data.costs).toEqual([['intake', 3], ['work', 2], ['fix', 1]])
  expect(data.tasks.find(({ entity }) => entity.id === 'ok')).toMatchObject({ turns: 4, cost: 2 })
  expect(taskIssues(data.tasks, data.finished, now, 20).map(({ entity }) => entity.id)).toEqual(['queued', 'failed'])
})

test('renders the empty workbench with unavailable metrics and without telemetry panels', () => {
  mountWorkbench(frameFor([]))
  expect(document.querySelector('.wb-graph-empty')?.textContent).toBe('No running tasks')
  expect(document.querySelector('.wb-tree')?.textContent).toContain('No matching tasks')
  expect(document.querySelector('[aria-label="Success rate"] strong')?.textContent).toBe('—')
  expect(document.querySelector('.wb-telemetry')).toBeNull()
})

test('validates partial host and quota records, using the newest reading of each', () => {
  const frame = frameFor([
    event(30, { type: 'host', cpu: 33 }),
    event(25, { type: 'quota', providers: [{ name: 'codex', windows: [{ name: '7d', usedPercent: 75 }] }] }),
    event(10, { type: 'host', cpu: '40', load: [1.5, -1, null], mem: { used: 64, total: 32 },
      swap: { used: -1, total: 64 }, disks: [null, { name: true }, { name: '/', free: 12, total: 24 }],
      top: { command: 8, cpu: 182 } }),
    event(5, { type: 'quota', providers: [{ name: 'claude', windows: [null,
      { name: '7d', usedPercent: 999, resetsAt: 123 }, { name: '5h', usedPercent: 10, resetsAt: 'Monday' }] }, { name: 9 }] }),
  ])
  const data = latestTelemetry(frame.visible)
  expect(data.host).toMatchObject({
    at: now - 10 * minute, cpu: undefined, load: [1.5, undefined, undefined],
    mem: { ratio: undefined }, swap: { amount: undefined }, top: { command: undefined, cpu: 182 },
    disks: [{ name: '/', amount: 12, total: 24, ratio: .5 }],
  })
  expect(data.quota).toEqual({ at: now - 5 * minute, providers: [{ name: 'claude', windows: [
    { name: '7d', usedPercent: 999, resetsAt: undefined }, { name: '5h', usedPercent: 10, resetsAt: 'Monday' },
  ] }] })
  mountWorkbench(frame)
  expect(document.querySelectorAll('.wb-reading[data-stale="true"] time')).toHaveLength(2)
})

test('disables the request composer with a reason in demo, shared and unsupported connections', () => {
  const send = vi.fn()
  const cases = [
    [requestAccess(true, false, true), 'demo mode'],
    [requestAccess(false, true, true), 'Shared viewers'],
    [requestAccess(false, false, false), 'does not accept requests'],
  ] as const
  for (const [access, reason] of cases) {
    mount(<Requests session={0} access={access} send={send} entries={[]} />)
    expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(true)
    expect(document.getElementById('request-reason')?.textContent).toContain(reason)
    expect(document.querySelectorAll('.wb-shortcuts button:disabled')).toHaveLength(4)
  }
  expect(send).not.toHaveBeenCalled()
})

test('shortcuts populate the request composer and only accepted submits appear in the conversation', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('Rejected')).mockResolvedValueOnce(undefined)
  function Connected() {
    return <Requests session={0} access="available" {...useRequestHistory(send)} />
  }
  mount(<Connected />)
  document.querySelector<HTMLButtonElement>('.wb-shortcuts button')!.click()
  const input = document.querySelector<HTMLTextAreaElement>('#request-text')!
  await vi.waitFor(() => expect(input.value).toBe('Continue'))
  expect(send).not.toHaveBeenCalled()
  const submit = () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  submit()
  await vi.waitFor(() => expect(document.querySelector('.request-status')?.textContent).toContain('Please try again'))
  expect(input.value).toBe('Continue')
  expect(document.querySelectorAll('.wb-message')).toHaveLength(0)
  submit()
  await vi.waitFor(() => expect(document.querySelector('.wb-message p')?.textContent).toBe('Continue'))
  expect(input.value).toBe('')
  expect(send.mock.calls).toEqual([['Continue'], ['Continue']])
})

test('keeps every running task in the overview for a larger stream', () => {
  mountWorkbench(frameFor(Array.from({ length: 25 }, (_, index) =>
    event(index, { task: String(index), name: `Task ${index}`, repo: `owner/repo-${index % 4}`, type: 'working' }))))
  expect(document.querySelectorAll('.wb-task-node')).toHaveLength(25)
  expect(document.querySelectorAll('.wb-lane')).toHaveLength(4)
})

test('preserves configured stages and intake costs when kind is a fallback type', () => {
  const frame = frameFor([
    event(18, { task: 'named', type: 'queued', name: 'Implement search', repo: 'owner/notes' }),
    event(16, { task: 'named', file: 'usage', kind: 'intake', model: 'sonnet', costUsd: 1, turns: 2 }),
    event(14, { task: 'named', type: 'working', stage: 'working', model: 'opus' }),
    event(12, { task: 'named', file: 'usage', kind: 'work', model: 'opus', costUsd: 2, turns: 5 }),
    event(10, { task: 'named', type: 'checkpoint', stage: 'working' }),
    event(6, { task: 'legacy-01', type: 'failed', repo: 'owner/notes' }),
    event(2, { type: 'quota', providers: [{ name: 'agy', windows: [] }] }),
  ], { typeField: ['type', 'kind'] })
  const data = workbenchData(frame, [])
  expect(data).toMatchObject({ intake: 1, intakeModel: 'sonnet', total: 3, costs: [['work', 2], ['intake', 1]] })
  expect(data.tasks.find(({ key }) => key.includes('named'))).toMatchObject({
    title: 'Implement search', model: 'opus', type: 'working', stage: 'working', cost: 3, turns: 7, branch: undefined,
  })
  expect(taskIssues(data.tasks, data.finished, now, 60).map(({ title }) => title)).toEqual(['legacy-01'])
  expect(latestTelemetry(frame.visible).quota?.providers[0].name).toBe('Antigravity')
  expect(modelBadge('agy')).toBe('AG')
})

const activityEvent = (minutesAgo: number, data: Event['data']) => {
  const row = event(minutesAgo, data)
  return { ...row, data: { at: new Date(row.at).toISOString(), ...data } }
}

function stepEvent(ago: number, id: string, state: unknown, extra: object = {}, task = 'run.1') {
  return activityEvent(ago, { type: 'step', task, repo: 'owner/web', step: { id, kind: 'test', state, ...extra } })
}

test('highlights only a hovered or focused graph node and its immediate connections', async () => {
  mountWorkbench(frameFor([
    ...workbenchDemoEvents(now),
    event(4, { task: 'publishing', name: 'Publish without workers', type: 'publishing' }),
  ], workbenchDemoView))
  const graph = document.querySelector('.wb-graph')!
  const nodes = [...graph.querySelectorAll<HTMLButtonElement>('.wb-node, .wb-child-node')]
  const system = (name: string) => graph.querySelector<HTMLButtonElement>(`.wb-node[data-tone="${name}"]:not(.wb-task-node)`)!
  const taskNodes = nodes.filter((node) => node.matches('.wb-task-node'))
  const worker = graph.querySelector<HTMLButtonElement>('.wb-worker-node')!
  const workerTask = worker.parentElement!.querySelector<HTMLButtonElement>('.wb-task-node')!
  const report = graph.querySelector<HTMLButtonElement>('.wb-child-node[data-tone="report"]')!
  const action = graph.querySelector<HTMLButtonElement>('.wb-action-node')!
  const publishTask = taskNodes.find((node) => node.title.startsWith('Publish without workers'))!

  function expectNear(expected: HTMLButtonElement[], pathCount: number) {
    expect(nodes.filter((node) => node.hasAttribute('data-near'))).toEqual(nodes.filter((node) => expected.includes(node)))
    expect(graph.querySelectorAll('.wb-edges path[data-near]')).toHaveLength(pathCount)
  }
  async function hover(node: HTMLButtonElement, expected: HTMLButtonElement[], pathCount: number) {
    node.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
    await vi.waitFor(() => expectNear(expected, pathCount))
    expect(graph.hasAttribute('data-focus')).toBe(true)
    node.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))
    await vi.waitFor(() => expect(graph.hasAttribute('data-focus')).toBe(false))
    expectNear([], 0)
  }
  const queue = system('queue')
  await hover(queue, [queue, system('intake'), system('balancer'), ...taskNodes], taskNodes.length + 2)
  const children = [...workerTask.parentElement!.querySelectorAll<HTMLButtonElement>('.wb-child-node')]
  await hover(workerTask, [workerTask, queue, ...children], children.length + 1)
  await hover(publishTask, [publishTask, queue, system('develop')], 2)
  const returns = Number(!!graph.querySelector('.wb-edges .wb-return'))
  await hover(system('discord'), [system('discord'), system('intake'), ...(returns ? [system('develop')] : [])], 1 + returns)
  await hover(system('deploy'), [system('deploy'), system('main')], 1)

  for (const child of [worker, report, action]) {
    child.focus()
    const parent = child.parentElement!.querySelector<HTMLButtonElement>('.wb-task-node')!
    await vi.waitFor(() => expectNear([child, parent], 1))
    expect(graph.hasAttribute('data-focus')).toBe(true)
    child.blur()
    await vi.waitFor(() => expect(graph.hasAttribute('data-focus')).toBe(false))
    expectNear([], 0)
  }
  queue.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
  worker.focus()
  await vi.waitFor(() => expectNear([worker, workerTask], 1))
  worker.blur()
  await vi.waitFor(() => expect(graph.getAttribute('data-focus')).toBe('queue'))
  worker.focus()
  await vi.waitFor(() => expectNear([worker, workerTask], 1))
  graph.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 20, clientY: 20 }))
  graph.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 50, clientY: 50 }))
  await vi.waitFor(() => expect(graph.hasAttribute('data-moving')).toBe(true))
  expect(graph.hasAttribute('data-focus')).toBe(false)
  expectNear([], 0)
  graph.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1 }))
  await vi.waitFor(() => expectNear([worker, workerTask], 1))
})

test('expands and collapses a task’s latest worker preview independently in the graph and tree', async () => {
  const worker = (n: number, at: number, elapsedMs?: number, task = 'batch') =>
    activityEvent(at, { task, type: 'worker', worker: { id: `worker-${n}`, n, state: 'done', elapsedMs } })
  mountWorkbench(frameFor([
    event(20, { task: 'batch', repo: 'owner/web', name: 'Batch', type: 'working' }),
    event(19, { task: 'other', repo: 'owner/web', name: 'Other', type: 'working' }),
    worker(1, 8), worker(2, 1, 11 * minute), worker(3, 6), worker(4, 3), worker(5, 2),
    ...[1, 2, 3, 4, 5].map((n) => worker(n, n, undefined, 'other')),
  ]), 'ja')

  const graph = document.querySelector('.wb-task-node[title^="Batch"]')!.parentElement!
  const tree = document.querySelector('.wb-task-row[title^="Batch"]')!.closest('li')!
  const other = document.querySelector('.wb-task-node[title^="Other"]')!.parentElement!
  const otherTree = document.querySelector('.wb-task-row[title^="Other"]')!.closest('li')!
  const scene = document.querySelector<HTMLElement>('.wb-scene')!
  await vi.waitFor(() => expect(scene.hasAttribute('data-compact')).toBe(true))
  const collapsedHeight = parseFloat(scene.style.height)

  for (const [scope, rows, toggle] of [
    [graph, '.wb-worker-node', '.wb-worker-more-node'], [tree, '.wb-worker-row', '.wb-worker-more'],
  ] as const) {
    const names = () => [...scope.querySelectorAll(rows)].map((row) => row.textContent?.match(/worker-\d+/)?.[0])
    const button = scope.querySelector<HTMLButtonElement>(toggle)!
    expect(names()).toEqual(['worker-5', 'worker-4', 'worker-3'])
    expect(button.textContent).toBe('残り2件')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    button.click()
    await vi.waitFor(() => expect(names()).toEqual(['worker-5', 'worker-4', 'worker-3', 'worker-1', 'worker-2']))
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(other.querySelectorAll('.wb-worker-node')).toHaveLength(3)
    expect(otherTree.querySelectorAll('.wb-worker-row')).toHaveLength(3)
    if (scope === graph) {
      expect(parseFloat(scene.style.height)).toBeGreaterThan(collapsedHeight)
      expect(tree.querySelectorAll('.wb-worker-row')).toHaveLength(3)
    } else {
      expect(graph.querySelectorAll('.wb-worker-node')).toHaveLength(3)
    }
    button.click()
    await vi.waitFor(() => expect(names()).toEqual(['worker-5', 'worker-4', 'worker-3']))
    expect(button.textContent).toBe('残り2件')
  }
  expect(tree.querySelector('.wb-worker-row .wb-dot')).toBeNull()
  expect(tree.querySelector('.wb-worker-row svg[aria-hidden="true"]')).not.toBeNull()
})

test('validates step records and keeps the latest valid step per task and ID', () => {
  const store = new ActivityStore()
  store.append([
    stepEvent(2, 'test', 'failed', { detail: 'src/retry.ts', elapsedMs: 0 }),
    stepEvent(3, 'test', 'running'),
    stepEvent(1, 'test', 'bad state'),
    stepEvent(1, 'test', 'running', {}, 'another.1'),
    stepEvent(1, 'next', 'running', { kind: 'custom', detail: false, elapsedMs: -1 }),
    stepEvent(1, 'empty-kind', 'done', { kind: undefined, detail: ' ', elapsedMs: Infinity }),
    stepEvent(1, 'string-time', 'done', { elapsedMs: '3' }),
    stepEvent(1, 'bad-task', 'running', {}, 'invalid id'),
    stepEvent(1, ' ', 'running'),
    stepEvent(1, 'bad-id', 'running', { id: 23 }),
    stepEvent(1, 'missing-state', undefined),
    activityEvent(1, { type: 'step', task: 'run.1', step: ['invalid'] }),
    activityEvent(1, { type: 'step', task: 'run.1' }),
    activityEvent(1, { type: 'step', at: 'invalid', task: 'run.1', step: { id: 'bad-time', state: 'running' } }),
  ])
  expect(store.stepsFor('run.1').map(({ id, kind, state, detail, elapsedMs }) => [id, kind, state, detail, elapsedMs])).toEqual([
    ['string-time', 'test', 'done', undefined, undefined],
    ['empty-kind', 'run', 'done', undefined, undefined],
    ['next', 'run', 'running', undefined, undefined],
    ['test', 'test', 'failed', 'src/retry.ts', 0],
  ])
  expect(store.stepsFor('another.1')).toMatchObject([{ id: 'test', state: 'running' }])
  expect(store.stepsFor('invalid id')).toEqual([])
  store.append([stepEvent(1, 'next', 'done', { kind: 'custom' })])
  expect(store.stepsFor('run.1')[0]).toMatchObject({ id: 'next', state: 'done' })
})

test('chooses the latest concurrent step, groups its history and ignores superseded running states', () => {
  const store = new ActivityStore()
  store.append([
    stepEvent(13, 'lint', 'done', { kind: 'lint' }),
    stepEvent(12, 'first-test', 'failed'),
    stepEvent(11, 'retest', 'done'),
    stepEvent(10, 'build', 'done', { kind: 'build' }),
    stepEvent(9, 'search', 'done', { kind: 'search' }),
    stepEvent(8, 'edit', 'done', { kind: 'edit' }),
    stepEvent(7, 'git', 'done', { kind: 'git' }),
    stepEvent(6, 'git-retry', 'failed', { kind: 'git' }),
    stepEvent(5, 'lint-running', 'running', { kind: 'lint', elapsedMs: 10 }),
    stepEvent(4, 'test-running', 'running'),
    stepEvent(3, 'worker', 'running', { kind: 'delegate' }),
  ])
  const steps = store.stepsFor('run.1')
  const task = (type: string, ago: number) => {
    const frame = frameFor([event(20, { task: 'run.1', type: 'started' }), event(ago, { task: 'run.1', type })])
    return workbenchData(frame, frame.model.closed.between(frame.start, frame.end)).tasks[0]
  }
  expect(graphStep(steps, task('working', 6), false)).toMatchObject({ step: { id: 'worker' }, more: 2 })
  expect(graphStep(steps, task('working', 6), true)).toMatchObject({
    step: { id: 'test-running' }, more: 1, history: [
      { kind: 'test', state: 'failed' }, { kind: 'build', state: 'done' }, { kind: 'search', state: 'done' },
      { kind: 'edit', state: 'done' }, { kind: 'git', state: 'failed' },
    ],
  })
  expect(graphStep(steps, task('started', 4), true)).toMatchObject({ step: { id: 'test-running' }, more: 0 })
  for (const type of ['checking', 'verifying', 'publishing', 'deploying', 'done', 'failed']) {
    expect(stepState(steps[0], task(type, 4))).toBe('unknown')
  }
  expect(graphStep(steps, task('working', 2), true)).toMatchObject({ step: { id: 'git-retry', state: 'failed' }, more: 0 })
  const lint = steps.find(({ id }) => id === 'lint-running')!
  expect(stepElapsed(lint, stepState(lint, task('working', 10)), now)).toBe(5 * minute + 10)
  expect(stepElapsed(lint, stepState(lint, task('recovering', 3)), now)).toBe(10)
})

test('renders steps and the failure filter in the task view and in details opened from the graph', async () => {
  const common = [event(10, { task: 'run.1', name: 'Fix reconnect', type: 'started' })]
  mountWorkbench(frameFor(common))
  expect(document.querySelector('.wb-action-node')).toBeNull()
  document.querySelector<HTMLButtonElement>('.wb-task-row')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail')).not.toBeNull())
  expect(document.querySelector('.wb-actions-list')).toBeNull()

  const frame = frameFor([
    ...common, event(4, { type: 'working', task: 'run.1' }),
    stepEvent(5, 'failed', 'failed', { detail: 'First test', elapsedMs: 250 }),
    stepEvent(3, 'edit', 'done', { kind: 'edit', detail: 'src/retry.ts' }),
    stepEvent(2, 'retest', 'running', { detail: 'Retry test' }),
  ])
  render(null, document.body)
  mountWorkbench(frame)
  await vi.waitFor(() => expect(document.querySelector('.wb-action-node')?.textContent).toContain('Testing'))
  document.querySelector<HTMLButtonElement>('.wb-action-node')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail .wb-actions-list')?.textContent).toContain('Retry test'))
  const detail = document.querySelector('.wb-detail')!
  expect([...detail.querySelectorAll('.wb-action-detail')].map(({ textContent }) => textContent)).toEqual(['Retry test', 'src/retry.ts', 'First test'])
  detail.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  await vi.waitFor(() => expect(detail.querySelector('.wb-actions-list')?.textContent).not.toContain('Retry test'))
  expect(detail.querySelector('.wb-actions-list')?.textContent).toContain('First test')
  detail.querySelector<HTMLButtonElement>('button[aria-label="Task view"]')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-task-view .wb-actions-list')?.textContent).toContain('Retry test'))
})

test('names each work phase in the flow, tree and details while retaining the configured stage', async () => {
  const phases = [
    ['checking', 'Checking'], ['fixing', 'Fixing'], ['verifying', 'Verifying completion criteria'],
    ['preparing', 'Preparing'], ['recovering', 'Recovering'],
  ]
  mountWorkbench(frameFor(phases.map(([type], index) => event(index + 1, { task: type, name: type, type }))))
  for (const [, label] of phases) {
    expect([...document.querySelectorAll('.wb-task-node small')].some((node) => node.textContent?.startsWith(label + ' · '))).toBe(true)
    const row = document.querySelector<HTMLButtonElement>(`.wb-task-row[aria-description="Running · ${label}"]`)!
    expect(row.querySelector('.wb-dot')).toBeNull()
    expect(row.querySelector('.wb-stage-icon')?.getAttribute('title')).toBe(`Running · ${label}`)
  }
  document.querySelector<HTMLButtonElement>('.wb-task-row[aria-description="Running · Checking"]')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail dd')?.textContent).toBe('Checking'))
})

test('validates activity fields and uses latest valid message and worker records independently', () => {
  const store = new ActivityStore()
  const worker = (minutes: number, task: string, state: unknown, fields: object = {}) =>
    activityEvent(minutes, { type: 'worker', task, worker: { id: 'worker-id', state, ...fields } })
  const message = (minutes: number, data: object) => activityEvent(minutes, {
    type: 'message', message: { id: '12', from: 'bot', text: 'Result', ...data },
  })
  store.append([
    worker(2, 'a.1', 'done', { n: 2, elapsedMs: 0, backend: 'codex' }),
    worker(3, 'a.1', 'running'), worker(1, 'a.1', 'bogus'),
    worker(1, 'b.2', 'running', { n: -1, model: false, limitMinutes: '30', elapsedMs: Infinity }),
    worker(1, 'invalid id', 'running'), message(1, { task: 'bad id', repo: {}, kind: 8, truncated: 1 }),
    message(2, { text: 'Out of order' }), message(0, { from: 2 }),
    activityEvent(2, { type: 'log', task: 'a.1', role: 'ai', text: 'Second' }),
    activityEvent(3, { type: 'log', task: 'a.1', role: 'user', text: 'First' }),
    activityEvent(1, { type: 'log', at: 'invalid', task: 'a.1', role: 'tool', text: 'Bad time' }),
    activityEvent(1, { type: 'log', task: 'a.1', role: 'invalid', text: 'Bad role' }),
    activityEvent(1, { type: 'log', task: 'a.1', role: 'sys', text: {} }),
  ])
  expect(store.workersFor('a.1')).toEqual([expect.objectContaining({ n: 2, state: 'done', elapsedMs: 0, backend: 'codex' })])
  expect(store.workersFor('b.2')).toEqual([expect.objectContaining({ n: undefined, model: undefined, limitMinutes: undefined, elapsedMs: undefined })])
  expect(store.workersFor('invalid id')).toHaveLength(0)
  expect(store.conversation()).toEqual([expect.objectContaining({ text: 'Result', task: undefined, repo: undefined, kind: undefined, truncated: false })])
  expect(store.conversation()[0]).not.toHaveProperty('options')
  expect(store.logsFor('a.1').map(({ text }) => text)).toEqual(['First', 'Second'])
})

test('validates optional Bot message choices and rejects reserved plan command text', () => {
  const store = new ActivityStore()
  const valid = { label: '🚀'.repeat(40), text: '字'.repeat(500) }
  const message = (id: string, options: unknown, from = 'bot') => activityEvent(0, {
    type: 'message', message: { id, from, text: 'Reply', options },
  })
  store.append([
    message('mixed', [valid, { label: ' ', text: 'x' }, { label: 'Plan', text: ' \n{"tcPlan":1}' }, 42]),
    message('long', [{ label: '🚀'.repeat(41), text: 'x' }, { label: 'Plan', text: '字'.repeat(501) },
      { label: 123, text: 'x' }, { label: 'Blank', text: ' ' }]),
    message('type', { options: [valid] }), message('empty', []), message('user', [valid], 'user'),
    message('many', Array.from({ length: 5 }, (_, index) => ({ label: String(index), text: 'Reply' }))),
  ])
  const options = (id: string) => store.conversation().find((message) => message.id === id)?.options
  expect(options('mixed')).toEqual([valid])
  for (const id of ['long', 'type', 'empty', 'user']) expect(options(id)).toBeUndefined()
  expect(options('many')?.map(({ label }) => label)).toEqual(['0', '1', '2', '3'])
})

test('hides Bot reply options in the shared workbench', () => {
  const frame = frameFor([activityEvent(0, { type: 'message', message: {
    id: 'reply', from: 'bot', text: 'Shared reply', options: [{ label: 'Choose', text: 'Reply' }],
  } })])
  mount(<Workbench frame={frame} theme="dark" changeTheme={vi.fn()} controls={null}
    requests={{ session: 0, access: 'shared', send: vi.fn(), entries: [] }} />)
  expect(document.querySelector('.wb-thread')?.textContent).toContain('Shared reply')
  expect(document.querySelector('.wb-reply-options')).toBeNull()
})

test('keeps lifecycle, metrics and other activity separate from a step and log flood during replay', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  let api!: ReturnType<typeof useEvents>
  function Harness() {
    const state = useEvents(false)
    useLayoutEffect(() => { api = state }, [state])
    return null
  }
  mount(<Harness />)
  api.updateView({}, false, true)
  api.append([
    activityEvent(30, { ...work('stream.1', 'owner/notes', 'Check sync', 'sonnet'), type: 'started', branch: 'feature/sync' }),
    activityEvent(20, { task: 'stream.1', type: 'done', durationMs: 600_000 }),
    activityEvent(15, { type: 'host', cpu: 33 }),
    activityEvent(15, { type: 'quota', providers: [{ name: 'Codex', share: 100 }] }),
    activityEvent(14, { type: 'worker', task: 'stream.1', worker: { id: 'codex-1', state: 'done' } }),
    activityEvent(14, { type: 'message', message: { id: '1', from: 'bot', text: 'Done', task: 'stream.1' } }),
    activityEvent(10, { task: 'still-running', type: 'started' }),
    activityEvent(9, { type: 'step', task: 'still-running', costUsd: 200, stage: 'deploy', durationMs: 3,
      step: { id: 'bad-stage', state: 'failed' } }),
  ])
  api.append(Array.from({ length: 100_005 }, (_, i) => stepEvent(2, 'flood', 'done', { elapsedMs: i }, 'stream.1')))
  api.append(Array.from({ length: 100_005 }, (_, i) => activityEvent(1, {
    type: 'log', task: 'stream.1', role: 'tool', text: `Line ${i}`, kind: 'work', costUsd: 50, stage: 'deploy',
  })), true)
  await vi.advanceTimersByTimeAsync(300)
  const { frame } = api
  const data = workbenchData(frame, frame.model.closed.between(frame.start, frame.end))
  expect(data.recent.map(({ event }) => event.data.type)).toEqual(['started', 'done', 'started'])
  expect(data.tasks).toEqual([expect.objectContaining({ status: 'run', type: 'started', stalledAt: now - 10 * minute }),
    expect.objectContaining({ branch: 'feature/sync', duration: 600_000, status: 'end' })])
  expect(frame.model.findEntity('still-running')?.lastAt).toBe(now - 10 * minute)
  expect(data.delivery.get('deploy')?.size).toBe(0)
  expect(workbenchMetrics(data.tasks, data.total, data.finished)).toMatchObject({ running: 1, waiting: 0, successRate: 1, median: 600_000, total: undefined })
  expect(taskIssues(data.tasks, data.finished, now, 15)).toEqual([])
  expect(latestTelemetry(frame.visible).host?.cpu).toBe(33)
  expect(frame.activity?.workersFor('stream.1')).toHaveLength(1)
  expect(frame.activity?.conversation()).toHaveLength(1)
  expect(frame.activity?.logsFor('stream.1')).toHaveLength(300)
  expect(frame.activity?.logsFor('stream.1').at(-1)?.text).toBe('Line 100004')
  expect(frame.activity?.stepsFor('stream.1')).toMatchObject([{ id: 'flood', elapsedMs: 100_004 }])
})

test('calculates clamped remaining capacity and chooses the tightest known window', () => {
  expect([0, 20, 50, 100, 80, -1, 120, undefined, null, '20', NaN, Infinity].map(remainingPercent)).toEqual([
    100, 80, 50, 0, 20, 100, 0, undefined, undefined, undefined, undefined, undefined,
  ])
  const windows = [{ name: 'unknown' }, { name: 'gemini-pro', usedPercent: 50 }, { name: '3p-sonnet', usedPercent: 100 }]
  expect(representativeQuota(windows)).toEqual({ name: '3p-sonnet', remaining: 0 })
  expect(representativeQuota([{ name: 'unknown' }])).toBeUndefined()
  expect(providerPaused({ paused: true, windows })).toBe(false)
  expect(providerPaused({ paused: true, windows: [{ name: '5h' }] })).toBe(true)
})

test('renders remaining quota with matching values, tones, and a limit scoped to its model window', async () => {
  mountWorkbench(frameFor([activityEvent(1, { type: 'quota', providers: [
    { name: 'Claude', share: 60, windows: [{ name: '7d', usedPercent: 20 }, { name: '5h', usedPercent: 0 }] },
    { name: 'Codex', share: 40, windows: [{ name: '5h', usedPercent: 50 }] },
    { name: 'agy', paused: true, windows: [
      { name: 'gemini-flash', usedPercent: 80 }, { name: '3p-sonnet', usedPercent: 100, resetsAt: '2026-12-21T01:00:00Z' },
    ] },
  ] })]))
  const card = document.querySelector('.wb-quota')!
  const meters = () => [...card.querySelectorAll('[role="meter"]')]
  expect(meters().map((meter) => [meter.getAttribute('aria-valuenow'), meter.parentElement?.dataset.remaining])).toEqual([
    ['80', 'high'], ['50', 'mid'], ['0', 'low'],
  ])
  expect(card.textContent).toContain('3p-sonnet')
  expect(card.textContent).toContain('Limit reached')
  expect(card.textContent).not.toContain('Paused')
  expect(document.querySelector('.wb-node[data-tone="balancer"]')?.textContent).toContain('3p-sonnet')
  card.querySelector('button')!.click()
  await vi.waitFor(() => expect(meters()).toHaveLength(5))
  expect(meters().find((meter) => meter.getAttribute('aria-valuenow') === '20')?.getAttribute('aria-valuetext')).toBe('20% remaining · Low remaining quota')
  expect(card.querySelector('time')?.dateTime).toBe('2026-12-21T01:00:00.000Z')
})

test('shows each provider’s earliest future reset in the collapsed quota card', async () => {
  const first = '2026-12-20T02:00:00Z'
  const later = '2026-12-27T01:00:00Z'
  const frame = frameFor([activityEvent(1, { type: 'quota', providers: [
    { name: 'Claude', windows: [
      { name: '7d', usedPercent: 95, resetsAt: later },
      { name: '5h', usedPercent: 20, resetsAt: first },
      { name: 'past', resetsAt: '2026-12-19T23:00:00Z' },
      { name: 'invalid', resetsAt: 'Monday' },
    ] },
    { name: 'Codex', windows: [{ name: '7d', resetsAt: later }] },
    { name: 'agy', windows: [{ name: 'invalid', resetsAt: 'Monday' }] },
  ] })])
  mountWorkbench(frame)
  const resets = () => [...document.querySelectorAll<HTMLTimeElement>('.wb-providers > li time')]
  expect(resets().map(({ dateTime }) => dateTime)).toEqual([new Date(first).toISOString(), new Date(later).toISOString()])
  expect(resets()[0].textContent).toMatch(/^Resets \d+\/\d+,? \d{2}:\d{2}$/)
  expect(resets()[1].closest('li')?.textContent).toContain('Codex')
  mountWorkbench({ ...frame, end: Date.parse(first) })
  expect(resets().map(({ dateTime }) => dateTime)).toEqual([new Date(later).toISOString(), new Date(later).toISOString()])
  document.querySelector<HTMLButtonElement>('.wb-quota .wb-reading-toggle')!.click()
  const details = () => document.querySelectorAll('.wb-quota .wb-reading-details time')
  await vi.waitFor(() => expect(details()).toHaveLength(4))
  expect(details()[0].textContent).toContain('2026')
})

test('validates optional telemetry and preserves per-core positions', () => {
  const frame = frameFor([
    event(1, { type: 'host', cores: [22, 101, '15', 0], processes: '88', running: 5, uptime: -1, procs: [
      { pid: 4, command: 'codex', cpu: 144, mem: 110, seconds: 0, task: 'run.1' },
      { pid: 8, command: 3 }, { pid: -1, command: 'invalid' },
    ] }),
    event(1, { type: 'quota', providers: [{ name: 'Claude', share: 0 }, { name: 'Codex', share: 101 }] }),
  ])
  const telemetry = latestTelemetry(frame.visible)
  expect(telemetry.host).toMatchObject({ cores: [22, undefined, undefined, 0], processes: undefined, running: 5,
    uptime: undefined, procs: [{ pid: 4, command: 'codex', cpu: 144, mem: undefined, seconds: 0, task: 'run.1' }] })
  expect(telemetry.quota?.providers.map(({ share }) => share)).toEqual([0, undefined])
})

test('replaces one local entry per Discord echo and preserves independent repeats', () => {
  const store = new ActivityStore()
  for (const [id, text] of [['1', discordPrefix + 'First'], ['2', 'Second'], ['3', 'First']]) {
    store.append([activityEvent(0, { type: 'message', message: { id, from: 'user', text } })])
  }
  const entries = conversationEntries(store.conversation(), [
    { at: now - 35 * minute, text: 'First' }, { at: now - 3_000, text: 'Second' }, { at: now - minute, text: 'Third' },
  ])
  expect(entries.map(({ text }) => text)).toEqual(['Third', 'First', 'Second', 'First'])
  expect(entries.filter(({ message }) => !message)).toHaveLength(1)
})

test('reports completed investigations and sends an implementation request only when chosen', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const investigation = { task: 'investigate-1', repo: 'owner/app', kind: 'investigate', name: 'Inspect startup' }
  const reply = (at: number, id: string, text: string) => activityEvent(at, {
    type: 'message', message: { ...investigation, id, from: 'bot', text },
  })
  const started = [activityEvent(8, { ...investigation, type: 'started' }), reply(7, 'ack', 'Accepted')]
  const completed = frameFor([
    ...started,
    activityEvent(5, { ...investigation, type: 'done' }), reply(4, 'done', 'Research results'),
    activityEvent(2, { ...investigation, task: 'another', type: 'done' }),
    activityEvent(1, { type: 'message', message: { ...investigation, task: 'another', id: 'dismiss', from: 'bot', text: 'Other results' } }),
  ])
  const show = (frame: WorkbenchFrame) => mount(<Workbench frame={frame} theme="dark" changeTheme={vi.fn()} controls={null}
    requests={{ session: 0, access: 'available', send, entries: [] }} />)
  show(frameFor(started))
  document.querySelector<HTMLButtonElement>('button[aria-label="Research report"]')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail dl')?.textContent).toContain('In preparation'))
  show(completed)
  await vi.waitFor(() => expect(document.querySelector('.wb-detail dl')?.textContent).toContain('Research complete'))
  expect(document.querySelector('[role="group"][aria-label="Waiting"]')?.textContent).toBe('0')
  expect(document.querySelector('.wb-kpi[aria-label="Needs attention · 0"]')).toBeTruthy()
  const reports = [...document.querySelectorAll('.wb-message')].filter((message) => message.textContent?.includes('Research complete'))
  expect(reports).toHaveLength(2)
  const actions = document.querySelectorAll<HTMLButtonElement>('.wb-message-actions button')
  expect([...actions].map((button) => button.textContent)).toEqual(['Proceed to implementation', 'Proceed to implementation'])
  expect(send).not.toHaveBeenCalled()
  actions[0].click()
  actions[0].click()
  await vi.waitFor(() => expect(document.querySelectorAll('.wb-message-actions')).toHaveLength(1))
  expect(send).toHaveBeenCalledExactlyOnceWith('Implement the research recommendations for owner/app.')
  document.querySelectorAll<HTMLButtonElement>('.wb-message-task')[1].click()
  await vi.waitFor(() => expect(document.querySelector('#wb-detail-title')?.textContent).toBe('Inspect startup'))
})

test('links and unlinks a real task from its detail window after the plan acknowledges each operation', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const frame = frameFor([activityEvent(1, { task: 'demo.12', type: 'working', name: 'Check docs', repo: 'owner/docs' })])
  const store = new PlanStore()
  const index = activityEvent(1, { type: 'plan', plan: { kind: 'index', rev: 1, objectives: [], epics: ['item'], chats: [] } })
  const epic = (rev: number, tasks: string[]) => activityEvent(1, { type: 'plan', plan: {
    kind: 'epic', id: 'item', rev, title: 'Update docs', from: '2026Q4', to: '2026Q4', status: 'doing', objective: '', tasks,
  } })
  const show = () => mount(<Workbench frame={frame} theme="dark" changeTheme={vi.fn()} controls={null} plan={store.snapshot}
    requests={{ session: 0, access: 'available', send, entries: [] }} planTransport={{ access: 'available', send }} />)
  store.append([index, epic(1, [])])
  show()
  document.querySelector<HTMLButtonElement>('.wb-task-node')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail')).not.toBeNull())
  document.querySelector<HTMLButtonElement>('.wb-detail button[aria-expanded="false"]')!.click()
  const picker = () => document.querySelector<HTMLSelectElement>('.wb-task-links select')!
  await vi.waitFor(() => expect(picker()).not.toBeNull())
  picker().value = 'item'
  picker().dispatchEvent(new Event('change', { bubbles: true }))
  const link = () => document.querySelector<HTMLButtonElement>('.wb-task-links select + button')!
  await vi.waitFor(() => expect(link().disabled).toBe(false))
  link().click()
  link().click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith('{"tcPlan":1,"op":"linkTask","id":"item","task":"demo.12"}'))
  store.append([epic(2, ['demo.12'])])
  show()
  const unlink = () => document.querySelector<HTMLButtonElement>('.wb-task-links li button')!
  await vi.waitFor(() => expect(unlink().disabled).toBe(false))
  unlink().click()
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith('{"tcPlan":1,"op":"unlinkTask","id":"item","task":"demo.12"}'))
  store.append([epic(3, [])])
  show()
  await vi.waitFor(() => expect(unlink()).toBeNull())
  expect(send).toHaveBeenCalledTimes(2)
})

test('the live task log pauses following when scrolled back and resumes at the bottom', async () => {
  const stream = new ActivityStore()
  const frame = {
    ...frameFor([activityEvent(5, { task: 'logs.1', type: 'working', name: 'Follow data' })]),
    activity: stream,
  }
  const log = (ago: number, line: string) => activityEvent(ago, { type: 'log', task: 'logs.1', role: 'out', text: line })
  stream.append([log(4, 'First line')])
  mountWorkbench(frame)
  document.querySelector<HTMLButtonElement>('.wb-task-node')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-work-log')?.textContent).toContain('First line'))
  const history = document.querySelector<HTMLDivElement>('.wb-detail-log')!
  Object.defineProperties(history, {
    scrollHeight: { value: 240, configurable: true, writable: true },
    clientHeight: { value: 100 },
  })
  history.scrollTop = 25
  history.dispatchEvent(new Event('scroll'))
  stream.append([log(3, 'Second line')])
  mountWorkbench({ ...frame })
  expect(history.textContent).toContain('Second line')
  expect(history.scrollTop).toBe(25)
  history.scrollTop = 140
  history.dispatchEvent(new Event('scroll'))
  stream.append([log(2, 'Third line')])
  mountWorkbench({ ...frame })
  expect(history.textContent).toContain('Third line')
  expect(history.scrollTop).toBe(240)
})

test('shows model versions and takes the version of an alias from the task’s usage', () => {
  expect(['claude-opus-5-6', 'claude-opus-5-20260101', 'claude-haiku-5-5-20260101', 'claude-3-5-sonnet-20241022', 'codex/gpt-6.2-sol', 'opus'].map(modelLabel))
    .toEqual(['Opus 5.6', 'Opus 5', 'Haiku 5.5', 'Sonnet 3.5', 'gpt-6.2-sol', 'opus'])
  mountWorkbench(frameFor([
    event(9, { ...work('a', 'owner/a', 'Known', 'opus'), type: 'working' }),
    event(8, { task: 'a', kind: 'intake', model: 'claude-sonnet-5-6' }),
    event(7, { task: 'a', kind: 'work', model: 'claude-opus-5-6' }),
    event(6, { ...work('b', 'owner/b', 'Alias', 'opus'), type: 'working' }),
  ]))
  const model = (name: string) => document.querySelector<HTMLElement>(`.wb-task-node[title^="${name}"] .wb-model`)!
  expect(model('Known').textContent).toBe('Opus 5.6')
  expect(model('Known').title).toBe('Opus 5.6 · claude-opus-5-6')
  expect(model('Alias').textContent).toBe('opus')
  expect(model('Alias').title).toBe('opus (version not recorded)')
})

const chatMessage = (ago: number, id: string, from: string, text: string, task?: string) =>
  activityEvent(ago, { type: 'message', message: { id, from, text, task, repo: 'owner/web' } })

test('limits the chat to recent messages and reveals earlier ones on request', async () => {
  mountWorkbench(frameFor(Array.from({ length: 30 }, (_, i) => chatMessage(30 - i, `m${i}`, 'user', `Message ${i}`))))
  const texts = () => [...document.querySelectorAll('.wb-message > p')].map(({ textContent }) => textContent)
  expect(texts()).toHaveLength(12)
  expect(texts().at(-1)).toBe('Message 29')
  document.querySelector<HTMLButtonElement>('.wb-older')!.click()
  await vi.waitFor(() => expect(texts()).toHaveLength(24))
  document.querySelector<HTMLButtonElement>('.wb-older')!.click()
  await vi.waitFor(() => expect(texts()).toHaveLength(30))
  expect(document.querySelector('.wb-older')).toBeNull()
})

test('opens one task’s conversation, links its follow-ups and marks what it sends', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const frame = frameFor([
    event(20, { task: 'run.1', repo: 'owner/web', name: 'Work', type: 'working' }),
    chatMessage(19, '1', 'user', 'Fix login', 'run.1'), chatMessage(18, '2', 'bot', 'Started', 'run.1'),
    chatMessage(17, '3', 'user', 'Other request', 'run.2'),
    chatMessage(16, '4', 'user', `${discordPrefix}${replyPrefix('run.1', 'owner/web · Fix login')}Also logout`, 'run.3'),
    chatMessage(15, '5', 'bot', 'Logout done', 'run.3'), chatMessage(14, '6', 'user', 'General'),
  ])
  mount(<Workbench frame={frame} theme="dark" changeTheme={vi.fn()} controls={null}
    requests={{ session: 0, access: 'available', send, entries: [] }} />)
  const texts = () => [...document.querySelectorAll('.wb-message > :is(p, .md)')].map(({ textContent }) => textContent?.trim())
  expect(texts()).toHaveLength(6)
  const select = document.querySelector<HTMLSelectElement>('.wb-chat-bar select')!
  expect([...select.options].map(({ text }) => text)).toEqual(['Recent messages', 'web · Fix login (4)', 'web · Other request (1)'])
  document.querySelector<HTMLButtonElement>('.wb-task-row')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail button[aria-label="Task conversation"]')).not.toBeNull())
  document.querySelector<HTMLButtonElement>('.wb-detail button[aria-label="Task conversation"]')!.click()
  await vi.waitFor(() => expect(texts()).toEqual(['Fix login', 'Started', 'Also logout', 'Logout done']))
  expect(select.value).toBe('run.1')
  document.querySelector<HTMLButtonElement>('.wb-shortcuts button')!.click()
  const input = document.querySelector<HTMLTextAreaElement>('#request-text')!
  await vi.waitFor(() => expect(input.value).toBe('Continue'))
  input.form!.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith('[Re: run.1] owner/web · Fix login\nContinue'))
  document.querySelector<HTMLButtonElement>('.wb-chat-bar button')!.click()
  await vi.waitFor(() => expect(texts()).toHaveLength(6))
})
