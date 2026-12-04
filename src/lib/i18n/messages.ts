import en from './catalog/en'
import ja from './catalog/ja'
import zh from './catalog/zh'
import { SOURCE_LOCALE, type Key, type Locale, type Messages } from './types'

export const catalogs: Record<Locale, Messages> = { en, ja, zh }
export type TParams = Record<string, string | number>
export type TFunc = (key: Key, params?: TParams) => string

function resolve(messages: Messages, key: Key) {
  const [group, field] = key.split('.', 2)
  return (messages[group as keyof Messages] as Record<string, string | undefined>)?.[field]
}

export function translate(locale: Locale, key: Key, params?: TParams): string {
  const template = resolve(catalogs[locale], key) ?? resolve(catalogs[SOURCE_LOCALE], key) ?? key
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => String(params?.[name] ?? whole))
}
