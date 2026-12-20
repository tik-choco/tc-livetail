import type { MistNode } from '@tik-choco/mistlib-web'
import { DELIVERY_RELIABLE, EVENT_RAW } from '@tik-choco/mistseed/mistai'
import { acquireRoom, currentNodeId, ensureMistNode, subscribeRoom } from './lib/mistNode'
import { errorKey, type Key } from './lib/i18n/errors'
import { decode, encode, maxWire, validId } from './protocol'
import { InvalidShareSignature, openShareFrame, shareRequest, type ShareAccess, type ShareQuery, type ShareRecord } from './share-protocol'
import { ShareStream, type ShareCallbacks } from './share-stream'

const firstHeadTimeoutMs = 32_000 // Allow time for WebRTC setup on each attempt.
const headTimeoutMs = 10_000 // Three 3-second host broadcasts plus one second of slack.
const admissionJoinIntervalMs = 1_500
const renewalJoinIntervalMs = 6_000
// Leave time to reconnect within the host's 30-second lease interval.
const presenceTimeoutMs = 2 * renewalJoinIntervalMs + 3_000
const verificationLimit = 32

type Callbacks = ShareCallbacks & { status: (key: Key, reason?: Key) => void }
type Failure = { key: Key; cause: string; terminal?: true }
type JoinDiagnostic = {
  seq: number
  at: number
  send: 'pending' | 'submitted' | 'error' | 'canceled'
  presence: 'pending' | 'matched' | 'late' | 'missing'
}
type Topology = { neighbors: number; directToHost: boolean | null; allNodes: number; pinnedHost: boolean }
type PeerPin = (room: string, peer: string) => void
type PinnableWasm = typeof import('@tik-choco/mistlib') & {
  pin_peer_in_room?: PeerPin
  unpin_peer_in_room?: PeerPin
}
type Transition = { at: number; status: Key; reason?: Key; retryInMs?: number }
type Diagnostics = {
  retries: number
  terminal: boolean
  lastEnd: { at: number; reason: Key; cause: string } | null
  topology: Topology | null
  lastReceived: Record<'head' | 'live' | 'presence', number | null>
  invalidSignatures: number
  presence: Record<'matched' | 'late' | 'missing', number>
  joins: JoinDiagnostic[]
  transitions: Transition[]
}

declare global {
  interface Window { __livetailShareDiag?: () => Diagnostics }
}

export function sharedSession(room: string, storage?: Storage) {
  const key = 'tc-livetail:share-session:' + room
  let id: string | undefined
  let seq = 0
  try {
    const stored = (storage ?? globalThis.sessionStorage).getItem(key)
    if (stored) {
      const data = JSON.parse(stored)
      decode(data.id, 16)
      if (Number.isSafeInteger(data.seq) && data.seq >= 0) {
        id = data.id
        seq = data.seq
      }
    }
  } catch { /* Invalid or unavailable storage. */ }
  id ??= encode(crypto.getRandomValues(new Uint8Array(16)))
  const save = () => {
    try { (storage ?? globalThis.sessionStorage).setItem(key, JSON.stringify({ id, seq })) } catch { /* Continue in memory. */ }
  }
  save()
  return {
    id,
    nextSequence() {
      seq++
      save()
      return seq
    },
  }
}

export function shareRetryDelay(retries: number, random = Math.random()) {
  return Math.round(Math.min(15_000, 1_000 * 2 ** retries) * (0.8 + 0.2 * random))
}

export class SharedConnection {
  private readonly access: ShareAccess
  private readonly callbacks: Callbacks
  private readonly session: ReturnType<typeof sharedSession>
  private readonly stream: ShareStream
  private readonly diag: Diagnostics = {
    retries: 0, terminal: false, lastEnd: null, topology: null,
    lastReceived: { head: null, live: null, presence: null },
    invalidSignatures: 0, presence: { matched: 0, late: 0, missing: 0 }, joins: [], transitions: [],
  }
  private attempt?: SharedAttempt
  private retryTimer?: ReturnType<typeof setTimeout>
  private backoff = 0
  private stopped = false

  constructor(access: ShareAccess, callbacks: Callbacks) {
    this.access = access
    this.callbacks = callbacks
    this.session = sharedSession(access.room)
    this.stream = new ShareStream(callbacks)
    // The diagnostics hook is available only in development builds.
    if (import.meta.env.DEV && new URLSearchParams(location.search).get('share-diag') === '1') {
      window.__livetailShareDiag = this.diagnostics
    }
  }

  private readonly diagnostics = () => {
    this.attempt?.sampleTopology()
    return structuredClone(this.diag)
  }

  start() {
    this.status('status.connectingHost')
    this.openAttempt()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.retryTimer)
    this.attempt?.end()
    this.attempt = undefined
    if (window.__livetailShareDiag === this.diagnostics) delete window.__livetailShareDiag
  }

  private status(status: Key, reason?: Key, retryInMs?: number) {
    const transitions = this.diag.transitions
    if (transitions.length === 256) transitions.shift()
    transitions.push({ at: Date.now(), status, reason, retryInMs })
    this.callbacks.status(status, reason)
  }

  private openAttempt() {
    if (this.stopped) return
    this.stream.reconnect()
    this.diag.topology = null
    this.attempt = new SharedAttempt(this.access, this.session, this.stream, this.diag, () => {
      this.backoff = 0
      this.status('status.shareConnected')
    }, (failure) => this.failed(failure))
    void this.attempt.start()
  }

  private failed(failure: Failure) {
    this.attempt = undefined
    this.diag.lastEnd = { at: Date.now(), reason: failure.key, cause: failure.cause }
    if (failure.terminal) {
      this.diag.terminal = true
      this.status(failure.key)
      return
    }
    const delay = shareRetryDelay(this.backoff++)
    this.retryTimer = setTimeout(() => {
      this.diag.retries++
      this.openAttempt()
    }, delay)
    this.status('status.reconnecting', failure.key, delay)
  }
}

class SharedAttempt {
  private readonly access: ShareAccess
  private readonly session: ReturnType<typeof sharedSession>
  private readonly stream: ShareStream
  private readonly diag: Diagnostics
  private readonly onAdmitted: () => void
  private readonly onEnd: (failure: Failure) => void
  private closed = false
  private admitted = false
  private node?: MistNode
  private host?: string
  private peerPins?: { pin: PeerPin; unpin: PeerPin }
  private unpinHost?: () => void
  private release?: () => void
  private unsubscribe?: () => void
  private timer?: ReturnType<typeof setInterval>
  private work = Promise.resolve()
  private depth = 0
  private lastJoinSeq = 0
  private acceptedSeq = 0
  private joinAt = 0
  private readonly startedAt = performance.now()
  private lastHead?: number
  private presenceDeadline?: number
  private nextPage = 0
  private pending?: { seq: number; query: ShareQuery; deadline: number }
  private readonly joins = new Map<number, { diag: JoinDiagnostic; at: number; deadline: number }>()

  constructor(
    access: ShareAccess,
    session: ReturnType<typeof sharedSession>,
    stream: ShareStream,
    diag: Diagnostics,
    onAdmitted: () => void,
    onEnd: (failure: Failure) => void,
  ) {
    this.access = access
    this.session = session
    this.stream = stream
    this.diag = diag
    this.onAdmitted = onAdmitted
    this.onEnd = onEnd
  }

  async start() {
    this.timer = setInterval(() => this.tick(), 100)
    try {
      const node = await ensureMistNode()
      if (this.closed) return
      // MistNode initializes this same wasm module but does not expose peer pins.
      const wasm: PinnableWasm = await import('@tik-choco/mistlib')
      if (this.closed) return
      if ('pin_peer_in_room' in wasm && 'unpin_peer_in_room' in wasm) {
        const { pin_peer_in_room: pin, unpin_peer_in_room: unpin } = wasm
        if (typeof pin === 'function' && typeof unpin === 'function') this.peerPins = { pin, unpin }
      }
      this.node = node
      this.unsubscribe = subscribeRoom(this.access.room, (type, from, payload) => this.receive(type, from, payload))
      const lease = acquireRoom(this.access.room)
      this.release = lease.release
      await lease.ready
    } catch (error) {
      const key = errorKey(error, 'status.joinFailed')
      this.end({ key, cause: 'roomJoin', terminal: key === 'status.secureContext' ? true : undefined })
    }
  }

  end(failure?: Failure) {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    try { this.unpinHost?.() } catch { /* The transport may have already left the room. */ }
    this.unpinHost = undefined
    if (this.diag.topology) this.diag.topology.pinnedHost = false
    if (failure) this.sampleTopology()
    for (const { diag } of this.joins.values()) this.missing(diag)
    this.unsubscribe?.()
    try { this.release?.() } catch { /* Continue cleanup if the transport has already left the room. */ }
    if (failure) this.onEnd(failure)
  }

  sampleTopology() {
    if (!this.node) return
    try {
      const neighbors = this.node.getNeighbors(this.access.room)
      this.diag.topology = {
        neighbors: neighbors.length,
        directToHost: this.host === undefined ? null : neighbors.some((peer) =>
          typeof peer === 'object' && peer !== null && 'id' in peer && peer.id === this.host),
        allNodes: this.node.getAllNodes(this.access.room).length,
        pinnedHost: this.unpinHost !== undefined,
      }
    } catch { /* The room may still be joining or may have been left. */ }
  }

  private receive(type: number, from: string, payload: unknown) {
    if (type !== EVENT_RAW || this.closed || !validId(from) || from === currentNodeId() ||
      (this.host !== undefined && from !== this.host) || !(payload instanceof Uint8Array) ||
      payload.length > maxWire || this.depth >= verificationLimit) return
    const bytes = payload.slice()
    this.depth++
    this.work = this.work.then(async () => {
      if (this.closed || (this.host !== undefined && from !== this.host)) return
      const record = await openShareFrame(this.access, from, bytes)
      if (this.closed) return
      if (record.t === 'closed') {
        this.end({ key: 'status.shareClosed', cause: 'hostClosed', terminal: true })
      } else if (record.t === 'head') {
        this.diag.lastReceived.head = Date.now()
        if (record.beacon <= (this.stream.beacon ?? 0)) return
        this.host = from
        this.pinHost(from)
        this.lastHead = performance.now()
        // The first head makes it possible to send an admission request.
        this.presenceDeadline ??= this.lastHead + presenceTimeoutMs
        this.stream.head(record)
        if (this.lastJoinSeq === 0) this.tick()
      } else if (record.t === 'live') {
        this.diag.lastReceived.live = Date.now()
        this.stream.live(record)
        if (this.admitted) this.stream.drain()
      } else if (record.session === this.session.id) {
        if (record.t === 'presence') {
          this.presence(record)
        } else if (this.admitted && record.request === this.pending?.seq) {
          const { query } = this.pending
          this.pending = undefined
          this.nextPage = performance.now() + 50
          if (record.t === 'snapshot') this.stream.snapshot(record, query)
          else this.stream.history(record, query)
        }
      }
    }).catch((error: unknown) => {
      if (this.closed) return
      // Anyone in the room can send unauthenticated frames, even claiming the host's node ID.
      if (error instanceof InvalidShareSignature) this.diag.invalidSignatures++
      if (errorKey(error, 'status.joinFailed') === 'status.shareInvalid') {
        this.end({ key: 'status.shareInvalid', cause: 'hostFrameInvalid', terminal: true })
      }
    }).finally(() => { this.depth-- })
  }

  private pinHost(host: string) {
    if (!this.peerPins || this.unpinHost) return
    const { pin, unpin } = this.peerPins
    const { room } = this.access
    try {
      pin(room, host)
      this.unpinHost = () => unpin(room, host)
    } catch { /* Continue viewing and retry the pin on the next fresh head. */ }
  }

  private presence(record: Extract<ShareRecord, { t: 'presence' }>) {
    this.diag.lastReceived.presence = Date.now()
    const join = this.joins.get(record.request)
    const at = performance.now()
    if (!join || at - join.at >= presenceTimeoutMs) {
      this.diag.presence.late++
      return
    }
    this.joins.delete(record.request)
    const match = record.request === this.lastJoinSeq && at < join.deadline ? 'matched' : 'late'
    join.diag.presence = match
    this.diag.presence[match]++
    if (record.request <= this.acceptedSeq) return
    if (!record.accepted) {
      if (!this.admitted || record.request === this.lastJoinSeq) this.end({ key: 'status.shareFull', cause: 'roomFull' })
      return
    }
    this.acceptedSeq = record.request
    this.presenceDeadline = at + presenceTimeoutMs
    if (!this.admitted) {
      this.admitted = true
      this.onAdmitted()
      this.stream.drain()
    }
  }

  private missing(join: JoinDiagnostic) {
    if (join.presence === 'pending' && join.send === 'submitted') {
      join.presence = 'missing'
      this.diag.presence.missing++
    }
  }

  private tick() {
    if (this.closed) return
    const at = performance.now()
    for (const [seq, { diag, at: sent, deadline }] of this.joins) {
      if (at >= deadline) this.missing(diag)
      if (at - sent >= presenceTimeoutMs) this.joins.delete(seq)
    }
    const headDeadline = this.lastHead === undefined ? this.startedAt + firstHeadTimeoutMs : this.lastHead + headTimeoutMs
    if (at >= headDeadline) {
      this.end({ key: this.host ? 'status.hostUnresponsive' : 'status.hostTimeout', cause: 'headTimeout' })
      return
    }
    if (this.presenceDeadline !== undefined && at >= this.presenceDeadline) {
      this.end({ key: 'status.hostUnresponsive', cause: 'presenceTimeout' })
      return
    }
    const beacon = this.stream.beacon
    if (!this.host || beacon === undefined) return
    if (at >= this.joinAt) {
      this.joinAt = at + (this.admitted ? renewalJoinIntervalMs : admissionJoinIntervalMs)
      this.lastJoinSeq = this.session.nextSequence()
      const join: JoinDiagnostic = { seq: this.lastJoinSeq, at: Date.now(), send: 'pending', presence: 'pending' }
      this.joins.set(join.seq, { diag: join, at, deadline: this.joinAt })
      if (this.diag.joins.length === 32) this.diag.joins.shift()
      this.diag.joins.push(join)
      void this.send(this.host, { t: 'join' }, join.seq, beacon, join)
    }
    if (!this.admitted || at < this.nextPage || (this.pending && at < this.pending.deadline)) return
    this.pending = undefined
    this.stream.drain()
    const query = this.stream.query()
    if (!query) return
    const seq = this.session.nextSequence()
    this.pending = { seq, query, deadline: at + 1_200 + Math.random() * 400 }
    void this.send(this.host, query, seq, beacon)
  }

  private async send(host: string, record: ShareQuery | { t: 'join' }, seq: number, beacon: number, join?: JoinDiagnostic) {
    try {
      const bytes = await shareRequest(this.access, currentNodeId(), { ...record, session: this.session.id, seq, beacon })
      if (this.closed || !this.node) {
        if (join) join.send = 'canceled'
        return
      }
      this.node.sendMessage(host, bytes, DELIVERY_RELIABLE, this.access.room)
      if (join) join.send = 'submitted'
    } catch {
      if (join) join.send = 'error'
    }
  }
}
