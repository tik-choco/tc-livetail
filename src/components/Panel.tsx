import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { observePanel } from '../motion'

export function Panel({ children, wide, className = '' }: {
  children: ComponentChildren
  wide?: boolean
  className?: string
}) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (ref.current) return observePanel(ref.current)
  }, [])
  return <section ref={ref} class={['panel', wide ? 'wide' : '', className].filter(Boolean).join(' ')}>{children}</section>
}
