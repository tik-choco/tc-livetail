import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { useT } from '../lib/i18n'

export function Dialog({ id, open, title, close, children, className, heading, restoreFocus }: {
  id: string
  open: boolean
  title: string
  close: () => void
  children: ComponentChildren
  className?: string
  heading?: ComponentChildren
  restoreFocus?: () => void
}) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open) {
      dialog.showModal()
      if (restoreFocus) {
        dialog.scrollTop = 0
        dialog.querySelector('h2')?.focus({ preventScroll: true })
      }
    } else if (dialog.open) {
      dialog.close()
      restoreFocus?.()
    }
  }, [open, restoreFocus])

  return <dialog id={id} ref={ref} class={className} aria-labelledby={`${id}-title`} onCancel={(event) => {
    event.preventDefault()
    close()
  }} onKeyDown={restoreFocus ? (event) => {
    if (event.key !== 'Tab') return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), summary')]
      .filter((item) => item.getClientRects().length)
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = event.shiftKey ? items.at(-1) : items[0]
    if (at === -1 || (event.shiftKey ? at === 0 : at === items.length - 1)) {
      event.preventDefault()
      next?.focus()
    }
  } : undefined}>
    <div class="dialog-heading">
      <h2 id={`${id}-title`} tabIndex={restoreFocus ? -1 : undefined}>{heading ?? title}</h2>
      <button type="button" class="dialog-close" title={t('common.close')} aria-label={t('common.close')} onClick={close}>×</button>
    </div>
    {children}
  </dialog>
}
