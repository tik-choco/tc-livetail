import { useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks'
import type { HistorySource } from '../live'
import { historyPending, type DeferredType, type Event } from '../protocol'
import { runId } from '../workbench/plan'

export type HistoryStatus = 'loading' | 'failed'
type Entry = {
  task: string
  kind: DeferredType
  before: number
  watchers: number
  pending: boolean
  gap: boolean
  status: HistoryStatus | 'done'
}

export class ActivityHistory {
  private readonly entries = new Map<string, Entry>()
  private readonly queue = new Set<Entry>()
  private pending = 0
  private stopped = false
  private timer?: ReturnType<typeof setTimeout>

  private readonly source: HistorySource
  private readonly append: (events: Event[]) => void
  private readonly changed: () => void

  constructor(source: HistorySource, append: (events: Event[]) => void, changed: () => void) {
    this.source = source
    this.append = append
    this.changed = changed
  }

  status(task: string, kind: DeferredType): HistoryStatus | undefined {
    if (!runId(task) || this.source.from === this.source.through) return
    const status = this.entries.get(kind + ':' + task)?.status ?? 'loading'
    if (status !== 'done') return status
  }

  watch(tasks: readonly string[], kind: DeferredType) {
    if (this.source.from === this.source.through) return
    const entries = tasks.map(task => {
      const key = kind + ':' + task
      let entry = this.entries.get(key)
      if (!entry) {
        entry = { task, kind, before: this.source.through, watchers: 0, pending: false, gap: false, status: 'loading' }
        this.entries.set(key, entry)
      }
      entry.watchers++
      if (!entry.pending && entry.status === 'loading') this.queue.add(entry)
      return entry
    })
    this.pump()
    return () => {
      for (const entry of entries) {
        if (--entry.watchers) continue
        this.queue.delete(entry)
        if (entry.kind === 'log' && !entry.pending) this.entries.delete('log:' + entry.task)
      }
    }
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.queue.clear()
  }

  private pump() {
    for (const entry of this.queue) {
      if (this.stopped || this.pending >= historyPending) break
      this.queue.delete(entry)
      this.pending++
      entry.pending = true
      void this.fetch(entry)
    }
  }

  private async fetch(entry: Entry) {
    try {
      const page = await this.source.page(entry.task, entry.kind, entry.before)
      if (this.stopped) return
      this.append(page.events)
      entry.gap ||= page.gap
      if (page.next === undefined) entry.status = entry.gap ? 'failed' : 'done'
      else entry.before = page.next
    } catch {
      entry.status = 'failed'
    } finally {
      this.pending--
      entry.pending = false
      if (!this.stopped) {
        if (entry.watchers && entry.status === 'loading') this.queue.add(entry)
        if (!entry.watchers && entry.kind === 'log') this.entries.delete('log:' + entry.task)
        if (entry.watchers && entry.status !== 'loading' && this.timer === undefined) {
          this.timer = setTimeout(() => {
            this.timer = undefined
            this.changed()
          }, 100)
        }
        this.pump()
      }
    }
  }
}

export function useActivityHistory(source: HistorySource | undefined, append: (events: Event[]) => void) {
  const [, update] = useState(0)
  const history = useMemo(() => source && new ActivityHistory(source, append, () => update(v => v + 1)), [source, append])
  useLayoutEffect(() => () => history?.stop(), [history])
  return history
}

export function useWatchHistory(history: ActivityHistory | undefined, tasks: readonly string[], kind: DeferredType, enabled = true) {
  const watched = [...new Set(tasks.filter(runId))].join(' ')
  useEffect(() => enabled && watched && history ? history.watch(watched.split(' '), kind) : undefined, [enabled, history, watched, kind])
  if (!history) return
  let failed = false
  for (const task of tasks) {
    const status = history.status(task, kind)
    if (status === 'loading') return 'loading'
    if (status === 'failed') failed = true
  }
  return failed ? 'failed' : undefined
}

export function historyStatus(...statuses: (HistoryStatus | undefined)[]): HistoryStatus | undefined {
  return statuses.includes('loading') ? 'loading' : statuses.includes('failed') ? 'failed' : undefined
}
