import { afterEach, expect, test, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { App } from '../src/app'
import { LocaleProvider } from '../src/lib/i18n'
import { translate } from '../src/lib/i18n/messages'
import type { Locale } from '../src/lib/i18n/types'
import type { LiveClient } from '../src/live'

type Callbacks = ConstructorParameters<typeof LiveClient>[0]
const clients = vi.hoisted(() => [] as Callbacks[])

// Record the callbacks the app gives the client, so each test can drive connection states without a network.
vi.mock('../src/live', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/live')>()
  class RecordingLiveClient extends actual.LiveClient {
    constructor(callbacks: Callbacks) {
      super(callbacks)
      clients.push(callbacks)
    }
    override connect() {}
  }
  return { ...actual, LiveClient: RecordingLiveClient }
})

afterEach(() => {
  const app = document.getElementById('app')
  if (app) render(null, app)
  document.body.replaceChildren()
  localStorage.clear()
  clients.length = 0
})

function mount(locale: Locale) {
  localStorage.setItem('tc-livetail:locale', locale)
  history.replaceState(null, '', '/tc-livetail/')
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
  const callbacks = clients.at(-1)
  if (!callbacks) throw new Error('The live client was not created')
  return callbacks
}

function visibleStatuses() {
  return [...document.querySelectorAll('.wb-header [role=status]:not([hidden])')]
    .filter((element) => element.textContent)
    .map((element) => element.textContent)
}

function retained(title: string) {
  return { at: Date.now() - 1_000, data: { type: 'started', task: 'job-1', name: title } }
}

test.each(['en', 'ja', 'zh'] as const)('shows one status while a saved host connects with an empty dashboard (%s)', async (locale) => {
  const callbacks = mount(locale)
  const header = document.querySelector('#status')

  const connecting = translate(locale, 'status.connectingHost')
  act(() => callbacks.status('status.connectingHost'))
  await vi.waitFor(() => expect(visibleStatuses()).toEqual([connecting]))
  expect(document.querySelectorAll('.workbench:not([hidden])')).toHaveLength(1)
  expect(document.querySelector('#status')).toBe(header)
  expect(header?.getAttribute('role')).toBe('status')
  expect(header?.getAttribute('aria-live')).toBe('polite')

  const reconnecting = translate(locale, 'status.reconnecting', { reason: translate(locale, 'status.hostUnresponsive') })
  act(() => callbacks.status('status.reconnecting', 'status.hostUnresponsive'))
  await vi.waitFor(() => expect(visibleStatuses()).toEqual([reconnecting]))
  expect(document.querySelector('#status')).toBe(header)

  act(() => callbacks.events([retained('Retained job')], { stream: 'retained', cursor: 1 }, false))
  await vi.waitFor(() => expect(document.querySelector('.wb-task-row')?.textContent).toContain('Retained job'))
  expect(visibleStatuses()).toEqual([reconnecting])
  expect(document.querySelector('#status')?.classList.contains('status')).toBe(true)
  expect(document.querySelector('#status')).toBe(header)

  const connected = translate(locale, 'status.connected')
  act(() => callbacks.status('status.connected'))
  await vi.waitFor(() => expect(visibleStatuses()).toEqual([connected]))
  expect(document.querySelector('#status')?.classList.contains('online')).toBe(true)
  expect(document.querySelector('#status')).toBe(header)
  expect(header?.getAttribute('aria-live')).toBe('polite')
})

test.each(['en', 'ja', 'zh'] as const)('keeps the header status when a saved host connects with retained events (%s)', async (locale) => {
  const callbacks = mount(locale)
  act(() => callbacks.events([retained('Retained job')], { stream: 'retained', cursor: 1 }, false))
  await vi.waitFor(() => expect(document.querySelector('.wb-task-row')?.textContent).toContain('Retained job'))

  const connecting = translate(locale, 'status.connectingHost')
  act(() => callbacks.status('status.connectingHost'))
  await vi.waitFor(() => expect(visibleStatuses()).toEqual([connecting]))
  expect(document.querySelector('#status')?.classList.contains('status')).toBe(true)
  expect(document.querySelector('.wb-task-row')?.textContent).toContain('Retained job')
})
