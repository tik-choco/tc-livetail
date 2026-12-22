import { expect, test } from 'vitest'
import { requestFits } from '../src/attachments'
import { readPart, splitRequest } from '../src/requestParts'
import { conversationEntries, discordPrefix, replyPrefix, repoPrefix, withoutReplyPrefix } from '../src/workbench/activity'

const prefix = repoPrefix('owner/project') + replyPrefix('task.1', '日本語 🚀')
const files = Array.from({ length: 10 }, () => new File(['data'], '表'.repeat(84), { type: 'text/plain' }))

test('keeps single requests intact and counts scalar values including routing headers', () => {
  const body = '🚀'.repeat(4000 - [...prefix].length)
  expect(splitRequest(body, prefix, [], 'ja')).toEqual([{ text: prefix + body, body, part: 1, total: 1 }])
  expect(splitRequest(body + 'a', prefix, [], 'ja')).toHaveLength(2)
  expect(splitRequest(body, prefix, files, 'ja')).toHaveLength(2)
  expect(splitRequest('a'.repeat(30_001), '', [], 'ja')).toEqual([])
})

test('round trips grapheme clusters and respects both limits, including escaped JSON and the last upload', () => {
  for (const unit of ['👩🏾‍💻', 'ば', '🍏', '北', '👪🇯🇵', '\u0001', '"\\', 'a\n\n']) {
    const body = unit.repeat(Math.floor((unit === '\u0001' ? 20000 : 30000) / [...unit].length))
    const parts = splitRequest(body, prefix, files, 'zh')
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.length).toBeLessThanOrEqual(9)
    expect(parts.map(({ body }) => body).join('')).toBe(body)
    for (const { text, body, part, total } of parts) {
      expect(text.startsWith(prefix)).toBe(true)
      expect(readPart(text.slice(prefix.length))).toEqual({ part, total, body })
      expect([...text].length).toBeLessThanOrEqual(4000)
      expect(requestFits(text, part === total ? files : [])).toBe(true)
      if (['👩🏾‍💻', 'ば', '🍏'].includes(unit)) expect(body.replaceAll(unit, '')).toBe('')
    }
  }
})

test('prefers paragraphs, lines, sentences, then words, preserving whitespace across host trimming', () => {
  const base = '日'.repeat(3400)
  for (const [separator, rest] of [['\n\n', 'a\nb。c d'], ['\n', 'b。c d'], ['。', 'c d'], [' ', 'd']]) {
    const body = base + separator + rest + 'x'.repeat(800)
    const parts = splitRequest(body, prefix, [], 'ja')
    expect(parts[0].body).toBe(base + (separator === '。' ? separator : ''))
    expect(parts.map(({ text }) => readPart(withoutReplyPrefix(text.trim()))?.body).join('')).toBe(body)
  }
})

test('assembles local, partial, truncated and replayed echoes into one routed message with files', () => {
  const body = '大きな依頼🚀'.repeat(1800)
  const parts = splitRequest(body, prefix, files, 'en')
  const attachment = [{ name: 'test', size: 1 }]
  const submissions = parts.map(({ text, part, total }) => ({ text, at: part, files: part === total ? attachment : undefined }))
  const messages = parts.map(({ text, part }) => ({ type: 'message', at: part + 500, id: String(part), from: 'user',
    text: discordPrefix + text, truncated: false } as const))
  for (const echoes of [[], messages.slice(0, 1), messages, messages.map((m) => ({ ...m, truncated: true, text: m.text.slice(0, 280) + '…' }))]) {
    expect(conversationEntries(echoes, submissions)).toMatchObject([{ text: prefix + body, files: attachment }])
  }
  const stripped = messages.map((message) => ({ ...message, text: message.text.replace(prefix, '') }))
  const simultaneous = submissions.map((entry) => ({ ...entry, at: 1 }))
  expect(conversationEntries(stripped.slice(1).reverse(), simultaneous)).toMatchObject([{ text: prefix + body, files: attachment }])
  expect(conversationEntries(messages, [])).toMatchObject([{ text: prefix + body }])
})

test('packs more tightly when preferred breaks would exceed the nine-request budget', () => {
  const body = ('a'.repeat(3020) + '\n\n').repeat(10).slice(0, 30_000)
  const parts = splitRequest(body, prefix, files, 'en')
  expect(parts.length).toBeGreaterThan(1)
  expect(parts.length).toBeLessThanOrEqual(9)
  expect(parts.map((part) => part.body).join('')).toBe(body)
  // JSON expands a control character to six bytes, so even nine records cannot carry this body.
  expect(splitRequest('\u0001'.repeat(30_000), prefix, [], 'en')).toEqual([])
})
