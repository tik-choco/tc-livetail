import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const require = createRequire(import.meta.url)
const defaultDashboard = 'http://localhost:5173/tc-livetail/'
const [mode, dashboard = defaultDashboard, image] = process.argv.slice(2)
const bin = process.env.LIVETAIL_BIN ?? fileURLToPath(new URL('../cli/target/debug/livetail', import.meta.url))
const started = performance.now()
let stage = 'Setup'

function begin(next) {
  stage = next
  if (mode === 'share') console.error(stage)
  else console.log(stage)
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

async function readUntil(process, pattern, timeout, from = 0) {
  const deadline = performance.now() + timeout
  while (performance.now() < deadline) {
    const match = pattern.exec(process.output.slice(from))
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

async function launchChromium() {
  begin('Launch headless Chromium')
  const { chromium } = require('playwright-core')
  return chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    timeout: 15_000,
  })
}

async function withBrowser(check) {
  const browser = await launchChromium()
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
      await page.locator('#menu-button').click()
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

      begin('Append a JSONL event and wait for it in workbench History')
      await showHistory(page)
      const event = { timestamp: new Date().toISOString(), type: 'finished', phase: 'import-complete', task: 'sample-import-01', repo: 'example/import' }
      await appendFile(log, JSON.stringify(event) + '\n')
      const recent = page.locator('.wb-records tbody')
      await recent.getByRole('row').filter({ hasText: 'example/import' }).getByText('finished', { exact: true }).waitFor()

      begin('Reload the view while connected and keep streaming')
      const config = join(configHome, 'livetail', 'config.toml')
      const configure = (view) => writeFile(config, `view = '${JSON.stringify(view)}'\n`)
      await configure({ window: '6h', typeField: 'phase', panels: [{ kind: 'latest', columns: ['type', 'id'] }] })
      await page.waitForFunction(() => globalThis.document.querySelector('#window')?.value === '21600000')
      await recent.getByText('import-complete', { exact: true }).waitFor()
      await configure({ panels: true })
      await readUntil(server, /View reload ignored/, 8_000)
      await recent.getByText('import-complete', { exact: true }).waitFor()
      await appendFile(log, JSON.stringify({ ...event, timestamp: new Date().toISOString(), task: 'sample-import-02', phase: 'import-reloaded' }) + '\n')
      await recent.getByText('import-reloaded', { exact: true }).waitFor()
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

// Admission is paced by the host, so allow more time when many viewers join at once.
let shareTimeout = 45_000
const inviteLine = /^(?:Shared invite: )?https?:\/\/[^\s#]+(#share=2(?:\.[\w-]{43}){3})\r?$/m
const connected = 'Shared view connected'
const full = 'The shared viewing room is full'
const shareSecrets = new Set()

function shareOptions(args) {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: {
      viewers: { type: 'string', default: '5' },
      limit: { type: 'string', default: '4' },
      hold: { type: 'string', default: '0' },
      'share-max-connections': { type: 'string' },
      'share-hops': { type: 'string' },
      'browser-share-max-connections': { type: 'string' },
      'browser-share-hops': { type: 'string' },
    },
  })
  assert.ok(positionals.length <= 1, 'Usage: node scripts/smoke.mjs share [dashboard URL] [--viewers N] [--limit K] [--hold S]')
  for (const [option, value] of Object.entries(values)) {
    const min = option === 'hold' || option.endsWith('-hops') ? 0 : 1
    const max = option === 'limit' ? 100 : 0xffff_ffff
    assert.ok(/^\d+$/.test(value) && Number(value) >= min && Number(value) <= max,
      `--${option} must be an integer between ${min} and ${max}`)
  }
  const url = new URL(positionals[0] ?? defaultDashboard)
  assert.ok(['http:', 'https:'].includes(url.protocol), 'Provide an HTTP or HTTPS dashboard URL')
  url.searchParams.set('share-diag', '1')
  const cliArgs = []
  const tuning = { cli: {}, browser: {} }
  for (const [option, key] of [['share-max-connections', 'maxConnectionCount'], ['share-hops', 'hopCount']]) {
    if (values[option] !== undefined) {
      cliArgs.push('--' + option, values[option])
      tuning.cli[key] = Number(values[option])
    }
    if (values['browser-' + option] !== undefined) url.searchParams.set(option, values['browser-' + option])
    const browserValue = url.searchParams.get(option)
    if (browserValue !== null && /^\d+$/.test(browserValue) && Number(browserValue) <= 0xffff_ffff &&
      (key === 'hopCount' || Number(browserValue) > 0)) tuning.browser[key] = Number(browserValue)
  }
  return { url, viewers: Number(values.viewers), limit: Number(values.limit), hold: Number(values.hold), cliArgs, tuning }
}

function shareError(error) {
  let message = String(error?.message ?? error).replace(/(?:#|%23)?share(?:=|%3d)[^\s"'<>]+/gi, '[shared invite hidden]')
  for (const secret of shareSecrets) message = message.replaceAll(secret, '[hidden]')
  return message
}

async function readInvite(process, timeout) {
  const [, invite] = await readUntil(process, inviteLine, timeout)
  for (const secret of invite.split('.').slice(1)) shareSecrets.add(secret)
  return invite
}

function shareStatus(page, text) {
  return page.locator('#status').filter({ hasText: text })
}

async function admissionStatus(page, allowFull = false) {
  const status = shareStatus(page, allowFull
    ? /^(Shared view connected|(?:Reconnecting… · )?The shared viewing room is full)$/
    : /^Shared view connected$/)
  try {
    await status.waitFor()
  } catch (error) {
    const seen = await page.locator('#status').textContent().catch(() => null)
    throw new Error(`${shareError(error)} (last status: ${JSON.stringify(seen)})`, { cause: error })
  }
  const text = await status.textContent()
  return text.endsWith(full) ? full : text
}

async function showHistory(page) {
  await page.getByRole('button', { name: 'History', exact: true }).click()
}

function shareEvent(page, marker) {
  return page.locator('.wb-records tbody').getByRole('cell', { name: marker, exact: true })
}

async function openViewer(browser, url, invite, viewer) {
  viewer.context = await browser.newContext({ locale: 'en-US', reducedMotion: 'reduce' })
  const page = viewer.page = await viewer.context.newPage()
  page.setDefaultTimeout(shareTimeout)
  const link = new URL(url)
  link.hash = invite
  await page.goto(link.href, { waitUntil: 'domcontentloaded' })
  await page.waitForURL((current) => current.hash === '')
  return viewer
}

async function checkViewers(viewers, check) {
  const results = await Promise.allSettled(viewers.map(async (viewer) => {
    try {
      return await check(viewer)
    } catch (error) {
      const message = shareError(error)
      viewer.result.errors.push({ stage, message })
      throw new Error(`Viewer ${viewer.id}: ${message}`, { cause: error })
    }
  }))
  const failed = results.find(({ status }) => status === 'rejected')
  if (failed) throw failed.reason
  return results.map(({ value }) => value)
}

async function sampleViewers(viewers, label) {
  const at = Date.now()
  await Promise.all(viewers.filter(({ closed }) => !closed).map(async ({ page, result }) => {
    try {
      const state = page ? await Promise.race([
        page.evaluate(() => ({
          status: globalThis.document.querySelector('#status')?.textContent ?? null,
          diag: globalThis.__livetailShareDiag?.() ?? null,
        })),
        sleep(5_000, null, { ref: false }),
      ]) : null
      result.samples.push({ at, label, ...state, ...(!state && { error: 'Dashboard sample unavailable' }) })
    } catch (error) {
      result.samples.push({ at, label, error: shareError(error) })
    }
  }))
}

function holdViewers(viewers, startedAt) {
  return viewers.map(({ id, result }) => {
    const sample = result.samples.findLast(({ diag }) => diag)
    const reconnects = []
    for (const { at, status, reason } of sample?.diag.transitions ?? []) {
      if (status === 'status.reconnecting' && reconnects.at(-1)?.durationMs !== null) {
        reconnects.push({ at, reason, durationMs: null })
      }
      if (status === 'status.shareConnected' && reconnects.at(-1)?.durationMs === null) {
        reconnects.at(-1).durationMs = at - reconnects.at(-1).at
      }
    }
    return {
      viewer: id,
      reconnects: reconnects.filter(({ at, durationMs }) => durationMs === null || at + durationMs >= startedAt),
      retries: sample?.diag.retries ?? null,
      terminal: sample?.diag.terminal ?? null,
    }
  })
}

async function waitForViewerCount(server, count, limit, from) {
  await readUntil(server, new RegExp(`^Shared viewers: ${count}/${limit}\\r?$`, 'm'), shareTimeout, from)
}

async function share(result) {
  const { url, viewers, limit, hold, cliArgs, tuning } = shareOptions(process.argv.slice(3))
  shareTimeout = Math.max(shareTimeout, 30_000 + viewers * 3_000)
  result.requestedViewers = viewers
  result.shareLimit = limit
  result.transportOverrides = tuning
  result.viewers = []
  result.hold = { seconds: hold }
  const contexts = []
  let held = []
  const register = (id) => {
    const viewer = { id, result: { viewer: id, samples: [], errors: [] } }
    result.viewers.push(viewer.result)
    contexts.push(viewer)
    return viewer
  }
  let configHome
  let server
  let rotation
  let browser
  let closingBrowser
  let interrupted
  let interruptCleanup
  const abortHold = new AbortController()
  const closeBrowser = () => closingBrowser ??= browser?.close()
  function interrupt(signal) {
    if (interrupted) return
    interrupted = new Error(`Interrupted by ${signal}`)
    abortHold.abort()
    server?.child.kill()
    rotation?.child.kill()
    interruptCleanup = sampleViewers(contexts, 'interrupted').finally(closeBrowser)
    void interruptCleanup.catch(() => {})
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    configHome = await mkdtemp(join(tmpdir(), 'livetail-smoke-'))
    const log = join(configHome, 'events.jsonl')
    await writeFile(log, '')
    if (interrupted) throw interrupted
    const appendEvents = (...markers) => appendFile(log, markers.map((type) =>
      JSON.stringify({ timestamp: new Date().toISOString(), type }) + '\n').join(''))
    const waitForEvents = (viewer, markers) => Promise.all(markers.map((marker) => shareEvent(viewer.page, marker).waitFor()))
    const open = (viewer, link) => openViewer(browser, url, link, viewer)
    const retire = async (viewer) => {
      await sampleViewers([viewer], 'beforeClose')
      await viewer.context.close()
      viewer.closed = true
    }

    begin('Start livetail serve with shared viewing')
    server = cli(['serve', '--file', log, '--share', '--share-limit', String(limit), ...cliArgs], configHome)
    const invite = await readInvite(server, 15_000)
    browser = await launchChromium()
    if (interrupted) throw interrupted

    begin('Open independent viewing contexts and check admission')
    const initial = Array.from({ length: viewers }, (_, index) => register(index + 1))
    await checkViewers(initial, (viewer) => open(viewer, invite))
    result.initialAdmission = await checkViewers(initial, async ({ id, page, result }) => {
      result.initialStatus = await admissionStatus(page, viewers > limit)
      return { viewer: id, status: result.initialStatus }
    })
    await sampleViewers(initial, 'admission')
    const active = initial.filter(({ result }) => result.initialStatus === connected)
    assert.equal(active.length, Math.min(viewers, limit), 'Admitted viewer count')
    assert.equal(result.initialAdmission.filter(({ status }) => status === full).length, Math.max(0, viewers - limit),
      'Viewer count showing the full-room message')
    await checkViewers(initial.filter(({ result }) => result.initialStatus === full), retire)
    await waitForViewerCount(server, active.length, limit)

    held = [...active]
    result.hold.startedAt = Date.now()
    const holdStart = performance.now()
    if (hold > 0) begin(`Monitor shared connections for ${hold} seconds`)
    await sampleViewers(held, 'holdStart')
    assert.ok(held.every(({ result }) => result.samples.at(-1)?.diag), 'Shared diagnostics unavailable in an admitted dashboard')
    for (let offset = 10_000; offset < hold * 1_000; offset += 10_000) {
      await sleep(Math.max(0, holdStart + offset - performance.now()), undefined, { signal: abortHold.signal })
      await sampleViewers(held, 'hold')
    }
    if (hold > 0) {
      await sleep(Math.max(0, holdStart + hold * 1_000 - performance.now()), undefined, { signal: abortHold.signal })
      await sampleViewers(held, 'holdEnd')
    }
    result.hold.endedAt = Date.now()

    begin('Measure final append-to-display latency for all admitted viewers')
    await checkViewers(held, ({ page }) => showHistory(page))
    const marker = 'share-smoke-latency'
    const appendedAt = performance.now()
    await appendEvents(marker)
    const perViewer = await checkViewers(held, async (viewer) => {
      await waitForEvents(viewer, [marker])
      const ms = Math.round(performance.now() - appendedAt)
      viewer.result.finalMarkerMs = ms
      await admissionStatus(viewer.page)
      return { viewer: viewer.id, ms }
    })
    await sampleViewers(held, 'finalMarker')
    result.hold.viewers = holdViewers(held, result.hold.startedAt)
    assert.ok(result.hold.viewers.every(({ terminal }) => terminal === false), 'A viewer stopped retrying before the final marker')
    const sorted = perViewer.map(({ ms }) => ms).sort((a, b) => a - b)
    const percentile = (fraction) => sorted[Math.ceil(fraction * sorted.length) - 1]
    result.latencyMs = { perViewer, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) }

    begin('Append history and verify a late viewer receives it')
    const history = ['share-smoke-history-1', 'share-smoke-history-2', 'share-smoke-history-3']
    await appendEvents(...history)
    await checkViewers(active, (viewer) => waitForEvents(viewer, history))
    if (active.length === limit) {
      const from = server.output.length
      const retired = active.pop()
      await retire(retired)
      await waitForViewerCount(server, active.length, limit, from)
    }
    const late = register('late')
    await checkViewers([late], async () => {
      await open(late, invite)
      await admissionStatus(late.page)
      await showHistory(late.page)
      await waitForEvents(late, [marker, ...history])
    })
    active.push(late)
    result.lateJoin = { viewer: late.id, replayedEvents: history.length + 1 }
    await sampleViewers([late], 'lateJoin')

    begin('Reload the late viewer and verify the seat and catch-up')
    const catchUp = 'share-smoke-reload'
    await appendEvents(catchUp)
    await late.page.reload({ waitUntil: 'domcontentloaded' })
    assert.equal(await admissionStatus(late.page, true), connected, 'Reload should keep the existing seat')
    await showHistory(late.page)
    await waitForEvents(late, [marker, ...history, catchUp])
    assert.equal(new URL(late.page.url()).hash, '', 'The reloaded URL has no invite fragment')
    result.reload = { viewer: late.id, caughtUp: true }
    await sampleViewers([late], 'reload')

    begin('Rotate the room and verify old and new invites')
    await checkViewers(active, ({ page }) => admissionStatus(page))
    if (interrupted) throw interrupted
    const rotatedAt = Date.now()
    rotation = cli(['share', 'rotate'], configHome)
    const newInvite = await readInvite(rotation, 10_000)
    assert.ok(await Promise.race([rotation.closed.then(() => true), sleep(5_000, false, { ref: false })]),
      'livetail share rotate did not exit')
    assert.equal(rotation.code, 0, 'livetail share rotate exit code')
    assert.ok(newInvite !== invite, 'Rotation should replace the invite')
    const stale = register('old-invite')
    const fresh = register('new-invite')
    await checkViewers([stale, fresh], (viewer) => open(viewer, viewer === stale ? invite : newInvite))
    const rotatedMarker = 'share-smoke-after-rotation'
    const rotationStates = await checkViewers([...active, stale, fresh], async ({ page, id }) => {
      if (id === fresh.id) {
        await admissionStatus(page)
        await showHistory(page)
        await appendEvents(rotatedMarker)
        await waitForEvents(fresh, [rotatedMarker])
        return { viewer: id, receivedEvent: true }
      }
      await page.waitForFunction((at) => {
        const end = globalThis.__livetailShareDiag?.().lastEnd
        return end && end.at >= at && ['hostClosed', 'headTimeout', 'presenceTimeout'].includes(end.cause)
      }, rotatedAt, { polling: 250 })
      return { viewer: id, status: await page.locator('#status').textContent() }
    })
    await checkViewers([...active, stale], async ({ page, id }) => {
      assert.equal(await shareEvent(page, rotatedMarker).count(), 0, `Viewer ${id} received an event after rotation`)
      if (id === stale.id) {
        const joined = await page.evaluate(() => globalThis.__livetailShareDiag?.().transitions
          .some(({ status }) => status === 'status.shareConnected'))
        assert.equal(joined, false, 'The old invite admitted a fresh viewer')
      }
    })
    result.rotation = {
      oldViewers: rotationStates.slice(0, active.length),
      oldInviteStatus: rotationStates[active.length].status,
      newInviteReceivedEvent: true,
    }
    result.inviteFragmentsRemoved = true
    assert.ok(!server.exited, 'livetail serve exited unexpectedly')
  } catch (error) {
    for (const child of [server, rotation]) {
      if (child?.output) console.error(shareError(diagnostic(child)))
    }
    throw interrupted ?? error
  } finally {
    if (interruptCleanup) await interruptCleanup.catch(() => {})
    else await sampleViewers(contexts, 'final')
    if (result.hold.startedAt !== undefined && !result.hold.viewers) {
      result.hold.viewers = holdViewers(held, result.hold.startedAt)
    }
    const cleanup = await Promise.allSettled([stop(rotation), stop(server), closeBrowser()])
    if (configHome) cleanup.push(...await Promise.allSettled([rm(configHome, { recursive: true, force: true })]))
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    const errors = cleanup.filter(({ status }) => status === 'rejected').map(({ reason }) => shareError(reason))
    if (errors.length) result.cleanupErrors = errors
    if (server) {
      result.cliViewerCounts = [...server.output.matchAll(/^Shared viewers: (\d+)\/\d+\r?$/gm)].map((match) => Number(match[1]))
      result.cliDiagnostics = [...server.output.matchAll(/^Shared diagnostics: (\{[^\r\n]*\})\r?$/gm)]
        .map((match) => shareError(match[0].trimEnd()))
    }
  }
  if (interrupted) throw interrupted
  assert.ok(!result.cleanupErrors, 'Smoke test cleanup failed')
}

async function demo() {
  const url = new URL(dashboard)
  url.searchParams.set('demo', '')
  await withBrowser(async (page, errors) => {
    begin('Open the workbench demo and check the overview')
    await page.goto(url.href)
    assert.equal(new URL(page.url()).pathname, url.pathname)
    assert.match(await page.title(), /^(?:\(\d+\) )?Livetail$/)
    await page.locator('#status').filter({ hasText: /^Demo mode$/ }).waitFor()
    await page.getByRole('heading', { name: 'Workbench', exact: true }).waitFor()
    await page.locator('.wb-task-node').first().waitFor()
    assert.equal(await page.locator('.wb-kpi').count(), 7)
    assert.equal(await page.locator('vite-error-overlay').count(), 0)

    begin('Open the attention list and preview dismissal with the keyboard')
    const attention = page.getByRole('button', { name: 'Your attention is needed: 4', exact: true })
    await attention.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('heading', { name: 'What needs your attention', exact: true }).waitFor()
    await page.getByRole('heading', { name: 'Waiting for your decision', exact: true }).waitFor()
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true }).first()
    await dismiss.focus()
    await page.keyboard.press('Enter')
    const confirmation = page.getByRole('dialog', { name: 'Dismiss this action?' })
    await confirmation.getByText('Demo actions are for preview only.').waitFor()
    await page.keyboard.press('Escape')
    await confirmation.waitFor({ state: 'hidden' })
    assert.equal(await dismiss.evaluate((element) => element === globalThis.document.activeElement), true)
    await page.getByRole('button', { name: 'Progress', exact: true }).click()

    begin('Open a demo task with the keyboard and check focus restoration')
    const title = '画面共有の再生タイミングを調整'
    const task = page.locator('.wb-task-row').filter({ hasText: title })
    await task.focus()
    await page.keyboard.press('Space')
    await page.locator('.wb-task-view h2').filter({ hasText: title }).waitFor()
    await page.locator('.wb-chat-tabs [aria-selected="true"][title="example/screen-share"]').waitFor()
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    const trigger = page.locator('.wb-task-node[title^="' + title + '"]')
    await trigger.focus()
    await page.keyboard.press('Space')
    const detail = page.getByRole('dialog', { name: title })
    await detail.waitFor()
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate((element) => element === globalThis.document.activeElement), true)

    begin('Open History and check keyboard scrolling at a narrow viewport')
    await showHistory(page)
    const recent = page.getByRole('region', { name: 'Recent events', exact: true })
    await recent.getByRole('cell', { name: 'example/screen-share', exact: true }).first().waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await recent.focus()
    assert.ok(await recent.evaluate((element) => element.scrollWidth > element.clientWidth))
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => {
      const element = globalThis.document.activeElement
      return element?.getAttribute('aria-label') === 'Recent events' && element.scrollLeft > 0
    })
    await page.setViewportSize({ width: 1440, height: 1000 })

    begin('Open a task from the history timeline')
    await page.getByRole('region', { name: 'Repository timeline' }).locator('.wb-segment').first().click()
    await page.locator('.wb-detail').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.wb-detail').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    const screenshot = resolve(image ?? join(tmpdir(), 'livetail-demo.png'))
    await mkdir(dirname(screenshot), { recursive: true })
    await page.screenshot({ path: screenshot, fullPage: true })
    begin('Check the theme, language and mistl pairing controls')
    await page.locator('#menu-button').click()
    await page.locator('#settings').click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('heading', { name: 'Pair with mistl' }).waitFor()
    await settings.getByLabel('Theme').selectOption('dark')
    await page.locator('html[data-theme="dark"]').waitFor()
    await settings.getByLabel('Language').selectOption('ja')
    await page.locator('html[lang="ja"]').waitFor()
    await page.locator('#settings-dialog').getByRole('button', { name: '閉じる' }).click()
    await page.getByRole('heading', { name: '進行', exact: true }).waitFor()
    assert.deepEqual(errors, [], 'Browser console errors')
    console.log(`Screenshot saved to ${screenshot}`)
  })
}

if (mode === 'share') {
  const result = { mode, ok: false, relay: 'mistlib default Nostr relays' }
  try {
    await share(result)
    result.ok = true
  } catch (error) {
    result.failedStage = stage
    result.error = shareError(error)
    process.exitCode = 1
  }
  result.elapsedMs = Math.round(performance.now() - started)
  console.log(JSON.stringify(result, null, 2))
} else {
  try {
    if (mode === 'live') await live()
    else if (mode === 'demo') await demo()
    else throw new Error('Usage: node scripts/smoke.mjs live|demo|share [dashboard URL] [mode options]')
    console.log(`Passed in ${((performance.now() - started) / 1000).toFixed(2)} s`)
  } catch (error) {
    console.error(`Failed during "${stage}" after ${((performance.now() - started) / 1000).toFixed(2)} s`)
    console.error(error.message)
    process.exitCode = 1
  }
}
