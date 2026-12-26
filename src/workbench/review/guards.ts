// The optional bot snapshots are atomic. Reject a malformed snapshot as a unit.
export type Fields = Record<string, unknown>
export function object(value: unknown, keys: string): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.split(' ').includes(key))
}
export function label(value: unknown, max = 160): value is string {
  return typeof value === 'string' && value.length <= max && !!value.trim() && !/\p{Cc}/u.test(value)
}
export function uint(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
}
export function list(value: unknown, limit: number, valid: (item: unknown) => boolean): value is unknown[] {
  return Array.isArray(value) && value.length <= limit && value.every(item => valid(item))
}
export function distinct(value: unknown, limit: number, valid: (item: unknown) => boolean): value is string[] {
  return list(value, limit, item => typeof item === 'string' && valid(item)) && new Set(value).size === value.length
}
export const revision = (value: unknown) => uint(value) && value > 0
export const repository = (value: unknown): value is string => typeof value === 'string'
  && /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(value)
