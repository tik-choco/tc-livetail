import type { MistNode } from '@tik-choco/mistlib-web'
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistseed/mistai'
import { acquireRoom, currentNodeId, ensureMistNode, subscribeRoom } from './lib/mistNode'
import { errorKey, UiError, type Key } from './lib/i18n/errors'
import {
  type Bytes, type Cursor, type Event, type Signer, type Wire, type Channel, type DeferredType,
  binary, ClientHello, decode, did, encode, fingerprint, integer, maxPlaintext, maxWire, object, pairPsk,
  deferredTypes, historyPage, historyPending, parseWire, replayWindow, roomFor, streamBatch, streamView, string, validId, wireBytes,
} from './protocol'
import { identity, listPairs, pinSuite, savePair, type Pair } from './store'
import { attachmentLimits, createUpload, fileHash, fileInfo, requestFits, type Attachment, type AttachmentLimits } from './attachments'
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
  view: (settings: unknown, cursor: Cursor, gap: boolean, replaying?: boolean, requests?: boolean, history?: HistorySource, privateView?: boolean) => void
  events: (events: Event[], cursor: Cursor, replayDone: boolean) => void
  removed: (did: string) => void
}

export interface HistorySource {
  from: number
  through: number
  page: (task: string, kind: DeferredType, before: number) => Promise<ReturnType<typeof historyPage>>
}

type Options = { pairing: true } | { pairing: false; pair: Pair; cursor?: Cursor }
type End = { pair?: Pair; reason?: Key; terminal?: boolean }

export const requestLimit = 4_000
const requestTimeoutMs = 20_000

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

/** The suite now saved with the pair, which another tab may have added. */
async function savedSuite({ did, secret, suite }: Pair) {
  return (await listPairs()).find((row) => row.did === did && row.secret === secret)?.suite ?? suite
}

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
  private historySource?: HistorySource
  private readonly pendingHistory = new Map<string, {
    parse: (record: Record<string, unknown>) => ReturnType<typeof historyPage>
    finish: (page?: ReturnType<typeof historyPage>) => void
  }>()
  private approved = false
  private remoteApproved = false
  private requestsEnabled = false
  attachments?: AttachmentLimits
  private uploading?: ReturnType<typeof createUpload>
  private readonly pendingRequests = new Map<string, (error?: Error) => void>()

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
    this.uploading?.finish(new Error('Host disconnected'))
    for (const request of this.pendingHistory.values()) request.finish()
    for (const finish of this.pendingRequests.values()) finish(new Error('Host disconnected'))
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
        this.sendWire(from, hello.wire)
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
      const saved = this.input.options.pairing ? undefined : this.input.options.pair
      let result: Awaited<ReturnType<ClientHello['finish']>>
      try {
        result = await hello.finish(this.input.room, currentNodeId(), from, this.input.psk, wire, this.input.signer,
          saved?.did, saved?.suite)
      } catch {
        // Continue discovery if an unauthenticated responder sent this.
        return
      }
      if (this.closed) return
      if (saved && !result.channel.suite) {
        // Another tab may have saved a suite since this connection run started.
        saved.suite = await savedSuite(saved)
        if (this.closed || saved.suite !== undefined) return
      }
      this.peer = from
      this.remoteDid = result.remoteDid
      this.channel = result.channel
      this.candidates.clear()
      const { suite } = result.channel
      if (saved && suite && saved.suite === undefined) {
        await pinSuite(saved, suite)
        saved.suite = suite
        if (this.closed) return
      }
      this.sendWire(from, { t: 'finish', frame: result.finish })
      if (this.input.options.pairing) {
        const [hostFingerprint, browserFingerprint] = await Promise.all([
          fingerprint(result.remoteKey), fingerprint(this.input.signer.publicKey),
        ])
        const details = { did: result.remoteDid, fingerprint: hostFingerprint, browserFingerprint, sas: result.channel.sas }
        if (!this.closed) this.input.callbacks.check(details, (allow) => this.approve(allow))
      } else {
        await this.send({ t: 'ready', stream: this.input.options.cursor?.stream, cursor: this.input.options.cursor?.cursor,
          defer: { field: 'type', values: deferredTypes }, replay_window: replayWindow })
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
    const { pairSecret, suite } = this.channel
    const pair: Pair = { did: this.remoteDid, leaf: did(this.input.signer.publicKey), expires, secret: encode(pairSecret), ...(suite && { suite }) }
    await savePair(pair)
    if (this.closed) return
    await this.send({ t: 'stored' })
    this.end({ pair }, 2_000)
  }

  private async privateRecord(record: Record<string, unknown>) {
    if (record.t === 'request_result') {
      if (typeof record.id === 'string' && typeof record.ok === 'boolean') {
        this.pendingRequests.get(record.id)?.(record.ok ? undefined : new Error('Host rejected request'))
      }
      return
    }
    if (record.t === 'upload_state' || record.t === 'chunk_ack') {
      this.uploading?.receive(record)
      return
    }
    if (record.t === 'history_page') {
      const id = string(record.id)
      if (!validId(id) || id.length > 64) throw new Error('Invalid history response ID')
      const pending = this.pendingHistory.get(id)
      if (pending) pending.finish(pending.parse(record))
      return
    }
    this.deadline(25, 'status.hostUnresponsive')
    const view = streamView(record, this.cursor)
    if (view) {
      const firstView = view.initial && this.cursor === undefined
      if (view.initial) {
        const previous = this.cursor ?? (this.input.options.pairing ? undefined : this.input.options.cursor)
        if (previous && !view.gap && (previous.stream !== view.cursor.stream || view.cursor.cursor < previous.cursor)) {
          throw new Error('Invalid resume cursor')
        }
        const { replayUntil, deferredFrom } = view
        this.historySource = undefined
        if (deferredFrom !== undefined && replayUntil !== undefined) {
          const source: HistorySource = {
            from: deferredFrom, through: replayUntil,
            page: (task, kind, before) => this.fetchHistory(source, task, kind, before),
          }
          this.historySource = source
        }
        for (const request of this.pendingHistory.values()) request.finish()
        this.replayUntil = replayUntil !== undefined && replayUntil > view.cursor.cursor ? replayUntil : undefined
      }
      this.cursor = view.cursor
      if (firstView) {
        this.requestsEnabled = record.requests === true
        if (this.requestsEnabled) this.attachments = attachmentLimits(record.attachments)
      }
      this.input.callbacks.view(view.settings, view.cursor, view.gap, view.initial ? this.replayUntil !== undefined : undefined,
        firstView ? this.requestsEnabled : undefined, this.historySource, view.initial ? true : undefined)
      if (view.initial) this.input.callbacks.status('status.connected')
      return
    }
    if (record.t === 'ping' && this.cursor) {
      await this.send({ t: 'pong' })
      return
    }
    if (!this.cursor) throw new Error('Unexpected stream record')
    const { cursor, events } = streamBatch(record, this.cursor.cursor, this.replayUntil, this.historySource !== undefined)
    const position = { stream: this.cursor.stream, cursor }
    const replayDone = cursor === this.replayUntil
    this.input.callbacks.events(events, position, replayDone)
    this.cursor = position
    if (replayDone) this.replayUntil = undefined
    await this.send({ t: 'ack', cursor })
  }

  private fetchHistory(source: HistorySource, task: string, kind: DeferredType, before: number) {
    if (this.closed || source !== this.historySource || this.pendingHistory.size >= historyPending) {
      return Promise.reject(new Error('History unavailable'))
    }
    if (before === source.from) return Promise.resolve({ events: [], gap: false, next: undefined })
    const id = crypto.randomUUID()
    return new Promise<ReturnType<typeof historyPage>>((resolve, reject) => {
      const finish = (page?: ReturnType<typeof historyPage>) => {
        clearTimeout(timer)
        this.pendingHistory.delete(id)
        if (page) resolve(page)
        else reject(new Error('History unavailable'))
      }
      const timer = setTimeout(() => finish(), requestTimeoutMs)
      const pending = { parse: (record: Record<string, unknown>) => historyPage(record, source.from, before, task, kind), finish }
      this.pendingHistory.set(id, pending)
      this.enqueue(async () => {
        if (this.pendingHistory.get(id) === pending) {
          await this.send({ t: 'history', id, match: { field: 'task', value: task },
            before, snapshot: source.through, deferred_value: kind })
        }
      })
    })
  }

  get acceptsRequests() {
    return !this.closed && this.requestsEnabled
  }

  async upload(file: Blob, progress: (offset: number) => void) {
    if (!this.acceptsRequests || !this.attachments || file.size > this.attachments.max_bytes) {
      throw new Error('Attachment unavailable or too large')
    }
    const hash = await fileHash(file, () => !this.closed)
    if (this.closed) throw new Error('Host disconnected')
    if (this.uploading) throw new Error('Upload already pending')
    const send = (record: unknown) => {
      this.enqueue(async () => {
        if (this.uploading === upload) await this.send(record)
      })
    }
    const upload = createUpload(file, send, progress, requestTimeoutMs)
    this.uploading = upload
    send({ t: 'upload', id: upload.id, sha256: hash, size: file.size })
    try {
      await upload.done
      return hash
    } finally {
      this.uploading = undefined
    }
  }

  async uploadFiles(files: readonly File[], progress?: (percent: number) => void) {
    const limits = this.attachments
    if (!limits || files.length > limits.max_files || files.some((file) => file.size > limits.max_bytes)) {
      throw new Error('Attachment limit exceeded')
    }
    const total = files.reduce((sum, file) => sum + file.size, 0)
    let sent = 0
    const metadata: Attachment[] = []
    for (const file of files) {
      const hash = await this.upload(file, (offset) => {
        progress?.(total ? Math.floor(100 * (sent + offset) / total) : 100)
      })
      metadata.push(fileInfo(file, hash))
      sent += file.size
    }
    return metadata
  }

  request(id: string, text: string, files?: Attachment[]): Promise<void> {
    if (!this.acceptsRequests) return Promise.reject(new Error('Host does not accept requests'))
    if (this.pendingRequests.has(id)) return Promise.reject(new Error('Request already pending'))
    const record = { t: 'request', id, text, files }
    if (binary(record).length > maxPlaintext) return Promise.reject(new Error('Request frame is too large'))
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer)
        this.pendingRequests.delete(id)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(() => finish(new Error('Request timed out')), requestTimeoutMs)
      this.pendingRequests.set(id, finish)
      this.enqueue(async () => {
        if (this.pendingRequests.get(id) === finish) await this.send(record)
      })
    })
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
  private readonly retryIds = new Map<string, string>()
  private reconnected?: (attempt?: Attempt) => void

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
    this.reconnected?.()
    this.retryIds.clear()
  }

  get attachments() {
    return this.attempt?.acceptsRequests ? this.attempt.attachments : undefined
  }

  async upload(file: Blob, onProgress: (offset: number) => void) {
    if (!this.attempt) throw new Error('Host disconnected')
    return this.attempt.upload(file, onProgress)
  }

  private waitForReconnect(): Promise<Attempt> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.reconnected?.(), 45_000)
      this.reconnected = (attempt) => {
        clearTimeout(timer)
        this.reconnected = undefined
        if (attempt?.attachments) resolve(attempt)
        else reject(new Error('Host disconnected'))
      }
    })
  }

  async request(input: string, files: readonly File[] = [], progress?: (percent: number) => void): Promise<void> {
    const text = input.trim()
    if (!text || [...text].length > requestLimit) throw new Error('Invalid request text')
    let attempt = this.attempt
    if (!attempt?.acceptsRequests) throw new Error('Host does not accept requests')
    let metadata: Attachment[] | undefined
    if (files.length) {
      if (files.length > 10 || !requestFits(text, files)) throw new Error('Request frame is too large')
      const generation = this.generation
      try {
        metadata = await attempt.uploadFiles(files, progress)
      } catch (error) {
        // Only retry the upload phase. A lost request_result needs an explicit
        // retry with the same request ID, just like a text-only submission.
        if (attempt.acceptsRequests || generation !== this.generation || !this.attempt || this.reconnected) throw error
        attempt = this.attempt.acceptsRequests ? this.attempt : await this.waitForReconnect()
        metadata = await attempt.uploadFiles(files, progress)
      }
      if (generation !== this.generation) throw new Error('Host disconnected')
    }
    const key = JSON.stringify([text, metadata])
    const id = this.retryIds.get(key) ?? crypto.randomUUID()
    this.retryIds.set(key, id)
    await attempt.request(id, text, metadata)
    if (this.retryIds.get(key) === id) this.retryIds.delete(key)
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
      view: (...args) => {
        if (current()) {
          this.callbacks.view(...args)
          cursor = args[1]
          if (args[4] !== undefined) this.reconnected?.(this.attempt)
        }
      },
      events: (...args) => {
        if (current()) {
          this.callbacks.events(...args)
          cursor = args[1]
        }
      },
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
        // The caller's copy may predate the suite saved by an earlier connection.
        const suite = await savedSuite(input.pair)
        if (!current()) return
        pair = { ...input.pair, suite }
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
    } finally {
      if (current()) {
        this.attempt = undefined
        this.reconnected?.()
      }
    }
  }
}
