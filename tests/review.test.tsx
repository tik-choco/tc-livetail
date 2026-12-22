import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import contract from '../docs/bot-contract.md?raw'
import { EntityModel, type TimedEvent } from '../src/entities'
import { EventSeries } from '../src/event-series'
import { settingsFrom } from '../src/view'
import { ActivityStore } from '../src/workbench/activity'
import { workbenchData } from '../src/workbench/data'
import { Review } from '../src/workbench/review/Review'
import { sampleReview } from '../src/workbench/review/demo'
import { pagesUrl, parseReview, previewCommand, previewUrl, sandboxFor } from '../src/workbench/review/record'
import type { ScreenProps } from '../src/workbench/screens'

const now = Date.parse('2026-12-22T00:00:00Z')
const repo = 'acme/site'
const review = { ...sampleReview, repo, task: 'r1' }

function screen(input?: unknown, task = 'r1') {
  const settings = settingsFrom({})
  const model = new EntityModel(settings)
  const series = new EventSeries<TimedEvent>(row => row.at)
  const activity = new ActivityStore()
  const data = [
    ...['started', 'publishing', 'done'].map(type => ({ task, type, repo, name: 'Publish home', model: 'model-a' })),
    { type: 'step', task, repo, step: { id: 't', kind: 'test', state: 'failed' } },
    { type: 'step', task, repo, step: { id: 's', kind: 'search', state: 'failed' } },
    ...(input ? [{ type: 'review', review: input }] : []),
  ]
  const visible = data.map((d, i) => {
    const at = now - 100 + i
    const event = { at, data: { ...d, at: new Date(at).toISOString() } }
    activity.append([event])
    return { at, event }
  })
  visible.forEach(row => series.add(row))
  model.append(visible)
  const frame = { settings, model, start: now - 1000, end: now, visible, open: [], series }
  const tasks = new Map(workbenchData(frame, model.closed.between(0, now)).tasks.map(t => [t.runId, t]))
  return { frame, tasks, activity, now, send: vi.fn(async () => {}), access: 'available', theme: 'dark',
    preview: false, showTask: vi.fn(), openChat: vi.fn() } satisfies ScreenProps
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
async function click(selector: string) {
  await act(async () => { find(selector).click() })
}
function type(selector: string, value: string) {
  act(() => {
    const input = find(selector) as HTMLInputElement
    input.value = value
    input.dispatchEvent(new Event('input'))
  })
}
afterEach(() => { render(null, document.body); localStorage.clear() })

test('URL restrictions and same-origin isolation include sibling Pages projects', () => {
  const url = pagesUrl('acme/site')!
  expect(url).toBe('https://acme.github.io/site/')
  expect(sandboxFor(url, 'https://acme.github.io')).not.toContain('allow-same-origin')
  expect(sandboxFor(url, 'https://other.github.io')).toContain('allow-same-origin')
  expect(previewUrl('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173/')
  expect(previewUrl('http://localhost')).toBe('http://localhost/')
  for (const bad of ['//site', 'https://a:b@host', 'http://localhost.site', 'http://127.1', 'http://[::1]',
    'http://example.com', 'data:text/html,hi', 'javascript:void(0)', 'https:\\bad']) expect(previewUrl(bad)).toBeUndefined()
})

test('review snapshots are bounded, reject unsafe previews and gate commands', () => {
  const example = JSON.parse(contract.split('```json\n')[1].split('```')[0])
  expect(parseReview(example.review)).toEqual(example.review)
  expect(parseReview(review)).toEqual(review)
  for (const bad of [null, [], { ...review, rev: 0 }, { ...review, checklist: Array(33).fill('x') },
    { ...review, preview: { running: true, url: 'http://bad' } }, { ...review, task: '../a' },
    { ...review, flows: [{ name: 'a', steps: [{ name: 'b', state: 'failed', thumbnail: 'https://track.invalid' }] }] },
    { ...review, commands: ['release'] }]) expect(parseReview(bad)).toBeUndefined()
  expect(previewCommand({ ...review, commands: ['start'] })).toBeUndefined()
  expect(previewCommand(review)).toBe('{"tcReview":1,"op":"stop","repo":"acme/site","rev":1}')
})

test('without repositories there is no preview, placeholder task or release action', () => {
  render(<Review {...screen()} tasks={new Map()} />, document.body)
  expect(document.body.textContent).toContain('No repositories recorded')
  expect(find('button')).toBeNull()
  expect(find('iframe')).toBeNull()
})

test('real steps, no fabricated E2E or automatic loads, requests use repo routing', async () => {
  const props = screen()
  render(<Review {...props} />, document.body)
  expect(document.body.textContent).toContain('1 failed checks')
  expect(document.body.textContent).not.toContain('a41f9')
  expect(find('.rv-flow')).toBeNull()
  expect(find('iframe')).toBeNull()
  await click('.rv-switch button:nth-child(2)')
  expect((find('input[type=url]') as HTMLInputElement).value).toBe('https://acme.github.io/site/')
  expect(find('iframe')).toBeNull()
  expect(find('.rv-toolbar a').getAttribute('rel')).toBe('noopener noreferrer')
  await click('.rv-totals button')
  expect(props.send).toHaveBeenCalledWith('[repo: acme/site]\nRun the tests for this repository and report the results.')
  await click('.wb-release > button')
  expect(props.send).toHaveBeenCalledTimes(1)
  await click('.wb-release .dialog-actions .wb-approve')
  expect(props.send).toHaveBeenCalledWith('[repo: acme/site]\nPlease merge develop into main and deploy.')
})

test('checks persist and reset on the next run, only outstanding items are sent with notes and valid files', async () => {
  const props = screen(review)
  render(<Review {...props} attachments={{ max_bytes: 8, max_files: 1 }} />, document.body)
  await click('.rv-item input')
  await click('.rv-failure button')
  expect(props.send).toHaveBeenCalledWith(expect.stringContaining('Please fix this E2E test failure.'))
  type('.rv-notes textarea', 'Verify rendering')
  const file = new File(['hello'], 'hello.txt')
  const picker = find('input[type=file]')
  Object.defineProperty(picker, 'files', { value: [file], configurable: true })
  act(() => { picker.dispatchEvent(new Event('change')) })
  await click('.rv-actions > button:nth-child(2)')
  expect(props.send).toHaveBeenCalledWith('[repo: acme/site]\nPlease address the following feedback.\n- ' +
    review.checklist!.slice(1).join('\n- ') + '\nVerify rendering', [file])
  render(null, document.body)
  render(<Review {...props} />, document.body)
  expect((find('.rv-item input') as HTMLInputElement).checked).toBe(true)
  render(<Review {...screen({ ...review, task: 'r2' }, 'r2')} />, document.body)
  expect((find('.rv-item input') as HTMLInputElement).checked).toBe(false)
})

test('the attach button stays visible with a reason when the host cannot receive files', () => {
  render(<Review {...screen()} attachments={undefined} />, document.body)
  const attach = find('.rv-actions button:first-child') as HTMLButtonElement
  expect(attach.disabled).toBe(true)
  expect(attach.title).not.toBe(attach.getAttribute('aria-label'))
  expect(find('.rv-notes [role=status]').textContent).toContain(attach.title)
})

test('a later snapshot preserves notes and selected files, preview control waits for the bot', async () => {
  const limits = { max_bytes: 3, max_files: 1 }
  render(<Review {...screen()} attachments={limits} />, document.body)
  type('.rv-notes textarea', 'Keep these notes')
  const file = new File(['ok'], 'note.txt')
  const picker = find('input[type=file]')
  function pick(files: File[]) {
    Object.defineProperty(picker, 'files', { value: files, configurable: true })
    act(() => { picker.dispatchEvent(new Event('change')) })
  }
  pick([new File(['long'], 'big.txt')])
  expect(find('.rv-notes [role=alert]').textContent).toContain('3 B')
  pick([file])
  pick([file])
  expect(find('.rv-notes [role=alert]').textContent).toContain('1 file')
  const next = screen(review)
  render(<Review {...next} attachments={limits} />, document.body)
  expect((find('.rv-notes textarea') as HTMLTextAreaElement).value).toBe('Keep these notes')
  expect(find('.request-file').textContent).toContain('note.txt')
  expect(find('.rv-item')).not.toBeNull()
  await click('.rv-toolbar button:first-child')
  expect(next.send).toHaveBeenCalledWith(previewCommand(review))
  expect((find('.rv-toolbar button:first-child') as HTMLButtonElement).disabled).toBe(true)
  render(<Review {...screen({ ...review, rev: 2, preview: { running: false } })} />, document.body)
  expect(find('.rv-toolbar button:first-child').textContent).toContain('Start')
})

test('opening is explicit for saved addresses and the iframe isolates the dashboard origin', async () => {
  const { settings } = (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM
  const before = settings.disableIframePageLoading
  settings.disableIframePageLoading = true
  try {
    const props = screen()
    render(<Review {...props} />, document.body)
    const url = location.origin + '/another-app/'
    expect((find('input[type=url]') as HTMLInputElement).value).toBe(pagesUrl(repo))
    expect(find('iframe')).toBeNull()
    await click('.rv-switch button:first-child')
    const start = find('.rv-toolbar button:first-child') as HTMLButtonElement
    expect(start.disabled).toBe(true)
    expect(start.title).toContain('requires bot support')
    type('input[type=url]', url)
    await click('.rv-toolbar button[type=submit]')
    const frame = find('iframe') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(frame.referrerPolicy).toBe('no-referrer')
    expect(frame.src).toBe(url)
    await click('.rv-switch button:nth-child(2)')
    expect(find('iframe')).toBeNull()
    expect((find('input[type=url]') as HTMLInputElement).value).toBe(pagesUrl(repo))
    render(null, document.body)
    render(<Review {...props} />, document.body)
    expect((find('input[type=url]') as HTMLInputElement).value).toBe(url)
    expect(find('iframe')).toBeNull()
  } finally {
    settings.disableIframePageLoading = before
  }
})
