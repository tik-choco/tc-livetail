import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'

const edges = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const
type Edge = typeof edges[number]
type Size = { width?: number; height?: number }
type Box = { x: number; y: number; width: number; height: number }
type GripProps = {
  directions?: readonly Edge[]
  minWidth?: number
  minHeight?: number
  floating?: boolean
  fixed?: boolean
  onSize: (box: Box, edge: Edge) => void
  reset: () => void
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(0, Math.round(max)), Math.max(min, Math.round(value)))
}

export function ResizeGrips({ directions = edges, minWidth = 280, minHeight = 220, floating, fixed, onSize, reset }: GripProps) {
  const t = useT()
  const first = useRef<HTMLDivElement>(null)
  const drag = useRef<{ edge: Edge; x: number; y: number; box: Box }>()
  const [size, setSize] = useState<Size>({})
  useLayoutEffect(() => {
    const panel = first.current?.parentElement
    if (!panel) return
    const observer = new ResizeObserver(() => setSize({ width: panel.offsetWidth, height: panel.offsetHeight }))
    observer.observe(panel)
    return () => observer.disconnect()
  }, [])
  function measure(panel: HTMLElement) {
    const rect = panel.getBoundingClientRect()
    const parent = fixed ? undefined : panel.parentElement?.getBoundingClientRect()
    return { x: rect.left - (parent?.left ?? 0), y: rect.top - (parent?.top ?? 0), width: rect.width, height: rect.height }
  }
  function resize(edge: Edge, box: Box, dx: number, dy: number) {
    const { x, y, width, height } = box
    const parent = first.current?.parentElement?.parentElement
    const right = fixed ? innerWidth : parent?.clientWidth ?? innerWidth
    const bottom = fixed ? innerHeight - 82 : parent?.clientHeight ?? innerHeight
    const next = { ...box }
    if (edge.includes('e')) next.width = clamp(width + dx, minWidth, floating ? right - x : 1200)
    if (edge.includes('w')) {
      next.width = clamp(width - dx, minWidth, floating ? x + width : 1200)
      next.x += width - next.width
    }
    if (edge.includes('s')) next.height = clamp(height + dy, minHeight, floating ? bottom - y : 2000)
    if (edge.includes('n')) {
      next.height = clamp(height - dy, minHeight, y + height)
      next.y += height - next.height
    }
    onSize(next, edge)
  }
  return <>{directions.map((edge, index) => {
    const vertical = edge === 'e' || edge === 'w'
    const corner = edge.length === 2
    const label = t(vertical ? 'workbench.resizeWidth' : 'workbench.resizeHeight')
    return <div key={edge} ref={index === 0 ? first : undefined} class="wb-resize" data-edge={edge}
      role={corner ? undefined : 'separator'} tabIndex={corner ? undefined : 0} aria-hidden={corner || undefined}
      title={label} aria-label={corner ? undefined : label} aria-orientation={corner ? undefined : vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={corner ? undefined : vertical ? minWidth : minHeight}
      aria-valuemax={corner ? undefined : vertical ? (floating ? innerWidth : 1200) : (floating ? innerHeight : 2000)}
      aria-valuenow={corner ? undefined : vertical ? size.width ?? minWidth : size.height ?? minHeight}
      onDblClick={reset}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        drag.current = { edge, x: event.clientX, y: event.clientY, box: measure(event.currentTarget.parentElement!) }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start?.edge === edge) resize(edge, start.box, event.clientX - start.x, event.clientY - start.y)
      }}
      onLostPointerCapture={() => { drag.current = undefined }}
      onKeyDown={(event) => {
        if (event.key === 'Home') { event.preventDefault(); reset(); return }
        const dx = vertical ? event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0 : 0
        const dy = vertical ? 0 : event.key === 'ArrowUp' ? -16 : event.key === 'ArrowDown' ? 16 : 0
        if (!dx && !dy) return
        event.preventDefault()
        resize(edge, measure(event.currentTarget.parentElement!), dx, dy)
      }} />
  })}</>
}

export function usePanelSize(name: 'tree' | 'graph' | 'quota' | 'host', minWidth = 0, minHeight = 0) {
  const key = 'tc-livetail.panel.' + name
  const [size, setSize] = useState<Size>(() => {
    try {
      const { width, height } = JSON.parse(localStorage.getItem(key) ?? '{}')
      return {
        width: minWidth && Number.isInteger(width) && width >= minWidth && width <= 1200 ? width : undefined,
        height: minHeight && Number.isInteger(height) && height >= minHeight && height <= 2000 ? height : undefined,
      }
    } catch { return {} }
  })
  useEffect(() => {
    try {
      if (size.width || size.height) localStorage.setItem(key, JSON.stringify(size))
      else localStorage.removeItem(key)
    } catch { /* Storage may be unavailable. */ }
  }, [key, size])
  return {
    width: size.width && size.width + 'px', height: size.height && size.height + 'px',
    grips: { minWidth, minHeight, reset: () => setSize({}), onSize: ({ width, height }: Box, edge: Edge) => {
      setSize((previous) => ({
        width: edge === 's' ? previous.width : Math.round(width),
        height: edge.includes('s') ? Math.round(height) : previous.height,
      }))
    } },
  }
}
