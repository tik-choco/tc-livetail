import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { useT } from '../lib/i18n'

export function Dialog({ id, open, title, close, children }: {
  id: string
  open: boolean
  title: string
  close: () => void
  children: ComponentChildren
}) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open) dialog.showModal()
    else if (dialog.open) dialog.close()
  }, [open])

  return <dialog id={id} ref={ref} aria-labelledby={`${id}-title`} onCancel={(event) => {
    event.preventDefault()
    close()
  }}>
    <div class="dialog-heading">
      <h2 id={`${id}-title`}>{title}</h2>
      <button type="button" class="dialog-close" aria-label={t('common.close')} onClick={close}>×</button>
    </div>
    {children}
  </dialog>
}
