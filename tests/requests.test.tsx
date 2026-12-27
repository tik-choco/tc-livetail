import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistseed/mistai'
import { render } from 'preact'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { App } from '../src/app'
import { conversationEntries, discordPrefix } from '../src/workbench/activity'
import { LocaleProvider } from '../src/lib/i18n'
import { LiveClient } from '../src/live'
import { Channel, decode, did, encode, hybrid, object, parseWire, transcript, wireBytes } from '../src/protocol'

const mist = vi.hoisted(() => ({ subscribe: vi.fn(), send: vi.fn() }))
vi.mock('../src/lib/mistNode', () => ({
  acquireRoom: () => ({ release: () => {}, ready: Promise.resolve() }),
  currentNodeId: () => 'test-browser',
  ensureMistNode: async () => ({ sendMessage: mist.send }),
  subscribeRoom: mist.subscribe,
}))
const store = vi.hoisted(() => ({ suite: undefined as string | undefined, pinSuite: vi.fn(), listPairs: vi.fn() }))
vi.mock('../src/store', () => ({
  identity: async () => browser, pinSuite: store.pinSuite,
  listPairs: async () => (await store.listPairs()) ?? [{ ...pair, suite: store.suite }],
}))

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
  store.suite = undefined
  render(null, document.body)
  localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function handshake(attempt = 1, original = false) {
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
  const offered = original ? undefined : decode(hello.kem?.key)
  const kem = offered && ml_kem768.encapsulate(offered)
  const channel = await Channel.derive(new Uint8Array(x25519.getSharedSecret(secret, key)), psk,
    await transcript(room, 'test-browser', from, key, publicKey, kem && { key: offered, ciphertext: kem.cipherText }), 'server', kem?.sharedSecret)
  const proof = await channel.proof(host)
  // An original host does not know the field.
  if (original) delete proof.suites
  receive(EVENT_RAW, from, wireBytes({
    t: 'response', key: encode(publicKey), ...(kem && { kem: { suite: hybrid, ciphertext: encode(kem.cipherText) } }), frame: await channel.seal(proof),
  }))
  const finish = await readWire()
  if (finish.t !== 'finish') throw new Error('Expected client proof')
  const remote = object(await channel.open(finish.frame))
  expect(remote.suites).toEqual([hybrid])
  expect(await channel.verify(original ? { ...remote, suites: undefined } : remote)).toEqual(browser.publicKey)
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

test('saves the hybrid suite of an existing pair once and keeps the pair on an original host', async () => {
  const { status } = connect()
  const old = await handshake(1, true)
  await old.emit(initialView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  expect(store.pinSuite).not.toHaveBeenCalled()
  client!.connect(pair)
  await handshake(2)
  expect(store.pinSuite).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ did: pair.did, secret: pair.secret }), hybrid)
})

test('refuses an original host for a pair with a saved suite, including from a stale copy', async () => {
  store.suite = hybrid
  connect()
  await expect(handshake(1, true)).rejects.toThrow()
  expect(mist.send).toHaveBeenCalledOnce()
  client!.connect(pair)
  await handshake(2)
  expect(store.pinSuite).not.toHaveBeenCalled()
})

test('refuses an original host on reconnect after another tab saved a suite', async () => {
  vi.useFakeTimers()
  const { status } = connect()
  const old = await handshake(1, true)
  await old.emit(initialView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  old.disconnect()
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.reconnecting', 'status.hostDisconnected'))
  const sent = mist.send.mock.calls.length
  // The other tab saves the suite after this attempt has started and sent its hello.
  mist.send.mockImplementationOnce(() => { store.suite = hybrid })
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(handshake(2, true)).rejects.toThrow()
  expect(store.suite).toBe(hybrid)
  expect(mist.send).toHaveBeenCalledTimes(sent + 1)
  expect(status.mock.calls.filter(([key]) => key === 'status.connected')).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(32_000 + 2_000)
  const current = await handshake(3)
  await current.emit(initialView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
})

test('does not accept an original host if the saved suite cannot be read', async () => {
  const { status } = connect()
  mist.send.mockImplementationOnce(() => { store.listPairs.mockRejectedValueOnce(new Error('storage failed')) })
  await expect(handshake(1, true)).rejects.toThrow()
  expect(mist.send).toHaveBeenCalledOnce()
  expect(status).toHaveBeenLastCalledWith('status.reconnecting', expect.any(String))
})

test('does not send application data if the suite cannot be saved', async () => {
  store.pinSuite.mockRejectedValueOnce(new Error('storage failed'))
  const { status } = connect()
  await expect(handshake()).rejects.toThrow()
  expect(mist.send).toHaveBeenCalledOnce()
  expect(status).toHaveBeenLastCalledWith('status.reconnecting', expect.any(String))
})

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
  // happy-dom lacks the drag properties Preact uses to recognize native event names.
  for (const key of ['ondrop', 'ondragover', 'ondragleave']) {
    if (key in HTMLElement.prototype) continue
    Object.defineProperty(HTMLElement.prototype, key, { value: null, writable: true, configurable: true })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, key) })
  }
  history.replaceState(null, '', '/tc-livetail/')
  localStorage.setItem('tc-livetail:locale', 'en')
  render(<LocaleProvider><App /></LocaleProvider>, document.body)
  document.querySelector<HTMLButtonElement>('#menu-button')!.click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('#menu-panel')?.hidden).toBe(false))
  document.querySelector<HTMLButtonElement>('#connect')!.click()
  const pairButton = () => document.querySelector<HTMLButtonElement>('#pairs .pair-row button')
  await vi.waitFor(() => expect(pairButton()).not.toBeNull())
  pairButton()!.click()
  const wire = await handshake()
  document.querySelector<HTMLButtonElement>('.wb-chat-toggle')!.click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('#wb-chat')?.hidden).toBe(false))
  return wire
}

test('requires the initial paired view to advertise requests', async () => {
  const wire = await mountPaired()
  await wire.emit(initialView)
  await wire.emit({ t: 'view_update', settings: {}, requests: true })
  await wire.emit({ t: 'ping' })
  expect(await wire.read()).toEqual({ t: 'pong' })
  expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(true)
  expect(document.querySelector('#request-reason')?.textContent).toBe('This connection does not accept requests.')
})

test('keeps failed text, blocks IME and duplicate submissions, and clears after acceptance', async () => {
  const wire = await mountPaired()
  await wire.emit({ ...initialView, requests: true })
  await vi.waitFor(() => expect(document.querySelector('.request-form textarea')).not.toBeNull())
  const textarea = document.querySelector<HTMLTextAreaElement>('.request-form textarea')!
  const form = textarea.form!
  const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!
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
  await vi.waitFor(() => expect(form.querySelector('#request-limit')?.textContent).toContain('2 parts'))
  await vi.waitFor(() => expect(button.disabled).toBe(false))
  await input('🚀'.repeat(30001))
  await vi.waitFor(() => expect(textarea.getAttribute('aria-invalid')).toBe('true'))
  expect(button.disabled).toBe(true)
  await input('  調べてください  ')
  await vi.waitFor(() => expect(button.disabled).toBe(false))
  expect(enter({ shiftKey: true })).toBe(false)
  expect(enter({ altKey: true })).toBe(false)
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

test('keeps workbench controls when paired views include legacy settings', async () => {
  const wire = await mountPaired()
  const workbench = document.querySelector('.workbench')
  expect(workbench).not.toBeNull()
  await wire.emit({ ...initialView, settings: { layout: 'standard', panels: [{ kind: 'latest' }] }, requests: true })
  await vi.waitFor(() => expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(false))
  expect(document.querySelector('.workbench')).toBe(workbench)
  expect(document.querySelector('#connect')).not.toBeNull()
  expect(document.querySelector('#settings')).not.toBeNull()

  await wire.emit({ t: 'view_update', settings: { layout: 'unknown', panels: [], window: '6h' } })
  await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('#window')?.value).toBe('21600000'))
  expect(document.querySelector('.workbench')).toBe(workbench)
  expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(false)
})

const chunkBytes = 11_264
const attachments = { max_bytes: 25 * 1024 * 1024, max_files: 10 }
const uploadView = { ...initialView, requests: true, attachments }

test('resumes at a byte offset, limits the window to eight, and interleaves stream replies', async () => {
  const { live, status } = connect()
  const wire = await handshake()
  await wire.emit(uploadView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  expect(live.attachments).toEqual(attachments)
  const bytes = Uint8Array.from({ length: 9 * chunkBytes + 13 }, (_, i) => i % 256)
  const file = new File([bytes], 'archive.zip', { type: 'application/zip' })
  const progress = vi.fn()
  const upload = live.request('inspect', [file], progress)
  const start = await wire.read()
  expect(start).toMatchObject({ t: 'upload', size: file.size, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })
  const id = start.id
  const base = 7
  await wire.emit({ t: 'upload_state', id, ok: true, offset: base })
  async function chunk(index: number) {
    const offset = base + index * chunkBytes
    const record = await wire.read()
    expect(record).toMatchObject({ t: 'chunk', offset, id })
    expect(record.data).toEqual(encode(bytes.slice(offset, offset + chunkBytes)))
  }
  for (let i = 0; i < 8; i++) await chunk(i)
  await wire.emit({ t: 'ping' })
  expect(await wire.read()).toEqual({ t: 'pong' })
  await wire.emit({ t: 'chunk_ack', id, offset: base + chunkBytes })
  await chunk(8)
  await wire.emit({ t: 'events', cursor: 1, events: [] })
  expect(await wire.read()).toEqual({ t: 'ack', cursor: 1 })
  for (let i = 2; i <= 9; i++) {
    await wire.emit({ t: 'chunk_ack', id, offset: base + i * chunkBytes })
  }
  await chunk(9)
  await wire.emit({ t: 'upload_state', id, ok: true, offset: bytes.length })
  const request = await wire.read()
  expect(request).toMatchObject({
    t: 'request', text: 'inspect',
    files: [{ sha256: start.sha256, size: bytes.length, type: 'application/zip', name: 'archive.zip' }],
  })
  expect(progress).toHaveBeenLastCalledWith(100)
  await wire.emit({ t: 'request_result', id: request.id, ok: true })
  await upload
})

test('reconnects once mid-upload, reuses the digest and skips previously completed files', async () => {
  vi.useFakeTimers()
  const { live, status } = connect()
  const wire = await handshake()
  await wire.emit(uploadView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  const file = new File(['abc'], 'text.txt')
  const slice = vi.spyOn(file, 'slice')
  const upload = live.request('read', [new File([], 'empty'), file])
  const empty = await wire.read()
  expect(empty.size).toBe(0)
  await wire.emit({ t: 'upload_state', id: empty.id, ok: true, offset: 0 })
  const start = await wire.read()
  expect(start.sha256).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  await wire.emit({ t: 'upload_state', id: start.id, ok: true, offset: 0 })
  expect(await wire.read()).toEqual({ t: 'chunk', id: start.id, offset: 0, data: 'YWJj' })
  wire.disconnect()
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.reconnecting', 'status.hostDisconnected'))
  await vi.advanceTimersByTimeAsync(1_000)
  const resumed = await handshake(2)
  await resumed.emit(uploadView)
  const first = await resumed.read()
  expect(first.sha256).toBe(empty.sha256)
  await resumed.emit({ t: 'upload_state', id: first.id, ok: true, offset: 0 })
  const second = await resumed.read()
  expect(second.sha256).toBe(start.sha256)
  await resumed.emit({ t: 'upload_state', id: second.id, ok: true, offset: 2 })
  expect(await resumed.read()).toEqual({ t: 'chunk', id: second.id, offset: 2, data: 'Yw' })
  expect(slice).toHaveBeenCalledTimes(3)
  await resumed.emit({ t: 'upload_state', id: second.id, ok: true, offset: 3 })
  const request = await resumed.read()
  expect(request.t).toBe('request')
  await resumed.emit({ t: 'request_result', id: request.id, ok: true })
  await upload
})

test('requires initial limits, enforces them before reading, and hashes large blobs in slices for dedupe', async () => {
  const { live, status } = connect()
  const wire = await handshake()
  await wire.emit({ ...initialView, requests: true })
  await wire.emit({ t: 'view_update', settings: {}, attachments })
  await wire.emit({ t: 'ping' })
  expect(await wire.read()).toEqual({ t: 'pong' })
  const file = new File([new Uint8Array(1024 ** 2 + 9)], 'big')
  const slice = vi.spyOn(file, 'slice')
  await expect(live.request('test', [file])).rejects.toThrow()
  await expect(live.upload(file, vi.fn())).rejects.toThrow()
  expect(live.attachments).toBeUndefined()
  live.connect(pair)
  const enabled = await handshake(2)
  await enabled.emit({ ...uploadView, attachments: { max_bytes: file.size, max_files: 1 } })
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  await expect(live.request('test', [file, file])).rejects.toThrow()
  await expect(live.request('test', [new File([file, 'x'], 'bigger')])).rejects.toThrow()
  expect(slice).not.toHaveBeenCalled()
  const upload = live.upload(file, vi.fn())
  const start = await enabled.read()
  expect(start.t).toBe('upload')
  await enabled.emit({ t: 'upload_state', id: start.id, ok: true, offset: file.size })
  await expect(upload).resolves.toEqual(start.sha256)
  expect(slice).toHaveBeenCalledTimes(2)
  await enabled.emit({ t: 'ping' })
  expect(await enabled.read()).toEqual({ t: 'pong' })
})

test('refreshes upload timeouts on acks, rejects invalid offsets, and keeps the stream usable', async () => {
  vi.useFakeTimers()
  const { live, status } = connect()
  const wire = await handshake()
  await wire.emit(uploadView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  const blob = new Blob([new Uint8Array(chunkBytes + 1)])
  const failed = expect(live.upload(blob, vi.fn())).rejects.toThrow('Invalid upload acknowledgment')
  const { id } = await wire.read()
  await wire.emit({ t: 'upload_state', id, ok: true, offset: 0 })
  await wire.read()
  await wire.read()
  await vi.advanceTimersByTimeAsync(12_000)
  await wire.emit({ t: 'chunk_ack', id, offset: chunkBytes })
  await wire.emit({ t: 'ping' })
  expect(await wire.read()).toEqual({ t: 'pong' })
  await vi.advanceTimersByTimeAsync(10_000)
  await wire.emit({ t: 'upload_state', id, ok: true, offset: chunkBytes })
  await failed
  const timeout = expect(live.upload(blob, vi.fn())).rejects.toThrow('Upload timed out')
  await wire.read()
  await wire.emit({ t: 'ping' })
  expect(await wire.read()).toEqual({ t: 'pong' })
  await vi.advanceTimersByTimeAsync(20_000)
  await timeout
  expect(status).toHaveBeenLastCalledWith('status.connected')
})

function fileEvent(target: HTMLElement, type: 'paste' | 'dragover' | 'drop', ...files: File[]) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { files, types: ['Files'] } })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

test('pastes, drops and picks files, sends nonempty fallback text, then shows chips in local history', async () => {
  const wire = await mountPaired()
  await wire.emit(uploadView)
  await vi.waitFor(() => expect(document.querySelector('.request-attach[aria-disabled="false"]')).not.toBeNull())
  const form = document.querySelector<HTMLFormElement>('.wb-compose')!
  const textarea = form.querySelector('textarea')!
  const picker = form.querySelector<HTMLInputElement>('input[type=file]')!
  const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!
  const chips = () => form.querySelectorAll('.request-file')
  const image = new File(['abc'], 'a.png', { type: 'image/png' })
  const zip = new File(['xyz'], 'b.zip', { type: 'application/zip' })
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  expect(fileEvent(textarea, 'paste')).toBe(false)
  expect(fileEvent(textarea, 'paste', image)).toBe(true)
  await vi.waitFor(() => expect(form.querySelector('img')?.src).toMatch(/^blob:/))
  const url = form.querySelector('img')!.src
  expect(chips()[0].textContent).toContain('3 B')
  const panel = document.querySelector<HTMLElement>('.wb-requests')!
  const thread = panel.querySelector<HTMLElement>('.wb-thread')!
  expect(fileEvent(thread, 'dragover', zip)).toBe(true)
  await vi.waitFor(() => expect(panel.hasAttribute('data-dropping')).toBe(true))
  expect(fileEvent(thread, 'drop', zip)).toBe(true)
  await vi.waitFor(() => expect(chips()).toHaveLength(2))
  expect(panel.hasAttribute('data-dropping')).toBe(false)
  chips()[0].querySelector('button')!.click()
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith(url))
  expect(chips()).toHaveLength(1)
  const click = vi.spyOn(picker, 'click')
  form.querySelector<HTMLButtonElement>('.request-attach')!.click()
  expect(click).toHaveBeenCalledOnce()
  expect(picker.multiple).toBe(true)
  Object.defineProperty(picker, 'files', { value: [image] })
  picker.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(chips()).toHaveLength(2))
  expect(textarea.value).toBe('')
  expect(button.disabled).toBe(false)
  button.click()
  const first = await wire.read()
  expect(first.t).toBe('upload')
  await wire.emit({ t: 'upload_state', id: first.id, ok: true, offset: 3 })
  const second = await wire.read()
  await vi.waitFor(() => expect(form.textContent).toContain('50%'))
  expect(button.disabled).toBe(true)
  await wire.emit({ t: 'upload_state', id: second.id, ok: true, offset: 3 })
  const request = await wire.read()
  expect(request).toMatchObject({ t: 'request', text: '📎 b.zip, a.png', files: [
    { name: 'b.zip', type: 'application/zip', size: 3, sha256: first.sha256 },
    { name: 'a.png', type: 'image/png', size: 3, sha256: second.sha256 },
  ] })
  await wire.emit({ t: 'request_result', id: request.id, ok: true })
  await vi.waitFor(() => expect(document.querySelector('.wb-message img')?.getAttribute('src')).toMatch(/^blob:/))
  expect(document.querySelectorAll('.wb-message .request-file')).toHaveLength(2)
  expect(chips()).toHaveLength(0)
  const sent = document.querySelector<HTMLImageElement>('.wb-message img')!.src
  document.querySelector<HTMLButtonElement>('.wb-message .request-image')!.click()
  await vi.waitFor(() => expect(document.querySelector<HTMLDialogElement>('#request-image-dialog')?.open).toBe(true))
  expect(document.querySelector('#request-image-dialog img')?.getAttribute('alt')).toBe('a.png')
  document.querySelector<HTMLButtonElement>('#request-image-dialog .dialog-close')!.click()
  await vi.waitFor(() => expect(document.querySelector('#request-image-dialog')).toBeNull())
  render(null, document.body)
  expect(revoke).toHaveBeenCalledWith(sent)
  revoke.mockRestore()
})

test('checks count, size and sealed request length before sending, and keeps files on refusal', async () => {
  const wire = await mountPaired()
  await wire.emit({ ...uploadView, attachments: { max_files: 1, max_bytes: 3 } })
  await vi.waitFor(() => expect(document.querySelector('.request-attach[aria-disabled="false"]')).not.toBeNull())
  const form = document.querySelector<HTMLFormElement>('.wb-compose')!
  const send = form.querySelector<HTMLButtonElement>('button[type=submit]')!
  const note = () => form.querySelector('.request-status')?.textContent
  const file = new File(['abc'], 'binary')
  fileEvent(form, 'drop', new File(['abcd'], 'bigger'))
  await vi.waitFor(() => expect(note()).toContain('3 B'))
  expect(send.disabled).toBe(true)
  fileEvent(form, 'paste', file, file)
  await vi.waitFor(() => expect(note()).toContain('up to 1'))
  expect(form.querySelector('.request-file')).toBeNull()
  fileEvent(form, 'drop', file)
  await vi.waitFor(() => expect(send.disabled).toBe(false))
  const text = form.querySelector('textarea')!
  text.value = '\u0001'.repeat(3000)
  text.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(form.querySelector('#request-limit')?.textContent).toContain('2 parts'))
  expect(send.disabled).toBe(false)
  text.value = '\u0001'.repeat(30_000)
  text.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(note()).toContain('encrypted record'))
  expect(send.disabled).toBe(true)
  text.value = 'try'
  text.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(send.disabled).toBe(false))
  send.click()
  const start = await wire.read()
  await wire.emit({ t: 'upload_state', id: start.id, ok: false })
  await vi.waitFor(() => expect(note()).toContain('try again'))
  expect(text.value).toBe('try')
  expect(form.querySelector('.request-file')?.textContent).toContain('binary')
})

test('upload traffic cannot postpone a heartbeat timeout or restart a terminated session', async () => {
  vi.useFakeTimers()
  const { live, status } = connect()
  const wire = await handshake()
  await wire.emit(uploadView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  const file = new File(['abc'], 'file')
  const timedOut = expect(live.upload(file, vi.fn())).rejects.toThrow('Host disconnected')
  const { id } = await wire.read()
  await vi.advanceTimersByTimeAsync(12_000)
  await wire.emit({ t: 'upload_state', id, ok: true, offset: 0 })
  expect(await wire.read()).toMatchObject({ t: 'chunk', id })
  await vi.advanceTimersByTimeAsync(13_000)
  await timedOut
  expect(status).toHaveBeenLastCalledWith('status.reconnecting', 'status.hostUnresponsive')
  await vi.advanceTimersByTimeAsync(1_000)
  const next = await handshake(2)
  await next.emit(uploadView)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith('status.connected'))
  const stopped = expect(live.request('request', [file])).rejects.toThrow('Host disconnected')
  expect(await next.read()).toMatchObject({ t: 'upload' })
  await next.emit({ t: 'close', reason: 'Pair revoked' })
  await stopped
  expect(status).toHaveBeenLastCalledWith('status.pairRevoked')
})

test('keeps local attachment previews when an echoed message replaces the original', () => {
  const files = [{ name: 'notes.bin', size: 8 }]
  const entries = conversationEntries([
    { type: 'message', id: 'echo', from: 'user', at: 200, text: discordPrefix + 'Review', truncated: false },
  ], [{ text: 'Review', at: 100, files }])
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ text: 'Review', message: { id: 'echo' }, files })
})

test('submits only current Bot reply choices and locks the selected choice after request acceptance', async () => {
  const wire = await mountPaired()
  await wire.emit({ ...initialView, settings: { layout: 'workbench' }, requests: true })
  const reply = (id: string, at: number, options?: { label: string; text: string }[]) => ({
    at, data: { type: 'message', at: new Date(at).toISOString(), message: { id, from: 'bot', text: id, options } },
  })
  const now = Date.now()
  await wire.emit({ t: 'events', cursor: 2, events: [
    reply('previous', now - 1000, [{ label: 'Old', text: 'Old reply' }]),
    reply('current', now, [{ label: 'Investigate', text: 'Please investigate.' }, { label: 'Defer', text: 'Please defer.' }]),
  ] })
  expect(await wire.read()).toEqual({ t: 'ack', cursor: 2 })
  const choice = (text: string) => document.querySelector<HTMLButtonElement>(`.wb-reply-options button[title="${text}"]`)!
  const current = () => choice('Please investigate.')
  const other = () => choice('Please defer.')
  await vi.waitFor(() => expect(current().disabled).toBe(false))
  expect(choice('Old reply').disabled).toBe(true)
  choice('Old reply').click()
  current().click()
  other().click()
  const request = await wire.read()
  expect(request).toMatchObject({ t: 'request', text: 'Please investigate.' })
  await vi.waitFor(() => {
    expect(current().disabled).toBe(true)
    expect(other().disabled).toBe(true)
    expect(current().getAttribute('aria-pressed')).toBe('false')
  })
  await wire.emit({ t: 'request_result', id: request.id, ok: false })
  await vi.waitFor(() => {
    expect(current().disabled).toBe(false)
    expect(other().disabled).toBe(false)
  })
  current().click()
  expect(await wire.read()).toEqual(request)
  await wire.emit({ t: 'request_result', id: request.id, ok: true })
  await vi.waitFor(() => {
    expect(current().getAttribute('aria-pressed')).toBe('true')
    expect(current().textContent).toBe('Investigate (selected)')
  })
  expect(current().disabled).toBe(true)
  expect(other().disabled).toBe(true)
  expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(false)
  await wire.emit({ t: 'events', cursor: 3, events: [reply('newest', now + 1000)] })
  expect(await wire.read()).toEqual({ t: 'ack', cursor: 3 })
  expect(current().disabled).toBe(true)
  expect(current().getAttribute('aria-pressed')).toBe('true')
})

test('a host without attachments explains the upgrade on drop, click and paste while text stays available', async () => {
  const wire = await mountPaired()
  await wire.emit({ ...initialView, requests: true })
  const input = document.querySelector<HTMLTextAreaElement>('#request-text')!
  await vi.waitFor(() => expect(input.disabled).toBe(false))
  expect(document.querySelector('#status')?.classList.contains('wb-sr')).toBe(true)
  expect(document.querySelector('#status')?.textContent).toBe('Connected')
  const attach = document.querySelector<HTMLButtonElement>('.request-attach')!
  expect(attach.getAttribute('aria-disabled')).toBe('true')
  expect(attach.disabled).toBe(false)
  const pick = vi.spyOn(document.querySelector<HTMLInputElement>('.wb-compose input[type=file]')!, 'click')
  const image = new File(['abc'], 'image.png', { type: 'image/png' })
  expect(fileEvent(document.body, 'drop', image)).toBe(true)
  expect(fileEvent(document.querySelector('.wb-center')!, 'drop', image)).toBe(true)
  expect(document.querySelector('.request-status')?.textContent).toBe('')
  expect(fileEvent(document.querySelector('.wb-thread')!, 'drop', image)).toBe(true)
  await vi.waitFor(() => expect(document.querySelector('.request-status')?.textContent).toContain('Update and restart'))
  attach.click()
  expect(pick).not.toHaveBeenCalled()
  expect(fileEvent(input, 'paste', image)).toBe(true)
  expect(document.querySelector('.request-file')).toBeNull()
  expect(input.disabled).toBe(false)
})

test('a JSONL drop on demo chat reports the attachment restriction and only the main area imports it', async () => {
  Object.defineProperty(HTMLElement.prototype, 'ondrop', { value: null, writable: true, configurable: true })
  onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'ondrop') })
  history.replaceState(null, '', '/tc-livetail/?demo')
  localStorage.setItem('tc-livetail:locale', 'en')
  render(<LocaleProvider><App /></LocaleProvider>, document.body)
  await vi.waitFor(() => expect(document.querySelector('.wb-task-node')).not.toBeNull())
  const file = new File([JSON.stringify({ type: 'started', task: 'test', name: 'Imported' })], 'new.jsonl')
  expect(fileEvent(document.querySelector('.wb-thread')!, 'drop', file)).toBe(true)
  await vi.waitFor(() => expect(document.querySelector('.request-status')?.textContent).toContain('demo mode'))
  expect(document.querySelector('#notice')).toBeNull()
  expect(fileEvent(document.querySelector('.wb-center')!, 'drop', file)).toBe(true)
  await vi.waitFor(() => expect(document.querySelector('#notice')?.textContent).toBe('new.jsonl'))
  expect(document.querySelector('.wb-task-row')?.textContent).toContain('Imported')
})
