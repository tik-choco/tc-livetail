import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistseed/mistai'
import { render } from 'preact'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from '../src/app'
import { LocaleProvider } from '../src/lib/i18n'
import { LiveClient } from '../src/live'
import { Channel, decode, did, encode, object, parseWire, transcript, wireBytes } from '../src/protocol'

const mist = vi.hoisted(() => ({ subscribe: vi.fn(), send: vi.fn() }))
vi.mock('../src/lib/mistNode', () => ({
  acquireRoom: () => ({ release: () => {}, ready: Promise.resolve() }),
  currentNodeId: () => 'test-browser',
  ensureMistNode: async () => ({ sendMessage: mist.send }),
  subscribeRoom: mist.subscribe,
}))
vi.mock('../src/store', () => ({ identity: async () => browser, listPairs: async () => [pair] }))

const from = 'test-host'
const psk = new Uint8Array(32).fill(2)
const signer = (byte: number) => {
  const secret = new Uint8Array(32).fill(byte)
  return {
    publicKey: new Uint8Array(ed25519.getPublicKey(secret)),
    sign: async (input: Uint8Array) => new Uint8Array(ed25519.sign(input, secret)),
  }
}
const browser = signer(3)
const host = signer(4)
const pair = { did: did(host.publicKey), leaf: did(browser.publicKey), expires: 4_000_000_000, secret: encode(psk) }
let client: LiveClient | undefined

afterEach(() => {
  client?.stop()
  client = undefined
  render(null, document.body)
  localStorage.clear()
  vi.useRealTimers()
  vi.clearAllMocks()
})

async function handshake(attempt = 1) {
  await vi.waitFor(() => expect(mist.subscribe).toHaveBeenCalledTimes(attempt))
  const [room, receive] = mist.subscribe.mock.lastCall! as [string, (type: number, peer: string, payload?: Uint8Array) => void]
  let next = mist.send.mock.calls.length
  async function readWire() {
    const index = next++
    await vi.waitFor(() => expect(mist.send.mock.calls[index]).toBeDefined(), { interval: 5 })
    return parseWire(mist.send.mock.calls[index][1])
  }
  receive(EVENT_PEER_CONNECTED, from)
  const hello = await readWire()
  if (hello.t !== 'hello') throw new Error('Expected client hello')
  const key = decode(hello.key, 32)
  const secret = new Uint8Array(32).fill(5)
  const publicKey = new Uint8Array(x25519.getPublicKey(secret))
  const channel = await Channel.derive(new Uint8Array(x25519.getSharedSecret(secret, key)), psk,
    await transcript(room, 'test-browser', from, key, publicKey), 'server')
  receive(EVENT_RAW, from, wireBytes({ t: 'response', key: encode(publicKey), frame: await channel.seal(await channel.proof(host)) }))
  const finish = await readWire()
  if (finish.t !== 'finish') throw new Error('Expected client proof')
  expect(await channel.verify(await channel.open(finish.frame))).toEqual(browser.publicKey)
  async function read() {
    const wire = await readWire()
    if (wire.t !== 'sealed') throw new Error('Expected a sealed record')
    return object(await channel.open(wire.frame))
  }
  expect(await read()).toMatchObject({ t: 'ready' })
  return {
    read,
    emit: async (record: unknown) => receive(EVENT_RAW, from, wireBytes({ t: 'sealed', frame: await channel.seal(record) })),
    disconnect: () => receive(EVENT_PEER_DISCONNECTED, from),
  }
}

const initialView = { t: 'view', stream: 'test-stream', cursor: 0, gap: false, settings: {} }
function connect() {
  const status = vi.fn()
  const events = vi.fn()
  client = new LiveClient({ status, events, check: vi.fn(), paired: vi.fn(), view: vi.fn(), removed: vi.fn() })
  client.connect(pair)
  return { live: client, status, events }
}

test('sends trimmed requests, correlates results between stream records, and reports refusal', async () => {
  const { live, status, events } = connect()
  const wire = await handshake()
  await wire.emit({ t: 'request_result', id: 'unmatched', ok: true })
  await wire.emit({ ...initialView, requests: true })
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  await expect(live.request(' \n  ')).rejects.toThrow('Invalid request text')
  await expect(live.request('🚀'.repeat(4001))).rejects.toThrow('Invalid request text')
  const accepted = live.request(` \n${'🚀'.repeat(4000)} \n`)
  const refused = expect(live.request('another task')).rejects.toThrow('Host rejected request')
  const first = await wire.read()
  const second = await wire.read()
  expect(first).toEqual({ t: 'request', id: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), text: '🚀'.repeat(4000) })
  expect(second).toMatchObject({ t: 'request', text: 'another task' })
  await wire.emit({ t: 'request_result', id: second.id, ok: false })
  await refused
  await wire.emit({ t: 'events', cursor: 1, events: [{ at: 1, data: { id: 'job' } }] })
  expect(await wire.read()).toEqual({ t: 'ack', cursor: 1 })
  expect(events).toHaveBeenCalledWith([{ at: 1, data: { id: 'job' } }], { stream: 'test-stream', cursor: 1 }, false)
  await wire.emit({ t: 'request_result', id: first.id, ok: true })
  await expect(accepted).resolves.toBeUndefined()
  const repeat = live.request('🚀'.repeat(4000))
  const third = await wire.read()
  expect(third.id).not.toBe(first.id)
  await wire.emit({ t: 'request_result', id: third.id, ok: true })
  await repeat
})

test('reuses the same ID after timeout and reconnect, and rejects pending requests on disconnect or stop', async () => {
  vi.useFakeTimers()
  const { live, status } = connect()
  const wire = await handshake()
  await wire.emit({ ...initialView, requests: true })
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  const timeout = expect(live.request('retry me')).rejects.toThrow('Request timed out')
  const first = await wire.read()
  await vi.advanceTimersByTimeAsync(20_000)
  await timeout
  const lost = expect(live.request(' retry me ')).rejects.toThrow('Host disconnected')
  expect(await wire.read()).toEqual(first)
  wire.disconnect()
  await lost
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.reconnecting', 'status.hostDisconnected'))
  await vi.advanceTimersByTimeAsync(1_000)
  const resumed = await handshake(2)
  await resumed.emit({ ...initialView, requests: true })
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  const stopped = expect(live.request('retry me')).rejects.toThrow('Host disconnected')
  expect(await resumed.read()).toEqual(first)
  live.stop()
  await stopped
  await expect(live.request('retry me')).rejects.toThrow('Host does not accept requests')
})

async function mountPaired() {
  history.replaceState(null, '', '/tc-livetail/')
  localStorage.setItem('tc-livetail:locale', 'en')
  render(<LocaleProvider><App /></LocaleProvider>, document.body)
  document.querySelector<HTMLButtonElement>('#connect')!.click()
  const pairButton = () => document.querySelector<HTMLButtonElement>('#pairs .pair-row button')
  await vi.waitFor(() => expect(pairButton()).not.toBeNull())
  pairButton()!.click()
  return handshake()
}

test('requires the initial paired view to advertise requests', async () => {
  const wire = await mountPaired()
  await wire.emit(initialView)
  await wire.emit({ t: 'view_update', settings: {}, requests: true })
  await wire.emit({ t: 'ping' })
  expect(await wire.read()).toEqual({ t: 'pong' })
  expect(document.querySelector('.request-form')).toBeNull()
})

test('keeps failed text, blocks IME and duplicate submissions, and clears after acceptance', async () => {
  const wire = await mountPaired()
  await wire.emit({ ...initialView, requests: true })
  await vi.waitFor(() => expect(document.querySelector('.request-form textarea')).not.toBeNull())
  const textarea = document.querySelector<HTMLTextAreaElement>('.request-form textarea')!
  const form = textarea.form!
  const button = form.querySelector('button')!
  const input = async (value: string) => {
    textarea.value = value
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(textarea.value).toBe(value))
  }
  const enter = (options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })
    textarea.dispatchEvent(event)
    return event.defaultPrevented
  }
  await input('🚀'.repeat(4001))
  await vi.waitFor(() => expect(textarea.getAttribute('aria-invalid')).toBe('true'))
  expect(button.disabled).toBe(true)
  await input('  調べてください  ')
  await vi.waitFor(() => expect(button.disabled).toBe(false))
  expect(enter()).toBe(false)
  textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  expect(enter({ ctrlKey: true })).toBe(false)
  textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  expect(enter({ metaKey: true, isComposing: true })).toBe(false)
  expect(mist.send).toHaveBeenCalledTimes(3)

  expect(enter({ ctrlKey: true })).toBe(true)
  form.dispatchEvent(new Event('submit', { cancelable: true }))
  const first = await wire.read()
  expect(first).toMatchObject({ t: 'request', text: '調べてください' })
  await wire.emit({ t: 'request_result', id: first.id, ok: false })
  await vi.waitFor(() => expect(form.querySelector('[role=status]')?.textContent).toContain('Please try again'))
  expect(textarea.value).toBe('  調べてください  ')
  expect(enter({ metaKey: true })).toBe(true)
  expect(await wire.read()).toEqual(first)
  await wire.emit({ t: 'request_result', id: first.id, ok: true })
  await vi.waitFor(() => expect(form.querySelector('[role=status]')?.textContent).toContain('Request accepted.'))
  expect(textarea.value).toBe('')
})

test('selects the workbench from the paired view and keeps its connection controls', async () => {
  const wire = await mountPaired()
  await wire.emit({ ...initialView, settings: { layout: 'workbench' }, requests: true })
  await vi.waitFor(() => expect(document.querySelector('.wb-requests')).not.toBeNull())
  expect(document.querySelector('#panels')).toBeNull()
  expect(document.querySelector('#connect')).not.toBeNull()
  expect(document.querySelector('#settings')).not.toBeNull()
  expect(document.querySelector('#window')).not.toBeNull()
  expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(false)

  await wire.emit({ t: 'view_update', settings: { layout: 'unknown' } })
  await vi.waitFor(() => expect(document.querySelector('#panels')).not.toBeNull())
  expect(document.querySelector('.workbench')).toBeNull()
})
