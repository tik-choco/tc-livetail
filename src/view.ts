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
  done: ReadonlyMap<string, string>
  measures: ReadonlyMap<string, string>
  staleAfterMinutes: number
  expireAfterMinutes?: number
}

export const timeWindows = { '5m': 300_000, '30m': 1_800_000, '1h': 3_600_000, '6h': 21_600_000, '24h': 86_400_000 } as const
export type TimeWindow = keyof typeof timeWindows

export interface Settings {
  typeField: string[]
  time: string
  windowMs?: number
  entity: EntitySettings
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

export function settingsFrom(value: unknown): Settings {
  const settings = object(value)
  const entity = object(settings.entity)
  const duration = object(settings.duration)
  const failures = object(settings.failures)
  const groupBy = legacyStrings(settings.groupBy).filter(path)
  const failure = text(failures.type) ?? 'failed'
  const end = legacyStrings(duration.end)
  const defaultStages = Object.keys(duration).length ? [{ name: 'running', on: [text(duration.start) ?? 'started'] }] : [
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
  const outcomes = Object.entries(object(entity.done)).slice(0, 24)
  let configuredDone = entity.done !== null && typeof entity.done === 'object'
    && !Array.isArray(entity.done) && !outcomes.length
  for (const [outcome, types] of outcomes) {
    if (!text(outcome) || !Array.isArray(types)) continue
    const valid = strings(types)
    if (!valid.length && types.length) continue
    configuredDone = true
    for (const type of valid) if (!done.has(type)) done.set(type, outcome)
  }
  if (!configuredDone) {
    const defaults = ['done', 'finished', 'failed', 'cancelled', 'parked']
    for (const type of end.length ? end : defaults) {
      done.set(type, type === failure || type === 'failed' ? 'failed'
        : type === 'parked' || type === 'cancelled' ? type : 'succeeded')
    }
    if (failures.type !== undefined) done.set(failure, 'failed')
  }
  const ids = strings(entity.id, path, 16)
  const fields = Array.isArray(entity.fields) ? strings(entity.fields, path, 32) : groupBy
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
    typeField: typeFields.length ? typeFields : ['type'],
    time: path(settings.time) ?? 'at',
    windowMs: typeof settings.window === 'string' && Object.hasOwn(timeWindows, settings.window)
      ? timeWindows[settings.window as TimeWindow] : undefined,
    entity: {
      id: ids.length ? ids : [path(duration.idField) ?? 'task'],
      label: path(entity.label) ?? 'name',
      fields,
      detailFields: Array.isArray(detail.fields) ? strings(detail.fields, path, 32) : undefined,
      actor: strings(entity.actor, path, 16),
      flags,
      stages: stages.size ? [...stages.values()] : defaultStages,
      done,
      measures,
      staleAfterMinutes: range(entity.staleAfterMinutes, 10_080, 30),
      expireAfterMinutes: range(entity.expireAfterMinutes, 10_080, 0) || undefined,
    },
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
  return asTime(atPath(event.data, settings.time)) ?? event.at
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
