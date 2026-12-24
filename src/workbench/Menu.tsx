import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon, type IconName } from './Icon'

/** A button with a popup. It closes after a choice unless `stay` is set. */
export function Menu({ id, icon, label, compact, stay, children }: {
  id: string; icon: IconName; label: string; compact?: boolean; stay?: boolean; children: ComponentChildren
}) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('click', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div class="wb-menu" ref={menu}>
    <button type="button" id={`${id}-button`} class="wb-menu-button" ref={trigger} aria-expanded={open} aria-controls={`${id}-panel`}
      title={label} aria-label={label} onClick={() => setOpen(!open)}>
      <Icon name={icon} />{!compact && label}
    </button>
    <div id={`${id}-panel`} class="wb-menu-panel" hidden={!open} onClick={(event) => {
      if (!stay && event.target instanceof Element && event.target.closest('a,button')) close()
    }} onChange={stay ? undefined : close}>{children}</div>
  </div>
}
