import { useLayoutEffect, useRef } from 'preact/hooks'
import { useFormats } from '../lib/i18n'
import { countTo, stopCounter } from '../motion'

export function Counter({ as: Tag = 'strong', value, className, format }: {
  as?: 'span' | 'strong' | 'p' | 'dd'
  value: number
  className?: string
  format?: (value: string) => string
}) {
  const ref = useRef<HTMLElement>(null)
  const { number } = useFormats()

  useLayoutEffect(() => {
    const element = ref.current
    if (element) return () => stopCounter(element)
  }, [])

  useLayoutEffect(() => {
    const element = ref.current
    if (element) countTo(element, value, (count) => format?.(number.format(count)) ?? number.format(count))
  }, [value, format, number])

  return <Tag class={className} ref={(element: HTMLElement | null) => { ref.current = element }} />
}
