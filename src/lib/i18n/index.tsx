import { createContext, type ComponentChildren } from 'preact'
import { useCallback, useContext, useEffect, useMemo, useState } from 'preact/hooks'
import { translate, type TFunc } from './messages'
import { isLocale, LOCALE_TAGS, SOURCE_LOCALE, type Locale } from './types'

export { LOCALES, LOCALE_LABELS, LOCALE_TAGS, type Locale } from './types'

const STORAGE_KEY = 'tc-livetail:locale'
const LEGACY_KEY = 'livetail-language'

export function detectLocale(preferences: readonly string[]): Locale {
  for (const preference of preferences) {
    const base = preference.toLowerCase().split('-')[0]
    if (isLocale(base)) return base
  }
  return SOURCE_LOCALE
}

export function getInitialLocale(): Locale {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored && isLocale(stored)) return stored
    const legacy = localStorage.getItem(LEGACY_KEY)
    if (legacy && isLocale(legacy)) return legacy
  } catch {
    // Locale selection still works when storage is unavailable.
  }
  return detectLocale(navigator.languages?.length ? navigator.languages : [navigator.language])
}

interface I18nContextValue {
  locale: Locale
  setLocale: (locale: Locale) => void
  t: TFunc
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function LocaleProvider({ children }: { children: ComponentChildren }) {
  const [locale, setLocaleState] = useState(getInitialLocale)

  useEffect(() => {
    document.documentElement.lang = LOCALE_TAGS[locale]
  }, [locale])

  useEffect(() => {
    try {
      const legacy = localStorage.getItem(LEGACY_KEY)
      if (!legacy || !isLocale(legacy)) return
      const saved = localStorage.getItem(STORAGE_KEY)
      if (!saved || !isLocale(saved)) localStorage.setItem(STORAGE_KEY, legacy)
      localStorage.removeItem(LEGACY_KEY)
    } catch {
      // Retry the migration when the dashboard reopens.
    }
  }, [])

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
      localStorage.removeItem(LEGACY_KEY)
    } catch {
      // Keep the in-memory preference.
    }
  }, [])

  const value = useMemo<I18nContextValue>(() => ({
    locale,
    setLocale,
    t: (key, params) => translate(locale, key, params),
  }), [locale, setLocale])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

const fallbackT: TFunc = (key, params) => translate(SOURCE_LOCALE, key, params)

export function useT(): TFunc {
  return useContext(I18nContext)?.t ?? fallbackT
}

export function useLocale() {
  const context = useContext(I18nContext)
  return context ?? { locale: SOURCE_LOCALE, setLocale: () => {} }
}

export function formatsFor(locale: Locale) {
  const tag = LOCALE_TAGS[locale]
  const zone = locale === 'ja' ? { timeZone: 'Asia/Tokyo' } : {}
  const unit = (value: 'millisecond' | 'second' | 'minute' | 'hour') => new Intl.NumberFormat(tag, { style: 'unit', unit: value, unitDisplay: 'narrow' })
  const milliseconds = unit('millisecond')
  const seconds = unit('second')
  const minutes = unit('minute')
  const hours = unit('hour')
  const full = new Intl.DateTimeFormat(tag, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    ...zone, timeZoneName: 'short',
  })
  const short = new Intl.DateTimeFormat(tag, {
    ...zone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  return {
    number: new Intl.NumberFormat(tag),
    compact: new Intl.NumberFormat(tag, { notation: 'compact' }),
    percent: new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 1 }),
    time: new Intl.DateTimeFormat(tag, { ...zone, hour: '2-digit', minute: '2-digit' }),
    dateTime: {
      short: (at: number) => short.format(at),
      format: (at: number) => locale === 'ja'
        ? full.formatToParts(at).map((part) => part.type === 'timeZoneName' ? 'JST' : part.value).join('')
        : full.format(at),
    },
    duration: (ms: number) => {
      if (ms < 1_000) return milliseconds.format(Math.max(0, Math.round(ms)))
      const elapsed = Math.floor(ms / 1_000)
      const h = Math.floor(elapsed / 3_600)
      const m = Math.floor(elapsed / 60) % 60
      const s = elapsed % 60
      if (h) return [hours.format(h), minutes.format(m), seconds.format(s)].join(' ')
      return m ? [minutes.format(m), seconds.format(s)].join(' ') : seconds.format(s)
    },
  }
}

export function useFormats() {
  const { locale } = useLocale()
  return useMemo(() => formatsFor(locale), [locale])
}
