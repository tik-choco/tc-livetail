import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { httpLink } from '../links'

export function Value({ value, className, label }: { value?: string; className?: string; label?: string }) {
  const link = httpLink(value)
  return link ? <a class={className} href={link.href} title={value} target="_blank" rel="noopener noreferrer">{link.label}</a>
    : <span class={className} title={value}>{label ?? value ?? '—'}</span>
}

export const JsonText = memo(function JsonText({ text }: { text: string }) {
  if (!/https?:/i.test(text)) return <>{text}</>
  const parts: ComponentChildren[] = []
  let offset = 0
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)) {
    if (match[1] || !/^"https?:/i.test(match[0])) continue
    const token = match[0].trimEnd()
    const value = JSON.parse(token) as string
    if (!httpLink(value)) continue
    parts.push(text.slice(offset, match.index + 1), <Value key={match.index} value={value} />)
    offset = match.index + token.length - 1
  }
  return <>{parts}{text.slice(offset)}</>
})
