import { afterEach, expect, test, vi } from 'vitest'
import { render } from 'preact'

afterEach(() => {
  const app = document.getElementById('app')
  if (app) render(null, app)
  document.body.replaceChildren()
  localStorage.clear()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function open(layout: string, dark: boolean) {
  vi.resetModules()
  vi.stubEnv('VITE_DEFAULT_LAYOUT', layout)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: dark && query.includes('dark'), media: query, addEventListener() {}, removeEventListener() {},
  }))
  history.replaceState(null, '', '/tc-livetail/')
  document.body.innerHTML = '<div id="app"></div>'
  const [{ App }, { LocaleProvider }] = await Promise.all([import('../src/app'), import('../src/lib/i18n')])
  render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
  await vi.waitFor(() => expect(document.querySelector('#connect')).not.toBeNull())
}

test('a workbench build opens the workbench before any host settings arrive and follows the system theme', async () => {
  // 汎用の画面が保存した配色は引き継がない。
  localStorage.setItem('tc-livetail:theme', 'light')
  await open('workbench', true)
  expect(document.querySelector('.workbench')).not.toBeNull()
  expect(document.querySelector('#panels')).toBeNull()
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
})

test('other builds keep the generic dashboard and light default', async () => {
  await open('', true)
  expect(document.querySelector('.workbench')).toBeNull()
  expect(document.querySelector('#panels')).not.toBeNull()
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
})
