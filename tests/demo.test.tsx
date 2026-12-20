import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { App } from '../src/app'
import { LocaleProvider } from '../src/lib/i18n'
import { translate } from '../src/lib/i18n/messages'
import { LiveClient } from '../src/live'
import { jsonl } from '../src/demo'
import sample from '../src/sample.jsonl?raw'
import changes from '../src/changes.jsonl?raw'

afterEach(() => {
  const app = document.getElementById('app')
  if (app) render(null, app)
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('renders the demo in three languages and keeps recent event rows across window changes', async () => {
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('livetail-language', 'zh')
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)

  const { events } = jsonl(`${sample}\n${changes}`)
  const total = () => document.querySelector('.rate-panel .panel-top .muted')?.textContent
  const end = Math.max(...events.map(({ at }) => at))
  const countInWindow = (ms: number) => events.filter(({ at }) => at >= end - ms).length
  await vi.waitFor(() => expect(total()).toBe(`事件数：${countInWindow(3_600_000)}`))
  expect(document.querySelector('#panels')?.firstElementChild?.classList.contains('graph-panel')).toBe(true)
  expect(document.querySelector('.request-form')).toBeNull()
  const recent = document.querySelector('.latest tbody')!
  expect(document.querySelector('.possibly-stuck')).not.toBeNull()
  expect(document.querySelector('.stages-panel .bottleneck')).not.toBeNull()
  expect(document.querySelector('.breakdown')?.textContent).toContain('test.assertion')
  expect(document.querySelector('.outcomes-panel .lost-outcome')?.textContent).toBe('1')
  expect(document.querySelector('.outcomes-panel thead')?.textContent).toContain('结束记录缺失')
  expect(document.querySelector('.outcomes-panel')?.querySelectorAll('tbody tr')).toHaveLength(3)
  expect(document.querySelector('.versions-panel')?.textContent).toContain('Run integration checks in parallel')
  const versions = [...document.querySelectorAll('.versions-panel tbody th code')]
  expect(versions.map((version) => version.textContent)).toEqual(['e65a38b', 'd27f4e1', '91ab0cd'])
  expect(versions[1].getAttribute('title')).toHaveLength(40)
  expect(document.querySelector('.versions-panel .version-marks')?.textContent).toContain('promote')
  const segment = document.querySelector<HTMLButtonElement>('.segment')!
  segment.focus()
  await vi.waitFor(() => expect(document.querySelector('.timeline-detail')?.textContent).toBe(segment.getAttribute('aria-label')))
  const marker = document.querySelector<HTMLButtonElement>('.timeline-marker button')!
  marker.focus()
  await vi.waitFor(() => expect(document.querySelector('.timeline-detail')?.textContent).toBe(marker.getAttribute('aria-label')))
  await vi.waitFor(() => expect(document.documentElement.lang).toBe('zh-Hans'))
  expect(localStorage.getItem('tc-livetail:locale')).toBe('zh')
  expect(localStorage.getItem('livetail-language')).toBeNull()
  expect(document.querySelector('#notice')?.textContent).toContain('虚构示例')
  const row = recent.firstElementChild
  const select = document.querySelector<HTMLSelectElement>('#language')!
  for (const [locale, heading, hint] of [
    ['ja', 'イベントストリーム', '架空のサンプル'],
    ['en', 'Event stream', 'Fictional sample'],
  ]) {
    select.value = locale
    select.dispatchEvent(new Event('change'))
    await vi.waitFor(() => {
      expect(document.querySelector('#dashboard h1')?.textContent).toBe(heading)
      expect(document.querySelector('#notice')?.textContent).toContain(hint)
      expect(localStorage.getItem('tc-livetail:locale')).toBe(locale)
      expect(document.documentElement.lang).toBe(locale)
      expect(document.querySelector('.versions-panel h2')?.textContent).toBe(locale === 'ja' ? 'バージョンの歴史' : 'Versions')
    })
  }

  const windowSelect = document.querySelector<HTMLSelectElement>('#window')!
  windowSelect.value = '300000'
  windowSelect.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(total()).toBe(`Events: ${countInWindow(300_000)}`))
  expect(recent.firstElementChild).toBe(row)
  const theme = document.querySelector<HTMLSelectElement>('#theme')!
  theme.value = 'dark'
  theme.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  expect(localStorage.getItem('tc-livetail:theme')).toBe('dark')
})

test.each(['en', 'ja', 'zh'] as const)('keeps the imported log, Demo mode and input after a malformed pairing code (%s)', async (locale) => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('tc-livetail:locale', locale)
  const pair = vi.spyOn(LiveClient.prototype, 'pair').mockImplementation(() => {})
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)

  await vi.waitFor(() => expect(document.querySelector('#notice')?.textContent)
    .toBe(translate(locale, 'demo.demoSample')))
  const file = document.querySelector<HTMLInputElement>('#log-file')!
  const event = { timestamp: new Date().toISOString(), type: 'started', id: 'fixture-job', title: 'Imported fixture job' }
  const transfer = new DataTransfer()
  transfer.items.add(new File([JSON.stringify(event)], 'fixture.jsonl'))
  file.files = transfer.files
  file.dispatchEvent(new Event('change'))
  const latest = () => document.querySelector('.latest tbody')?.textContent
  await vi.waitFor(() => {
    expect(document.querySelector('#notice')?.textContent).toBe('fixture.jsonl')
    expect(latest()).toContain('Imported fixture job')
  })

  document.querySelector<HTMLButtonElement>('#connect')!.click()
  const dialog = document.querySelector<HTMLDialogElement>('#pair-dialog')!
  await vi.waitFor(() => expect(dialog.open).toBe(true))
  const input = dialog.querySelector<HTMLInputElement>('#code')!
  const submit = (code: string) => {
    act(() => {
      input.value = code
      input.dispatchEvent(new Event('input'))
    })
    dialog.querySelector<HTMLFormElement>('#pair-form')!.requestSubmit()
  }
  submit('abc')
  await vi.waitFor(() => expect(dialog.querySelector('#connection-note')?.textContent)
    .toBe(translate(locale, 'status.pairingCodeError')))
  expect(input.value).toBe('abc')
  expect(location.search).toContain('demo')
  expect(document.querySelector('#log-file')).not.toBeNull()
  expect(document.querySelector('#notice')?.textContent).toBe('fixture.jsonl')
  expect(latest()).toContain('Imported fixture job')
  expect(pair).not.toHaveBeenCalled()

  submit('0123-4567-89ab-cdef')
  expect(pair).toHaveBeenCalledExactlyOnceWith('0123-4567-89ab-cdef')
  await vi.waitFor(() => {
    expect(input.value).toBe('')
    expect(location.search).not.toContain('demo')
    expect(document.querySelector('#finding')?.classList.contains('current')).toBe(true)
  })
})

test.each(['en', 'ja', 'zh'] as const)('keeps the current log when a replacement has no valid events (%s)', async (locale) => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('tc-livetail:locale', locale)
  // Browsers expose ondrop, which Preact uses to pick the event name; the test DOM does not.
  Object.defineProperty(HTMLElement.prototype, 'ondrop', { value: null, writable: true, configurable: true })
  onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'ondrop') })
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
  const notice = () => document.querySelector('#notice')?.textContent
  await vi.waitFor(() => expect(notice()).toBe(translate(locale, 'demo.demoSample')))

  const input = document.querySelector<HTMLInputElement>('#log-file')!
  const transferOf = (content: string, name: string) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([content], name))
    return transfer
  }
  const pick = (content: string, name: string) => {
    input.files = transferOf(content, name).files
    input.dispatchEvent(new Event('change'))
  }
  const drop = (content: string, name: string) => {
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: transferOf(content, name) })
    document.querySelector('#drop-zone')!.dispatchEvent(event)
  }
  const valid = JSON.stringify({ timestamp: new Date().toISOString(), type: 'started', id: 'fixture-job', title: 'Imported fixture job' })
  const latest = () => document.querySelector('.latest tbody')?.textContent

  for (const replace of [pick, drop]) {
    for (const content of ['', ' \n\n', '{broken\n[]\nnull']) {
      // A file that mixes valid and invalid lines still loads its valid events.
      replace(`not json\n${valid}`, 'mixed.jsonl')
      await vi.waitFor(() => {
        expect(notice()).toBe(translate(locale, 'demo.invalidLines', { source: 'mixed.jsonl', count: 1 }))
        expect(latest()).toContain('Imported fixture job')
      })
      const row = document.querySelector('.latest tbody tr')

      replace(content, 'wrong.jsonl')
      await vi.waitFor(() => expect(notice()).toBe(translate(locale, 'demo.fileOpenFailed')))
      expect(document.querySelector('.latest tbody tr')).toBe(row)
      expect(latest()).toContain('Imported fixture job')
    }
  }
})

test('opens a retained demo job from the hash and an active row with linked history and safe links', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo#entity=job-012')
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
  const drawer = document.querySelector<HTMLDialogElement>('#entity-detail')!
  await vi.waitFor(() => expect(drawer.open).toBe(true))
  expect(drawer.querySelector('h2')?.textContent).toBe('Review accessibility report')
  expect(drawer.querySelector('.actor-chip')?.textContent).toBe('codex · gpt-6.2-sol · high · job')
  expect(drawer.querySelector('.detail-meta .entity-badge')?.textContent).toBe('Reviewed by a person')
  expect([...drawer.querySelectorAll('.detail-event .type')].map((item) => item.textContent))
    .toEqual(['enqueued', 'started', 'review_ready', 'usage', 'review_submitted'])
  expect(drawer.querySelector('.detail-events li:last-child')?.textContent).toContain('File changes')
  const links = [...drawer.querySelectorAll<HTMLAnchorElement>('.detail-links a')]
  expect(links.map((link) => [link.href, link.target, link.rel, link.textContent])).toEqual([
    ['https://example.com/projects/web/pull/29', '_blank', 'noopener noreferrer', 'example.com/…/pull/29'],
    ['https://example.com/projects/web/reports/accessibility', '_blank', 'noopener noreferrer', 'example.com/…/reports/accessibility'],
  ])
  const raw = drawer.querySelector<HTMLDetailsElement>('.detail-event:last-child details')!
  raw.open = true
  raw.dispatchEvent(new Event('toggle'))
  await vi.waitFor(() => expect(raw.querySelector('pre')?.textContent).toContain('"origin": "owner"'))
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  raw.querySelector('button')!.click()
  await vi.waitFor(() => expect(raw.querySelector('[role="status"]')?.textContent).toBe('JSON copied'))
  expect(JSON.parse(copy.mock.calls[0][0]).pr).toBe('https://example.com/projects/web/pull/29')
  drawer.dispatchEvent(new Event('cancel', { cancelable: true }))
  await vi.waitFor(() => expect(drawer.open).toBe(false))
  expect(location.hash).toBe('')

  const active = document.querySelector<HTMLButtonElement>('.active-panel button[aria-label="Inspect Review accessibility report"]')!
  active.closest('tr')!.click()
  await vi.waitFor(() => expect(drawer.open).toBe(true))
  expect(location.hash).toBe('#entity=job-012')
  drawer.querySelector<HTMLButtonElement>('.dialog-close')!.click()
  await vi.waitFor(() => expect(document.activeElement).toBe(active))
  expect(document.querySelectorAll('.kpi-tile')).toHaveLength(6)
})

test('inspects jobs from the timeline, latest events and grouped panel details', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
  const drawer = document.querySelector<HTMLDialogElement>('#entity-detail')!
  const openFrom = async (selector: string) => {
    document.querySelector<HTMLButtonElement>(selector)!.click()
    await vi.waitFor(() => expect(drawer.open).toBe(true))
    drawer.querySelector<HTMLButtonElement>('.dialog-close')!.click()
    await vi.waitFor(() => expect(drawer.open).toBe(false))
  }
  await vi.waitFor(() => expect(document.querySelector('.timeline-panel .segment')).not.toBeNull())
  await openFrom('.graph-panel .entity-trigger')
  await openFrom('.timeline-panel .segment')
  await openFrom('.latest .linked-event button[data-inspect]')
  for (const panel of ['.outcomes-panel', '.versions-panel']) {
    document.querySelector<HTMLButtonElement>(`${panel} tbody button[aria-expanded=false]`)!.click()
    await vi.waitFor(() => expect(document.querySelector(`${panel} .entity-list`)).not.toBeNull())
    await openFrom(`${panel} .entity-list button[data-inspect]`)
  }
})

test('defaults to the configured window until a stored user choice takes precedence', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('tc-livetail:window', 'invalid')
  document.body.innerHTML = '<div id="app"></div>'
  const root = document.getElementById('app')!
  const mount = () => render(<LocaleProvider><App /></LocaleProvider>, root)
  const select = () => document.querySelector<HTMLSelectElement>('#window')!
  mount()
  await vi.waitFor(() => expect(select().value).toBe('3600000'))
  select().value = '86400000'
  select().dispatchEvent(new Event('change'))
  expect(localStorage.getItem('tc-livetail:window')).toBe('86400000')
  render(null, root)
  mount()
  await vi.waitFor(() => {
    expect(document.querySelector('.versions-panel')).not.toBeNull()
    expect(select().value).toBe('86400000')
  })
})

test('eases a visible counter and snaps immediately when reduced motion is requested', async () => {
  vi.resetModules()
  let reduced = false
  vi.stubGlobal('matchMedia', () => ({ get matches() { return reduced } }))
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frame = callback
    return 1
  })
  document.body.innerHTML = '<div class="current"><section class="panel in-viewport"><strong></strong></section></div>'
  const node = document.querySelector('strong')!
  const { countTo } = await import('../src/motion')
  countTo(node, 100)
  expect(node.textContent).toBe('0')
  frame?.(performance.now() + 75)
  expect(Number(node.textContent)).toBeGreaterThan(0)
  expect(Number(node.textContent)).toBeLessThan(100)
  reduced = true
  countTo(node, 200)
  expect(node.textContent).toBe('200')
})

test('adopts a same-origin mistseed identity and reads its delegation for the proof', async () => {
  const { createDidIdentity, DEFAULT_LEGACY_KEYS, saveDelegation, signDelegation } = await import('@tik-choco/mistseed/identity')
  const leaf = await createDidIdentity()
  const root = await createDidIdentity()
  const delegation = await signDelegation(root, leaf.did)
  localStorage.setItem(DEFAULT_LEGACY_KEYS[0], JSON.stringify(leaf))
  saveDelegation(delegation)

  const { identity } = await import('../src/store')
  const signer = await identity()
  expect(signer.did).toBe(leaf.did)
  expect(await signer.delegation?.()).toEqual(delegation)
  expect(JSON.parse(localStorage.getItem('tc-livetail:did-identity-v1') ?? '{}')).toEqual(leaf)
})

test('moves an existing Livetail mistseed key to the current storage name', async () => {
  vi.resetModules()
  const { createDidIdentity } = await import('@tik-choco/mistseed/identity')
  const previous = await createDidIdentity()
  localStorage.setItem('tc-livetail-did-identity-v1', JSON.stringify(previous))

  const { identity } = await import('../src/store')
  expect((await identity()).did).toBe(previous.did)
  expect(JSON.parse(localStorage.getItem('tc-livetail:did-identity-v1') ?? '{}')).toEqual(previous)
  expect(localStorage.getItem('tc-livetail-did-identity-v1')).toBeNull()
})

test('reprojects retained and buffered live events on view updates and clears them only on a gap', async () => {
  const { Dashboard } = await import('../src/components/Dashboard')
  const { useEvents } = await import('../src/hooks/useEvents')
  const controls: { current?: ReturnType<typeof useEvents> } = {}
  function TestView() {
    controls.current = useEvents(false)
    return <Dashboard {...controls.current.frame} />
  }
  document.body.innerHTML = '<div id="app"></div>'
  render(<TestView />, document.getElementById('app')!)
  const first = { at: Date.now() - 2_000, data: { type: 'enqueued', request: 'job-123', title: 'Build docs' } }
  const next = { at: first.at + 1_000, data: { type: 'started', request: 'job-123', run: 'run-123' } }
  controls.current!.append([first])
  await vi.waitFor(() => expect(document.querySelector('.latest tbody')?.textContent).toContain('Build docs'))

  const view = {
    entity: { id: ['request', 'run'], stages: [{ name: 'building', on: ['started'] }] },
    panels: [
      { kind: 'active', title: 'Open builds', columns: ['label', 'stage'] },
      { kind: 'latest', title: 'Queue events', columns: ['title'], filter: { type: ['enqueued'] } },
    ],
  }
  controls.current!.append([next])
  controls.current!.updateView(view, false)
  await vi.waitFor(() => {
    expect(document.querySelector('.active-panel h2')?.textContent).toBe('Open builds')
    expect(document.querySelector('.active-panel tbody')?.textContent).toContain('Build docsbuilding')
    expect(document.querySelector('.latest tbody')?.textContent).toBe('Build docs')
  })

  controls.current!.updateView(view, true)
  await vi.waitFor(() => {
    expect(document.querySelector('.active-panel tbody')?.textContent).toBe('No jobs in progress.')
    expect(document.querySelector('.latest tbody')?.textContent).toBe('No matching events.')
  })
})

test('publishes replay progress without projecting partial history and completes on an empty batch', async () => {
  const { useEvents } = await import('../src/hooks/useEvents')
  const controls: { current?: ReturnType<typeof useEvents> } = {}
  function TestView() {
    controls.current = useEvents(false)
    return null
  }
  document.body.innerHTML = '<div id="app"></div>'
  render(<TestView />, document.getElementById('app')!)
  const current = () => controls.current!
  const input = (id: string) => ({ at: Date.now() - 1_000, data: { type: 'started', id } })
  current().updateView({}, false, true)
  current().append([input('one'), input('two')])
  await vi.waitFor(() => expect(current().replayCount).toBe(2))
  expect(current().frame.visible).toHaveLength(0)
  current().updateView({ window: '24h' }, false)
  await vi.waitFor(() => expect(current().windowMs).toBe(86_400_000))
  expect(current().replayCount).toBe(2)
  current().append([], true)
  await vi.waitFor(() => {
    expect(current().replayCount).toBeUndefined()
    expect(current().frame.visible).toHaveLength(2)
    expect(current().frame.open).toHaveLength(2)
    expect(current().frame.incoming.size).toBe(0)
  })
  current().append([input('live')])
  await vi.waitFor(() => expect(current().frame.visible).toHaveLength(3))

  current().updateView({}, true, true)
  current().append([input('old-gap')])
  current().updateView({}, true, true)
  current().append([input('retained')])
  current().finishReplay()
  await vi.waitFor(() => {
    expect(current().replayCount).toBeUndefined()
    expect(current().frame.visible.map(({ event }) => event.data.id)).toEqual(['retained'])
  })
})

test('the stages outcome summary omits outcomes with no entities', async () => {
  const { Dashboard } = await import('../src/components/Dashboard')
  const { useEvents } = await import('../src/hooks/useEvents')
  const controls: { current?: ReturnType<typeof useEvents> } = {}
  function TestView() {
    controls.current = useEvents(false)
    return <Dashboard {...controls.current.frame} />
  }
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><TestView /></LocaleProvider>, document.getElementById('app')!)
  const at = Date.now() - 1_000
  controls.current!.updateView({ panels: [{ kind: 'stages' }, { kind: 'outcomes', by: 'group' }] }, false)
  controls.current!.append([
    { at, data: { id: 'one', type: 'started' } },
    { at: at + 1, data: { id: 'one', type: 'finished' } },
  ])
  await vi.waitFor(() => {
    const summary = document.querySelector('.stages-panel .outcome-table tbody')!
    expect(summary.querySelectorAll('tr')).toHaveLength(1)
    expect(summary.textContent).toBe('Succeeded1')
    const outcomes = document.querySelector('.outcomes-panel .outcome-table table')!
    expect(outcomes.querySelector('thead')?.textContent).toBe('groupSucceeded')
    expect(outcomes.querySelector('tbody')?.textContent).toBe('Unspecified1')
  })
})
