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

test('disables the request composer with a reason in demo, shared and unsupported connections', async () => {
  const send = vi.fn()
  const cases = [
    [requestAccess(true, false, true), 'demo mode', 'demo mode'],
    [requestAccess(false, true, true), 'Shared viewers', 'Shared viewers'],
    [requestAccess(false, false, false), 'does not accept requests', 'Connect to a host'],
  ] as const
  for (const [access, reason, hint] of cases) {
    mount(<Requests session={0} access={access} send={send} entries={[]} />)
    expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(true)
    expect(document.getElementById('request-reason')?.textContent).toContain(reason)
    expect(document.querySelectorAll('.wb-shortcuts button:disabled')).toHaveLength(4)
    const attach = document.querySelector<HTMLButtonElement>('.request-attach')!
    expect(attach.disabled).toBe(false)
    expect(attach.getAttribute('aria-disabled')).toBe('true')
    attach.focus()
    expect(document.activeElement).toBe(attach)
    attach.click()
    await vi.waitFor(() => expect(document.querySelector('.request-status')?.textContent).toContain(hint))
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
  await hover(workerTask, [workerTask, queue, system('develop'), ...children], children.length + 2)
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
  document.querySelector<HTMLButtonElement>('.wb-task-node')!.click()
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
  document.querySelector<HTMLButtonElement>('.wb-task-node[title^="checking"]')!.click()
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
  const rows = [...card.querySelectorAll<HTMLLIElement>('.wb-providers > li')]
  expect(rows).toHaveLength(3)
  expect(rows.map((row) => row.querySelector('.wb-quota-value')?.textContent)).toEqual(['80%', '50%', '0%'])
  expect(rows[0].textContent).toContain('Share 60%')
  expect(rows[2].title).toContain('3p-sonnet')
  expect(rows[2].title).toContain('Limit reached')
  expect(card.querySelector('.wb-quota-window-name, .wb-quota-reset, .wb-quota-status')).toBeNull()
  expect(card.textContent).not.toContain('Paused')
  expect(document.querySelector('.wb-node[data-tone="balancer"]')?.textContent).toContain('3p-sonnet')
  card.querySelector<HTMLButtonElement>('.wb-reading-toggle')!.click()
  await vi.waitFor(() => expect(meters()).toHaveLength(5))
  expect(meters().find((meter) => meter.getAttribute('aria-valuenow') === '20')?.getAttribute('aria-valuetext')).toBe('20% remaining · Low remaining quota')
  expect(card.querySelector('time')?.dateTime).toBe('2026-12-21T01:00:00.000Z')
})

test('keeps all valid reset times in the row title and expanded quota windows', async () => {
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
  const rows = [...document.querySelectorAll<HTMLLIElement>('.wb-providers > li')]
  expect(rows[0].title.match(/Resets/g)).toHaveLength(3)
  expect(rows[0].title).toContain('2026')
  expect(rows[1].title.match(/Resets/g)).toHaveLength(1)
  expect(rows[2].title).not.toContain('Resets')
  expect(document.querySelector('.wb-providers time')).toBeNull()
  document.querySelector<HTMLButtonElement>('.wb-quota .wb-reading-toggle')!.click()
  const details = () => document.querySelectorAll('.wb-quota .wb-reading-details time')
  await vi.waitFor(() => expect(details()).toHaveLength(4))
  expect([...details()].map((node) => node.getAttribute('datetime'))).toEqual(
    [later, first, '2026-12-19T23:00:00Z', later].map((value) => new Date(value).toISOString()))
  for (const node of details()) expect(node.textContent).toContain('2026')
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
  expect(document.querySelector('[role="group"][aria-label="Waiting"] strong')?.textContent).toBe('0')
  expect(document.querySelector('.wb-kpi[aria-label="Needs attention · 0"]')).toBeTruthy()
  const reports = [...document.querySelectorAll('.wb-message')].filter((message) => message.textContent?.includes('Research complete'))
  expect(reports).toHaveLength(2)
  const actions = document.querySelectorAll<HTMLButtonElement>('.wb-message-actions button')
  expect([...actions].map((button) => button.textContent?.trim())).toEqual(['Proceed to implementation', 'Proceed to implementation'])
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
    .toEqual(['Opus 5.6', 'Opus 5', 'Haiku 5.5', 'Sonnet 3.5', 'gpt-6.2-sol', 'Opus 5.6?'])
  mountWorkbench(frameFor([
    event(9, { ...work('a', 'owner/a', 'Known', 'opus'), type: 'working' }),
    event(8, { task: 'a', kind: 'intake', model: 'claude-sonnet-5-6' }),
    event(7, { task: 'a', kind: 'work', model: 'claude-opus-5-6' }),
    event(6, { ...work('b', 'owner/b', 'Alias', 'opus'), type: 'working' }),
  ]))
  const model = (name: string) => document.querySelector<HTMLElement>(`.wb-task-node[title^="${name}"] .wb-model`)!
  expect(model('Known').textContent).toBe('Opus 5.6')
  expect(model('Known').title).toBe('Opus 5.6 · claude-opus-5-6')
  expect(model('Alias').textContent).toBe('Opus 5.6?')
  expect(model('Alias').title).toBe('opus (version not recorded; the alias currently means Opus 5.6)')
})

const chatMessage = (ago: number, id: string, from: string, text: string, task?: string) =>
  activityEvent(ago, { type: 'message', message: { id, from, text, task, repo: 'owner/web' } })

test('limits the chat to recent messages and reveals earlier ones on request', async () => {
  mountWorkbench(frameFor(Array.from({ length: 30 }, (_, i) => chatMessage(30 - i, `m${i}`, 'user', `Message ${i}`))))
  await toggleChat()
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
  document.querySelector<HTMLButtonElement>('.wb-task-node')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-detail button[aria-label="Repository chat"]')).not.toBeNull())
  document.querySelector<HTMLButtonElement>('.wb-detail button[aria-label="Repository chat"]')!.click()
  await vi.waitFor(() => expect(activeTab()).toBe('owner/web'))
  expect(chatWindow().hidden).toBe(false)
  expect(document.querySelector('.wb-chat-title')).toBeNull()
  tab('All').click()
  await vi.waitFor(() => expect(activeTab()).toBe('All'))
  select.value = 'run.1'
  select.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(texts()).toEqual(['Fix login', 'Started', 'Also logout', 'Logout done']))
  expect(select.value).toBe('run.1')
  document.querySelector<HTMLButtonElement>('.wb-shortcuts button')!.click()
  const input = document.querySelector<HTMLTextAreaElement>('#request-text')!
  await vi.waitFor(() => expect(input.value).toBe('Continue'))
  input.form!.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith('[Re: run.1] owner/web · Fix login\nContinue'))
  document.querySelector<HTMLButtonElement>('.wb-chat-title button')!.click()
  await vi.waitFor(() => expect(texts()).toHaveLength(6))
})

const tab = (title: string) => document.querySelector<HTMLButtonElement>(`.wb-chat-tabs [title="${title}"]`)!
const activeTab = () => document.querySelector('.wb-chat-tabs [aria-selected="true"]')?.getAttribute('title')
const threadTexts = () => [...document.querySelectorAll('.wb-message > :is(p, .md)')].map(({ textContent }) => textContent?.trim())

test('orders repository tabs by activity, filters replies by root and marks only new bot messages unread', async () => {
  const events = [
    event(20, { type: 'working', task: 'web', repo: 'owner/web' }),
    event(18, { type: 'working', task: 'tools', repo: 'owner/tools' }),
    activityEvent(16, { type: 'message', message: { id: 'a', task: 'web', from: 'user', text: 'Fix' } }),
    activityEvent(14, { type: 'message', message: { id: 'b', task: 'other', from: 'bot', text: 'Other', repo: 'org/notes' } }),
    activityEvent(12, { type: 'message', message: { id: 'c', task: 'follow', from: 'user',
      text: discordPrefix + '[repo: owner/web]\n[Re: web] Fix\nFollow-up' } }),
    activityEvent(10, { type: 'message', message: { id: 'd', task: 'follow', from: 'bot', text: 'Done', repo: 'org/notes' } }),
  ]
  const show = (replaying = false) => mount(<Workbench frame={frameFor(events)} theme="light" changeTheme={vi.fn()} controls={null}
    requests={{ access: 'available', session: 1, entries: [], send: vi.fn(), replaying }} />)
  show(true)
  show()
  await toggleChat()
  expect([...document.querySelectorAll('[role=tablist] [role=tab]')].map((el) => el.textContent)).toEqual(['', 'web', 'notes', 'tools'])
  expect(tab('All').getAttribute('aria-label')).toBe('All')
  expect(tab('All').querySelector('svg')).not.toBeNull()
  expect(document.querySelector('.wb-unread')).toBeNull()
  tab('All').focus()
  tab('All').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await vi.waitFor(() => expect(activeTab()).toBe('owner/web'))
  expect(document.activeElement).toBe(tab('owner/web'))
  expect(threadTexts()).toEqual(['Fix', 'Follow-up', 'Done'])
  expect(document.querySelectorAll('.wb-chat-bar option')).toHaveLength(2)
  events.push(activityEvent(8, { type: 'message', message: { id: 'e', from: 'user', text: 'New', repo: 'org/notes' } }))
  show()
  expect(document.querySelector('.wb-unread')).toBeNull()
  events.push(activityEvent(6, { type: 'message', message: { id: 'f', from: 'bot', text: 'Update', repo: 'org/notes' } }))
  show()
  expect(tab('org/notes').getAttribute('aria-label')).toContain('unread')
  expect(tab('All').querySelector('.wb-unread')).not.toBeNull()
  expect(document.querySelectorAll('[role=tab]')[1]).toBe(tab('org/notes'))
  tab('org/notes').click()
  await vi.waitFor(() => expect(threadTexts()).toEqual(['Other', 'New', 'Update']))
  expect(tab('org/notes').querySelector('.wb-unread')).toBeNull()
  tab('All').click()
  await vi.waitFor(() => expect(document.querySelector('.wb-unread')).toBeNull())
  expect(threadTexts()).toHaveLength(6)
})

test('finds a project by name above the chat, by keyboard or pointer', async () => {
  const events = [
    event(20, { type: 'working', task: 'web', repo: 'owner/web' }),
    event(18, { type: 'working', task: 'tools', repo: 'owner/tools' }),
    event(16, { type: 'working', task: 'notes', repo: 'org/web-notes' }),
  ]
  mount(<Workbench frame={frameFor(events)} theme="light" changeTheme={vi.fn()} controls={null}
    requests={{ access: 'available', session: 1, entries: [], send: vi.fn() }} />)
  await toggleChat()
  const input = chatWindow().querySelector<HTMLInputElement>('header [role=combobox]')!
  const list = () => chatWindow().querySelector<HTMLElement>('.wb-project-list')!
  const options = () => [...list().querySelectorAll<HTMLButtonElement>('[role=option]')]
  const names = () => options().map(({ textContent }) => textContent)
  const press = (key: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const search = (value: string) => {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  expect(list().hidden).toBe(true)
  input.focus()
  await vi.waitFor(() => expect(list().hidden).toBe(false))
  expect(names()).toEqual(['All', 'org/web-notes', 'owner/tools', 'owner/web'])
  search('WEB')
  await vi.waitFor(() => expect(names()).toEqual(['org/web-notes', 'owner/web']))
  press('ArrowDown')
  await vi.waitFor(() => expect(input.getAttribute('aria-activedescendant')).toBe(options()[1].id))
  press('Enter')
  await vi.waitFor(() => expect(activeTab()).toBe('owner/web'))
  expect(list().hidden).toBe(true)
  expect(input.value).toBe('')
  expect(document.activeElement?.id).toBe('request-text')
  input.focus()
  search('missing')
  await vi.waitFor(() => expect(list().textContent).toBe('No matching projects'))
  press('Escape')
  await vi.waitFor(() => expect(list().hidden).toBe(true))
  expect(chatWindow().hidden).toBe(false)
  search('own too')
  await vi.waitFor(() => expect(names()).toEqual(['owner/tools']))
  options()[0].click()
  await vi.waitFor(() => expect(activeTab()).toBe('owner/tools'))
})

test('counts the repository and reply headers in the limit, hides them in chat and matches the echo', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const events = [chatMessage(10, 'm', 'user', 'Fix login', 'run.1')]
  function Connected() {
    return <Workbench frame={frameFor(events)} theme="light" changeTheme={vi.fn()} controls={null}
      requests={{ access: 'available', session: 1, ...useRequestHistory(send) }} />
  }
  mount(<Connected />)
  await toggleChat()
  tab('owner/web').click()
  await vi.waitFor(() => expect(activeTab()).toBe('owner/web'))
  const select = document.querySelector<HTMLSelectElement>('.wb-chat-bar select')!
  select.value = 'run.1'
  select.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(document.querySelector('.wb-chat-title')?.textContent).toContain('Fix login'))
  const input = document.querySelector<HTMLTextAreaElement>('#request-text')!
  const submit = input.form!.querySelector<HTMLButtonElement>('button[type=submit]')!
  const prefix = '[repo: owner/web]\n[Re: run.1] owner/web · Fix login\n'
  input.value = '🚀'.repeat(4001 - prefix.length)
  input.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(document.querySelector('#request-limit')?.textContent).toContain('2 parts'))
  expect(submit.disabled).toBe(false)
  input.value = 'Try again'
  input.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(submit.disabled).toBe(false))
  submit.click()
  await vi.waitFor(() => expect(threadTexts()).toEqual(['Fix login', 'Try again']))
  expect(send).toHaveBeenCalledExactlyOnceWith(prefix + 'Try again')
  const text = prefix + 'Try again'
  const echo = { id: 'echo', type: 'message', text: discordPrefix + text, at: 10, from: 'user', task: 'new', truncated: false } as const
  const files = [{ name: 'note', size: 1 }]
  expect(conversationEntries([echo], [{ at: 8, text, files }])).toMatchObject([{ text, files, message: echo }])
})

test('release approval counts finished tasks once since main or deploy and sends only after confirmation', async () => {
  const repo = 'owner/web'
  const rows = [
    event(20, { repo, type: 'publishing', task: 'old' }), event(19, { type: 'finished', task: 'old' }),
    event(18, { repo, type: 'releasing' }), event(17, { repo, type: 'deploying' }),
    event(17, { repo, type: 'publishing', task: 'same' }), event(16, { type: 'finished', task: 'same' }),
    event(15, { repo, type: 'started', task: '1', name: 'Fix one' }),
    event(12, { type: 'publishing', task: '1' }), event(11, { type: 'publishing', task: '1' }),
    event(10, { type: 'finished', task: '1' }),
    event(9, { type: 'publishing', repo, task: '2', name: 'Fix two' }), event(7, { type: 'finished', task: '2' }),
    event(6, { repo, type: 'publishing', task: 'open' }), event(4, { repo: 'owner/other', type: 'deploying' }),
  ]
  let refuse!: () => void
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { refuse = reject }))
    .mockResolvedValue(undefined)
  const show = (access: 'available' | 'shared') => mount(<Workbench frame={frameFor(rows)} theme="light" changeTheme={vi.fn()} controls={null}
    requests={{ access, session: 1, entries: [], send }} />)
  show('shared')
  expect(document.querySelector('.wb-release')).toBeNull()
  tab(repo).click()
  const release = () => document.querySelector<HTMLButtonElement>('.wb-release > button:last-of-type')!
  await vi.waitFor(() => expect(release().disabled).toBe(true))
  show('available')
  expect(release().disabled).toBe(false)
  release().click()
  const dialog = () => document.querySelector<HTMLDialogElement>('#release-dialog')
  await vi.waitFor(() => expect(dialog()?.open).toBe(true))
  expect(dialog()?.textContent).toContain('Release owner/web?')
  expect(dialog()?.textContent).toContain('develop → main · 2 tasks')
  expect(dialog()?.textContent).toContain('Bot checks before merging')
  expect(dialog()?.textContent).toContain('revert')
  expect([...dialog()!.querySelectorAll('li')].map(el => el.textContent)).toEqual(['Fix one', 'Fix two'])
  dialog()!.querySelector<HTMLButtonElement>('.dialog-actions button')!.click()
  await vi.waitFor(() => expect(dialog()).toBeNull())
  expect(send).not.toHaveBeenCalled()
  release().click()
  await vi.waitFor(() => expect(dialog()?.open).toBe(true))
  const confirm = () => dialog()!.querySelector<HTMLButtonElement>('.wb-approve')!
  confirm().click()
  confirm().click()
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('Sending'))
  expect(confirm().disabled).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  refuse()
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('Please try again'))
  confirm().click()
  await vi.waitFor(() => expect(dialog()).toBeNull())
  expect(send).toHaveBeenLastCalledWith('[repo: owner/web]\nPlease merge develop into main and deploy.')
  rows.push(event(2, { repo, type: 'deploying' }))
  show('available')
  expect(release().disabled).toBe(true)
  expect(document.querySelector('.wb-release')?.textContent).toContain('Released')
  tab('owner/other').click()
  await vi.waitFor(() => expect(document.querySelector('.wb-release')?.textContent).toContain('No record'))
  expect(release().disabled).toBe(true)
})

test('tree chevrons only expand, names navigate chat, and workers open the requested details', async () => {
  mountWorkbench(frameFor([
    event(41, { type: 'started', task: 'run', name: 'Run job', repo: 'owner/web', model: 'opus' }),
    event(15, { type: 'queued', task: 'wait', name: 'Next', repo: 'owner/app' }),
    event(10, { type: 'started', task: 'end', name: 'Closed', repo: 'owner/app' }),
    event(5, { type: 'finished', task: 'end' }),
    chatMessage(6, 'm1', 'user', 'The request', 'run'),
    chatMessage(4, 'm2', 'bot', 'In progress', 'run'),
    activityEvent(3, { type: 'worker', task: 'run', worker: { id: 'worker-1', n: 1, state: 'running', title: 'Build', backend: 'codex' } }),
  ]), 'ja')
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const org = button('.wb-group-name[title="owner"]')
  const repo = button('.wb-group-name[title="owner/web"]')
  const toggle = repo.previousElementSibling as HTMLButtonElement
  toggle.focus()
  toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  expect(document.activeElement).toBe(repo)
  toggle.click()
  await vi.waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'))
  expect(activeTab()).toBe('全体')
  expect(chatWindow().hidden).toBe(true)
  repo.click()
  await vi.waitFor(() => expect(activeTab()).toBe('owner/web'))
  expect(chatWindow().hidden).toBe(false)
  expect(repo.getAttribute('aria-current')).toBe('true')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  org.click()
  await vi.waitFor(() => expect(activeTab()).toBe('全体'))
  expect(org.getAttribute('aria-current')).toBe('true')
  toggle.click()
  const run = () => button('.wb-task-row[title^="Run job"]')
  await vi.waitFor(() => expect(run().querySelector('small')?.textContent).toBe('41分'))
  expect(run().querySelector('.wb-model')?.textContent).toBe('CL')
  expect(button('.wb-task-row[title^="Closed"]').title).toContain('5分')
  expect(button('.wb-task-row[title^="Closed"]').querySelector('small')).toBeNull()
  const next = button('.wb-task-row[title^="Next"]')
  expect(next.querySelector('small')?.textContent).toBe('待ち')
  next.click()
  await vi.waitFor(() => expect(activeTab()).toBe('owner/app'))
  expect(document.querySelector('.wb-chat-title')).toBeNull()
  expect(document.querySelector('.wb-task-view h2')?.textContent).toBe('Next')
  expect(next.getAttribute('aria-current')).toBe('true')
  run().click()
  await vi.waitFor(() => expect(document.querySelector('.wb-task-view h2')?.textContent).toBe('Run job'))
  expect(run().getAttribute('aria-current')).toBe('true')
  expect(document.querySelector('.wb-chat-title')?.textContent).toContain('The request')
  expect(document.querySelector('.wb-detail')).toBeNull()
  org.click()
  await vi.waitFor(() => expect(activeTab()).toBe('全体'))
  const worker = button('.wb-worker-row')
  worker.click()
  await vi.waitFor(() => expect(document.querySelector('#wb-detail-title')?.textContent).toBe('worker-1'))
  expect(worker.getAttribute('aria-current')).toBe('true')
  expect(activeTab()).toBe('owner/web')
  expect(document.querySelector('.wb-chat-title')?.textContent).toContain('The request')
})

test('uses branch labels in the graph and the seven-step task view', async () => {
  mountWorkbench(frameFor(workbenchDemoEvents(now), workbenchDemoView), 'ja')
  const graph = document.querySelector('.wb-graph')!
  const branches = ['develop', 'main', 'deploy']
  for (const name of branches) {
    expect(graph.querySelector(`.wb-node[data-tone="${name}"] strong`)?.textContent).toBe(name)
  }
  expect(graph.querySelectorAll('[data-delegation][data-tone="verifying"]')).toHaveLength(graph.querySelectorAll('.wb-worker-node').length)
  expect(graph.querySelector('.wb-return')).not.toBeNull()
  document.querySelector<HTMLButtonElement>('.wb-task-row')!.click()
  await vi.waitFor(() => expect([...document.querySelectorAll('.wb-steps > li > strong')].map((node) => node.textContent))
    .toEqual(['調査', '承認', '作業', 'QA', ...branches]))
})

test('sends sequentially and retries only the unaccepted remainder with the original numbering and files', async () => {
  let accept!: () => void
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { accept = resolve }))
    .mockRejectedValueOnce(new Error('Rejected')).mockResolvedValue(undefined)
  function Connected() {
    return <Requests session={0} access="available" attachments={{ max_files: 2, max_bytes: 500 }}
      chat={{ repo: 'owner/web' }} {...useRequestHistory(send)} />
  }
  mount(<Connected />, 'ja')
  const input = document.querySelector<HTMLTextAreaElement>('#request-text')!
  const submit = input.form!.querySelector<HTMLButtonElement>('button[type=submit]')!
  const file = new File(['test'], 'file.txt')
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [file], types: ['Files'] } })
  input.dispatchEvent(paste)
  await vi.waitFor(() => expect(input.form!.querySelector('.request-file')).not.toBeNull())
  const body = 'テスト🚀'.repeat(2100)
  input.value = body
  input.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(document.querySelector('#request-limit')?.textContent).toContain('3 件'))
  submit.click()
  await vi.waitFor(() => expect(submit.disabled).toBe(true))
  expect(send).toHaveBeenCalledTimes(1)
  accept()
  await vi.waitFor(() => expect(document.querySelector('#request-status')?.textContent).toContain('2/3'))
  expect(send).toHaveBeenCalledTimes(2)
  expect(input.form!.querySelector('.request-file')?.textContent).toContain(file.name)
  const calls = send.mock.calls
  const content = (index: number) => calls[index][0].split('\n').slice(2).join('\n')
  expect(input.value).toBe(body.slice(content(0).length))
  submit.click()
  await vi.waitFor(() => expect(input.value).toBe(''))
  expect(calls).toHaveLength(4)
  expect(calls[1]).toEqual(calls[2])
  for (const [index, n] of [1, 2, 2, 3].entries()) {
    expect(calls[index][0]).toMatch(new RegExp(`^\\[repo: owner/web\\]\\n（長文 ${n}/3`))
    if (n < 3) expect(calls[index]).toHaveLength(1)
  }
  expect(calls[3][1]).toEqual([file])
  expect(content(0) + content(2) + content(3)).toBe(body)
  expect(threadTexts()).toEqual([body])
  expect(document.querySelectorAll('.wb-message .request-file')).toHaveLength(1)
})

const chatWindow = () => document.querySelector<HTMLElement>('#wb-chat')!
const chatToggle = () => document.querySelector<HTMLButtonElement>('.wb-chat-toggle')!

async function toggleChat() {
  const hidden = chatWindow().hidden
  chatToggle().click()
  await vi.waitFor(() => expect(chatWindow().hidden).toBe(!hidden))
  expect(chatToggle().getAttribute('aria-expanded')).toBe(String(hidden))
}

test('counts new bot messages by ID across tabs and restores focus when Escape closes the chat', async () => {
  const events = [chatMessage(5, 'history', 'bot', 'Old message')]
  mountWorkbench(frameFor(events))
  expect(chatWindow().hidden).toBe(true)
  expect(chatToggle().textContent).toBe('')
  events.push(chatMessage(4, 'user', 'user', 'Mine'), chatMessage(3, 'one', 'bot', 'First'), chatMessage(3, 'two', 'bot', 'Second'))
  mountWorkbench(frameFor(events))
  expect(chatToggle().textContent).toBe('2')
  await toggleChat()
  expect(document.activeElement).toBe(tab('All'))
  expect(document.querySelector('.wb-unread')).toBeNull()
  expect(chatWindow().querySelector('.wb-resize')).not.toBeNull()
  expect(chatWindow().querySelector('[aria-label="Move window with arrow keys"]')).not.toBeNull()
  const max = chatWindow().querySelector<HTMLButtonElement>('header [aria-label=Maximize]')!
  max.click()
  await vi.waitFor(() => expect(chatWindow().hasAttribute('data-max')).toBe(true))
  expect(chatWindow().querySelector('.wb-resize')).toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  await vi.waitFor(() => expect(chatWindow().hidden).toBe(true))
  expect(document.activeElement).toBe(chatToggle())
  events.push(chatMessage(2, 'one', 'bot', 'Updated'), chatMessage(1, 'three', 'bot', 'Third'))
  mountWorkbench(frameFor(events))
  expect(chatToggle().textContent).toBe('1')
  await toggleChat()
  await toggleChat()
  expect(chatToggle().textContent).toBe('')
})

test('preserves the draft, attachment, quote and pending send across closing and reopening', async () => {
  let finish!: () => void
  const send = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
  const events = [chatMessage(3, 'original', 'user', 'Fix layout', 'task1'), chatMessage(2, 'answer', 'bot', 'Which\npage?', 'task1')]
  mount(<Workbench frame={frameFor(events)} theme="light" changeTheme={vi.fn()} controls={null}
    requests={{ session: 1, access: 'available', entries: [], send, attachments: { max_files: 2, max_bytes: 100 } }} />)
  await toggleChat()
  const input = chatWindow().querySelector('textarea')!
  const reply = chatWindow().querySelector<HTMLButtonElement>('[data-from=bot] .wb-reply')!
  reply.click()
  await vi.waitFor(() => expect(document.activeElement).toBe(input))
  const cancel = () => chatWindow().querySelector<HTMLButtonElement>('.wb-quote-bar button')
  cancel()!.click()
  await vi.waitFor(() => expect(cancel()).toBeNull())
  reply.click()
  await vi.waitFor(() => expect(cancel()).not.toBeNull())
  input.value = 'The landing page'
  input.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(input.form!.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(false))
  const file = new File(['data'], 'page.txt')
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } })
  input.dispatchEvent(paste)
  await toggleChat()
  await toggleChat()
  expect(input.value).toBe('The landing page')
  expect(input.form!.querySelector('.wb-quote-bar')?.textContent).toBe('Which page?')
  expect(input.form!.querySelector('.request-file')?.textContent).toContain('page.txt')
  expect(input.previousElementSibling?.getAttribute('title')).toBe('Attach')
  input.form!.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
  await toggleChat()
  await toggleChat()
  expect(input.readOnly).toBe(true)
  expect(send).toHaveBeenCalledExactlyOnceWith('[Re: task1] owner/web · Fix layout\n> Which page?\nThe landing page', [file], expect.any(Function))
  finish()
  await vi.waitFor(() => expect(input.value).toBe(''))
  expect(cancel()).toBeNull()
  expect(input.readOnly).toBe(false)
})

test('joins a quoted long reply once, even when the bot strips the routing prefix on echo', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const events = [chatMessage(3, 'original', 'user', 'Fix layout', 'task1'), chatMessage(2, 'answer', 'bot', 'Which page?', 'task1')]
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  function Connected() {
    return <Workbench frame={frameFor(events)} theme="light" changeTheme={vi.fn()} controls={null}
      requests={{ access: 'available', session: 1, ...useRequestHistory(send) }} />
  }
  try {
    mount(<Connected />)
    await toggleChat()
    tab('owner/web').click()
    await vi.waitFor(() => expect(activeTab()).toBe('owner/web'))
    chatWindow().querySelector<HTMLButtonElement>('[data-from=bot] .wb-reply')!.click()
    await vi.waitFor(() => expect(document.querySelector('.wb-quote-bar')).not.toBeNull())
    const input = chatWindow().querySelector('textarea')!
    input.value = '🚀'.repeat(5200)
    input.dispatchEvent(new Event('input'))
    await vi.waitFor(() => expect(document.querySelector('#request-limit')?.textContent).toContain('2 parts'))
    input.form!.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
    await vi.waitFor(() => expect(input.value).toBe(''))
    const prefix = '[repo: owner/web]\n[Re: task1] owner/web · Fix layout\n'
    expect(send).toHaveBeenCalledTimes(2)
    for (const [index, [part]] of send.mock.calls.entries()) {
      expect(part.startsWith(prefix)).toBe(true)
      events.push(chatMessage(0, 'echo' + index, 'user', discordPrefix + part.slice(prefix.length), 'follow'))
    }
    mount(<Connected />)
    expect(threadTexts()).toEqual(['Fix layout', 'Which page?', 'Which page?' + '🚀'.repeat(5200)])
    expect(document.querySelector('.wb-message .wb-quote')?.textContent).toBe('Which page?')
    expect(document.querySelectorAll('.wb-chat-bar option')).toHaveLength(2)
    expect(document.querySelector('.wb-message:last-child > small')).toBeNull()
  } finally { clock.mockRestore() }
})

test('moves, resizes, closes and restores panels, and remembers the layout', async () => {
  const frame = frameFor(workbenchDemoEvents(now), workbenchDemoView)
  const key = 'tc-livetail.panel.layout'
  const saved = () => JSON.parse(localStorage.getItem(key) ?? 'null')
  localStorage.setItem(key, 'broken')
  const pane = (id: string) => document.querySelector<HTMLElement>(`[data-pane=${id}]`)!
  const x = (id: string) => Number(pane(id).style.getPropertyValue('--x'))
  const press = (element: Element, name: string) => element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
  mountWorkbench(frame)
  await vi.waitFor(() => expect(localStorage.getItem(key)).toBeNull())
  expect(x('tasks')).toBeLessThan(x('main'))
  press(pane('tasks').querySelector('.wb-pane-grip')!, 'ArrowRight')
  await vi.waitFor(() => expect(x('tasks')).toBeGreaterThan(x('main')))
  const ratio = saved().tree.a.a.ratio
  press(document.querySelector('.wb-sash[data-dir=row]')!, 'ArrowRight')
  await vi.waitFor(() => expect(saved().tree.a.a.ratio).toBeCloseTo(ratio + .02))
  pane('host').querySelector<HTMLButtonElement>('[aria-label^="Close"]')!.click()
  await vi.waitFor(() => expect(pane('host').hasAttribute('data-closed')).toBe(true))
  render(null, document.body)
  mountWorkbench(frame)
  expect(x('tasks')).toBeGreaterThan(x('main'))
  expect(pane('host').hasAttribute('data-closed')).toBe(true)
  pane('main').querySelector<HTMLButtonElement>('[aria-label=Maximize]')!.click()
  await vi.waitFor(() => expect(pane('main').hasAttribute('data-max')).toBe(true))
  expect(document.querySelector('.wb-sash')).toBeNull()
  document.querySelector<HTMLButtonElement>('.wb-task-node')!.click()
  await vi.waitFor(() => expect(pane('detail')).not.toBeNull())
  expect(pane('main').hasAttribute('data-max')).toBe(false)
  document.querySelector<HTMLButtonElement>('#layout-button')!.click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('#layout-panel')!.hidden).toBe(false))
  document.querySelector<HTMLButtonElement>('#layout-panel button')!.click()
  await vi.waitFor(() => expect(saved()).toBeNull())
  expect(x('tasks')).toBeLessThan(x('main'))
  expect(pane('host').hasAttribute('data-closed')).toBe(false)
})

test('chat floats over the panels until it is docked, keeps its draft, and remembers the choice', async () => {
  const frame = frameFor(workbenchDemoEvents(now), workbenchDemoView)
  const dock = () => chatWindow().querySelector<HTMLButtonElement>('.wb-chat-dock')!
  const isDocked = () => chatWindow().getAttribute('data-pane') === 'chat'
  const maximizeMain = async () => {
    document.querySelector<HTMLButtonElement>('[data-pane=main] [aria-label=Maximize]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[data-pane=main][data-max]')).not.toBeNull())
  }
  mountWorkbench(frame)
  await maximizeMain()
  await toggleChat()
  expect(isDocked()).toBe(false)
  expect(chatWindow().querySelector('.wb-resize')).not.toBeNull()
  expect(document.querySelector('[data-pane=main][data-max]')).not.toBeNull()
  const input = chatWindow().querySelector('textarea')!
  expect(dock().getAttribute('aria-label')).toBe('Dock chat as a panel')
  dock().click()
  await vi.waitFor(() => expect(isDocked()).toBe(true))
  expect(document.querySelector('[data-pane=main][data-max]')).toBeNull()
  expect(chatWindow().hasAttribute('data-closed')).toBe(false)
  expect(chatWindow().querySelector('.wb-resize')).toBeNull()
  expect(chatWindow().querySelector('textarea')).toBe(input)
  render(null, document.body)
  mountWorkbench(frame)
  await toggleChat()
  expect(isDocked()).toBe(true)
  dock().click()
  await vi.waitFor(() => expect(isDocked()).toBe(false))
  await vi.waitFor(() => expect(JSON.parse(localStorage.getItem('tc-livetail.panel.layout')!)).not.toHaveProperty('docked'))
})

test('a narrow screen shows chat in place of a panel without offering to dock it', async () => {
  const media = vi.spyOn(window, 'matchMedia')
    .mockImplementation(() => Object.assign(new EventTarget(), { matches: true }) as MediaQueryList)
  try {
    mountWorkbench(frameFor(workbenchDemoEvents(now), workbenchDemoView))
    await toggleChat()
    expect(chatWindow().getAttribute('data-pane')).toBe('chat')
    expect(chatWindow().querySelector('.wb-chat-dock')).toBeNull()
  } finally { media.mockRestore() }
})

test('details and chat share one side panel, and only one shows where the screen is narrow', async () => {
  const media = vi.spyOn(window, 'matchMedia')
  const show = (matches: boolean) => media.mockImplementation(() => Object.assign(new EventTarget(), { matches }) as MediaQueryList)
  show(false)
  mountWorkbench(frameFor(workbenchDemoEvents(now), workbenchDemoView))
  const board = document.querySelector<HTMLElement>('.workbench[data-screen=progress]')!
  const detail = () => board.querySelector('.wb-side > .wb-detail')
  const panels = () => [...board.querySelectorAll<HTMLButtonElement>('.wb-panels button')]
  const inspect = () => board.querySelector<HTMLButtonElement>('.wb-task-node')!.click()
  try {
    expect(board.hasAttribute('data-side')).toBe(false)
    inspect()
    await vi.waitFor(() => expect(detail()).not.toBeNull())
    expect(board.hasAttribute('data-side')).toBe(true)
    await toggleChat()
    show(true)
    chatToggle().click()
    await vi.waitFor(() => expect(detail()).toBeNull())
    expect(chatWindow().hidden).toBe(false)
    inspect()
    await vi.waitFor(() => expect(detail()).not.toBeNull())
    panels()[0].click()
    await vi.waitFor(() => expect(board.dataset.panel).toBe('tree'))
    expect(board.hasAttribute('data-side')).toBe(false)
    expect(chatWindow().hidden).toBe(true)
    expect(panels().map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
    board.querySelector<HTMLButtonElement>('button.wb-kpi')!.click()
    await vi.waitFor(() => expect(board.dataset.panel).toBe('center'))
    expect(board.querySelector('.wb-records')).not.toBeNull()
  } finally { media.mockRestore() }
})

test('navigates five pages, preserving URL state, controls and the appropriate chat', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo&screen=org#saved')
  mount(<Workbench frame={frameFor([])} theme="light" changeTheme={vi.fn()} controls={<span id="shared-controls" />}
    requests={{ session: 0, access: 'demo', entries: [], send: vi.fn() }} />)
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.wb-workbench-nav button')]
  expect(buttons().map((button) => button.textContent)).toEqual(['Progress', 'Plan', 'Review', 'Organization', 'Schedule'])
  expect(buttons()[3].getAttribute('aria-pressed')).toBe('true')
  for (const index of [2, 1, 0, 4, 3]) {
    buttons()[index].click()
    await vi.waitFor(() => expect(buttons()[index].getAttribute('aria-pressed')).toBe('true'))
    expect(new URLSearchParams(location.search).get('screen')).toBe([null, 'plan', 'review', 'org', 'schedule'][index])
    expect(new URLSearchParams(location.search).has('demo')).toBe(true)
    expect(location.hash).toBe('#saved')
    expect(document.querySelectorAll('#shared-controls')).toHaveLength(1)
    expect(chatToggle().closest('.workbench')?.hasAttribute('hidden')).toBe(index === 1)
    expect(document.querySelector('.roadmap')?.hasAttribute('hidden')).toBe(index !== 1)
  }
})

test('every screen is made of panels, which a narrow screen shows one at a time', async () => {
  const frame = frameFor(workbenchDemoEvents(now), workbenchDemoView)
  const screens = {
    plan: ['roadmap', 'objectives'], review: ['apps', 'preview', 'tests', 'feedback'],
    org: ['roles', 'tools', 'models', 'guru', 'run'], schedule: ['projects', 'proposals', 'jobs'],
  }
  for (const [screen, ids] of Object.entries(screens)) {
    history.replaceState(null, '', `/tc-livetail/?demo&screen=${screen}`)
    mount(<Workbench frame={frame} theme="dark" changeTheme={vi.fn()} controls={null} planPreview
      requests={{ session: 0, access: 'demo', send: vi.fn(), entries: [] }} />)
    const board = () => document.querySelector<HTMLElement>(`.workbench[data-screen=${screen}]:not([hidden])`)!
    const front = () => [...board().querySelectorAll<HTMLElement>('[data-front]')].map(({ dataset }) => dataset.pane)
    const tabs = () => [...board().querySelectorAll<HTMLButtonElement>('.wb-panels button')]
    await vi.waitFor(() => expect([...board().querySelectorAll<HTMLElement>('[data-pane]:not([data-closed])')].map(({ dataset }) => dataset.pane))
      .toEqual(expect.arrayContaining(ids)))
    expect(front()).toHaveLength(1)
    tabs().at(-1)!.click()
    await vi.waitFor(() => expect(front()).toEqual([ids.at(-1)]))
    expect(tabs().map((button) => button.getAttribute('aria-pressed')).filter((pressed) => pressed === 'true')).toHaveLength(1)
    expect(document.querySelectorAll('#layout-button')).toHaveLength(1)
    render(null, document.body)
  }
})

test('the automatic balancer opens a read-only distribution of running models', async () => {
  mountWorkbench(frameFor(workbenchDemoEvents(now), workbenchDemoView))
  document.querySelector<HTMLButtonElement>('.wb-auto')!.click()
  await vi.waitFor(() => expect(document.querySelector('.wb-allocation')).not.toBeNull())
  const panel = document.querySelector('.wb-allocation')!
  expect(panel.querySelectorAll('.wb-allocation-bar span')).toHaveLength(3)
  expect(panel.querySelector('[data-agent=CL] .wb-allocation-model')?.textContent).toContain('Opus 5.6')
  expect(panel.querySelector('[data-agent=AG] .wb-allocation-model')?.textContent).toContain('gemini-3-pro')
  expect(panel.textContent).toContain('Limit reached')
  expect(panel.querySelector('input, [role=slider]')).toBeNull()
})

test('the balancer names model versions while tasks run and after they finish', async () => {
  const quota = activityEvent(1, { type: 'quota', providers: [{ name: 'claude', share: 20, windows: [{ name: '7d', usedPercent: 30 }] },
    { name: 'codex', share: 80, windows: [{ name: '7d', usedPercent: 50 }] }] })
  const events = [event(9, { ...work('a', 'owner/a', 'Task', 'opus'), type: 'working' }),
    activityEvent(8, { type: 'worker', task: 'a', worker: { id: 'w', backend: 'codex', model: 'gpt-6.3-astra', state: 'done' } }), quota]
  const node = () => document.querySelector('.wb-node[data-tone="balancer"]')!
  const agent = (key: string) => document.querySelector(`.wb-allocation [data-agent=${key}].wb-provider-detail`)
  mountWorkbench(frameFor(events))
  expect(node().getAttribute('title')).toContain('Opus 5.6?')
  expect(node().getAttribute('title')).not.toContain('astra')
  document.querySelector<HTMLButtonElement>('.wb-auto')!.click()
  await vi.waitFor(() => expect(agent('CL')?.querySelector('.wb-allocation-model')?.textContent).toContain('Opus 5.6?'))
  expect(agent('CX')?.textContent).toContain('Recently used gpt-6.3-astra')
  render(null, document.body)
  mountWorkbench(frameFor([...events, event(2, { task: 'a', type: 'done' })]))
  expect(node().getAttribute('title')).toContain('Opus 5.6? · gpt-6.3-astra')
  document.querySelector<HTMLButtonElement>('.wb-auto')!.click()
  await vi.waitFor(() => expect(agent('CL')?.textContent).toContain('Recently used Opus 5.6?'))
  expect(agent('CL')?.querySelector('.wb-provider-heading strong')?.textContent).toBe('20%')
})

test('real Bot records get request titles, readable quota windows and failure names, and a preview shortcut', async () => {
  const repo = 'owner/web'
  const frame = frameFor([
    activityEvent(9, { type: 'message', message: { id: 'm1', from: 'user', task: 'run.1', repo, text: `[repo: ${repo}]\nFix the login form\nDetails` } }),
    activityEvent(8, { type: 'started', task: 'run.1', repo, name: '修正' }),
    activityEvent(7, { type: 'started', task: 'run.2', repo, name: 'Named task' }),
    activityEvent(6, { type: 'step', task: 'run.1', repo, step: { id: 's', kind: 'search', state: 'failed' } }),
    activityEvent(1, { type: 'quota', providers: [{ name: 'codex', share: 69.4, windows: [{ name: 'codex 10080m', usedPercent: 51 }] },
      { name: 'agy', share: 13.2, windows: [{ name: 'gemini-5h', usedPercent: 5 }] }] }),
  ])
  mount(<Workbench frame={frame} theme="light" changeTheme={vi.fn()} controls={null}
    requests={{ access: 'available', session: 1, entries: [], send: vi.fn() }} />)
  const tree = document.querySelector('.wb-tree')!
  expect(tree.textContent).toContain('Fix the login form')
  expect(tree.textContent).toContain('Named task')
  expect(tree.textContent).not.toContain('修正')
  const quota = [...document.querySelectorAll<HTMLElement>('.wb-providers > li')]
  expect(quota.map((row) => row.querySelector('.wb-provider-share')?.textContent)).toEqual(['Share 69%', 'Share 13%'])
  expect(quota[0].title).toContain('Weekly window · 49%')
  expect(quota[1].title).toContain('5-hour window · gemini')
  tab(repo).click()
  await vi.waitFor(() => expect(document.querySelector('.wb-release')).not.toBeNull())
  document.querySelector<HTMLButtonElement>('.wb-release > button')!.click()
  await vi.waitFor(() => expect(document.querySelector('.rv-list [aria-pressed=true]')?.textContent).toContain('web'))
  expect(new URLSearchParams(location.search).get('screen')).toBe('review')
})

test('new messages do not push out or move the ones being read further up', async () => {
  const events = Array.from({ length: 30 }, (_, i) => chatMessage(40 - i, `m${i}`, 'user', `Message ${i}`))
  const show = () => mount(<Workbench frame={frameFor(events)} theme="dark" changeTheme={vi.fn()} controls={null}
    requests={{ session: 0, access: 'available', send: vi.fn(), entries: [] }} />)
  show()
  await toggleChat()
  const thread = document.querySelector<HTMLElement>('.wb-thread')!
  const texts = () => [...thread.querySelectorAll('.wb-message > p')].map(({ textContent }) => textContent)
  Object.defineProperties(thread, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } })
  thread.scrollTop = 50
  thread.dispatchEvent(new Event('scroll'))
  events.push(chatMessage(2, 'new', 'bot', 'New'))
  show()
  expect(texts()[0]).toBe('Message 18')
  expect(thread.querySelectorAll('.wb-message')).toHaveLength(13)
  expect(thread.scrollTop).toBe(50)
  thread.scrollTop = 400
  thread.dispatchEvent(new Event('scroll'))
  events.push(chatMessage(1, 'newer', 'bot', 'Newer'))
  show()
  expect(thread.querySelectorAll('.wb-message')).toHaveLength(12)
  expect(thread.scrollTop).toBe(500)
})
