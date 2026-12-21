import { asTime, numericValue } from '../view'

type QuotaWindow = { name: string; usedPercent?: number; resetsAt?: string }

export function remainingPercent(usedPercent: unknown) {
  const used = numericValue(usedPercent)
  return used === undefined ? undefined : 100 - Math.min(100, Math.max(0, used))
}

export function representativeQuota(windows: readonly QuotaWindow[]) {
  let representative: { name: string; remaining: number } | undefined
  for (const { name, usedPercent } of windows) {
    const remaining = remainingPercent(usedPercent)
    if (remaining !== undefined && (!representative || remaining < representative.remaining)) representative = { name, remaining }
  }
  return representative
}

export function providerPaused({ paused, windows }: { paused?: boolean; windows: readonly QuotaWindow[] }) {
  return paused && !windows.some(({ name }) => /^(gemini|3p)-/i.test(name))
}

export function nextQuotaReset(windows: readonly QuotaWindow[], now: number) {
  let next: number | undefined
  for (const { resetsAt } of windows) {
    const at = asTime(resetsAt)
    if (at !== undefined && at > now && (next === undefined || at < next)) next = at
  }
  return next
}
