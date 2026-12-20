import type { Event } from './protocol'
import { LOCALES, type Locale } from './lib/i18n/types'

type Data = Record<string, unknown>
export type Scalar = string | number | boolean | null
export type Filter = ReadonlyMap<string, readonly Scalar[]>
type Stage = { name: string; on: string[]; title?: Title }
type Title = string | Partial<Record<Locale, string>>
export interface EntitySettings {
  id: string[]
  label: string
  fields: string[]
  detailFields?: string[]
  actor: string[]
  flags: ReadonlyMap<string, { title?: Title; filter: Filter }>
  stages: Stage[]
  defaultStages: boolean
  done: ReadonlyMap<string, string>
  outcomes: readonly string[]
  measures: ReadonlyMap<string, string>
  staleAfterMinutes: number
  expireAfterMinutes?: number
}

export const kpiMetrics = ['successRate', 'closed', 'medianDuration', 'measurePerSuccess', 'eventCount'] as const
export type KpiMetric = typeof kpiMetrics[number]
export type KpiTile = {
  metric: KpiMetric
  title?: Title
  better: 'higher' | 'lower'
  by?: string
  filter: Filter
  measure?: string
  successOutcomes: string[]
  failureOutcomes: string[]
}

type PanelOptions = { title?: Title; filter: Filter }
type PanelKinds = {
  active: { columns: string[]; sort: string }
  stages: Record<never, never>
  graph: { groupBy: string; recent: number }
  timeline: { laneBy: string; hours: number; measures?: string[]; versionMarks: boolean }
  rate: { by: string; bucketMinutes: number; sum?: string }
  breakdown: { by: string; top: number; sum?: string }
  outcomes: { by?: string; measure?: string }
  versions: {
    field: string
    short: number
    marks?: { filter: Filter; by: string; note?: string }
    notes?: { filter: Filter; text: string }
    measure?: string
    failureBy?: string
  }
  latest: { columns: string[] }
  kpi: { by?: string; tiles: KpiTile[] }
}
export type PanelSpec<K extends keyof PanelKinds = keyof PanelKinds> = {
  [P in K]: { kind: P } & PanelOptions & PanelKinds[P]
}[K]

export const timeWindows = { '5m': 300_000, '30m': 1_800_000, '1h': 3_600_000, '6h': 21_600_000, '24h': 86_400_000 } as const
export type TimeWindow = keyof typeof timeWindows

export interface Settings {
  layout?: 'workbench'
  typeField: string[]
  time?: string
  windowMs?: number
  entity: EntitySettings
  panels: PanelSpec[]
}

const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
const text = (value: unknown) => typeof value === 'string' && value.trim() && value.length <= 160 ? value : undefined
function path(value: unknown) {
  const field = text(value)
  if (field?.split('.').every((key) => key.trim())) return field
}
const list = (value: unknown) => Array.isArray(value) ? value as unknown[] : []
const strings = (value: unknown, read = text, limit = 128) => [...new Set(
  list(value).map(read).filter((item): item is string => item !== undefined),
)].slice(0, limit)
const legacyStrings = (value: unknown) => strings(typeof value === 'string' ? [value] : value)
const range = (value: unknown, max: number, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : fallback

function titleFrom(value: unknown): Title | undefined {
  const candidate = text(value)
  if (candidate) return candidate
  const title: Partial<Record<Locale, string>> = {}
  for (const locale of LOCALES) {
    const translation = text(object(value)[locale])
    if (translation) title[locale] = translation
  }
  return Object.keys(title).length ? title : undefined
}

export function localizedTitle(title: Title | undefined, locale: Locale) {
  return typeof title === 'string' ? title : title?.[locale] ?? title?.en ?? Object.values(title ?? {})[0]
}

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'boolean' || typeof value === 'string'
    || (typeof value === 'number' && Number.isFinite(value))
}

function filterFrom(value: unknown): Filter {
  const filter = new Map<string, Scalar[]>()
  for (const [key, allowed] of Object.entries(object(value)).slice(0, 32)) {
    if (!path(key) || !Array.isArray(allowed)) continue
    const valid = allowed.filter(scalar).slice(0, 128)
    if (valid.length || !allowed.length) filter.set(key, valid)
  }
  return filter
}

export function flagName(field?: string) {
  if (field?.startsWith('flag:')) return path(field.slice(5))
}

function kpiTileFrom(value: unknown): KpiTile | undefined {
  const tile = object(value)
  const metric = kpiMetrics.find((name) => name === tile.metric)
  const measure = path(tile.measure)
  if (!metric || (metric === 'measurePerSuccess' && !measure)) return
  const higher = metric === 'successRate' || metric === 'closed' || metric === 'eventCount'
  return {
    metric, measure, title: titleFrom(tile.title), by: flagName(path(tile.by)), filter: filterFrom(tile.filter),
    better: tile.better === 'higher' || tile.better === 'lower' ? tile.better : higher ? 'higher' : 'lower',
    successOutcomes: Array.isArray(tile.successOutcomes) ? strings(tile.successOutcomes) : ['succeeded'],
    failureOutcomes: Array.isArray(tile.failureOutcomes) ? strings(tile.failureOutcomes) : ['failed', 'lost'],
  }
}

function panelFrom(value: unknown, fields: readonly string[]): PanelSpec | undefined {
  const panel = object(value)
  const common = { title: titleFrom(panel.title), filter: filterFrom(panel.filter) }
  const columns = strings(panel.columns, path, 16)
  switch (panel.kind) {
    case 'active': return { ...common, kind: 'active', columns: columns.length ? columns : ['label', 'stage', 'elapsed', 'total'], sort: path(panel.sort) ?? 'elapsed' }
    case 'stages': return { ...common, kind: 'stages' }
    case 'graph': return { ...common, kind: 'graph', groupBy: path(panel.groupBy) ?? fields[0] ?? 'repo', recent: range(panel.recent, 50, 8) }
    case 'timeline': return {
      ...common, kind: 'timeline', laneBy: path(panel.laneBy) ?? 'repo', hours: range(panel.hours, 168, 6),
      measures: Array.isArray(panel.measures) ? strings(panel.measures, path, 16) : undefined,
      versionMarks: panel.versionMarks === true,
    }
    case 'rate': return { ...common, kind: 'rate', by: path(panel.by) ?? 'type', bucketMinutes: range(panel.bucketMinutes, 1440, 5), sum: path(panel.sum) }
    case 'breakdown': return { ...common, kind: 'breakdown', by: path(panel.by) ?? 'error.category', top: range(panel.top, 50, 10), sum: path(panel.sum) }
    case 'outcomes': return { ...common, kind: 'outcomes', by: path(panel.by), measure: path(panel.measure) }
    case 'versions': {
      const marks = object(panel.marks)
      const notes = object(panel.notes)
      const by = path(marks.by)
      const noteText = path(notes.text)
      return {
        ...common, kind: 'versions', field: path(panel.field) ?? 'version', short: range(panel.short, 160, 7),
        marks: by ? { filter: filterFrom(marks.filter), by, note: path(marks.note) } : undefined,
        notes: noteText ? { filter: filterFrom(notes.filter), text: noteText } : undefined,
        measure: path(panel.measure), failureBy: path(panel.failureBy),
      }
    }
    case 'latest': return { ...common, kind: 'latest', columns: columns.length ? columns : ['at', 'type', 'data'] }
    case 'kpi': {
      const tiles = list(panel.tiles).slice(0, 16).map(kpiTileFrom).filter((tile) => tile !== undefined)
      if (tiles.length) return { ...common, kind: 'kpi', by: flagName(path(panel.by)), tiles }
      return
    }
    default: return undefined
  }
}

export function settingsFrom(value: unknown): Settings {
  const settings = object(value)
  const layout = settings.layout === 'workbench' ? 'workbench' : undefined
  const entity = object(settings.entity)
  const duration = object(settings.duration)
  const failures = object(settings.failures)
  const groupBy = legacyStrings(settings.groupBy).filter(path)
  const failure = text(failures.type) ?? 'failed'
  const end = legacyStrings(duration.end)
  const legacyDuration = Object.keys(duration).length > 0
  const defaultStages = [
    ...(legacyDuration ? [] : [{ name: 'queued', on: ['enqueued', 'queued'] }]),
    { name: 'running', on: [text(duration.start) ?? 'started'] },
  ]
  const workbenchStages = [
    { name: 'queued', on: ['enqueued', 'queued'] },
    { name: 'working', on: ['started', 'preparing', 'recovering', 'working'] },
    { name: 'verifying', on: ['verifying', 'checking', 'fixing'] },
    { name: 'waiting', on: ['waiting', 'waiting_dependency', 'interrupted'] },
    { name: 'develop', on: ['publishing'] },
    { name: 'main', on: ['releasing'] },
    { name: 'deploy', on: ['deploying'] },
  ]
  const stages = new Map<string, Stage>()
  for (const entry of list(entity.stages).slice(0, 24)) {
    const { name: rawName, on, title } = object(entry)
    const name = text(rawName)
    const types = strings(on)
    if (name && types.length && !stages.has(name)) stages.set(name, { name, on: types, title: titleFrom(title) })
  }
  const done = new Map<string, string>()
  const outcomeNames = new Set<string>()
  const outcomes = Object.entries(object(entity.done)).slice(0, 24)
  let configuredDone = entity.done !== null && typeof entity.done === 'object'
    && !Array.isArray(entity.done) && !outcomes.length
  for (const [outcome, types] of outcomes) {
    if (!text(outcome) || !Array.isArray(types)) continue
    const valid = strings(types)
    if (!valid.length && types.length) continue
    configuredDone = true
    outcomeNames.add(outcome)
    for (const type of valid) if (!done.has(type)) done.set(type, outcome)
  }
  if (!configuredDone) {
    const defaults = layout ? ['done', 'finished', 'failed', 'cancelled', 'parked'] : ['finished', 'failed', 'parked']
    for (const type of end.length ? end : defaults) {
      done.set(type, type === failure || type === 'failed' ? 'failed'
        : type === 'parked' || (layout && type === 'cancelled') ? type : 'succeeded')
    }
    if (failures.type !== undefined) done.set(failure, 'failed')
    for (const outcome of done.values()) outcomeNames.add(outcome)
  }
  const ids = strings(entity.id, path, 16)
  const fields = Array.isArray(entity.fields) ? strings(entity.fields, path, 32) : groupBy
  const failedTypes = [...done].filter(([, outcome]) => outcome === 'failed').map(([type]) => type)
  const panels = list(settings.panels).slice(0, 16).map((panel) => panelFrom(panel, fields)).filter((panel) => panel !== undefined)
  const typeFields = strings(typeof settings.typeField === 'string' ? [settings.typeField] : settings.typeField, path, 16)
  const measures = new Map<string, string>()
  for (const [key, value] of Object.entries(object(entity.measures)).slice(0, 16)) {
    const field = path(value)
    if (path(key) && field) measures.set(key, field)
  }
  const detail = object(entity.detail)
  const flags = new Map<string, { title?: Title; filter: Filter }>()
  for (const [name, value] of Object.entries(object(entity.flags)).slice(0, 16)) {
    const flag = object(value)
    if (path(name) && flag.filter && typeof flag.filter === 'object' && !Array.isArray(flag.filter)) {
      const filter = filterFrom(flag.filter)
      if (filter.size === Object.keys(flag.filter).length) flags.set(name, { title: titleFrom(flag.title), filter })
    }
  }
  return {
    ...(layout && { layout }),
    typeField: typeFields.length ? typeFields : ['type'],
    time: path(settings.time) ?? (layout ? 'at' : undefined),
    windowMs: typeof settings.window === 'string' && Object.hasOwn(timeWindows, settings.window)
      ? timeWindows[settings.window as TimeWindow] : undefined,
    entity: {
      id: ids.length ? ids : [path(duration.idField) ?? (layout ? 'task' : 'id')],
      label: path(entity.label) ?? (layout ? 'name' : 'title'),
      fields,
      detailFields: Array.isArray(detail.fields) ? strings(detail.fields, path, 32) : undefined,
      actor: strings(entity.actor, path, 16),
      flags,
      stages: stages.size ? [...stages.values()] : layout && !legacyDuration ? workbenchStages : defaultStages,
      defaultStages: !stages.size,
      done,
      outcomes: [...outcomeNames],
      measures,
      staleAfterMinutes: range(entity.staleAfterMinutes, 10_080, 30),
      expireAfterMinutes: range(entity.expireAfterMinutes, 10_080, 0) || undefined,
    },
    panels: panels.length ? panels : [
      { kind: 'active', columns: ['label', 'stage', 'elapsed', 'total', ...fields.slice(0, 12)] },
      { kind: 'stages' },
      { kind: 'timeline', laneBy: fields[0] ?? 'service' },
      { kind: 'rate' },
      { kind: 'breakdown', by: path(failures.path), filter: { type: failedTypes.length ? failedTypes : [failure] } },
      { kind: 'latest' },
    ].map((panel) => panelFrom(panel, fields)!),
  }
}

export function atPath(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Data)[key]
  }
  return value
}

export function valueLabel(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() ? value : undefined
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return String(value)
}

export function asTime(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000) {
    return value < 100_000_000_000 ? value * 1_000 : value
  }
  const rfc3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i
  const at = typeof value === 'string' && rfc3339.test(value) ? Date.parse(value) : NaN
  return Number.isFinite(at) && at >= 0 ? at : undefined
}

export function eventTime(event: Event, settings: Settings): number {
  return (settings.time ? asTime(atPath(event.data, settings.time)) : undefined) ?? event.at
}

export function eventValue(event: Event, field: string, settings: Settings): unknown {
  if (field !== 'type') return atPath(event.data, field)
  for (const path of settings.typeField) {
    const value = atPath(event.data, path)
    if (value !== undefined) return value
  }
}

export function numericValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
}

export function matchesFilter(event: Event, filter: Filter, settings: Settings): boolean {
  for (const [field, allowed] of filter) {
    if (!allowed.some((value) => value === eventValue(event, field, settings))) return false
  }
  return true
}

export function topCounts(keys: Iterable<string>): [string, number][] {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return rankedTotals(counts)
}

export function rankedTotals(totals: ReadonlyMap<string, number>): [string, number][] {
  return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}
