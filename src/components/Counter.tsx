import { useLayoutEffect, useRef } from 'preact/hooks'
import { useFormats } from '../lib/i18n'
import { countTo, stopCounter } from '../motion'

export function Counter({ as: Tag = 'strong', value, className, format, compact = false }: {
  as?: 'span' | 'strong' | 'p' | 'dd'
  value: number
  className?: string
  format?: (value: string) => string
  compact?: boolean
}) {
  const ref = useRef<HTMLElement>(null)
  const formats = useFormats()
  const number = compact ? formats.compact : formats.number

  useLayoutEffect(() => {
    const element = ref.current
    if (element) return () => stopCounter(element)
  }, [])

  useLayoutEffect(() => {
    const element = ref.current
    if (element) countTo(element, value, (count) => {
      const formatted = number.format(compact ? count : Math.round(count))
      return format?.(formatted) ?? formatted
    })
  }, [value, format, number, compact])

  return <Tag class={className} ref={(element: HTMLElement | null) => { ref.current = element }} />
}
