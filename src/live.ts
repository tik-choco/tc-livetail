import type { MistNode } from '@tik-choco/mistlib-web'
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistseed/mistai'
import { acquireRoom, currentNodeId, ensureMistNode, subscribeRoom } from './lib/mistNode'
import { errorKey, UiError, type Key } from './lib/i18n/errors'
import {
  type Bytes, type Cursor, type Event, type Signer, type Wire, type Channel,
  ClientHello, decode, did, encode, fingerprint, integer, maxWire, object, pairPsk,
  parseWire, roomFor, streamView, string, validId, wireBytes,
} from './protocol'
import { identity, savePair, type Pair } from './store'
import { SharedConnection } from './share-live'
import type { ShareAccess } from './share-protocol'

export interface PeerCheck {
  did: string
  fingerprint: string
  browserFingerprint: string
  sas: string
}

interface Callbacks {
  status: (key: Key, reason?: Key) => void
  check: (peer: PeerCheck, decide: (allow: boolean) => void) => void
  paired: (peer: Pair) => void
  view: (settings: unknown, cursor: Cursor, gap: boolean, replaying?: boolean) => void
  events: (events: Event[], cursor: Cursor, replayDone: boolean) => void
  removed: (did: string) => void
}

type Options = { pairing: true } | { pairing: false; pair: Pair; cursor?: Cursor }
type End = { pair?: Pair; reason?: Key; terminal?: boolean }

const closeReasons = new Map<string, Key>([
  ['Pair expired', 'status.pairExpired'],
  ['Pair replaced', 'status.pairReplaced'],
  ['Pairing declined', 'status.pairingDeclined'],
  ['Pairing code expired', 'status.pairingTimeout'],
  ['Browser declined pairing', 'status.pairingDeclined'],
  ['Browser confirmation timed out', 'status.pairConfirmationTimeout'],
  ['Could not save pair', 'status.pairSaveFailed'],
  ['Could not send pairing confirmation', 'status.pairConfirmationFailed'],
  ['Could not roll back pair', 'status.pairRollbackFailed'],
])

class Attempt {
  readonly done: Promise<End>
  private complete!: (end: End) => void
  private closed = false
  private release?: () => void
  private unsubscribe?: () => void
  private node?: MistNode
  private work: Promise<void> = Promise.resolve()
  private depth = 0
  private readonly candidates = new Map<string, ClientHello>()
  private peer?: string
  private remoteDid?: string
  private channel?: Channel
  private timer?: ReturnType<typeof setTimeout>
  private cursor?: Cursor
  private replayUntil?: number
  private approved = false
  private remoteApproved = false

  private readonly input: {
    room: string
    psk: Bytes
    signer: Signer
    options: Options
    callbacks: Callbacks
  }

  constructor(input: Attempt['input']) {
    this.input = input
    this.done = new Promise((resolve) => { this.complete = resolve })
  }

  async start() {
    try {
      const node = await ensureMistNode()
      if (this.closed) return
      this.node = node
      const { room, options } = this.input
      this.deadline(options.pairing ? 120 : 32, options.pairing ? 'status.pairingTimeout' : 'status.hostTimeout')
      this.unsubscribe = subscribeRoom(room, (type, from, payload) => this.event(type, from, payload))
      const lease = acquireRoom(room)
      this.release = lease.release
      await lease.ready
    } catch (error) {
      this.end({ reason: errorKey(error, 'status.joinFailed') })
    }
  }

  end(result: End = {}, delay = 0) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.candidates.clear()
    this.unsubscribe?.()
    if (delay && this.release) setTimeout(this.release, delay)
    else this.release?.()
    this.complete(result)
  }

  private sendWire(peer: string, packet: Wire) {
    if (!validId(peer)) throw new Error('Missing peer ID')
    this.node?.sendMessage(peer, wireBytes(packet), DELIVERY_RELIABLE, this.input.room)
  }

  private deadline(seconds: number, reason: Key) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end({ reason }), seconds * 1000)
  }

  private enqueue(task: () => Promise<void>) {
    if (this.closed) return
    if (this.depth >= 128) {
      this.end({ reason: 'status.incomingLimit' })
      return
    }
    this.depth++
    this.work = this.work.then(async () => {
      if (!this.closed) await task()
    }).catch((error: unknown) => {
      this.end({ reason: errorKey(error, 'status.connectionFailed') })
    }).finally(() => { this.depth-- })
  }

  event(type: number, from: string, payload: unknown) {
    if (!validId(from) || from === currentNodeId()) return
    if (type === EVENT_PEER_CONNECTED) {
      this.enqueue(async () => {
        if (this.peer || this.candidates.has(from) || this.candidates.size >= 8) return
        const hello = await ClientHello.create()
        if (this.closed) return
        this.candidates.set(from, hello)
        this.sendWire(from, { t: 'hello', key: encode(hello.key) })
      })
    }
    if (type === EVENT_PEER_DISCONNECTED) {
      this.enqueue(async () => {
        this.candidates.delete(from)
        if (this.peer === from) this.end({ reason: 'status.hostDisconnected' })
      })
    }
    if (type === EVENT_RAW && payload instanceof Uint8Array && payload.length <= maxWire) {
      const bytes = payload.slice()
      this.enqueue(async () => {
        if (from === this.peer || this.candidates.has(from)) await this.message(from, parseWire(bytes))
      })
    }
  }

  private async message(from: string, wire: Wire) {
    if (wire.t === 'response' && !this.peer) {
      const hello = this.candidates.get(from)
      if (!hello) return
      this.candidates.delete(from)
      let result: Awaited<ReturnType<ClientHello['finish']>>
      try {
        result = await hello.finish(this.input.room, currentNodeId(), from, this.input.psk, wire, this.input.signer,
          this.input.options.pairing ? undefined : this.input.options.pair.did)
      } catch {
        // Continue discovery if an unauthenticated responder sent this.
        return
      }
      if (this.closed) return
      this.peer = from
      this.remoteDid = result.remoteDid
      this.channel = result.channel
      this.candidates.clear()
      this.sendWire(from, { t: 'finish', frame: result.finish })
      if (this.input.options.pairing) {
        const [hostFingerprint, browserFingerprint] = await Promise.all([
          fingerprint(result.remoteKey), fingerprint(this.input.signer.publicKey),
        ])
        const details = { did: result.remoteDid, fingerprint: hostFingerprint, browserFingerprint, sas: result.channel.sas }
        if (!this.closed) this.input.callbacks.check(details, (allow) => this.approve(allow))
      } else {
        await this.send({ t: 'ready', stream: this.input.options.cursor?.stream, cursor: this.input.options.cursor?.cursor })
      }
      return
    }
    if (wire.t !== 'sealed' || from !== this.peer || !this.channel) return
    const record = object(await this.channel.open(wire.frame))
    if (this.closed) return
    if (record.t === 'close') {
      const reason = string(record.reason)
      const key = reason.startsWith('Pair revoked') ? 'status.pairRevoked' : closeReasons.get(reason) ?? 'status.connectionClosed'
      this.end({ reason: key, terminal: true })
    } else if (this.input.options.pairing) {
      await this.pairRecord(record)
    } else {
      this.deadline(25, 'status.hostUnresponsive')
      await this.privateRecord(record)
    }
  }

  private async pairRecord(record: Record<string, unknown>) {
    if (record.t === 'approve' && record.allow === true && !this.remoteApproved) {
      this.remoteApproved = true
      return
    }
    if (record.t !== 'paired' || !this.approved || !this.remoteApproved || !this.channel || !this.remoteDid) {
      throw new Error('Unexpected pairing record')
    }
    const expires = integer(record.expires)
    if (expires <= Date.now() / 1000) throw new UiError('status.pairExpired')
    const pair = { did: this.remoteDid, leaf: did(this.input.signer.publicKey), expires, secret: encode(this.channel.pairSecret) }
    await savePair(pair)
    if (this.closed) return
    await this.send({ t: 'stored' })
    this.end({ pair }, 2_000)
  }

  private async privateRecord(record: Record<string, unknown>) {
    const view = streamView(record, this.cursor)
    if (view) {
      this.cursor = view.cursor
      if (view.initial) {
        const { replayUntil } = view
        this.replayUntil = replayUntil !== undefined && replayUntil > view.cursor.cursor ? replayUntil : undefined
      }
      this.input.callbacks.view(view.settings, view.cursor, view.gap, view.initial ? this.replayUntil !== undefined : undefined)
      if (view.initial) this.input.callbacks.status('status.connected')
      return
    }
    if (record.t === 'ping' && this.cursor) {
      await this.send({ t: 'pong' })
      return
    }
    if (record.t !== 'events' || !this.cursor || !Array.isArray(record.events) || record.events.length > 64) {
      throw new Error('Unexpected stream record')
    }
    const cursor = integer(record.cursor)
    if (cursor <= this.cursor.cursor || cursor - this.cursor.cursor > 64 || record.events.length > cursor - this.cursor.cursor) {
      throw new Error('Invalid stream cursor')
    }
    const events = record.events.map((entry: unknown) => {
      const event = object(entry)
      const at = integer(event.at)
      if (at > 8_640_000_000_000_000) throw new Error('Invalid event time')
      return { at, data: object(event.data) }
    })
    this.cursor = { stream: this.cursor.stream, cursor }
    const replayDone = this.replayUntil !== undefined && cursor >= this.replayUntil
    if (replayDone) this.replayUntil = undefined
    this.input.callbacks.events(events, this.cursor, replayDone)
    await this.send({ t: 'ack', cursor })
  }

  private approve(allow: boolean) {
    this.enqueue(async () => {
      if (this.approved) return
      this.approved = allow
      await this.send({ t: 'approve', allow })
      if (!allow) this.end({ reason: 'status.pairingDeclined' }, 500)
      else this.input.callbacks.status('status.waitingApprovals')
    })
  }

  requestRevoke(peer: string): boolean {
    if (this.closed || this.input.options.pairing || this.remoteDid !== peer || !this.cursor) return false
    this.enqueue(async () => {
      await this.send({ t: 'revoke' })
      // Keep the transport open briefly to deliver the authenticated control frame.
      this.end({ reason: 'status.pairRemoved', terminal: true }, 1_000)
    })
    return true
  }

  private async send(record: unknown) {
    if (!this.channel || !this.peer) throw new Error('No authenticated connection')
    const frame = await this.channel.seal(record)
    if (!this.closed) this.sendWire(this.peer, { t: 'sealed', frame })
  }
}

export class LiveClient {
  private generation = 0
  private attempt?: Attempt
  private shared?: SharedConnection

  private readonly callbacks: Callbacks

  constructor(callbacks: Callbacks) {
    this.callbacks = callbacks
  }

  stop() {
    this.generation++
    this.attempt?.end()
    this.attempt = undefined
    this.shared?.stop()
    this.shared = undefined
  }

  revoke(did: string) {
    return this.attempt?.requestRevoke(did) ?? false
  }

  share(access: ShareAccess) {
    this.stop()
    const shared = new SharedConnection(access, this.callbacks)
    this.shared = shared
    shared.start()
  }

  pair(code: string) {
    void this.run({ code })
  }

  connect(pair: Pair) {
    void this.run({ pair })
  }

  private async run(input: { code: string } | { pair: Pair }) {
    this.stop()
    const id = this.generation
    const current = () => id === this.generation
    let cursor: Cursor | undefined
    const callbacks: Callbacks = {
      ...this.callbacks,
      view: (...args) => { cursor = args[1]; if (current()) this.callbacks.view(...args) },
      events: (...args) => { cursor = args[1]; if (current()) this.callbacks.events(...args) },
    }
    try {
      const pairing = 'code' in input
      this.callbacks.status(pairing ? 'status.findingHost' : 'status.connectingHost')
      const initialPsk = pairing ? await pairPsk(input.code) : decode(input.pair.secret, 32)
      const signer = await identity(pairing ? undefined : input.pair)
      if (!current()) return
      const start = async (psk: Bytes, options: Options) => {
        const room = await roomFor(psk, options.pairing)
        if (!current()) return {}
        const attempt = new Attempt({ room, psk, signer, options, callbacks })
        this.attempt = attempt
        void attempt.start()
        return attempt.done
      }
      let pair: Pair
      if (pairing) {
        const result = await start(initialPsk, { pairing: true })
        if (!current()) return
        if (!result.pair) throw new UiError(result.reason ?? 'status.pairingEnded')
        pair = result.pair
        this.callbacks.paired(pair)
      } else {
        pair = input.pair
      }
      const secret = pairing ? decode(pair.secret, 32) : initialPsk
      let delay = 1_000
      this.callbacks.status('status.connectingHost')
      while (current() && pair.expires > Date.now() / 1000) {
        const result = await start(secret, { pairing: false, pair, cursor })
        if (!current()) return
        if (result.terminal) {
          if (result.reason === 'status.pairRevoked') this.callbacks.removed(pair.did)
          throw new UiError(result.reason ?? 'status.connectionClosed')
        }
        this.callbacks.status('status.reconnecting', result.reason ?? 'status.disconnected')
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = Math.min(15_000, delay * 2)
      }
      if (current()) this.callbacks.status('status.pairExpired')
    } catch (error) {
      if (current()) this.callbacks.status(errorKey(error, 'status.connectionFailed'))
    }
  }
}
