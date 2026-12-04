import {
  type Bytes, type Cursor, type Event, type Signer, type Wire, type Channel,
  ClientHello, decode, encode, fingerprint, integer, maxWire, object, pairPsk,
  parseWire, roomFor, string, validId, wireBytes,
} from './protocol'
import { identity, savePair, type Pair } from './store'

type Mist = typeof import('@tik-choco/mistlib-web')
type MistNode = import('@tik-choco/mistlib-web').MistNode
export const defaultRelays = [
  'wss://nostr.fediverse.jp',
  'wss://relay-jp.nostr.wirednet.jp',
  'wss://relay.primal.net',
] as const

export function readRelays(input: string): string[] {
  const list = [...new Set(input.split(/[\s,]+/).filter(Boolean))]
  if (list.length === 0) return [...defaultRelays]
  if (list.length > 16 || list.some((entry) => {
    const url = new URL(entry)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    return entry.length > 2048 || !(url.protocol === 'wss:' || (url.protocol === 'ws:' && loopback)) || url.username || url.password
  })) throw new Error('Enter secure Nostr relay URLs or a loopback relay')
  return list
}

interface Callbacks {
  status: (text: string) => void
  check: (peer: { did: string; fingerprint: string; sas: string }, decide: (allow: boolean) => void) => void
  paired: (peer: Pair) => void
  view: (settings: unknown, cursor: Cursor, gap: boolean) => void
  events: (events: Event[], cursor: Cursor) => void
  removed: (did: string) => void
}

type Options = { pairing: true } | { pairing: false; pair: Pair; cursor?: Cursor }
type End = { pair?: Pair; reason?: string; terminal?: boolean }

class Transport {
  readonly id = crypto.randomUUID()
  readonly rooms = new Map<string, Attempt>()
  readonly node: MistNode

  constructor(readonly mist: Mist, readonly relays: string[]) {
    this.node = new mist.MistNode(this.id, {
      signaling: { mode: 'nostr', nostr: { relays, inviteSalt: 'livetail-v1', inviteCode: 'livetail-discovery-v1' } },
    })
  }

  async init() {
    await this.node.init()
    this.node.onEvent((type, from, payload, room) => this.rooms.get(room)?.event(type, from, payload))
  }

  send(room: string, peer: string, packet: Wire) {
    if (!validId(peer)) throw new Error('Missing peer ID')
    this.node.sendMessage(peer, wireBytes(packet), this.mist.DELIVERY_RELIABLE, room)
  }
}

class Attempt {
  readonly done: Promise<End>
  private complete!: (end: End) => void
  private closed = false
  private joined: Promise<void> = Promise.resolve()
  private work: Promise<void> = Promise.resolve()
  private depth = 0
  private readonly candidates = new Map<string, ClientHello>()
  private peer?: string
  private remoteDid?: string
  private channel?: Channel
  private timer?: ReturnType<typeof setTimeout>
  private cursor?: Cursor
  private approved = false
  private remoteApproved = false

  constructor(
    private readonly transport: Transport,
    private readonly room: string,
    private readonly psk: Bytes,
    private readonly signer: Signer,
    private readonly relays: string[],
    private readonly options: Options,
    private readonly callbacks: Callbacks,
  ) {
    this.done = new Promise((resolve) => { this.complete = resolve })
  }

  async start() {
    this.transport.rooms.set(this.room, this)
    this.deadline(this.options.pairing ? 120 : 32, this.options.pairing ? 'Pairing timed out' : 'Waiting for the host timed out')
    try {
      this.joined = this.transport.node.joinRoomAsync(this.room)
      await this.joined
    } catch {
      this.end({ reason: 'Could not join the Nostr room' })
    }
  }

  end(result: End = {}, delay = 0) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.candidates.clear()
    if (this.transport.rooms.get(this.room) === this) this.transport.rooms.delete(this.room)
    const depart = async () => {
      await this.joined.catch(() => undefined)
      if (!this.transport.rooms.has(this.room) && this.transport.node.isRoomJoined(this.room)) {
        await this.transport.node.leaveRoomAsync(this.room)
      }
    }
    if (delay) setTimeout(() => { void depart().catch(() => undefined) }, delay)
    else void depart().catch(() => undefined)
    this.complete(result)
  }

  private deadline(seconds: number, reason: string) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end({ reason }), seconds * 1000)
  }

  private enqueue(task: () => Promise<void>) {
    if (this.closed) return
    if (this.depth >= 128) {
      this.end({ reason: 'Incoming queue limit reached' })
      return
    }
    this.depth++
    this.work = this.work.then(async () => {
      if (!this.closed) await task()
    }).catch((error: unknown) => {
      this.end({ reason: error instanceof Error ? error.message : 'Connection failed' })
    }).finally(() => { this.depth-- })
  }

  event(type: number, from: string, payload: unknown) {
    const mist = this.transport.mist
    if (type === mist.EVENT_ROOM_JOIN_FAILED) {
      this.end({ reason: 'Could not join the Nostr room' })
      return
    }
    if (!validId(from) || from === this.transport.id) return
    if (type === mist.EVENT_PEER_CONNECTED) {
      this.enqueue(async () => {
        if (this.peer || this.candidates.has(from) || this.candidates.size >= 8) return
        const hello = await ClientHello.create()
        if (this.closed) return
        this.candidates.set(from, hello)
        this.transport.send(this.room, from, { t: 'hello', key: encode(hello.key) })
      })
    }
    if (type === mist.EVENT_PEER_DISCONNECTED) {
      this.enqueue(async () => {
        this.candidates.delete(from)
        if (this.peer === from) this.end({ reason: 'Host disconnected' })
      })
    }
    if (type === mist.EVENT_RAW && payload instanceof Uint8Array && payload.length <= maxWire) {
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
        result = await hello.finish(this.room, this.transport.id, from, this.psk, wire, this.signer,
          this.options.pairing ? undefined : this.options.pair.did)
      } catch {
        // Continue discovery if an unauthenticated responder sent this.
        return
      }
      if (this.closed) return
      this.peer = from
      this.remoteDid = result.remoteDid
      this.channel = result.channel
      this.candidates.clear()
      this.transport.send(this.room, from, { t: 'finish', frame: result.finish })
      if (this.options.pairing) {
        const details = { did: result.remoteDid, fingerprint: await fingerprint(result.remoteKey), sas: result.channel.sas }
        if (!this.closed) this.callbacks.check(details, (allow) => this.approve(allow))
      } else {
        await this.send({ t: 'ready', stream: this.options.cursor?.stream, cursor: this.options.cursor?.cursor })
      }
      return
    }
    if (wire.t !== 'sealed' || from !== this.peer || !this.channel) return
    const record = object(await this.channel.open(wire.frame))
    if (this.closed) return
    if (record.t === 'close') {
      this.end({ reason: string(record.reason).slice(0, 140), terminal: true })
    } else if (this.options.pairing) {
      await this.pairRecord(record)
    } else {
      this.deadline(25, 'Host stopped responding')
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
    if (expires <= Date.now() / 1000) throw new Error('Pair expired')
    const pair = { did: this.remoteDid, expires, relays: this.relays, secret: encode(this.channel.pairSecret) }
    await savePair(pair)
    if (this.closed) return
    await this.send({ t: 'stored' })
    this.end({ pair }, 2_000)
  }

  private async privateRecord(record: Record<string, unknown>) {
    if (record.t === 'view') {
      const stream = string(record.stream)
      if (!validId(stream) || typeof record.gap !== 'boolean') throw new Error('Invalid stream metadata')
      this.cursor = { stream, cursor: integer(record.cursor) }
      this.callbacks.view(record.settings, this.cursor, record.gap)
      this.callbacks.status('Connected')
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
    this.callbacks.events(events, this.cursor)
    await this.send({ t: 'ack', cursor })
  }

  private approve(allow: boolean) {
    this.enqueue(async () => {
      if (this.approved) return
      this.approved = allow
      await this.send({ t: 'approve', allow })
      if (!allow) this.end({ reason: 'Pairing declined' }, 500)
      else this.callbacks.status('Waiting for both approvals')
    })
  }

  requestRevoke(peer: string): boolean {
    if (this.closed || this.options.pairing || this.remoteDid !== peer || !this.cursor) return false
    this.enqueue(async () => {
      await this.send({ t: 'revoke' })
      // Keep the transport open briefly to deliver the authenticated control frame.
      this.end({ reason: 'Pair removed', terminal: true }, 1_000)
    })
    return true
  }

  private async send(record: unknown) {
    if (!this.channel || !this.peer) throw new Error('No authenticated connection')
    const frame = await this.channel.seal(record)
    if (!this.closed) this.transport.send(this.room, this.peer, { t: 'sealed', frame })
  }
}

export class LiveClient {
  private generation = 0
  private transport?: Transport
  private setup: Promise<void> = Promise.resolve()
  private attempt?: Attempt

  constructor(private readonly callbacks: Callbacks) {}

  stop() {
    this.generation++
    this.attempt?.end()
    this.attempt = undefined
  }

  revoke(did: string) {
    return this.attempt?.requestRevoke(did) ?? false
  }

  pair(code: string, relays: string[]) {
    void this.run({ code, relays })
  }

  connect(pair: Pair) {
    void this.run({ pair })
  }

  private async getTransport(relays: string[], id: number): Promise<Transport | undefined> {
    let selected: Transport | undefined
    const setup = this.setup.catch(() => undefined).then(async () => {
      if (id !== this.generation) return
      if (!this.transport || JSON.stringify(this.transport.relays) !== JSON.stringify(relays)) {
        this.transport?.node.leaveAllRooms()
        this.transport = undefined
        const mist = await import('@tik-choco/mistlib-web')
        if (id !== this.generation) return
        const node = new Transport(mist, relays)
        await node.init()
        this.transport = node
      }
      selected = this.transport
    })
    this.setup = setup
    await setup
    return selected
  }

  private async run(input: { code: string; relays: string[] } | { pair: Pair }) {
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
      const signer = await identity()
      const relays = 'pair' in input ? input.pair.relays : input.relays
      if (!current()) return
      const transport = await this.getTransport(relays, id)
      if (!transport || !current()) return
      const start = async (psk: Bytes, options: Options) => {
        const room = await roomFor(psk, options.pairing)
        if (!current()) return {}
        const attempt = new Attempt(transport, room, psk, signer, relays, options, callbacks)
        this.attempt = attempt
        void attempt.start()
        return attempt.done
      }
      let pair: Pair
      if ('code' in input) {
        this.callbacks.status('Finding host…')
        const result = await start(await pairPsk(input.code), { pairing: true })
        if (!current()) return
        if (!result.pair) throw new Error(result.reason ?? 'Pairing ended')
        pair = result.pair
        this.callbacks.paired(pair)
      } else {
        pair = input.pair
      }
      const secret = decode(pair.secret, 32)
      let delay = 1_000
      while (current() && pair.expires > Date.now() / 1000) {
        this.callbacks.status('Connecting to host…')
        const result = await start(secret, { pairing: false, pair, cursor })
        if (!current()) return
        if (result.terminal) {
          if (result.reason?.startsWith('Pair revoked')) this.callbacks.removed(pair.did)
          throw new Error(result.reason ?? 'Connection closed')
        }
        this.callbacks.status((result.reason ?? 'Disconnected') + ' · Retrying…')
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = Math.min(15_000, delay * 2)
      }
      if (current()) this.callbacks.status('Pair expired')
    } catch (error) {
      if (current()) this.callbacks.status(error instanceof Error ? error.message : 'Unable to connect')
    }
  }
}
