import type { Event } from './protocol'

function asTime(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000) {
    return value < 100_000_000_000 ? value * 1_000 : value
  }
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) && at >= 0 ? at : undefined
}

export function jsonl(text: string, fallback = Date.now()): { events: Event[]; skipped: number } {
  const events: Event[] = []
  let skipped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      if (line.length > 262_144) throw new Error('Line too long')
      const data: unknown = JSON.parse(line)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected an event object')
      const event = data as Record<string, unknown>
      events.push({ at: asTime(event.timestamp) ?? fallback, data: event })
    } catch {
      skipped++
    }
  }
  return { events, skipped }
}
