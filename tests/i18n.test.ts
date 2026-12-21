import { expect, test } from 'vitest'
import { detectLocale } from '../src/lib/i18n'
import { catalogs, translate } from '../src/lib/i18n/messages'

function flatten(catalog: typeof catalogs.en) {
  return Object.fromEntries(Object.entries(catalog).flatMap(([group, entries]) =>
    Object.entries(entries).map(([key, value]) => [`${group}.${key}`, value]),
  ))
}

test('ships the same translation keys and interpolation fields in all languages', () => {
  const english = flatten(catalogs.en)
  for (const catalog of Object.values(catalogs)) {
    const entries = flatten(catalog)
    expect(Object.keys(entries).sort()).toEqual(Object.keys(english).sort())
    for (const [key, source] of Object.entries(english)) {
      expect(entries[key]?.trim(), key).toBeTruthy()
      expect(entries[key]?.match(/\{\w+\}/g)?.sort(), key).toEqual(source?.match(/\{\w+\}/g)?.sort())
    }
  }
})

test('selects languages from region tags and falls back to English for missing messages', () => {
  expect(detectLocale(['zh-CN'])).toBe('zh')
  expect(detectLocale(['fr', 'ja-JP'])).toBe('ja')
  expect(detectLocale(['fr'])).toBe('en')
  const existing = catalogs.ja.app.connect
  delete catalogs.ja.app.connect
  try {
    expect(translate('ja', 'app.connect')).toBe('Connect')
  } finally {
    catalogs.ja.app.connect = existing
  }
})

test('formats Japanese times in Tokyo and includes JST in full timestamps', async () => {
  const { formatsFor } = await import('../src/lib/i18n')
  const date = Date.parse('2026-01-26T17:05:42Z')
  const ja = formatsFor('ja')
  expect(ja.time.format(date)).toBe('02:05')
  expect(ja.dateTime.short(date)).toBe('1/27 02:05')
  expect(ja.dateTime.format(date)).toContain('2026/01/27')
  expect(ja.dateTime.format(date)).toContain('02:05:42')
  expect(ja.dateTime.format(date)).toContain('JST')
  for (const [locale, tag] of [['en', 'en'], ['zh', 'zh-Hans']] as const) {
    expect(formatsFor(locale).time.format(date)).toBe(new Intl.DateTimeFormat(tag, {
      hour: '2-digit', minute: '2-digit',
    }).format(date))
  }
})
