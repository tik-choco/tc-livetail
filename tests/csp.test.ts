// @vitest-environment node
import { build, type Rollup } from 'vite'
import { expect, test } from 'vitest'

test('the built page sets a content security policy before any script and has no inline script', async () => {
  const { output } = await build({ logLevel: 'silent', build: { write: false } }) as Rollup.RollupOutput
  const page = output.find((file) => file.fileName === 'index.html')
  const html = page?.type === 'asset' ? String(page.source) : ''
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)
  // Vite escapes quotes in attribute values.
  expect(policy?.[1].replaceAll('&#39;', "'").split('; ')).toEqual([
    "script-src 'self' 'wasm-unsafe-eval'",
    "object-src 'none'",
    "base-uri 'none'",
    'worker-src blob:',
  ])
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)]
  expect(scripts.length).toBeGreaterThan(0)
  expect(scripts[0].index).toBeGreaterThan(policy!.index)
  for (const [tag] of scripts) expect(tag).toContain(' src="')
}, 60_000)
