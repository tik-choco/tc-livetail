import { useLayoutEffect, useRef } from 'preact/hooks'

const nearBottom = 24
const keys = new WeakMap<object, number>()
let nextKey = 0

// Rows without an ID need a key that survives older rows being dropped from the front.
export function rowKey(row: object) {
  let key = keys.get(row)
  if (key === undefined) keys.set(row, key = nextKey++)
  return key
}

const bottomGap = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight

// Positions are relative to the scrolled content, so scrolling alone does not change them.
function visibleRows(el: HTMLElement) {
  const list = [...el.children].find((child) => child.tagName === 'OL') ?? el
  const top = el.getBoundingClientRect().top
  const rows: { row: Element; at: number }[] = []
  for (const row of list.children) {
    if (row.tagName === 'BUTTON') continue
    const rect = row.getBoundingClientRect()
    if (rows.length || rect.bottom > top) rows.push({ row, at: rect.top - top + el.scrollTop })
  }
  return rows
}

/**
 * Follows new content only while the reader is at the bottom. Otherwise keeps the visible row in place.
 * The element needs `overflow-anchor: none` so that the browser does not correct the position as well.
 * `view` identifies what is shown. `jump` starts a newly opened view at the bottom.
 */
export function useStickyScroll<T extends HTMLElement>({ view, open = true, stick = true, jump = stick }: {
  view: string; open?: boolean; stick?: boolean; jump?: boolean
}) {
  const ref = useRef<T>(null)
  const state = useRef<{ el?: T; view?: string; follow: boolean; held: boolean; top: number; rows: ReturnType<typeof visibleRows> }>(
    { follow: true, held: false, top: 0, rows: [] })

  function record(el: T) {
    state.current.top = el.scrollTop
    state.current.rows = visibleRows(el)
  }
  function toBottom(el: T) {
    el.scrollTop = el.scrollHeight
    record(el)
  }

  function onScroll() {
    const el = ref.current
    const last = state.current
    if (!el) return
    const gap = bottomGap(el)
    // Even a small upward scroll stops following. Returning near the bottom resumes it.
    last.follow = gap <= 1 || (el.scrollTop > last.top ? gap < nearBottom : el.scrollTop === last.top && last.follow)
    record(el)
  }
  // The reader may have scrolled just before this update, with the scroll event still to come.
  const shown = state.current
  if (open && shown.el && shown.el === ref.current && shown.view === view && shown.el.scrollTop !== shown.top) onScroll()

  useLayoutEffect(() => {
    const el = ref.current
    const last = state.current
    if (!el || !open) {
      last.el = undefined
      return
    }
    if (last.el !== el || last.view !== view) {
      Object.assign(last, { el, view, follow: true, held: false })
      if (jump) toBottom(el)
      else record(el)
      return
    }
    if (stick && last.follow) {
      toBottom(el)
      return
    }
    const kept = last.top > 0 || last.held ? last.rows.find(({ row }) => el.contains(row)) : undefined
    if (kept) {
      const at = kept.row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
      // Start from the recorded position, because the browser may have clamped the current one.
      const top = last.top + at - kept.at
      if (Math.abs(top - el.scrollTop) >= 1) el.scrollTop = top
    }
    last.held = false
    record(el)
  })

  return {
    ref,
    onScroll,
    following: () => state.current.follow,
    /** Shows the newest content, for a message that the reader sends. */
    follow() {
      state.current.follow = true
      if (ref.current) toBottom(ref.current)
    },
    /** Keeps the current rows in place while earlier ones are added above. */
    hold() {
      state.current.follow = false
      state.current.held = true
      if (ref.current) record(ref.current)
    },
  }
}
