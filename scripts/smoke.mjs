import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const [mode, dashboard = 'http://localhost:5173/tc-livetail/', image] = process.argv.slice(2)
const bin = process.env.LIVETAIL_BIN ?? fileURLToPath(new URL('../cli/target/debug/livetail', import.meta.url))
const started = performance.now()
let stage = 'Setup'

function begin(next) {
  stage = next
  console.log(stage)
}

function cli(args, configHome) {
  const child = spawn(bin, args, {
    env: { ...process.env, XDG_CONFIG_HOME: configHome },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const result = { child, output: '', exited: false }
  child.stdin.on('error', () => {})
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => { result.output += chunk })
  }
  result.closed = new Promise((done) => {
    child.once('error', (error) => { result.output += error.message })
    child.once('close', (code, signal) => {
      result.exited = true
      result.code = code
      result.signal = signal
      done()
    })
  })
  return result
}

function diagnostic(process) {
  return process.output.replace(/Pairing code: [^ ]+/g, 'Pairing code: [hidden]').trim()
}

async function readUntil(process, pattern, timeout) {
  const deadline = performance.now() + timeout
  while (performance.now() < deadline) {
    const match = pattern.exec(process.output)
    if (match) return match
    if (process.exited) {
      throw new Error(`CLI exited (${process.signal ?? process.code})`)
    }
    await sleep(50)
  }
  throw new Error('Timed out waiting for CLI output')
}

async function stop(process) {
  if (!process || process.exited) return
  process.child.kill()
  const stopped = await Promise.race([process.closed.then(() => true), sleep(2_000, false, { ref: false })])
  if (!stopped) {
    process.child.kill('SIGKILL')
    await process.closed
  }
}

async function withBrowser(check) {
  begin('Launch headless Chromium')
  const { chromium } = require('playwright-core')
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    timeout: 15_000,
  })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } })
    page.setDefaultTimeout(15_000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await check(page, errors)
  } finally {
    await browser.close()
  }
}

async function live() {
  const configHome = await mkdtemp(join(tmpdir(), 'livetail-smoke-'))
  let server
  let pair
  try {
    const log = join(configHome, 'events.jsonl')
    await writeFile(log, '')

    begin('Start livetail serve')
    server = cli(['serve', '--file', log], configHome)
    const [, did] = await readUntil(server, /Livetail ready as (did:key:z\w+)\r?\n/, 15_000)

    await withBrowser(async (page) => {
      begin('Open the dashboard')
      await page.goto(dashboard)
      await page.locator('#connect').click()

      begin('Find the host and compare the pairing details')
      pair = cli(['pair'], configHome)
      const [, code] = await readUntil(pair, /Pairing code: ([A-Z0-9-]{19}) /, 15_000)
      await page.locator('#code').fill(code)
      await page.getByRole('button', { name: 'Find host' }).click()
      const [, browserFingerprint, hostFingerprint, confirmation] = await readUntil(pair,
        /Browser fingerprint: ([a-f0-9]{64})\r?\nHost fingerprint: ([a-f0-9]{64})\r?\nConfirmation: (\d{6})\r?\n/,
        125_000)
      await page.locator('#verification').waitFor({ state: 'visible' })
      await page.locator('#browser-fingerprint').filter({ hasText: /^[a-f0-9]{64}$/ }).waitFor()
      assert.equal(await page.locator('#browser-fingerprint').textContent(), browserFingerprint)
      assert.equal(await page.locator('#fingerprint').textContent(), hostFingerprint)
      assert.equal(await page.locator('#sas').textContent(), confirmation)
      assert.equal(await page.locator('#host-did').textContent(), did)
      await page.locator('#approve').click()
      pair.child.stdin.end('y\n')
      await readUntil(pair, /\bPaired\r?\n/, 15_000)

      begin('Connect in the private room')
      await page.locator('#status').filter({ hasText: /^Connected$/ }).waitFor({ timeout: 120_000 })

      begin('Append a JSONL event and wait for it in Latest events')
      const marker = 'sample-import-01'
      const event = { timestamp: new Date().toISOString(), type: 'finished', id: marker, service: 'import' }
      await appendFile(log, JSON.stringify(event) + '\n')
      await page.locator('#panels .latest tbody').getByText(JSON.stringify(event), { exact: true }).waitFor()
      await page.getByRole('heading', { name: 'Latest events', exact: true }).waitFor()

      begin('Reload the view while connected and keep streaming')
      const config = join(configHome, 'livetail', 'config.toml')
      const configure = (view) => writeFile(config, `view = '${JSON.stringify(view)}'\n`)
      await configure({ panels: [{ kind: 'latest', title: 'Recent pipeline events', columns: ['type', 'id'] }] })
      await page.getByRole('heading', { name: 'Recent pipeline events', exact: true }).waitFor()
      const recent = page.locator('#panels .latest tbody')
      await recent.getByText(marker, { exact: true }).waitFor()
      await configure({ panels: true })
      await readUntil(server, /View reload ignored/, 8_000)
      await page.getByRole('heading', { name: 'Recent pipeline events', exact: true }).waitFor()
      const nextId = 'sample-import-02'
      await appendFile(log, JSON.stringify({ ...event, timestamp: new Date().toISOString(), id: nextId }) + '\n')
      await recent.getByText(nextId, { exact: true }).waitFor()
      await page.locator('#status').filter({ hasText: /^Connected$/ }).waitFor()
    })
  } catch (error) {
    for (const process of [server, pair]) {
      const output = process && diagnostic(process)
      if (output) console.error(output)
    }
    throw error
  } finally {
    await Promise.all([stop(pair), stop(server)])
    await rm(configHome, { recursive: true, force: true })
  }
}

async function demo() {
  const url = new URL(dashboard)
  url.searchParams.set('demo', '')
  await withBrowser(async (page, errors) => {
    begin('Open demo mode and check the sample panels')
    await page.goto(url.href)
    await page.locator('#status').filter({ hasText: /^Demo mode$/ }).waitFor()
    await page.locator('#notice').filter({ hasText: /Fictional sample/ }).waitFor()
    const panels = [
      ['Now running', 'tbody .possibly-stuck'],
      ['Pipeline KPIs', '.kpi-tile strong'],
      ['Where time goes', 'tbody .bottleneck'],
      ['Job timeline', '.segment'],
      ['Outcomes', 'tbody .lost-outcome'],
      ['Versions', '.version-marks'],
      ['Event rate', '[role="img"]'],
      ['Breakdown', '.breakdown .meter'],
      ['Tokens by tool', '.breakdown .meter'],
      ['Token usage over time', '[role="img"]'],
      ['Latest events', 'tbody tr td code'],
    ]
    for (const [heading, content] of panels) {
      const panel = page.locator('#panels .panel').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })
      await panel.locator(content).first().waitFor({ state: 'visible' })
    }
    const revisions = page.locator('.versions-panel tbody th code')
    assert.deepEqual(await revisions.allTextContents(), ['e65a38b', 'd27f4e1', '91ab0cd'])
    assert.equal((await revisions.nth(1).getAttribute('title')).length, 40)
    assert.equal(await page.locator('.outcomes-panel').first().locator('tbody tr').count(), 3)
    assert.equal(await page.locator('.kpi-tile').count(), 6)
    begin('Open a job from the active table and check its links and keyboard focus')
    const trigger = page.locator('.active-panel').getByRole('button', { name: 'Inspect Review accessibility report' })
    await trigger.focus()
    await page.keyboard.press('Space')
    const drawer = page.getByRole('dialog', { name: 'Review accessibility report' })
    await drawer.waitFor({ state: 'visible' })
    const pr = drawer.locator('.detail-links').getByRole('link', { name: 'example.com/…/pull/29' })
    assert.equal(await pr.getAttribute('href'), 'https://example.com/projects/web/pull/29')
    assert.equal(await pr.getAttribute('target'), '_blank')
    assert.equal(await pr.getAttribute('rel'), 'noopener noreferrer')
    assert.equal(await pr.evaluate((element) => globalThis.getComputedStyle(element).textDecorationLine), 'none')
    await drawer.getByRole('button', { name: 'Close', exact: true }).focus()
    await page.keyboard.press('Shift+Tab')
    assert.equal(await page.locator(':focus').textContent(), 'Raw JSON')
    await page.keyboard.press('Tab')
    assert.equal(await page.locator(':focus').getAttribute('aria-label'), 'Close')
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate((element) => element === globalThis.document.activeElement), true)
    begin('Check keyboard scrolling in the tables at a narrow viewport')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('link', { name: 'Open the sample job' }).click()
    await page.reload()
    await drawer.waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).hash, '#entity=job-012')
    assert.equal(Math.round((await drawer.boundingBox()).width), await page.locator('html').evaluate((element) => element.clientWidth))
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'hidden' })
    for (const name of ['Latest events', 'Now running']) {
      const region = page.getByRole('region', { name, exact: true })
      await region.focus()
      assert.ok(await region.evaluate((element) => element.scrollWidth > element.clientWidth))
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction((label) => {
        const element = globalThis.document.activeElement
        return element?.getAttribute('aria-label') === label && element.scrollLeft > 0
      }, name)
    }
    const badge = page.locator('.latest tbody .type').first()
    assert.equal(await badge.evaluate((element) => globalThis.getComputedStyle(element).whiteSpace), 'nowrap')
    assert.ok(await page.locator('.latest tbody code[title]').first().getAttribute('title'))
    await page.setViewportSize({ width: 1440, height: 1000 })
    begin('Focus a timeline segment and check its details')
    const segment = page.locator('.timeline-panel .segment').first()
    await segment.focus()
    await page.locator('.timeline-detail').filter({ hasText: await segment.getAttribute('aria-label') }).waitFor()
    const marker = page.locator('.timeline-marker button').first()
    await marker.focus()
    await page.locator('.timeline-detail').filter({ hasText: await marker.getAttribute('aria-label') }).waitFor()
    const rollback = page.locator('.versions-panel .has-mark-note').first()
    await rollback.focus()
    await rollback.locator('.version-mark-note').waitFor({ state: 'visible' })
    const screenshot = resolve(image ?? join(tmpdir(), 'livetail-demo.png'))
    await mkdir(dirname(screenshot), { recursive: true })
    await page.screenshot({ path: screenshot, fullPage: true })
    begin('Check the theme, language and mistl pairing controls')
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('heading', { name: 'Pair with mistl' }).waitFor()
    await settings.getByLabel('Theme').selectOption('dark')
    await page.locator('html[data-theme="dark"]').waitFor()
    await settings.getByLabel('Language').selectOption('ja')
    await page.locator('html[lang="ja"]').waitFor()
    await page.getByRole('button', { name: '閉じる' }).click()
    await page.getByRole('heading', { name: 'バージョンの歴史', exact: true }).waitFor()
    assert.deepEqual(errors, [], 'Browser console errors')
    console.log(`Screenshot saved to ${screenshot}`)
  })
}

try {
  if (mode === 'live') await live()
  else if (mode === 'demo') await demo()
  else throw new Error('Usage: node scripts/smoke.mjs live|demo [dashboard URL] [demo screenshot path]')
  console.log(`Passed in ${((performance.now() - started) / 1000).toFixed(2)} s`)
} catch (error) {
  console.error(`Failed during "${stage}" after ${((performance.now() - started) / 1000).toFixed(2)} s`)
  console.error(error.message)
  process.exitCode = 1
}
