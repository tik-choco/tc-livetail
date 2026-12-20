import type { Cursor, Event } from './protocol'
import type { ShareBatch, ShareHead, ShareQuery, ShareRecord } from './share-protocol'

export const maxLiveBatches = 32

type Snapshot = Extract<ShareRecord, { t: 'snapshot' }>
type HistoryPage = Extract<ShareRecord, { t: 'history' }>

export interface ShareCallbacks {
  view: (settings: unknown, cursor: Cursor, gap: boolean, replaying?: boolean) => void
  events: (events: Event[], cursor: Cursor, replayDone: boolean) => void
}

export class ShareStream {
  private latest?: ShareHead
  private position?: Cursor
  private replay?: { through: number; cutoff: number }
  private revision?: number
  private target = 0
  private readonly buffered = new Map<number, ShareBatch>()
  private readonly callbacks: ShareCallbacks

  constructor(callbacks: ShareCallbacks) {
    this.callbacks = callbacks
  }

  get beacon() { return this.latest?.beacon }

  reconnect() {
    this.latest = undefined
    this.buffered.clear()
    this.target = 0
  }

  head(record: ShareHead) {
    if (this.latest && record.beacon <= this.latest.beacon) return
    if (this.latest && this.latest.stream !== record.stream) {
      this.buffered.clear()
      this.target = 0
    }
    this.latest = record
    this.target = Math.max(this.target, record.head)
    if (this.position?.stream === record.stream && this.revision !== record.revision) {
      this.revision = record.revision
      this.callbacks.view(record.settings, this.position, false)
    }
  }

  live(batch: ShareBatch) {
    if (batch.stream !== this.latest?.stream) return
    const cursor = this.position?.stream === batch.stream ? this.position.cursor : 0
    if (batch.end <= cursor) return
    this.target = Math.max(this.target, batch.end)
    const previous = this.buffered.get(batch.start)
    if (previous && previous.end >= batch.end) return
    this.buffered.set(batch.start, batch)
    if (this.buffered.size > maxLiveBatches) {
      // Keep the batches nearest to the next cursor and recover the rest from History.
      this.buffered.delete(Math.max(...this.buffered.keys()))
    }
  }

  drain() {
    if (!this.position || this.replay || this.position.stream !== this.latest?.stream) return
    for (const batch of [...this.buffered.values()].sort((a, b) => a.start - b.start)) {
      if (batch.start > this.position.cursor) break
      this.buffered.delete(batch.start)
      if (batch.end > this.position.cursor) {
        this.advance(batch, batch.events.slice(this.position.cursor - batch.start))
      }
    }
  }

  query(): ShareQuery | undefined {
    if (!this.latest) return
    if (!this.position || this.position.stream !== this.latest.stream) return { t: 'snapshot' }
    const { stream, cursor: after } = this.position
    const through = this.replay?.through ?? this.target
    if (through > after) return { t: 'history', stream, after, through, cutoff: this.replay?.cutoff }
  }

  snapshot(record: Snapshot, query: ShareQuery) {
    if (!this.latest || this.latest.stream !== record.stream) return
    if (query.t === 'history' && this.position?.stream === query.stream && this.position.cursor !== query.after) return
    const gap = record.gap || (this.position !== undefined && this.position.stream !== record.stream)
    this.position = { stream: record.stream, cursor: record.start }
    this.target = Math.max(this.target, record.head)
    this.replay = record.start < record.head ? { through: record.head, cutoff: record.cutoff } : undefined
    this.revision = this.latest.revision
    this.callbacks.view(this.latest.settings, this.position, gap, this.replay !== undefined)
    this.drain()
  }

  history(page: HistoryPage, query: ShareQuery) {
    if (query.t !== 'history' || page.stream !== this.position?.stream || page.stream !== query.stream ||
      page.start !== this.position.cursor || page.start !== query.after || page.end > query.through ||
      (query.cutoff === undefined && page.events.length !== page.end - page.start)) return
    this.advance(page, page.events)
    this.drain()
  }

  private advance(batch: ShareBatch, events: Event[]) {
    this.position = { stream: batch.stream, cursor: batch.end }
    const replayDone = this.replay !== undefined && batch.end >= this.replay.through
    if (replayDone) this.replay = undefined
    this.callbacks.events(events, this.position, replayDone)
  }
}
