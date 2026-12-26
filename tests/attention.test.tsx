import { render } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import contract from '../docs/bot-contract.md?raw'
import { App } from '../src/app'
import { useEvents } from '../src/hooks/useEvents'
import { LocaleProvider } from '../src/lib/i18n'
import { jsonl } from '../src/lib/jsonl'
import type { Event as LivetailEvent } from '../src/protocol'
import { AttentionStore, emptyAttention, parseAttention } from '../src/workbench/attention/record'
import type { RequestAccess } from '../src/workbench/Requests'
import { Workbench } from '../src/workbench/Workbench'

const section = contract.split('\n## Attention\n')[1]
const [records, commands] = section.split('```jsonl\n').slice(1).map(block => block.split('```')[0].trim())
const [exampleIndex, exampleItem] = jsonl(records).events
const at = exampleIndex.data.at as string
const indexRecord = exampleIndex.data.attention as Record<string, unknown>
const itemRecord = exampleItem.data.attention as Record<string, unknown>
const index = (fields = {}): LivetailEvent => ({ ...exampleIndex, data: { ...exampleIndex.data, attention: { ...indexRecord, ...fields } } })
const item = (fields = {}): LivetailEvent => ({ ...exampleItem, data: { ...exampleItem.data, attention: { ...itemRecord, ...fields } } })
const plan = (plan: object): LivetailEvent => ({ at: Date.parse(at), data: { at, type: 'plan', plan } })
const ask = plan({ kind: 'task', rev: 1, id: 'choice', repo: 'example/site', title: 'Choose a release time',
  epic: '', taskKind: 'implement', state: 'todo', run: '', error: '', goal: 'Publish', done: 'The package is available',
  ask: { category: 'owner', reason: 'Pick a time' } })
const planIndex = plan({ kind: 'index', rev: 1, objectives: [], epics: [], chats: [], tasks: ['choice'], answers: true })
const summary = () => document.querySelector('.workbench:not([hidden]) .attention-summary')!
const list = () => document.querySelector('.attention-view')!
const card = () => list().querySelector('.attention-item')!
const dialog = () => document.querySelector<HTMLDialogElement>('#attention-confirm')!
const button = (label: string, root: ParentNode) => [...root.querySelectorAll('button')].find(el => el.textContent?.trim() === label)!
const click = (el: HTMLElement) => act(async () => el.click())

beforeEach(() => {
  history.replaceState(null, '', '/tc-livetail/')
  localStorage.setItem('tc-livetail:locale', 'en')
})
afterEach(() => {
  act(() => render(null, document.body))
  localStorage.clear()
})

function mount(access: RequestAccess = 'available') {
  let api!: ReturnType<typeof useEvents>
  const send = vi.fn(async (_text: string) => {})
  function View() {
    const events = useEvents(false)
    useLayoutEffect(() => { api = events }, [events])
    return <Workbench frame={events.frame} theme="dark" changeTheme={() => {}} controls={null}
      plan={events.plan} attention={events.attention} planSession={events.planSession}
      planTransport={{ access, send }} requests={{ access, send, session: 0, entries: [] }} />
  }
  act(() => render(<LocaleProvider><View /></LocaleProvider>, document.body))
  const append = async (...events: LivetailEvent[]) => {
    const count = () => api.frame.series.between(-Infinity, Infinity).length
    const before = count()
    act(() => api.append(events))
    await vi.waitFor(() => expect(count()).toBe(before + events.length))
  }
  return { send, append }
}

test('reads the documented JSONL and accepts values at their bounds', () => {
  expect(parseAttention(exampleIndex.data)).toEqual(indexRecord)
  expect(parseAttention(exampleItem.data)).toEqual(itemRecord)
  expect(parseAttention(index({ items: [], answers: false, bot: { state: 'running', reason: 'r'.repeat(200) } }).data)).toBeTruthy()
  expect(parseAttention(item({ id: 'a_1-'.repeat(16), title: '題'.repeat(160), why: '理'.repeat(300), auto: false,
    since: '2024-02-29T12:00:00.123456789+09:00', steps: Array(6).fill('a'.repeat(200)), blocks: Array(5).fill('b'.repeat(160)),
  }).data)).toBeTruthy()
})

test('rejects malformed event and payload values, limits and unsafe links', () => {
  const badIndices = [
    { rev: -1 }, { rev: '2' }, { answers: 'true' }, { items: ['x', 'x'] }, { items: ['bad id'] }, { bot: null },
    { bot: { state: 'busy' } }, { bot: { state: 'paused', until: '2026-02-30T00:00:00Z' } },
    { bot: { state: 'paused', reason: 'a'.repeat(201) } },
  ]
  const badItems = [
    { id: 'x'.repeat(65) }, { id: 'x/y' }, { rev: 1.5 }, { repo: 'norepo' }, { repo: 'example/..' }, { action: 'execute' },
    { title: 'a'.repeat(161) }, { why: 'a'.repeat(301) }, { steps: Array(7).fill('a') }, { steps: ['a'.repeat(201)] },
    { steps: [null] }, { blocks: Array(6).fill('a') }, { blocks: ['a'.repeat(161)] }, { since: 123 }, { auto: 'false' },
    { since: '2026-12-24T24:00:00Z' }, { since: '2026-12-24T12:00:00' }, { url: 'http://example.com' }, { url: 'ftp://example.com' },
    { url: '//example.com' }, { url: 'javascript:alert(1)' }, { url: 'https://user:pass@example.com' },
    { url: 'https://example.com/' + 'x'.repeat(2048) }, { unknown: true },
  ]
  for (const fields of badIndices) expect(parseAttention(index(fields).data)).toBeUndefined()
  for (const fields of badItems) expect(parseAttention(item(fields).data)).toBeUndefined()
  for (const fields of [{ at: 'today' }, { type: 'org' }, { attention: null }]) {
    expect(parseAttention({ ...exampleItem.data, ...fields })).toBeUndefined()
  }
})

test('takes the latest valid index and item revisions independently and filters by index membership', () => {
  const store = new AttentionStore()
  store.append([item({ rev: 14, title: 'latest' }), item({ rev: 13, title: 'older' }), item({ id: 'unlisted' })])
  expect(store.snapshot).toBe(emptyAttention)
  store.append([index({ items: ['missing', 'npm-release', 'bad'] }), index({ rev: 11, items: ['unlisted'] }),
    index({ rev: 25, bot: null }), item({ rev: 20, auto: null }), item({ id: 'bad', url: 'http://example.com' })])
  expect(store.snapshot.items.map(({ title }) => title)).toEqual(['latest'])
  store.append([item({ id: 'missing', rev: 1, title: 'arrived later' })])
  expect(store.snapshot.items.map(({ title }) => title)).toEqual(['arrived later', 'latest'])
  store.append([index({ rev: 15, items: [] }), item({ rev: 16, title: 'still excluded' })])
  expect(store.snapshot.items).toEqual([])
})

test('updates the status count and all three bot states, with the old view before the index arrives', async () => {
  const { append } = mount()
  await append(exampleItem, ask, planIndex)
  expect(summary()).toBeNull()
  expect(document.querySelector('.wb-ask-kpi')).toBeTruthy()

  await append(index({ items: [], bot: { state: 'running' } }))
  const status = summary().querySelector('[role=status]')!
  expect(status.textContent).toBe('Your attention is needed: 1')
  expect(summary().querySelector('.attention-bot')?.textContent).toBe('Working')

  await append(index({ rev: 13, bot: { state: 'paused', reason: 'Waiting for <approval>', until: at } }))
  expect(status.textContent).toBe('Your attention is needed: 2')
  expect(summary().querySelector('.attention-bot')?.textContent).toMatch(/^Automatic work is paused: Waiting for <approval> \(expected to resume around .+\)$/)

  await append(index({ rev: 14, items: [], bot: { state: 'idle' } }), plan({ kind: 'index', rev: 2, objectives: [], epics: [], chats: [], tasks: [] }))
  expect(status.textContent).toBe('Nothing needs your attention')
  expect(summary().querySelector('.attention-bot')?.textContent).toBe('Waiting for a request')
})

test('opens the list, preserves literal steps and reuses plan decisions below the actions', async () => {
  const { append, send } = mount()
  const step = 'npm view @example/site version\n<em>literal text</em>'
  await append(exampleIndex, item({ steps: [step] }), ask, planIndex)
  await click(button('Your attention is needed: 2', summary()))
  expect(document.activeElement?.id).toBe('attention-title')
  expect([...list().querySelectorAll('article')].map(el => el.getAttribute('aria-label'))).toEqual(['Approve the npm release', 'Choose a release time'])
  expect(card().textContent).toContain('npm approval')
  expect(card().textContent).toContain('example/site')
  expect(card().textContent).toContain('The package registry needs an account owner')
  expect(card().textContent).toContain('Publish the package')
  expect(card().textContent).toContain('This disappears automatically when complete.')
  expect(card().querySelector('ol li code')?.textContent).toBe(step)
  expect(card().querySelector('em')).toBeNull()
  expect(card().querySelector('time')?.getAttribute('datetime')).toBe(itemRecord.since)
  const link = card().querySelector('a')!
  expect([link.href, link.target, link.rel, link.textContent]).toEqual([
    'https://example.com/approvals', '_blank', 'noopener noreferrer', 'Open example.com (new tab)',
  ])
  await click(button('Approve and proceed', list()))
  expect(send).toHaveBeenCalledExactlyOnceWith('{"tcPlan":1,"op":"answerTask","id":"choice","choice":"approve"}')
})

test('sends the documented attention bodies, confirms dismissal and waits for the bot', async () => {
  const { append, send } = mount()
  await append(exampleIndex, exampleItem)
  await click(button('Your attention is needed: 1', summary()))
  await click(button('Mark done', card()))
  const [done, dismiss] = commands.split('\n')
  expect(send).toHaveBeenCalledExactlyOnceWith(done)
  expect(button('Mark done', card()).disabled).toBe(true)
  expect(card().querySelector('[role=status]')).toBeTruthy()

  await append(item({ rev: 13 }))
  await click(button('Dismiss', card()))
  expect(dialog().open).toBe(true)
  await click(button('Cancel', dialog()))
  expect(send).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(button('Dismiss', card()))
  await click(button('Dismiss', card()))
  await click(button('Dismiss', dialog()))
  expect(send.mock.calls).toEqual([[done], [dismiss]])
  await append(index({ rev: 14, items: [] }))
  expect(list().querySelector('.attention-item')).toBeNull()
  expect(summary().textContent).toContain('Nothing needs your attention')
})

test('allows a retry after a send failure and closes an outdated confirmation', async () => {
  const { append, send } = mount()
  send.mockRejectedValueOnce(new Error('Inbox unavailable'))
  await append(exampleIndex, exampleItem)
  await click(button('Your attention is needed: 1', summary()))
  await click(button('Mark done', card()))
  expect(list().querySelector('.plan-error[role=status]')).toBeTruthy()
  expect(button('Mark done', card()).disabled).toBe(false)

  await click(button('Dismiss', card()))
  expect(dialog().open).toBe(true)
  await append(item({ rev: 13, title: 'Revised approval' }))
  expect(dialog().open).toBe(false)
  expect(send).toHaveBeenCalledTimes(1)
  await click(button('Mark done', card()))
  expect(send).toHaveBeenCalledTimes(2)
  expect(list().querySelector('.plan-error')).toBeNull()
})

test.each(['shared', 'unavailable', 'demo', 'available'] as const)('handles unavailable answers or sending (%s)', async (access) => {
  const { append, send } = mount(access)
  await append(index({ answers: access !== 'available' }), exampleItem)
  await click(button('Your attention is needed: 1', summary()))
  if (access === 'available') expect(card().querySelector('button')).toBeNull()
  else {
    expect(button('Mark done', card()).disabled).toBe(true)
    expect(button('Dismiss', card()).disabled).toBe(true)
    await click(button('Mark done', card()))
  }
  expect(send).not.toHaveBeenCalled()
})

test('the built-in demo shows example actions and offers a preview without sending', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  act(() => render(<LocaleProvider><App /></LocaleProvider>, document.body))
  await vi.waitFor(() => expect(summary()?.querySelector('button')).toBeTruthy())
  await click(summary().querySelector('button')!)
  expect(list().querySelectorAll('.attention-item')).toHaveLength(2)
  expect(list().querySelectorAll('.plan-ask').length).toBeGreaterThan(0)
  await click(button('Mark done', card()))
  expect(dialog().open).toBe(true)
  expect(dialog().textContent).toContain('Demo actions are for preview only.')
  expect(button('Mark done', dialog())).toBeUndefined()
})
