import type { Event } from './protocol'

export interface Settings {
  typeField: string
  groupBy: string[]
  duration: { start: string; end: string[]; idField: string }
  failures: { type: string; path: string }
}

export interface View {
  settings: Settings
  start: number
  end: number
}

export interface Panel {
  order: number
  wide?: boolean
  mount: (container: HTMLElement) => (events: readonly Event[], view: View) => void
}

type Data = Record<string, unknown>
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
const text = (value: unknown, fallback: string) => typeof value === 'string' && value.length > 0 ? value : fallback
const strings = (value: unknown, fallback: string[]) => {
  if (typeof value === 'string') return value ? [value] : fallback
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).slice(0, 8)
  return fallback
}

export function settingsFrom(value: unknown): Settings {
  const settings = object(value)
  const duration = object(settings.duration)
  const failures = object(settings.failures)
  return {
    typeField: text(settings.typeField, 'type'),
    groupBy: strings(settings.groupBy, []),
    duration: { start: text(duration.start, 'started'), end: strings(duration.end, ['finished', 'failed']), idField: text(duration.idField, 'id') },
    failures: { type: text(failures.type, 'failed'), path: text(failures.path, 'error.category') },
  }
}

export function atPath(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Data)[key]
  }
  return value
}

export function label(value: unknown, fallback = 'Unspecified'): string {
  if (typeof value === 'string' && value) return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

export function eventType(event: Event, settings: Settings): string {
  return label(atPath(event.data, settings.typeField))
}

export function inWindow(events: readonly Event[], view: View): Event[] {
  return events.filter(({ at }) => at >= view.start && at <= view.end)
}

export function topCounts(keys: Iterable<string>): [string, number][] {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

export function jobs(events: readonly Event[], settings: Settings) {
  const active = new Map<string, number>()
  const durations: { at: number; ms: number }[] = []
  const { start, end, idField } = settings.duration
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const type = eventType(event, settings)
    const raw = atPath(event.data, idField)
    if ((typeof raw !== 'string' || !raw) && typeof raw !== 'number') continue
    const id = JSON.stringify([raw, ...settings.groupBy.map((path) => atPath(event.data, path))])
    if (type === start) {
      active.set(id, event.at)
    } else if (end.includes(type)) {
      const began = active.get(id)
      if (began !== undefined) durations.push({ at: event.at, ms: event.at - began })
      active.delete(id)
    }
  }
  return { active: active.size, durations }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, value?: string, css?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (value !== undefined) node.textContent = value
  if (css) node.className = css
  return node
}

export function heading(title: string): HTMLElement {
  return el('h2', title)
}

export function empty(text = 'No events in this window.'): HTMLElement {
  return el('p', text, 'muted empty')
}

export const number = new Intl.NumberFormat('en')
export const time = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const colors = ['#6b32c9', '#9458f6', '#b896f8', '#d6c7f3', '#7147a6', '#bdb8cb']

export function bars(values: number[], names: string[], height: string) {
  const max = Math.max(1, ...values)
  const chart = el('div', undefined, 'bars')
  chart.style.height = height
  chart.setAttribute('role', 'img')
  chart.setAttribute('aria-label', values.map((value, index) => `${names[index]}: ${value}`).join(', '))
  values.forEach((value, index) => {
    const bar = el('span')
    bar.style.height = `${value / max * 96}%`
    bar.title = `${names[index]} · ${number.format(value)}`
    chart.append(bar)
  })
  return chart
}
