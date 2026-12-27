const fold = (text: string) => text.normalize('NFKC').toLowerCase()

/** Matches texts that contain every word of the query. Width and case are ignored. */
export function matcher(query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean)
  return (text: string) => {
    const folded = fold(text)
    return words.every((word) => folded.includes(word))
  }
}

/** Where the first word of the query appears in the text as written. */
export function findMatch(text: string, query: string): [start: number, end: number] | undefined {
  const word = fold(query).trim().split(/\s+/)[0]
  if (!word) return
  let folded = ''
  const ranges: [number, number][] = []
  let at = 0
  // Folding can change the length, so each folded unit remembers the character it came from.
  for (const char of text) {
    const part = fold(char)
    for (let i = 0; i < part.length; i++) ranges.push([at, at + char.length])
    folded += part
    at += char.length
  }
  const index = folded.indexOf(word)
  return index < 0 ? undefined : [ranges[index][0], ranges[index + word.length - 1][1]]
}

/** Message text on one line, without the Markdown marks that are not visible in the chat. */
export const plainText = (text: string) => text.replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+\.)\s+)+/gm, '')
  .replace(/\*\*|`+/g, '').replace(/\s+/g, ' ').trim()

/** The part of the text around the match, split so that the match can be marked. */
export function snippet(text: string, query: string) {
  const [start, end] = findMatch(text, query) ?? [0, 0]
  const before = Array.from(text.slice(0, start))
  const after = Array.from(text.slice(end))
  return {
    before: before.length > 24 ? `…${before.slice(-24).join('')}` : before.join(''),
    match: text.slice(start, end),
    after: after.length > 120 ? `${after.slice(0, 120).join('')}…` : after.join(''),
  }
}
