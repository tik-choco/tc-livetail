import type en from './catalog/en'

export const LOCALES = ['en', 'ja', 'zh'] as const
export type Locale = (typeof LOCALES)[number]
export const SOURCE_LOCALE: Locale = 'en'
export const LOCALE_LABELS: Record<Locale, string> = { en: 'English', ja: '日本語', zh: '简体中文' }
export const LOCALE_TAGS: Record<Locale, string> = { en: 'en', ja: 'ja', zh: 'zh-Hans' }

export type Messages = { [Group in keyof typeof en]: Partial<(typeof en)[Group]> }
export type Key = {
  [Group in keyof typeof en]: `${Group}.${keyof (typeof en)[Group] & string}`
}[keyof typeof en]

export function isLocale(value: string): value is Locale {
  return LOCALES.some((locale) => locale === value)
}
