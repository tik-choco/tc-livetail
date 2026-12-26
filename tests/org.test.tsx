import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import contract from '../docs/bot-contract.md?raw'
import { EntityModel, type TimedEvent } from '../src/entities'
import { EventSeries } from '../src/event-series'
import { settingsFrom } from '../src/view'
import { ActivityStore } from '../src/workbench/activity'
import { workbenchData } from '../src/workbench/data'
import { workbenchDemoEvents, workbenchDemoView } from '../src/workbench/demo'
import { bulkText } from '../src/workbench/org/BulkRequest'
import { Org } from '../src/workbench/org/Org'
import { sampleOrg } from '../src/workbench/org/demo'
import { groupIssues, historyFor } from '../src/workbench/org/history'
import { orgCommand, parseOrg, settingsDiff, settingsFields } from '../src/workbench/org/record'
import type { ScreenProps } from '../src/workbench/screens'

const now = Date.parse('2026-12-22T00:00:00Z')
function screen(org?: unknown) {
  const settings = settingsFrom(workbenchDemoView)
  const model = new EntityModel(settings)
  const series = new EventSeries<TimedEvent>(row => row.at)
  const activity = new ActivityStore()
  const events = workbenchDemoEvents(now)
  if (org) events.push({ at: now, data: { type: 'org', org } })
  activity.append(events)
  const visible = events.map(event => ({ event, at: event.at })).sort((a, b) => a.at - b.at)
  visible.forEach(row => series.add(row))
  model.append(visible)
  const frame = { settings, model, start: now - 86400000, end: now, visible, open: [...model.open], series }
  const tasks = new Map(workbenchData(frame, model.closed.between(0, now)).tasks.map(t => [t.runId, t]))
  return { frame, tasks, activity, now, send: vi.fn(async () => {}), access: 'available', theme: 'light',
    preview: false, openChat: vi.fn(), showTask: vi.fn() } satisfies ScreenProps
}

afterEach(() => { render(null, document.body); localStorage.clear() })
const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
async function click(selector: string) {
  await act(async () => { find(selector).click() })
}

test('strict settings and proposals reject invalid or unknown data', () => {
  const example = JSON.parse(contract.split('```json\n')[2].split('```')[0])
  expect(parseOrg(example.org)).toEqual(example.org)
  expect(parseOrg(sampleOrg)).toEqual(sampleOrg)
  const settings = sampleOrg.settings!
  for (const bad of [null, { ...sampleOrg, commands: ['shell'] }, { ...sampleOrg, rev: -1 },
    { ...sampleOrg, issues: [{ key: 'bad' }] }, { ...sampleOrg, settings: { ...settings, apiKey: 'secret' } },
    { ...sampleOrg, settings: { ...settings, run: { ...settings.run, minutes: 0 } } },
    { ...sampleOrg, settings: { ...settings, guru: { ...settings.guru, model: 'sk-secret' } } },
    { ...sampleOrg, settings: { ...settings, tools: Array(4).fill(settings.tools[0]) } }]) {
    expect(parseOrg(bad)).toBeUndefined()
  }
})

test('optional notice accepts a nonblank label up to 300 units', () => {
  for (const notice of ['拒', '拒'.repeat(300)]) {
    const record = { ...sampleOrg, notice }
    expect(parseOrg(record)).toEqual(record)
  }
  for (const notice of ['', ' ', '拒'.repeat(301), '理由\n次の行', '理由\u007f', null, 42]) {
    expect(parseOrg({ ...sampleOrg, notice })).toBeUndefined()
  }
})

// A host whose guru connection cannot be published leaves the field out.
const { guru: _, ...withoutGuru } = sampleOrg.settings!
const guruless = { ...sampleOrg, commands: ['save', 'apply'], settings: withoutGuru, issues: [
  { ...sampleOrg.issues![1], proposals: [...sampleOrg.issues![1].proposals,
    { id: 'fewer', title: '並列数を減らす', path: 'run.parallel', value: 4 },
    { id: 'update', title: '自動で更新する', path: 'autoUpdate', value: true }] },
] }

test('guru may be omitted, but not null, invalid or changed while absent', () => {
  const record = parseOrg(guruless)!
  expect(record).toEqual(guruless)
  expect([...settingsFields(record.settings).keys()].filter(path => path.startsWith('guru'))).toEqual([])
  const { guru } = sampleOrg.settings!
  for (const bad of [null, {}, { ...guru, endpoint: 'http://192.0.2.1:11434/v1' },
    { ...guru, endpoint: 'http://192.0.2.1:11434/v1', endpoints: [{ url: 'http://192.0.2.1:11434/v1', models: [] }] }]) {
    expect(parseOrg({ ...guruless, settings: { ...withoutGuru, guru: bad } })).toBeUndefined()
  }
  expect(parseOrg({ ...guruless, issues: sampleOrg.issues })).toBeUndefined()
  expect(orgCommand(record, { op: 'save', changes: [{ path: 'guru.mode', value: 'strict' }] })).toBeUndefined()
  expect(orgCommand({ ...record, commands: ['testGuru'] }, { op: 'testGuru' })).toBeUndefined()
  expect(orgCommand(sampleOrg, { op: 'testGuru' })).toBe('{"tcOrg":1,"op":"testGuru","rev":1}')
})

test('without guru the other panels stay editable and several proposals can be applied', async () => {
  const props = screen(guruless)
  render(<Org {...props} />, document.body)
  const panel = find('.org-panel[aria-label=guru]')
  expect(panel.querySelector('.wb-panel-body :is(button, input, select)')).toBeNull()
  expect(panel.textContent).toContain('Not recorded')
  expect(find('.org-tools .org-toggle').disabled).toBe(false)
  expect(find('.org-run input[type=number]').disabled).toBe(false)
  await click('.org-toolbar > div button:last-child')
  expect(document.querySelectorAll('.org-detail input:checked')).toHaveLength(3)
  await click('.org-detail label:last-of-type input')
  await click('.org-ranked .org-row button')
  expect(document.querySelectorAll('#org-confirm li')).toHaveLength(2)
  expect(find('#org-confirm').textContent).toContain('30 → 45')
  expect(find('#org-confirm').textContent).toContain('12 → 4')
  expect(props.send).not.toHaveBeenCalled()
  await click('#org-confirm .wb-approve')
  expect(props.send).toHaveBeenCalledWith('{"tcOrg":1,"op":"apply","rev":1,"ids":["extend","fewer"]}')
})

test('only changed fields are encoded, with advertised operations and valid paths', () => {
  const changes = settingsDiff(settingsFields(sampleOrg.settings), new Map([['run.minutes', 30], ['run.parallel', 3]]))
  expect(changes).toEqual([{ path: 'run.parallel', value: 3 }])
  const save = { op: 'save' as const, changes }
  expect(orgCommand(sampleOrg, save)).toBe('{"tcOrg":1,"op":"save","rev":1,"changes":[{"path":"run.parallel","value":3}]}')
  expect(orgCommand({ ...sampleOrg, commands: [] }, save)).toBeUndefined()
  expect(orgCommand(sampleOrg, { op: 'save', changes: [{ path: 'secret', value: 'x' }] })).toBeUndefined()
  expect(orgCommand(sampleOrg, { op: 'apply', ids: ['bad'] })).toBeUndefined()
  expect(orgCommand(sampleOrg, { op: 'apply', ids: ['verify'] })).toBe('{"tcOrg":1,"op":"apply","rev":1,"ids":["verify"]}')
})

test('issues group by failure label and kind, previous period needs enough history', () => {
  const { tasks, activity, frame } = screen()
  const problems = groupIssues([...tasks.values()], activity)
  expect(problems.find(g => g.key === 'step:test')?.events.map(e => e.task.runId)).toEqual(['demo-1', 'demo-0'])
  expect(problems.some(g => g.key === 'task:policy · blocked')).toBe(true)
  expect(historyFor(frame).previous).toBeUndefined()
  expect(historyFor(frame).days).toHaveLength(0)
})

test('a run that failed, resumed under the same ID and finished is not reported as a problem', () => {
  const { frame: { settings } } = screen()
  function keys(types: string[]) {
    const model = new EntityModel(settings)
    const visible = types.map((type, i) => ({ at: now + i, event: { at: now + i, data: {
      at: new Date(now + i).toISOString(), type, task: 'run', repo: 'owner/app',
      ...(type === 'failed' ? { failure: { class: 'worker', code: 'execution' } } : {}),
    } } }))
    model.append(visible)
    const { tasks } = workbenchData({ model, settings, open: [...model.open], visible }, model.closed.between(0, Infinity))
    return groupIssues(tasks, new ActivityStore()).map(g => g.key)
  }
  const failed = ['queued', 'started', 'working', 'failed']
  expect(keys(failed)).toEqual(['task:worker · execution'])
  expect(keys([...failed, 'queued', 'started', 'working'])).toEqual([])
  expect(keys([...failed, 'queued', 'started', 'working', 'done'])).toEqual([])
  expect(keys([...failed, ...failed])).toEqual(['task:worker · execution'])
})

test('checks that recovered within a run are not reported as problems', () => {
  const { tasks } = screen()
  const source = tasks.get('demo-1')!
  function keys(steps: [string, string][], outcome?: string) {
    const activity = new ActivityStore()
    activity.append(steps.map(([kind, state], i) => ({ at: now + i, data: {
      at: new Date(now + i).toISOString(), type: 'step', task: 'demo-1', repo: source.repo, step: { id: 's' + i, kind, state },
    } })))
    const entity = { ...source.entity, closed: outcome ? { at: now + 9, outcome } : undefined }
    return groupIssues([{ ...source, entity }], activity).map(g => g.key).filter(key => key.startsWith('step:'))
  }
  expect(keys([['test', 'failed'], ['test', 'done']])).toEqual([])
  expect(keys([['test', 'failed'], ['test', 'done']], 'failed')).toEqual([])
  expect(keys([['lint', 'failed'], ['test', 'done']], 'succeeded')).toEqual([])
  expect(keys([['lint', 'failed'], ['test', 'done']], 'failed')).toEqual(['step:lint'])
  expect(keys([['test', 'done'], ['test', 'failed']], 'failed')).toEqual(['step:test'])
})

test('observed view does not invent settings, consulting and dismissal work without org records', async () => {
  const props = screen()
  render(<Org {...props} />, document.body)
  expect(find('.org-models').textContent).toContain('gpt-5-codex')
  expect(find('.org-config select')).toBeNull()
  await click('.org-toolbar > div button:last-child')
  expect(find('.org-detail label')).toBeNull()
  await click('.org-event-info button')
  expect(props.showTask).toHaveBeenCalledWith('demo-1')
  await click('.org-consult form button')
  expect(props.send).toHaveBeenCalledWith(expect.stringContaining('step:test'))
  await click('.org-detail .wb-panel-body .org-row button')
  expect(find('.org-detail h3').textContent).not.toBe('Test · Failed')
  await click('.org-toolbar > button')
  expect(find('.org-problems').textContent).toContain('Test · Failed')
})

test('save shows old and new values, waits for a new snapshot, and demo never sends', async () => {
  const props = screen(sampleOrg)
  render(<Org {...props} />, document.body)
  await click('.org-tools .org-toggle')
  expect(props.send).not.toHaveBeenCalled()
  await click('.org-toolbar .wb-approve')
  expect(find('#org-confirm').textContent).toContain('Off → On')
  await click('#org-confirm .wb-approve')
  expect(props.send).toHaveBeenCalledWith('{"tcOrg":1,"op":"save","rev":1,"changes":[{"path":"autoUpdate","value":true}]}')
  expect(find('.org-toolbar').textContent).toContain('Waiting')
  render(null, document.body)
  render(<Org {...props} preview />, document.body)
  await click('.org-tools .org-toggle')
  expect(find('.org-toolbar .wb-approve').disabled).toBe(true)
  expect(find('.org-toolbar').textContent).toContain('demo')
})

test('a refusal is shown in both tabs until a newer record omits the notice', async () => {
  const props = screen(sampleOrg)
  const alert = () => find('.org [role=alert]')
  function receive(rev: number, notice?: string) {
    const at = now + rev
    const org = { ...sampleOrg, rev, ...(notice && { notice }) }
    props.frame.series.add({ at, event: { at, data: { type: 'org', org } } })
    render(<Org {...props} />, document.body)
  }
  render(<Org {...props} />, document.body)
  expect(alert()).toBeNull()
  await click('.org-panel[aria-label=guru] .org-row button')
  expect(props.send).toHaveBeenCalledWith('{"tcOrg":1,"op":"testGuru","rev":1}')
  expect(find('.org-toolbar').textContent).toContain('Waiting')

  const reason = '接続がタイムアウトしました'
  const message = `Could not complete the operation: ${reason} (Any changes submitted together were rolled back.)`
  receive(2, reason)
  expect(alert().textContent).toBe(message)
  expect(find('.org-toolbar').textContent).not.toContain('Waiting')
  await click('.org-toolbar > div button:last-child')
  expect(find('.org-improve')).not.toBeNull()
  expect(alert().textContent).toBe(message)

  receive(3)
  expect(alert()).toBeNull()
  expect(find('.org-improve')).not.toBeNull()
})

test('a covered fortnight permits seven full daily buckets and previous-week metrics', () => {
  const { frame } = screen()
  const at = now - 14 * 86400000
  const initial = { at, event: { at, data: { type: 'started', task: 'prior' } } }
  const finishedAt = at + 60000
  const done = { at: finishedAt, event: { at: finishedAt, data: { type: 'done', task: 'prior' } } }
  frame.series.add(initial)
  frame.series.add(done)
  frame.model.append([initial, done])
  const history = historyFor(frame)
  expect(history.previous?.complete).toBe(1)
  expect(history.previous?.successRate).toBe(1)
  expect(history.days).toHaveLength(7)
  expect(history.current?.complete).toBe(history.days.reduce((total, day) => total + day.values.complete, 0))
})

test('proposals require advertised support and a confirmed batch contains only selected IDs', async () => {
  render(<Org {...screen({ ...sampleOrg, commands: [] })} />, document.body)
  expect(find('.org-tools .org-toggle').disabled).toBe(true)
  await click('.org-toolbar > div button:last-child')
  expect(find('.org-detail .wb-approve')).toBeNull()
  render(null, document.body)
  const props = screen(sampleOrg)
  render(<Org {...props} />, document.body)
  await click('.org-toolbar > div button:last-child')
  await click('.org-detail input[type=checkbox]')
  await click('.org-ranked .org-row button')
  expect(props.send).not.toHaveBeenCalled()
  expect(find('#org-confirm').textContent).toContain('30 → 45')
  await click('#org-confirm .wb-approve')
  expect(props.send).toHaveBeenCalledWith('{"tcOrg":1,"op":"apply","rev":1,"ids":["extend"]}')
})

test('empty input yields no invented tasks, metrics, quota or settings', async () => {
  const props = screen()
  const model = new EntityModel(props.frame.settings)
  const frame = { ...props.frame, model, open: [], visible: [], series: new EventSeries<TimedEvent>(e => e.at) }
  render(<Org {...props} frame={frame} tasks={new Map()} activity={new ActivityStore()} />, document.body)
  expect(find('.org-tool')).toBeNull()
  expect(find('.org-toggle')).toBeNull()
  expect(document.body.textContent).not.toContain('example')
  await click('.org-toolbar > div button:last-child')
  expect(find('.org-metrics')).toBeNull()
  expect(find('.org-detail')).toBeNull()
})

test('update all stages every outdated tool', async () => {
  render(<Org {...screen(sampleOrg)} />, document.body)
  const outdated = sampleOrg.settings!.tools.filter(tool => tool.version !== tool.latest)
  expect(outdated.length).toBeGreaterThan(1)
  await click('.org-tools .wb-panel-body > .org-row:first-of-type button:last-child')
  expect(document.querySelectorAll('.org-tool button[aria-pressed=true]')).toHaveLength(outdated.length)
})

test('several problems go out as one request, stay marked, and reopen when they recur', async () => {
  const props = screen()
  render(<Org {...props} />, document.body)
  await click('.org-toolbar > div button:last-child')
  const total = document.querySelectorAll('.org-pick').length
  expect(total).toBeGreaterThan(1)
  await click('.org-pick input')
  const skipped = find('.org-pick span').textContent!
  await click('.org-bulk .wb-approve')
  expect(document.querySelectorAll('#org-request li')).toHaveLength(total - 1)
  expect(props.send).not.toHaveBeenCalled()
  await act(async () => {
    const select = document.querySelector<HTMLSelectElement>('#org-request select')!
    select.value = select.options[1].value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('#org-request .wb-approve')
  expect(props.send).toHaveBeenCalledTimes(1)
  const [[sent]] = props.send.mock.calls as unknown as [[string]]
  expect(sent).toMatch(/^\[repo: [^\]]+\]\n/)
  expect(sent.match(/^- /gm)).toHaveLength(total - 1)
  expect(sent).not.toContain('- ' + skipped)
  expect(props.openChat).toHaveBeenCalledWith({ repo: sent.slice(7, sent.indexOf(']')) })
  expect(find('#org-request')).toBeNull()
  expect(find('.org-bulk .wb-approve').textContent).toContain('1')
  const marked = () => find('.org-problems').textContent!.match(/Requested/g)?.length ?? 0
  expect(marked()).toBe(total - 1)
  render(null, document.body)
  render(<Org {...props} />, document.body)
  await click('.org-toolbar > div button:last-child')
  expect(marked()).toBe(total - 1)
  render(null, document.body)
  const saved = JSON.parse(localStorage.getItem('tc-livetail.org.requested')!) as [string, number][]
  localStorage.setItem('tc-livetail.org.requested', JSON.stringify(saved.map(([key]) => [key, 0])))
  render(<Org {...props} />, document.body)
  await click('.org-toolbar > div button:last-child')
  expect(marked()).toBe(0)
})

test('a failed bulk request keeps the dialog and marks nothing', async () => {
  const props = { ...screen(), send: vi.fn(async () => { throw new Error('offline') }) }
  render(<Org {...props} />, document.body)
  await click('.org-toolbar > div button:last-child')
  await click('.org-bulk .wb-approve')
  await click('#org-request .wb-approve')
  expect(find('#org-request [role=status]').textContent).not.toBe('')
  expect(localStorage.getItem('tc-livetail.org.requested')).toBeNull()
  expect(props.openChat).not.toHaveBeenCalled()
})

test('a long bulk request keeps every problem within one message', () => {
  const { tasks, activity } = screen()
  const [problem] = groupIssues([...tasks.values()], activity)
  const event = problem.events[0]
  const many = Array.from({ length: 10 }, (_, i) => ({ ...problem, key: i + 'k'.repeat(200),
    events: Array.from({ length: 5 }, (_, n) => ({ ...event, task: { ...event.task, runId: n + 'r'.repeat(80), repo: n + 'o/'.repeat(60) } })) }))
  const text = bulkText(many, 'i'.repeat(420), 'n'.repeat(1000), () => 'title')
  expect(text.length).toBeLessThanOrEqual(4000)
  expect(text.match(/^- /gm)).toHaveLength(10)
})
