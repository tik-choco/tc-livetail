import type { Event } from '../protocol'
import { asTime } from '../view'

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
      events.push({ at: asTime(event.timestamp) ?? asTime(event.at) ?? fallback, data: event })
    } catch {
      skipped++
    }
  }
  return { events, skipped }
}
