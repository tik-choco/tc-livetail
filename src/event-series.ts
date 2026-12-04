// A time index with constant-time in-order inserts and deferred repair for batches.
type Item<T> = { at: number; value: T }

export class EventSeries<T> {
  private items: Item<T>[] = []
  private readonly indexed = new Map<T, Item<T>>()
  private readonly windows = new Map<string, readonly T[]>()
  private unordered = false
  private removed = false

  private readonly time: (item: T) => number

  constructor(time: (item: T) => number) { this.time = time }

  private bound(time: number, inclusive: boolean, low = 0) {
    let high = this.items.length
    while (low < high) {
      const mid = (low + high) >>> 1
      const at = this.items[mid].at
      if (at < time || (inclusive && at === time)) low = mid + 1
      else high = mid
    }
    return low
  }

  add(value: T) {
    this.remove(value)
    const item = { at: this.time(value), value }
    if ((this.items.at(-1)?.at ?? -Infinity) > item.at) this.unordered = true
    this.items.push(item)
    this.indexed.set(value, item)
    this.windows.clear()
  }

  remove(value: T) {
    if (!this.indexed.delete(value)) return
    this.removed = true
    this.windows.clear()
  }

  between(start: number, end: number) {
    if (this.removed) {
      this.items = this.items.filter((item) => this.indexed.get(item.value) === item)
      this.removed = false
    }
    if (this.unordered) {
      this.items.sort((a, b) => a.at - b.at)
      this.unordered = false
    }
    const first = this.bound(start, false)
    const last = this.bound(end, true, first)
    const key = `${first}:${last}`
    let window = this.windows.get(key)
    if (!window) {
      window = this.items.slice(first, last).map(({ value }) => value)
      if (this.windows.size >= 4) this.windows.delete(this.windows.keys().next().value!)
      this.windows.set(key, window)
    }
    return window
  }
}
