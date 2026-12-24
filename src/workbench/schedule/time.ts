import type { Frequency } from './record'

const minute = 60_000
const day = 24 * 60 * minute

/** The wall clock of a time zone, as if it were UTC. */
function wallClock(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(at).map(({ type, value }) => [type, Number(value)]))
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
}
function fromWallClock(wall: number, timeZone: string) {
  const guess = wall - (wallClock(wall, timeZone) - wall)
  return wall - (wallClock(guess, timeZone) - guess)
}
const startOfDay = (wall: number) => Math.floor(wall / day) * day
const isoDay = (wall: number) => new Date(wall).getUTCDay() || 7

/** The first run after `now` for a new frequency. Later runs follow at the interval, which only the bot tracks. */
export function firstRun({ unit, time = '00:00', days }: Frequency, now: number, timeZone: string) {
  const wall = wallClock(now, timeZone)
  if (unit === 'hour') return Math.floor(now / 1000) * 1000 + 60 * minute - wall % (60 * minute)
  const [h, m] = time.split(':').map(Number)
  for (let offset = 0; offset <= 8; offset++) {
    const date = startOfDay(wall) + offset * day
    if (unit === 'week' && !days?.includes(isoDay(date))) continue
    const at = fromWallClock(date + (h * 60 + m) * minute, timeZone)
    if (at > now) return at
  }
}

export function clock(at: number, now: number, timeZone: string, tag: string, words: { today: string; tomorrow: string; yesterday: string }) {
  const wall = wallClock(at, timeZone)
  const days = Math.round((startOfDay(wall) - startOfDay(wallClock(now, timeZone))) / day)
  const time = new Date(wall).toISOString().slice(11, 16)
  const name = days === 0 ? words.today : days === 1 ? words.tomorrow : days === -1 ? words.yesterday
    : new Intl.DateTimeFormat(tag, days > 1 && days < 7 ? { weekday: 'short', timeZone: 'UTC' }
      : { month: 'numeric', day: 'numeric', timeZone: 'UTC' }).format(wall)
  return { name, time, days }
}

/** Weekday names from Monday. */
export function weekdays(tag: string, style: 'short' | 'long' = 'short') {
  const format = new Intl.DateTimeFormat(tag, { weekday: style, timeZone: 'UTC' })
  return Array.from({ length: 7 }, (_, index) => format.format(Date.UTC(2024, 0, 1 + index)))
}
