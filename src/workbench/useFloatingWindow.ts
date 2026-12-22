import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'

export function useFloatingWindow(close: () => void, active = true, fixed = false) {
  const windowRef = useRef<HTMLElement>(null)
  const [position, setPosition] = useState<{ x: number; y: number; width?: number; height?: number }>()
  const [maximized, setMaximized] = useState(false)
  const drag = useRef<{ x: number; y: number }>()
  useLayoutEffect(() => {
    if (!active) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented || document.querySelector('dialog[open]')) return
      const focused = document.activeElement?.closest('[role="dialog"]:not([hidden])')
      if (focused && focused !== windowRef.current) return
      event.preventDefault()
      close()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [active, close])

  function place(left: number, top: number, relative = false) {
    const rect = windowRef.current?.getBoundingClientRect()
    const outer = fixed ? { left: 0, top: 0, width: innerWidth, height: innerHeight }
      : windowRef.current?.parentElement?.getBoundingClientRect()
    if (!rect || !outer) return
    const x = (relative ? rect.left : 0) + left - outer.left
    const y = (relative ? rect.top : 0) + top - outer.top
    setPosition({ ...position, x: Math.max(0, Math.min(outer.width - rect.width, x)),
      y: Math.max(0, Math.min(outer.height - rect.height, y)) })
  }

  const handle: Pick<JSX.HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onLostPointerCapture' | 'onDblClick' | 'onKeyDown'> = {
    onDblClick(event) {
      if (!(event.target as Element).closest('button, input, select, label')) setMaximized(!maximized)
    },
    onPointerDown(event) {
      if (event.button !== 0 || maximized || (event.target as Element).closest('button, input, select, label')) return
      const rect = windowRef.current?.getBoundingClientRect()
      if (!rect) return
      drag.current = { x: event.clientX - rect.left, y: event.clientY - rect.top }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove(event) {
      const current = drag.current
      if (current) place(event.clientX - current.x, event.clientY - current.y)
    },
    onLostPointerCapture() { drag.current = undefined },
    onKeyDown(event) {
      if (maximized || event.target !== event.currentTarget) return
      const x = event.key === 'ArrowLeft' ? -24 : event.key === 'ArrowRight' ? 24 : 0
      const y = event.key === 'ArrowUp' ? -24 : event.key === 'ArrowDown' ? 24 : 0
      if (!x && !y) return
      event.preventDefault()
      place(x, y, true)
    },
  }
  return { windowRef, handle, maximized, toggleMax: () => setMaximized(!maximized),
    grips: { floating: true, fixed, onSize: setPosition, reset: () => {
      if (position) setPosition({ x: position.x, y: position.y })
    } },
    style: position && !maximized ? {
      '--wb-x': `${position.x}px`, '--wb-y': `${position.y}px`,
      '--wb-width': position.width && `${position.width}px`, '--wb-height': position.height && `${position.height}px`,
    } : undefined }
}
