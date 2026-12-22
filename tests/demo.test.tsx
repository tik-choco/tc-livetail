import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { App } from '../src/app'
import { LocaleProvider } from '../src/lib/i18n'
import { translate } from '../src/lib/i18n/messages'
import { LiveClient } from '../src/live'

afterEach(() => {
  const app = document.getElementById('app')
  if (app) render(null, app)
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('renders the workbench demo in three languages and preserves language, window, and theme preferences', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo&layout=standard')
  localStorage.setItem('livetail-language', 'zh')
  localStorage.setItem('tc-livetail:theme', 'light')
  vi.stubGlobal('matchMedia', vi.fn(() => Object.assign(new EventTarget(), { matches: true })))
  document.body.innerHTML = '<div id="app"></div>'
  const root = document.getElementById('app')!
  const mount = () => render(<LocaleProvider><App /></LocaleProvider>, root)
  mount()

  await vi.waitFor(() => expect(document.querySelector('.wb-task-node')).not.toBeNull())
  expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(true)
  expect(document.querySelector('#notice')).toBeNull()
  await vi.waitFor(() => expect(document.documentElement.lang).toBe('zh-Hans'))
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  expect(localStorage.getItem('tc-livetail:locale')).toBe('zh')
  expect(localStorage.getItem('livetail-language')).toBeNull()
  document.querySelector<HTMLButtonElement>('#settings')!.click()
  const select = document.querySelector<HTMLSelectElement>('#language')!
  for (const locale of ['ja', 'en'] as const) {
    select.value = locale
    select.dispatchEvent(new Event('change'))
    await vi.waitFor(() => {
      expect(document.querySelector('.workbench h1')?.textContent).toBe(translate(locale, 'workbench.title'))
      expect(document.querySelector('#status')?.textContent).toBe(translate(locale, 'app.demoMode'))
      expect(localStorage.getItem('tc-livetail:locale')).toBe(locale)
      expect(document.documentElement.lang).toBe(locale)
    })
  }

  document.querySelector<HTMLButtonElement>('.wb-views button[aria-label="History"]')!.click()
  const rows = () => document.querySelectorAll('.wb-records tbody tr')
  await vi.waitFor(() => expect(rows()).toHaveLength(30))
  const latest = rows()[0].textContent
  const windowSelect = document.querySelector<HTMLSelectElement>('#window')!
  windowSelect.value = '300000'
  windowSelect.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(rows().length).toBeLessThan(30))
  expect(rows()[0].textContent).toBe(latest)

  const theme = document.querySelector<HTMLSelectElement>('#theme')!
  theme.value = 'light'
  theme.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
  expect(localStorage.getItem('tc-livetail:workbench-theme')).toBe('light')
  render(null, root)
  mount()
  await vi.waitFor(() => expect(document.querySelector('.workbench')?.getAttribute('data-theme')).toBe('light'))
})

test.each(['en', 'ja', 'zh'] as const)('keeps the imported log, Demo mode and input after a malformed pairing code (%s)', async (locale) => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('tc-livetail:locale', locale)
  const pair = vi.spyOn(LiveClient.prototype, 'pair').mockImplementation(() => {})
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)

  await vi.waitFor(() => expect(document.querySelector('.wb-task-node')).not.toBeNull())
  const file = document.querySelector<HTMLInputElement>('#log-file')!
  const event = { timestamp: new Date().toISOString(), type: 'started', task: 'fixture-job', name: 'Imported fixture job' }
  const transfer = new DataTransfer()
  transfer.items.add(new File([JSON.stringify(event)], 'fixture.jsonl'))
  file.files = transfer.files
  file.dispatchEvent(new Event('change'))
  const task = () => document.querySelector('.wb-task-row')?.textContent
  await vi.waitFor(() => {
    expect(document.querySelector('#notice')?.textContent).toBe('fixture.jsonl')
    expect(task()).toContain('Imported fixture job')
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
  expect(task()).toContain('Imported fixture job')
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
  await vi.waitFor(() => expect(document.querySelector('.wb-task-node')).not.toBeNull())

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
  const valid = JSON.stringify({ timestamp: new Date().toISOString(), type: 'started', task: 'fixture-job', name: 'Imported fixture job' })
  const task = () => document.querySelector('.wb-task-row')?.textContent

  for (const replace of [pick, drop]) {
    for (const content of ['', ' \n\n', '{broken\n[]\nnull']) {
      // A file that mixes valid and invalid lines still loads its valid events.
      replace(`not json\n${valid}`, 'mixed.jsonl')
      await vi.waitFor(() => {
        expect(notice()).toBe(translate(locale, 'demo.invalidLines', { source: 'mixed.jsonl', count: 1 }))
        expect(task()).toContain('Imported fixture job')
      })
      const row = document.querySelector('.wb-task-row')

      replace(content, 'wrong.jsonl')
      await vi.waitFor(() => expect(notice()).toBe(translate(locale, 'demo.fileOpenFailed')))
      expect(document.querySelector('.wb-task-row')).toBe(row)
      expect(task()).toContain('Imported fixture job')
    }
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
  await vi.waitFor(() => expect(select().value).toBe('86400000'))
  select().value = '3600000'
  select().dispatchEvent(new Event('change'))
  expect(localStorage.getItem('tc-livetail:window')).toBe('3600000')
  render(null, root)
  mount()
  await vi.waitFor(() => {
    expect(document.querySelector('.wb-task-node')).not.toBeNull()
    expect(select().value).toBe('3600000')
  })
})

test('adopts a same-origin mistseed identity and reads its delegation for the proof', async () => {
  vi.resetModules()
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
  const { useEvents } = await import('../src/hooks/useEvents')
  const controls: { current?: ReturnType<typeof useEvents> } = {}
  function TestView() {
    controls.current = useEvents(false)
    return null
  }
  document.body.innerHTML = '<div id="app"></div>'
  render(<TestView />, document.getElementById('app')!)
  const frame = () => controls.current!.frame
  const first = { at: Date.now() - 2_000, data: { type: 'enqueued', request: 'job-123', title: 'Build docs' } }
  const next = { at: first.at + 1_000, data: { type: 'started', request: 'job-123', run: 'run-123' } }
  controls.current!.append([first])
  await vi.waitFor(() => expect(frame().visible.map(({ event }) => event)).toEqual([first]))
  expect(frame().open).toHaveLength(0)

  const view = {
    entity: { id: ['request', 'run'], label: 'title', stages: [{ name: 'building', on: ['started'] }] },
    panels: [{ kind: 'latest', filter: { type: ['enqueued'] } }],
  }
  controls.current!.append([next])
  controls.current!.updateView(view, false)
  await vi.waitFor(() => {
    expect(frame().visible.map(({ event }) => event)).toEqual([first, next])
    expect(frame().open).toHaveLength(1)
    expect(frame().open[0]).toMatchObject({ id: 'job-123', label: 'Build docs', current: { stage: 'building' } })
    expect(frame().model.findEntity('run-123')).toBe(frame().open[0])
  })

  controls.current!.updateView(view, true)
  await vi.waitFor(() => {
    expect(frame().open).toHaveLength(0)
    expect(frame().visible).toHaveLength(0)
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
  const input = (id: string) => ({ at: Date.now() - 1_000, data: { type: 'started', task: id } })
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
    expect(current().frame.visible.map(({ event }) => event.data.task)).toEqual(['retained'])
  })
})

test('auto theme follows system changes live, manual choices persist and the menu works on both pages', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('tc-livetail:locale', 'en')
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => media)
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
  const theme = () => document.querySelector<HTMLButtonElement>('.wb-theme')!
  const mode = () => document.querySelector<HTMLSelectElement>('#theme')!.value
  await vi.waitFor(() => expect(document.querySelector('.wb-task-node')).not.toBeNull())
  expect(theme().title).toContain('Auto')
  expect(mode()).toBe('auto')
  expect(document.documentElement.dataset.theme).toBe('light')
  media.matches = true
  media.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  theme().click()
  await vi.waitFor(() => expect(mode()).toBe('dark'))
  media.matches = false
  media.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(localStorage.getItem('tc-livetail:workbench-theme')).toBe('dark'))
  expect(document.documentElement.dataset.theme).toBe('dark')
  theme().click()
  await vi.waitFor(() => expect(mode()).toBe('light'))
  theme().click()
  await vi.waitFor(() => expect(mode()).toBe('auto'))
  const menu = () => document.querySelector<HTMLButtonElement>('#menu-button')!
  menu().click()
  await vi.waitFor(() => expect(menu().getAttribute('aria-expanded')).toBe('true'))
  document.querySelector<HTMLButtonElement>('#connect')!.focus()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('#menu-panel')!.hidden).toBe(true))
  expect(document.activeElement).toBe(menu())
  document.querySelector<HTMLButtonElement>('.wb-workbench-nav button:nth-child(2)')!.click()
  await vi.waitFor(() => expect(document.querySelector('.plan-header #menu-button')).not.toBeNull())
  menu().click()
  await vi.waitFor(() => expect(menu().getAttribute('aria-expanded')).toBe('true'))
  for (const id of ['mode-link', 'window', 'connect', 'settings', 'load', 'log-file']) {
    expect(document.querySelectorAll(`#menu-panel #${id}`)).toHaveLength(1)
  }
  expect(document.querySelector('.plan-header #status')?.textContent).toBe('Demo mode')
  document.body.click()
  await vi.waitFor(() => expect(menu().getAttribute('aria-expanded')).toBe('false'))
})

test('shows the applied plan and earlier suggestions in the same read-only demo chat', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo&screen=plan')
  localStorage.setItem('tc-livetail:locale', 'ja')
  vi.stubGlobal('matchMedia', vi.fn(() => Object.assign(new EventTarget(), { matches: true })))
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)

  const chat = () => document.querySelector<HTMLElement>('#plan-discussion')!
  await vi.waitFor(() => {
    expect(chat().hidden).toBe(false)
    expect(chat().querySelector('.plan-proposal h3')?.textContent).toBe('計画に登録しました')
  })
  expect(chat().textContent).toContain('初回フレームの計測ログ')
  expect(document.querySelectorAll('.roadmap section[role="dialog"]')).toHaveLength(1)
  chat().querySelector<HTMLButtonElement>('.talk-legacy')!.click()
  await vi.waitFor(() => {
    expect(chat().textContent).toContain('画面共有の KR を見直して')
    expect(chat().querySelector<HTMLButtonElement>('button[aria-label="提案を反映"]')?.disabled).toBe(true)
  })
  expect(chat().querySelector('textarea')).toBeNull()
})
