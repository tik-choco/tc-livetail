import { ed25519 } from '@noble/curves/ed25519.js'
import { IDBFactory } from 'fake-indexeddb'
import { EVENT_RAW } from '@tik-choco/mistseed/mistai'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from '../src/app'
import { LocaleProvider } from '../src/lib/i18n'
import { binary, decode, encode, object, unbinary, utf8 } from '../src/protocol'
import { openSharedView } from '../src/share-invite'
import { shareRetryDelay, sharedSession } from '../src/share-live'
import { consumeShareLink, shareAccess, type ShareBatch, type ShareHead, type ShareInvite } from '../src/share-protocol'
import { maxLiveBatches, ShareStream } from '../src/share-stream'
import { loadShare } from '../src/store'

const mist = vi.hoisted(() => ({
  subscribe: vi.fn(), send: vi.fn(), release: vi.fn(), unsubscribe: vi.fn(),
  wasm: {} as { pin_peer_in_room?: ReturnType<typeof vi.fn>; unpin_peer_in_room?: ReturnType<typeof vi.fn> },
}))
vi.mock('@tik-choco/mistlib', () => mist.wasm)
vi.mock('../src/lib/mistNode', () => ({
  APP: 'tc-livetail',
  acquireRoom: () => ({ release: mist.release, ready: Promise.resolve() }),
  currentNodeId: () => 'test-browser',
  ensureMistNode: async () => ({
    sendMessage: mist.send,
    getNeighbors: () => [{ id: 'test-host' }],
    getAllNodes: () => [{ id: 'test-host' }, { id: 'via-relay' }],
  }),
  subscribeRoom: mist.subscribe,
}))

const key = new Uint8Array(32).fill(2)
const signing = new Uint8Array(32).fill(3)
const room = encode(new Uint8Array(32).fill(1))
const from = 'test-host'
const stream = 'test-stream'
const invite: ShareInvite = { room, key: encode(key), host: encode(ed25519.getPublicKey(signing)) }
const fragment = `#share=2.${room}.${invite.key}.${invite.host}`
const head = (end: number, beacon = 1): ShareHead => ({
  t: 'head', stream, head: end, oldest: 0, beacon, revision: 0, settings: {},
})
const batch = (start: number, end: number): ShareBatch => ({
  stream, start, end, events: Array.from({ length: end - start }, (_, i) => ({ at: Date.now(), data: { id: start + i + 1 } })),
})

async function signed(value: unknown, signer = signing) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt'])
  const aad = utf8.encode(`livetail/share/v2/host\0${room}\0${from}\0`)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, aes, binary(value)))
  const signed = new Uint8Array([...aad, ...nonce, ...ciphertext])
  return binary({ v: 2, t: 'share_host', nonce: encode(nonce), ciphertext: encode(ciphertext), sig: encode(ed25519.sign(signed, signer)) })
}

function setup() {
  const view = vi.fn()
  const events = vi.fn()
  return { display: new ShareStream({ view, events }), view, events }
}

const snapshot = (start: number, end: number, gap = false) => ({
  t: 'snapshot' as const, stream, session: 'browser', request: 1, start, head: end, cutoff: 100, gap,
})

function page(display: ShareStream, start: number, end: number) {
  const query = display.query()
  if (query?.t !== 'history') throw new Error('Expected a history query')
  display.history({ ...batch(start, end), t: 'history', session: 'browser', request: 1 }, query)
}

afterEach(() => {
  const app = document.getElementById('app')
  if (app) render(null, app)
  document.body.replaceChildren()
  sessionStorage.clear()
  localStorage.clear()
  delete mist.wasm.pin_peer_in_room
  delete mist.wasm.unpin_peer_in_room
  vi.useRealTimers()
  vi.clearAllMocks()
})

// Use one browser database across tests, as the store's migration promise is page-scoped.
vi.stubGlobal('indexedDB', new IDBFactory())

test('strips an invite fragment before storing non-extractable viewing keys in IndexedDB', async () => {
  history.replaceState({ keep: true }, '', '/tc-livetail/?sample=1' + fragment)
  const opening = openSharedView()
  expect(location.hash).toBe('')
  expect(location.search).toBe('?sample=1')
  expect(history.state).toEqual({ keep: true })
  const result = await opening
  expect(result).toMatchObject({ access: { room, host: invite.host } })
  const stored = await loadShare(room)
  expect(stored?.decryptKey.extractable).toBe(false)
  expect(stored?.requestKey.extractable).toBe(false)
  await expect(crypto.subtle.exportKey('raw', stored!.decryptKey)).rejects.toThrow()
  expect(JSON.stringify(stored)).not.toContain(invite.key)

  history.replaceState(null, '', '/tc-livetail/#share=bad')
  expect(consumeShareLink(location, history)).toBe('invalid')
  expect(location.hash).toBe('')
  history.replaceState(null, '', '/tc-livetail/#entity=sample')
  expect(consumeShareLink(location, history)).toBeUndefined()
  expect(location.hash).toBe('#entity=sample')
})

test('buffers during replay, applies overlapping broadcasts in cursor order and deduplicates', () => {
  const { display, view, events } = setup()
  display.head(head(2))
  expect(display.query()).toEqual({ t: 'snapshot' })
  display.snapshot(snapshot(0, 2), { t: 'snapshot' })
  display.live(batch(3, 5))
  display.live(batch(1, 4))
  display.live(batch(1, 4))
  display.drain()
  expect(events).not.toHaveBeenCalled()
  expect(view).toHaveBeenCalledWith({}, { stream, cursor: 0 }, false, true)
  page(display, 0, 2)
  expect(events.mock.calls.map(([items, cursor, done]) => [items.map((e: { data: { id: number } }) => e.data.id), cursor.cursor, done]))
    .toEqual([[[1, 2], 2, true], [[3, 4], 4, false], [[5], 5, false]])
  display.live(batch(3, 5))
  display.drain()
  expect(events).toHaveBeenCalledTimes(3)
  expect(display.query()).toBeUndefined()
})

test('bounds the live buffer and requests the discarded suffix as a delta', () => {
  const { display, events } = setup()
  display.head(head(1))
  display.snapshot(snapshot(0, 1), { t: 'snapshot' })
  for (let start = 1; start <= maxLiveBatches + 4; start++) display.live(batch(start, start + 1))
  page(display, 0, 1)
  expect(events).toHaveBeenCalledTimes(maxLiveBatches + 1)
  expect(display.query()).toMatchObject({ t: 'history', stream, after: maxLiveBatches + 1, through: maxLiveBatches + 5 })
})

test('detects a missing final broadcast from the signed head and rebuilds after eviction', () => {
  const { display, view } = setup()
  display.head(head(4))
  display.snapshot(snapshot(4, 4), { t: 'snapshot' })
  display.head(head(8, 2))
  display.head(head(4))
  const repair = display.query()
  expect(repair).toMatchObject({ t: 'history', stream, after: 4, through: 8 })
  display.snapshot(snapshot(6, 8, true), repair!)
  expect(view).toHaveBeenLastCalledWith({}, { stream, cursor: 6 }, true, true)
  expect(display.query()).toMatchObject({ t: 'history', stream, after: 6, through: 8, cutoff: 100 })
})

async function mountShared(credentials = invite) {
  localStorage.setItem('tc-livetail:locale', 'en')
  history.replaceState(null, '', '/tc-livetail/?share-diag=1')
  document.body.innerHTML = '<div id="app"></div>'
  mist.subscribe.mockReturnValue(mist.unsubscribe)
  const showInvite = async (next: ShareInvite | 'invalid') => {
    const view = next === 'invalid' ? { error: 'status.shareInvalid' as const } : { access: await shareAccess(next) }
    await act(async () => {
      render(<LocaleProvider><App shared={Promise.resolve(view)} /></LocaleProvider>, document.getElementById('app')!)
    })
  }
  await showInvite(credentials)
  await vi.waitFor(() => expect(mist.subscribe).toHaveBeenCalledOnce())
  const emit = async (value: unknown, signer?: Uint8Array<ArrayBuffer>) => {
    const receive = mist.subscribe.mock.lastCall![1] as (event: number, from: string, payload: Uint8Array) => void
    receive(EVENT_RAW, from, await signed(value, signer))
  }
  const emitHeadAt = async (at: number, value: ShareHead) => {
    await advanceTo(at)
    await emit(value)
    await vi.waitFor(() => expect(window.__livetailShareDiag?.().lastReceived.head).toBe(at), { interval: 0 })
  }
  const request = (i: number) => object(JSON.parse(String(object(unbinary(mist.send.mock.calls[i][1])).body)))
  const startedAt = window.__livetailShareDiag!().transitions[0].at
  return { emit, emitHeadAt, request, showInvite, startedAt }
}

function advanceTo(at: number) {
  return vi.advanceTimersByTimeAsync(at - Date.now())
}

function enablePeerPins() {
  const pin = mist.wasm.pin_peer_in_room = vi.fn()
  const unpin = mist.wasm.unpin_peer_in_room = vi.fn()
  return { pin, unpin }
}

test('pins the verified head sender once and unpins before releasing a failed attempt', async () => {
  const { pin, unpin } = enablePeerPins()
  const { emit } = await mountShared()

  await emit(head(0), new Uint8Array(32).fill(4))
  await vi.waitFor(() => expect(window.__livetailShareDiag?.().invalidSignatures).toBe(1))
  expect(pin).not.toHaveBeenCalled()
  await emit(head(0))
  await emit(head(0, 2))
  await emit({ t: 'closed' })
  await vi.waitFor(() => expect(mist.release).toHaveBeenCalledOnce())

  expect(pin).toHaveBeenCalledExactlyOnceWith(room, from)
  expect(unpin).toHaveBeenCalledExactlyOnceWith(room, from)
  expect(unpin).toHaveBeenCalledBefore(mist.release)
  expect(window.__livetailShareDiag?.().topology?.pinnedHost).toBe(false)
})

test.each(['leaving the room', 'switching invites', 'switching to an invalid invite'])('clears the host pin when %s', async (action) => {
  const { pin, unpin } = enablePeerPins()
  const { emit, showInvite } = await mountShared()
  await emit(head(0))
  await vi.waitFor(() => expect(window.__livetailShareDiag?.().topology?.pinnedHost).toBe(true))

  if (action === 'leaving the room') {
    document.querySelector<HTMLButtonElement>('#menu-button')!.click()
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('#menu-panel')?.hidden).toBe(false))
    const leave = [...document.querySelectorAll<HTMLButtonElement>('#menu-panel button')].find((button) => button.textContent === 'Leave shared view')
    expect(leave).toBeDefined()
    leave!.click()
  } else if (action === 'switching invites') {
    const nextRoom = encode(new Uint8Array(32).fill(5))
    await showInvite({ ...invite, room: nextRoom })
    await vi.waitFor(() => expect(mist.subscribe).toHaveBeenLastCalledWith(nextRoom, expect.any(Function)))
  } else {
    await showInvite('invalid')
    await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('This shared invite is invalid'))
  }

  expect(pin).toHaveBeenCalledExactlyOnceWith(room, from)
  expect(unpin).toHaveBeenCalledExactlyOnceWith(room, from)
  expect(unpin).toHaveBeenCalledBefore(mist.release)
})

test('continues sharing when the wasm has no peer pin API', async () => {
  const { emit } = await mountShared()
  await emit(head(0))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledOnce())
  expect(window.__livetailShareDiag?.().topology?.pinnedHost).toBe(false)
  await emit({ t: 'closed' })
  await vi.waitFor(() => expect(mist.release).toHaveBeenCalledOnce())
})

test('reports signed full responses and retries without trusting forged responses', async () => {
  const { emit, request } = await mountShared()
  await emit(head(3))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledOnce())
  const { session, seq } = request(0)
  expect(decode(session, 16)).toHaveLength(16)
  await emit({ t: 'presence', session, request: seq, accepted: false }, new Uint8Array(32).fill(4))
  await vi.waitFor(() => expect(window.__livetailShareDiag?.().invalidSignatures).toBe(1))
  expect(mist.release).not.toHaveBeenCalled()
  const diag = window.__livetailShareDiag?.()
  expect(diag).toMatchObject({
    topology: { neighbors: 1, directToHost: true, allNodes: 2 },
    lastReceived: { head: expect.any(Number), live: null, presence: null },
    joins: [{ seq, send: 'submitted', presence: 'pending' }],
  })
  expect(JSON.stringify(diag)).not.toContain(invite.key)
  expect(JSON.stringify(diag)).not.toContain(room)
  expect(JSON.stringify(diag)).not.toContain(session)
  await emit({ t: 'presence', session, request: seq, accepted: false })
  await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Reconnecting… · The shared viewing room is full'))
  expect(window.__livetailShareDiag?.()).toMatchObject({
    lastEnd: { cause: 'roomFull' },
    presence: { matched: 1, late: 0, missing: 0 },
    terminal: false,
  })
  expect(mist.release).toHaveBeenCalledOnce()
  expect(mist.send).toHaveBeenCalledOnce()
})

test('uses capped exponential backoff with jitter', () => {
  expect([0, 1, 2, 3, 4, 5].map((n) => shareRetryDelay(n, 1))).toEqual([1000, 2000, 4000, 8000, 15000, 15000])
  expect(shareRetryDelay(0, 0)).toBe(800)
  expect(shareRetryDelay(20, 0)).toBe(12000)
})

test('keeps the room session and increasing sequence across reloads in the same tab', () => {
  const first = sharedSession(room)
  expect(decode(first.id, 16)).toHaveLength(16)
  expect(first.nextSequence()).toBe(1)
  expect(first.nextSequence()).toBe(2)
  const reload = sharedSession(room)
  expect(reload.id).toBe(first.id)
  expect(reload.nextSequence()).toBe(3)
  expect(sharedSession('different-room').id).not.toBe(first.id)
  sessionStorage.clear()
  expect(sharedSession(room).id).not.toBe(first.id)
})

test('waits 32 seconds for the first signed head', async () => {
  vi.useFakeTimers()
  const { startedAt } = await mountShared()

  await advanceTo(startedAt + 31_999)
  expect(mist.release).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(mist.release).toHaveBeenCalledOnce()
  expect(window.__livetailShareDiag?.().lastEnd).toMatchObject({ cause: 'headTimeout', reason: 'status.hostTimeout' })
})

test('allows admission after a late first head and times out 10 seconds after the newest head', async () => {
  vi.useFakeTimers()
  const { emit, emitHeadAt, request, startedAt } = await mountShared()
  const firstHeadAt = startedAt + 31_900
  await emitHeadAt(firstHeadAt, head(0))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledOnce(), { interval: 0 })
  const join = request(0)
  await advanceTo(firstHeadAt + 200)
  await emit({ t: 'presence', session: join.session, request: join.seq, accepted: true })
  await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Shared view connected'), { interval: 0 })
  expect(document.querySelector('.workbench')).not.toBeNull()
  expect(document.querySelector<HTMLTextAreaElement>('#request-text')?.disabled).toBe(true)

  const newest = head(0, 2)
  await emitHeadAt(firstHeadAt + 3_000, newest)
  await emitHeadAt(firstHeadAt + 12_000, newest)
  await advanceTo(firstHeadAt + 12_999)
  expect(mist.release).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(mist.release).toHaveBeenCalledOnce()
  expect(window.__livetailShareDiag?.().lastEnd).toMatchObject({ cause: 'headTimeout', reason: 'status.hostUnresponsive' })
})

test('waits 15 seconds for admission after the first signed head', async () => {
  vi.useFakeTimers()
  const { emitHeadAt, startedAt } = await mountShared()
  const firstHeadAt = startedAt + 1_000
  for (let i = 0; i < 5; i++) await emitHeadAt(firstHeadAt + i * 3_000, head(0, i + 1))

  await advanceTo(firstHeadAt + 14_999)
  expect(mist.release).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(mist.release).toHaveBeenCalledOnce()
  expect(window.__livetailShareDiag?.().lastEnd).toMatchObject({ cause: 'presenceTimeout', reason: 'status.hostUnresponsive' })
})

test('resumes with the existing cursor after 15 seconds without an accepted presence', async () => {
  vi.useFakeTimers()
  const { emit, emitHeadAt, request, startedAt } = await mountShared()
  const firstHeadAt = startedAt + 1_000
  await emitHeadAt(firstHeadAt, head(3))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledOnce(), { interval: 0 })
  const join = request(0)
  const admittedAt = firstHeadAt + 1_000
  await advanceTo(admittedAt)
  await emit({ t: 'presence', session: join.session, request: join.seq, accepted: true })
  await vi.waitFor(() => expect(window.__livetailShareDiag?.().lastReceived.presence).toBe(admittedAt), { interval: 0 })
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(2))
  await emit({ ...snapshot(3, 3), session: join.session, request: request(1).seq })
  await emit({ t: 'live', ...batch(3, 4) })
  await vi.waitFor(() => expect(window.__livetailShareDiag?.().lastReceived.live).toEqual(expect.any(Number)))

  for (let i = 1; i < 5; i++) await emitHeadAt(firstHeadAt + i * 3_000, head(4, i + 1))
  await advanceTo(admittedAt + 14_999)
  expect(mist.release).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(mist.release).toHaveBeenCalledOnce()
  expect(window.__livetailShareDiag?.().lastEnd).toMatchObject({ cause: 'presenceTimeout' })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(mist.subscribe).toHaveBeenCalledTimes(2)
  expect(document.getElementById('status')?.textContent).toBe('Reconnecting… · Host stopped responding')
  expect(window.__livetailShareDiag?.()).toMatchObject({ retries: 1, lastEnd: { cause: 'presenceTimeout' } })
  expect(window.__livetailShareDiag?.().presence.missing).toBeGreaterThan(0)
  const next = mist.send.mock.calls.length
  await emit(head(6, 6))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(next + 1))
  const rejoin = request(next)
  expect(rejoin).toMatchObject({ t: 'join', session: join.session })
  expect(rejoin.seq).toBeGreaterThan(Number(join.seq))
  await emit({ t: 'presence', session: join.session, request: rejoin.seq, accepted: true })
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(next + 2))
  expect(request(next + 1)).toMatchObject({ t: 'history', after: 4, through: 6 })
})

test('accepts a late presence for an outstanding join and records it', async () => {
  vi.useFakeTimers()
  const { emit, request } = await mountShared()
  await emit(head(0))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(1))
  const first = request(0)
  await vi.advanceTimersByTimeAsync(1_600)
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(2))
  await emit({ t: 'presence', session: first.session, request: first.seq, accepted: true })
  await vi.waitFor(() => expect(document.getElementById('status')?.textContent).toBe('Shared view connected'))
  expect(window.__livetailShareDiag?.().presence).toEqual({ matched: 0, late: 1, missing: 1 })
})

test.each([
  { credentials: invite, record: { t: 'closed' }, cause: 'hostClosed' },
  { credentials: { ...invite, key: encode(new Uint8Array(32).fill(4)) }, record: head(1), cause: 'hostFrameInvalid' },
])('stops retrying after an authenticated terminal failure ($cause)', async ({ credentials, record, cause }) => {
  vi.useFakeTimers()
  const { emit } = await mountShared(credentials)
  await emit(record)
  await vi.waitFor(() => expect(window.__livetailShareDiag?.()).toMatchObject({
    terminal: true, lastEnd: { cause }, retries: 0,
  }))
  await vi.advanceTimersByTimeAsync(65_000)
  expect(mist.subscribe).toHaveBeenCalledTimes(1)
  expect(mist.release).toHaveBeenCalledOnce()
})

test('reads supported browser mistlib overrides from the dashboard query', async () => {
  const { shareTransportOptions } = await vi.importActual<typeof import('../src/lib/mistNode')>('../src/lib/mistNode')
  expect(shareTransportOptions('')).toEqual({})
  expect(shareTransportOptions('?share-max-connections=64&share-hops=0')).toEqual({ maxConnectionCount: 64, hopCount: 0 })
  expect(shareTransportOptions('?share-max-connections=0&share-hops=4294967296')).toEqual({})
})

test('sends a delta request when the live tail is lost after admission and snapshot', async () => {
  const { emit, request } = await mountShared()
  await emit(head(3))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(1))
  const join = request(0)
  await emit({ t: 'presence', session: join.session, request: join.seq, accepted: true })
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(2))
  const start = request(1)
  expect(start.t).toBe('snapshot')
  await emit({ ...snapshot(3, 3), session: start.session, request: start.seq })
  await emit(head(5, 2))
  await vi.waitFor(() => expect(mist.send).toHaveBeenCalledTimes(3))
  expect(request(2)).toMatchObject({ t: 'history', stream, after: 3, through: 5, beacon: 2 })
})
