import { useEffect, useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { requestLimit } from '../live'
import { useFormats, useT } from '../lib/i18n'

type CompactRequest = {
  placeholder: string
  reason?: string
  sendIcon: ComponentChildren
  shortcuts: readonly { text: string; icon: ComponentChildren }[]
}

export function RequestForm({ available, request, compact }: {
  available: boolean
  request: (text: string) => Promise<void>
  compact?: CompactRequest
}) {
  const t = useT()
  const { number } = useFormats()
  const [text, setText] = useState('')
  const [status, setStatus] = useState<'sending' | 'accepted' | 'failed'>()
  const composing = useRef(false)
  const sending = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const trimmed = text.trim()
  const count = [...trimmed].length
  const overLimit = count > requestLimit
  useEffect(() => {
    if (!available) composing.current = false
  }, [available])

  async function send() {
    if (!available || composing.current || sending.current || !count || overLimit) return
    sending.current = true
    setStatus('sending')
    try {
      await request(trimmed)
      setText('')
      setStatus('accepted')
    } catch {
      setStatus('failed')
    } finally {
      sending.current = false
    }
  }

  if (!available && !compact) return null
  return <form class={compact ? 'request-form wb-compose' : 'panel wide request-form'} autoComplete="off" aria-labelledby="request-label" onSubmit={(event) => {
    event.preventDefault()
    void send()
  }}>
    <label id="request-label" class={compact ? 'wb-sr' : undefined} for="request-text">{t('requests.label')}</label>
    {compact && <div class="wb-shortcuts">{compact.shortcuts.map((shortcut) =>
      <button key={shortcut.text} type="button" title={shortcut.text} aria-label={shortcut.text}
        disabled={!available || status === 'sending'} onClick={() => {
          if (composing.current || sending.current) return
          setText(shortcut.text)
          setStatus(undefined)
          input.current?.focus()
        }}>{shortcut.icon}</button>)}</div>}
    <textarea ref={input} id="request-text" rows={2} value={text} placeholder={compact?.placeholder} disabled={!available}
      aria-describedby={compact?.reason ? 'request-reason request-limit' : 'request-limit'} aria-invalid={overLimit || undefined}
      readOnly={status === 'sending'} onInput={(event) => {
        setText(event.currentTarget.value)
        setStatus(undefined)
      }} onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={() => { composing.current = false }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey && (!compact || event.shiftKey || event.altKey))
          || composing.current || event.isComposing || event.keyCode === 229) return
        event.preventDefault()
        if (!event.repeat) void send()
      }} />
    <div class="request-actions">
      <button class="primary" type="submit" title={compact ? t('requests.send') : undefined}
        aria-label={compact ? t('requests.send') : undefined}
        disabled={!available || !count || overLimit || status === 'sending'}>{compact ? compact.sendIcon : t('requests.send')}</button>
      <span id="request-limit" class={`muted${overLimit ? ' request-error' : ''}${compact && !count ? ' wb-sr' : ''}`}>
        {t('requests.limit', { count: number.format(count), limit: number.format(requestLimit) })}
      </span>
    </div>
    {compact?.reason && <p id="request-reason">{compact.reason}</p>}
    <p class={`muted request-status${status === 'failed' ? ' request-error' : ''}`} role="status">
      {status && t(`requests.${status}`)}
    </p>
  </form>
}
