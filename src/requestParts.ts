import { requestFits } from './attachments'
import { translate } from './lib/i18n/messages'
import { LOCALES, type Locale } from './lib/i18n/types'
import { requestLimit } from './live'

export const messageLimit = 30_000
const maxParts = 9
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined

function marker(locale: Locale, part: number, total: number) {
  return translate(locale, part === total ? 'requests.partLast' : 'requests.partMore', { part, total })
}

// Replays may be in a different language from the current UI. Only recognize
// exact marker lines, and only on messages from the user.
const markers = new Map<string, { part: number; total: number }>()
for (const locale of LOCALES) {
  for (let total = 2; total <= maxParts; total++) {
    for (let part = 1; part <= total; part++) markers.set(marker(locale, part, total), { part, total })
  }
}

export function readPart(body: string) {
  const end = body.indexOf('\n')
  const info = end >= 0 && markers.get(body.slice(0, end))
  if (info) return { ...info, body: body.slice(end + 1) }
}

function boundary(text: string, limit: number, preferBreaks: boolean) {
  const segments = segmenter?.segment(text)
  const safe = (index: number) => segments?.containing(index)?.index ?? index
  const end = safe(limit) || limit // A single cluster can exceed the record size.
  // Keep separators on the next line under its marker. The host trims records.
  const candidate = text.slice(0, end)
  if (preferBreaks) {
    const start = Math.floor(end * .75)
    for (const pattern of [/\r?\n[ \t]*\r?\n/g, /[\r\n]/g, /(?<=[。！？.!?])/g, /\s/g]) {
      const last = [...candidate.slice(start).matchAll(pattern)].at(-1)
      if (last) {
        const cut = safe(text.slice(0, start + last.index).trimEnd().length)
        if (cut > 0) return cut
      }
    }
  }
  return safe(candidate.trimEnd().length) || end
}

export type RequestPart = { body: string; text: string; part: number; total: number }

export function splitRequest(body: string, prefix: string, files: readonly File[], locale: Locale): RequestPart[] {
  const length = [...body].length
  if (!length || length > messageLimit) return []
  const text = prefix + body
  if ([...prefix].length + length <= requestLimit && requestFits(text, files)) return [{ body, text, part: 1, total: 1 }]

  // All indices are one digit. Reserve the actual header for each kind of
  // record, and measure escaped JSON with the same file metadata as upload.
  const more = prefix + marker(locale, 1, maxParts) + '\n'
  const last = prefix + marker(locale, maxParts, maxParts) + '\n'
  const capacity = requestLimit - [...more].length
  const finalCapacity = requestLimit - [...last].length
  if (capacity < 1 || finalCapacity < 1) return []
  for (const preferBreaks of [true, false]) {
    const pieces: string[] = []
    let rest = body
    while (pieces.length < maxParts) {
      const chars = [...rest]
      if (pieces.length && chars.length <= finalCapacity && requestFits(last + rest, files)) {
        pieces.push(rest)
        const total = pieces.length
        return pieces.map((body, index) => ({
          body, text: prefix + marker(locale, index + 1, total) + '\n' + body, part: index + 1, total,
        }))
      }
      let hi = Math.min(capacity, chars.length - 1)
      let lo = 0
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (requestFits(more + chars.slice(0, mid).join(''), [])) lo = mid
        else hi = mid - 1
      }
      if (!lo) break
      const end = boundary(rest, chars.slice(0, lo).join('').length, preferBreaks)
      pieces.push(rest.slice(0, end))
      rest = rest.slice(end)
    }
  }
  return []
}
