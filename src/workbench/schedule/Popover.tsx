import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'

const edge = 8
/** The parts of a pressed control's box that a popover is placed by. */
export type Anchor = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
export const anchorOf = (element: Element): Anchor => element.getBoundingClientRect()

/** A modal popup beside the control that opened it, so nothing on the page moves. */
export function Popover({ anchor, label, alert, className, close, children }: {
  anchor: Anchor; label: string; alert?: boolean; className?: string; close: () => void; children: ComponentChildren
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // Closing before removal returns the focus to the control.
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    const dialog = ref.current!
    function place() {
      const { offsetWidth: width, offsetHeight: height } = dialog
      const below = anchor.bottom + 6
      const above = anchor.top - 6 - height
      const top = below + height <= innerHeight - edge || above < edge ? below : above
      dialog.style.left = `${Math.max(edge, Math.min(innerWidth - edge - width, anchor.right - width))}px`
      dialog.style.top = `${Math.max(edge, Math.min(innerHeight - edge - height, top))}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])
  return <dialog ref={ref} class={`sc-pop ${className ?? ''}`} role={alert ? 'alertdialog' : undefined} aria-label={label}
    onCancel={(event) => { event.preventDefault(); close() }}
    onClick={(event) => { if (event.target === event.currentTarget) close() }}>
    <div>{children}</div>
  </dialog>
}
