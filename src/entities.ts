import { EventSeries } from './event-series'
import { atPath, eventValue, matchesFilter, numericValue, valueLabel, type Settings } from './view'
import type { Event } from './protocol'

export type TimedEvent = { event: Event; at: number }
export type IndexedEvent = TimedEvent & { order: number }
type Alias = { field: string; id: string | number }
export type Visit = { stage: string; start: number; end?: number }

export interface Entity {
  key: string
  id: string
  label?: string
  fields: Map<string, string>
  measures: Map<string, number>
  flags: Set<string>
  lastAt?: number
  expired?: boolean
  started?: number
  closed?: { at: number; outcome: string }
  current?: Visit
  visits: Visit[]
}

type Entry = IndexedEvent & {
  label?: string
  fields: [string, string][]
  measures: [string, number][]
  flags: string[]
  stage?: string
  outcome?: string
}
type Group = { order: number; entity: Entity; aliases: Map<string, Alias>; entries: Entry[] }
const orderByTime = (a: Entry, b: Entry) => a.at - b.at || a.order - b.order
const noEvents: readonly IndexedEvent[] = []
type Deadline = { at: number; entity: Entity }

export class EntityModel {
  readonly open = new Set<Entity>()
  readonly closed = new EventSeries<Entity>((entity) => entity.closed!.at)
  private readonly aliases = new Map<string, Group>()
  private readonly eventAliases = new WeakMap<Event, string>()
  private readonly stages = new Map<string, string>()
  private readonly fields: Set<string>
  private readonly expiry?: number
  private readonly deadlines: Deadline[] = []
  private readonly scheduled = new WeakMap<Entity, Deadline>()
  private readonly settings: Settings
  private order = 0

  constructor(settings: Settings) {
    this.settings = settings
    this.fields = new Set([...settings.entity.fields, ...settings.entity.actor, ...(settings.entity.detailFields ?? [])])
    this.expiry = settings.entity.expireAfterMinutes && settings.entity.expireAfterMinutes * 60_000
    for (const { name, on } of settings.entity.stages) {
      for (const type of on) if (!this.stages.has(type)) this.stages.set(type, name)
    }
  }

  entityForEvent(event: Event) {
    const alias = this.eventAliases.get(event)
    return alias === undefined ? undefined : this.aliases.get(alias)?.entity
  }

  findEntity(id: string) {
    const number = Number(id)
    for (const field of this.settings.entity.id) {
      const group = this.aliases.get(JSON.stringify([field, id]))
        ?? (Number.isFinite(number) && String(number) === id ? this.aliases.get(JSON.stringify([field, number])) : undefined)
      if (group) return group.entity
    }
  }

  entityAliases(entity: Entity): Iterable<Alias> {
    return this.aliases.get(entity.key)?.aliases.values() ?? []
  }

  entityEvents(entity: Entity): readonly IndexedEvent[] {
    return this.aliases.get(entity.key)?.entries ?? noEvents
  }

  append(batch: readonly TimedEvent[]) {
    const replay = new Set<Group>()
    const changed = new Set<Group>()
    for (const event of batch) this.ingest(event, replay, changed)
    for (const group of changed) {
      if (replay.has(group)) {
        this.reset(group.entity)
        group.entries.sort(orderByTime)
        for (const entry of group.entries) this.apply(group.entity, entry)
      }
      const { entity } = group
      if (this.expiry !== undefined && entity.current) {
        this.schedule(entity, entity.lastAt! + this.expiry)
      }
    }
  }

  private ingest({ event, at }: TimedEvent, replay: Set<Group>, changed: Set<Group>) {
    const { entity: settings } = this.settings
    const ids: [string, Alias][] = []
    for (const path of settings.id) {
      const raw = atPath(event.data, path)
      if ((typeof raw === 'string' && raw.trim()) || (typeof raw === 'number' && Number.isFinite(raw))) {
        ids.push([JSON.stringify([path, raw]), { field: path, id: raw }])
      }
    }
    if (!ids.length) return
    this.eventAliases.set(event, ids[0][0])

    const entry: Entry = {
      event, at, order: ++this.order, fields: [], measures: [], flags: [],
      label: valueLabel(atPath(event.data, settings.label)),
    }
    const type = valueLabel(eventValue(event, 'type', this.settings)) ?? ''
    entry.stage = this.stages.get(type)
    entry.outcome = settings.done.get(type)
    for (const path of this.fields) {
      const value = valueLabel(atPath(event.data, path))
      if (value !== undefined) entry.fields.push([path, value])
    }
    for (const [name, path] of settings.measures) {
      const value = numericValue(atPath(event.data, path))
      if (value !== undefined) entry.measures.push([name, value])
    }
    for (const [name, { filter }] of settings.flags) {
      if (matchesFilter(event, filter, this.settings)) entry.flags.push(name)
    }

    const linked = new Set<Group>()
    for (const [alias] of ids) {
      const known = this.aliases.get(alias)
      if (known) linked.add(known)
    }
    const groups = [...linked].sort((a, b) => b.aliases.size - a.aliases.size || a.order - b.order)
    const group = groups[0] ?? {
      order: entry.order,
      entity: {
        key: ids[0][0], id: String(ids[0][1].id), fields: new Map(), measures: new Map(), flags: new Set(), visits: [],
      },
      aliases: new Map<string, Alias>(), entries: [],
    }
    for (const [alias, value] of ids) {
      group.aliases.set(alias, value)
      this.aliases.set(alias, group)
    }

    const previous = group.entries.at(-1)
    group.entries.push(entry)
    if (groups.length > 1 || (previous && orderByTime(previous, entry) > 0)
        || (group.entity.expired && at < group.entity.closed!.at)) {
      replay.add(group)
      for (const other of groups.slice(1)) {
        replay.delete(other)
        changed.delete(other)
        this.reset(other.entity)
        if (other.order < group.order) {
          this.reset(group.entity)
          group.order = other.order
          group.entity = other.entity
        }
        for (const [alias, value] of other.aliases) {
          group.aliases.set(alias, value)
          this.aliases.set(alias, group)
        }
        for (const item of other.entries) group.entries.push(item)
      }
    }
    if (!replay.has(group)) this.apply(group.entity, entry)
    changed.add(group)
  }

  private reset(entity: Entity) {
    this.scheduled.delete(entity)
    this.open.delete(entity)
    if (entity.closed) this.closed.remove(entity)
    entity.fields.clear()
    entity.measures.clear()
    entity.flags.clear()
    entity.visits = []
    entity.label = entity.started = entity.closed = entity.current = undefined
    entity.lastAt = entity.expired = undefined
  }

  private apply(entity: Entity, entry: Entry) {
    const { at, stage, outcome, label, fields } = entry
    if (entity.current && this.expiry !== undefined && at >= entity.lastAt! + this.expiry && !outcome) {
      this.close(entity, entity.lastAt! + this.expiry, 'lost')
      entity.expired = true
    }
    entity.lastAt = at
    if (label !== undefined) entity.label = label
    for (const [path, value] of fields) entity.fields.set(path, value)
    for (const [name, value] of entry.measures) entity.measures.set(name, (entity.measures.get(name) ?? 0) + value)
    for (const name of entry.flags) entity.flags.add(name)
    if (entity.expired && outcome) {
      this.closed.remove(entity)
      entity.closed = undefined
      entity.expired = undefined
      entity.current = entity.visits.at(-1)!
      entity.current.end = undefined
    }
    if (entity.closed || (!stage && !outcome)) return
    if (outcome) {
      this.close(entity, at, outcome)
    } else if (stage && stage !== entity.current?.stage) {
      this.endVisit(entity.current, at)
      entity.started ??= at
      entity.current = { stage, start: at }
      entity.visits.push(entity.current)
      this.open.add(entity)
    }
  }

  private endVisit(visit: Visit | undefined, at: number) {
    if (visit) visit.end = at
  }

  private close(entity: Entity, at: number, outcome: string) {
    this.endVisit(entity.current, at)
    entity.closed = { at, outcome }
    entity.current = undefined
    this.open.delete(entity)
    this.scheduled.delete(entity)
    if (entity.started !== undefined) this.closed.add(entity)
  }

  private schedule(entity: Entity, at: number) {
    if (this.scheduled.get(entity)?.at === at) return
    const deadline = { at, entity }
    this.scheduled.set(entity, deadline)
    const heap = this.deadlines
    let index = heap.length
    while (index > 0) {
      const parent = (index - 1) >>> 1
      if (heap[parent].at <= at) break
      heap[index] = heap[parent]
      index = parent
    }
    heap[index] = deadline
  }

  expire(now: number) {
    let changed = false
    const heap = this.deadlines
    while (heap.length && heap[0].at <= now) {
      const deadline = heap[0]
      const last = heap.pop()!
      if (heap.length) {
        let index = 0
        while (index * 2 + 1 < heap.length) {
          let child = index * 2 + 1
          if (child + 1 < heap.length && heap[child + 1].at < heap[child].at) child++
          if (last.at <= heap[child].at) break
          heap[index] = heap[child]
          index = child
        }
        heap[index] = last
      }
      const { entity, at } = deadline
      if (this.scheduled.get(entity) !== deadline) continue
      this.close(entity, at, 'lost')
      entity.expired = true
      changed = true
    }
    return changed
  }
}

export function durationStats(durations: number[]) {
  const sorted = durations.sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return {
    median: sorted.length ? (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : undefined,
    p90: sorted[Math.ceil(sorted.length * 0.9) - 1],
  }
}
