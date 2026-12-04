import { afterEach, expect, test, vi } from 'vitest'
import { render } from 'preact'
import { App } from '../src/app'
import { LocaleProvider } from '../src/lib/i18n'
import { jsonl } from '../src/demo'
import sample from '../src/sample.jsonl?raw'

afterEach(() => {
  const app = document.getElementById('app')
  if (app) render(null, app)
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('renders the demo in three languages and keeps chart and event nodes across window changes', async () => {
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('livetail-language', 'zh')
  document.body.innerHTML = '<div id="app"></div>'
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)

  const { events } = jsonl(sample)
  const recent = document.querySelector('.latest tbody')!
  const bar = document.querySelector('.bars span')!
  const total = document.querySelector('.panel-top .muted')!
  await vi.waitFor(() => expect(total.textContent).toBe(`事件数：${events.length}`))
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
    })
  }

  const windowSelect = document.querySelector<HTMLSelectElement>('#window')!
  windowSelect.value = '300000'
  windowSelect.dispatchEvent(new Event('change'))
  const end = Math.max(...events.map(({ at }) => at))
  const count = events.filter(({ at }) => at >= end - 300_000).length
  await vi.waitFor(() => expect(total.textContent).toBe(`Events: ${count}`))
  expect(document.querySelector('.bars span')).toBe(bar)
  expect(recent.firstElementChild).toBe(row)
  const theme = document.querySelector<HTMLSelectElement>('#theme')!
  theme.value = 'dark'
  theme.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  expect(localStorage.getItem('tc-livetail:theme')).toBe('dark')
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
