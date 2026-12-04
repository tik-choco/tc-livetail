import type { TimedEvent } from './entities'
import { atPath, eventValue, matchesFilter, numericValue, rankedTotals, valueLabel, type PanelSpec, type Settings } from './view'

function groupEvents(events: readonly TimedEvent[], spec: PanelSpec<'rate' | 'breakdown'>, settings: Settings, missing: string) {
  const totals = new Map<string, number>()
  const samples: { at: number; group: string; value: number }[] = []
  let total = 0
  for (const { at, event } of events) {
    if (!matchesFilter(event, spec.filter, settings)) continue
    const value = spec.sum ? numericValue(atPath(event.data, spec.sum)) : 1
    if (value === undefined) continue
    const group = valueLabel(eventValue(event, spec.by, settings)) ?? missing
    totals.set(group, (totals.get(group) ?? 0) + value)
    if (spec.kind === 'rate') samples.push({ at, group, value })
    total += value
  }
  return { ranked: rankedTotals(totals), samples, total }
}

export function breakdownTotals(events: readonly TimedEvent[], spec: PanelSpec<'breakdown'>, settings: Settings, missing: string) {
  return groupEvents(events, spec, settings, missing).ranked.slice(0, spec.top)
}

export function rateTotals(events: readonly TimedEvent[], spec: PanelSpec<'rate'>, settings: Settings, missing: string) {
  const { ranked, samples, total } = groupEvents(events, spec, settings, missing)
  const keys = ranked.slice(0, 6).map(([group]) => group)
  const index = new Map(keys.map((key, i) => [key, i]))
  const overflow = ranked.length > keys.length
  const size = spec.bucketMinutes * 60_000
  const buckets = new Map<number, number[]>()
  for (const { at, group, value } of samples) {
    const bucket = Math.floor(at / size) * size
    const position = index.get(group) ?? keys.length
    let totals = buckets.get(bucket)
    if (!totals) buckets.set(bucket, totals = Array<number>(keys.length + Number(overflow)).fill(0))
    totals[position] += value
  }
  let positive = 0
  let negative = 0
  let peak = 0
  for (const totals of buckets.values()) {
    let up = 0
    let down = 0
    for (const value of totals) {
      if (value < 0) down -= value
      else up += value
    }
    positive = Math.max(positive, up)
    negative = Math.max(negative, down)
    if (Math.abs(up - down) > Math.abs(peak)) peak = up - down
  }
  return { keys, overflow, buckets, total, positive, negative, peak }
}
