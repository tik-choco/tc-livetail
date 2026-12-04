import { durationStats, type Entity, type TimedEvent } from './entities'
import { httpLink } from './links'
import { eventValue, matchesFilter, rankedTotals, valueLabel, type PanelSpec, type Settings } from './view'

export type VersionMark = { at: number; action: string; note?: string }
type VersionEventRow = { version: string; first: number; last: number; note?: string; marks: VersionMark[] }

export const defaultVersionSpec: PanelSpec<'versions'> = {
  kind: 'versions', field: 'version', short: 7, filter: new Map(),
}

function longestVersions(ids: Iterable<string>) {
  const sorted = [...new Set(ids)].sort()
  return sorted.filter((id, index) => id.length < 7 || !sorted[index + 1]?.startsWith(id))
}

function uniqueVersion(prefix: string, sorted: readonly string[]) {
  if (prefix.length < 7) return
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (sorted[middle] < prefix) low = middle + 1
    else high = middle
  }
  if (sorted[low]?.startsWith(prefix) && !sorted[low + 1]?.startsWith(prefix)) return sorted[low]
}

export function versionEvents(events: readonly TimedEvent[], settings: Settings, spec: PanelSpec<'versions'>) {
  const { marks, notes } = spec
  type Sighting = VersionEventRow & { noteOrder?: number }
  const byId = new Map<string, Sighting>()
  for (const [index, { event, at }] of events.entries()) {
    const version = valueLabel(eventValue(event, spec.field, settings))
    if (version === undefined) continue
    const action = marks && matchesFilter(event, marks.filter, settings)
      ? valueLabel(eventValue(event, marks.by, settings)) : undefined
    const isNote = notes && matchesFilter(event, notes.filter, settings)
    const seen = !isNote && (action !== undefined || matchesFilter(event, spec.filter, settings))
    const note = isNote ? valueLabel(eventValue(event, notes.text, settings)) : undefined
    if (!seen && note === undefined && action === undefined) continue
    let row = byId.get(version)
    if (!row) byId.set(version, row = { version, first: Infinity, last: -Infinity, marks: [] })
    if (seen) {
      row.first = Math.min(row.first, at)
      row.last = Math.max(row.last, at)
    }
    if (note !== undefined) {
      row.note = note
      row.noteOrder = index
    }
    if (action !== undefined) {
      const reason = marks?.note ? valueLabel(eventValue(event, marks.note, settings)) : undefined
      row.marks.push({ at, action, note: reason === undefined || httpLink(reason) ? reason : truncateLabel(reason, 160) })
    }
  }
  const merged = new Map<string, Sighting>()
  const longest = longestVersions(byId.keys())
  for (const row of byId.values()) {
    const version = uniqueVersion(row.version, longest) ?? row.version
    const existing = merged.get(version)
    if (existing) {
      existing.first = Math.min(existing.first, row.first)
      existing.last = Math.max(existing.last, row.last)
      if (row.noteOrder !== undefined && row.noteOrder > (existing.noteOrder ?? -1)) {
        existing.note = row.note
        existing.noteOrder = row.noteOrder
      }
      for (const mark of row.marks) existing.marks.push(mark)
    } else merged.set(version, { ...row, version })
  }
  const versions = new Map<string, VersionEventRow>()
  for (const { version, first, last, note, marks } of merged.values()) {
    if (first !== Infinity) versions.set(version, { version, first, last, note, marks: marks.sort((a, b) => a.at - b.at) })
  }
  return versions
}

export function truncateLabel(value: string, length: number, suffix = '…') {
  if (value.length <= length) return value
  const chars = Array.from(value)
  return chars.length <= length ? value : chars.slice(0, length).join('') + suffix
}

type MetricsInput = {
  entities: Entity[]
  done: number
  outcomes: Map<string, number>
  durations: number[]
  succeededMeasure: number
  failures: Map<string, number>
}

export function versionMetrics(
  versions: ReadonlyMap<string, VersionEventRow>, open: readonly Entity[], closed: readonly Entity[], spec: PanelSpec<'versions'>,
) {
  const metrics = new Map<string, MetricsInput>()
  const longest = longestVersions(versions.keys())
  const aliases = new Map<string, string | undefined>()
  const resolve = (id: string) => {
    if (versions.has(id)) return id
    if (!aliases.has(id)) {
      let match = uniqueVersion(id, longest)
      if (match === undefined) {
        for (let length = id.length - 1; length >= 7; length--) {
          const prefix = id.slice(0, length)
          if (!versions.has(prefix)) continue
          // An observed prefix with multiple descendants is ambiguous.
          if (uniqueVersion(prefix, longest) === prefix) match = prefix
          break
        }
      }
      aliases.set(id, match)
    }
    return aliases.get(id)
  }
  const add = (entity: Entity) => {
    const id = entity.firstFields.get(spec.field)
    if (id === undefined || entity.started === undefined) return
    const version = resolve(id)
    if (version === undefined) return
    let row = metrics.get(version)
    if (!row) metrics.set(version, row = {
      entities: [], done: 0, outcomes: new Map(), durations: [], succeededMeasure: 0, failures: new Map(),
    })
    row.entities.push(entity)
    const outcome = entity.closed?.outcome ?? 'open'
    row.outcomes.set(outcome, (row.outcomes.get(outcome) ?? 0) + 1)
    if (entity.closed) {
      row.done++
      row.durations.push(entity.closed.at - entity.started)
    }
    if (spec.measure && outcome === 'succeeded') row.succeededMeasure += entity.measures.get(spec.measure) ?? 0
    if (spec.failureBy && outcome === 'failed') {
      const value = entity.endFields.get(spec.failureBy)
      if (value !== undefined) row.failures.set(value, (row.failures.get(value) ?? 0) + 1)
    }
  }
  for (const entity of open) add(entity)
  for (const entity of closed) add(entity)
  return [...versions.values()].sort((a, b) => b.first - a.first || a.version.localeCompare(b.version)).map((row) => {
    const metric = metrics.get(row.version)
    const succeeded = metric?.outcomes.get('succeeded') ?? 0
    return {
      ...row,
      started: metric?.entities.length ?? 0,
      entities: metric?.entities ?? [],
      outcomes: metric?.outcomes ?? new Map<string, number>(),
      successRate: metric?.done ? succeeded / metric.done : undefined,
      ...durationStats(metric?.durations ?? []),
      perSuccess: spec.measure && succeeded ? metric!.succeededMeasure / succeeded : undefined,
      topFailure: metric?.failures.size ? rankedTotals(metric.failures)[0] : undefined,
    }
  })
}

export function versionMarkers(versions: ReadonlyMap<string, VersionEventRow>) {
  const markers = new Map<number, { version: string; mark?: VersionMark }[]>()
  const add = (at: number, version: string, mark?: VersionMark) => {
    const items = markers.get(at)
    if (items) items.push({ version, mark })
    else markers.set(at, [{ version, mark }])
  }
  for (const row of versions.values()) {
    add(row.first, row.version)
    for (const mark of row.marks) add(mark.at, row.version, mark)
  }
  return [...markers].sort(([a], [b]) => a - b)
}
