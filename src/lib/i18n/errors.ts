import { translate } from './messages'
import type { Key } from './types'

export type { Key } from './types'

export class UiError extends Error {
  readonly key: Key

  constructor(key: Key, options?: ErrorOptions) {
    super(translate('en', key), options)
    this.key = key
  }
}

export function errorKey(error: unknown, fallback: Key): Key {
  return error instanceof UiError ? error.key : fallback
}
