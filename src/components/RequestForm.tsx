import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { preview, requestFits, type AttachmentLimits, type AttachmentPreview, type SendRequest } from '../attachments'
import { requestLimit } from '../live'
import { useFormats, useT } from '../lib/i18n'
import { Icon } from '../workbench/Icon'

type CompactRequest = {
  placeholder: string
  reason?: string
  sendIcon: ComponentChildren
  shortcuts: readonly { text: string; icon: ComponentChildren }[]
}

function fileSize(bytes: number, number: Intl.NumberFormat) {
  const unit = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : 2
  return number.format(Math.round(10 * bytes / 1024 ** unit) / 10) + ' ' + ['B', 'KiB', 'MiB'][unit]
}

function Thumbnail({ image }: { image: Blob }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(image)
    if (ref.current) ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [image])
  return <img ref={ref} alt="" width="28" height="28" loading="lazy" decoding="async" />
}

export function AttachmentChips({ files, remove, disabled }: {
  files: AttachmentPreview[]
  remove?: (index: number) => void
  disabled?: boolean
}) {
  const t = useT()
  const { number } = useFormats()
  return <div class="request-files">
    {files.map(({ name, image, size }, index) => <div class="request-file" key={index}>
      {image ? <Thumbnail image={image} /> : <Icon name="attach" />}
      <bdi title={name}>{name}</bdi>
      <small>{fileSize(size, number)}</small>
      {remove && <button type="button" disabled={disabled} aria-label={t('requests.remove', { name })}
        onClick={() => remove(index)}><Icon name="close" /></button>}
    </div>)}
  </div>
}

export function RequestForm({ available, request, attachments, compact }: {
  available: boolean
  request: SendRequest
  attachments?: AttachmentLimits
  compact?: CompactRequest
}) {
  const t = useT()
  const { number } = useFormats()
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string>()
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState<'sending' | 'accepted' | 'failed'>()
  const composing = useRef(false)
  const sending = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const previews = useMemo(() => files.map(preview), [files])
  const trimmed = text.trim() || (files.length ? '📎 ' + previews.map(({ name }) => name).join(', ') : '')
  const count = [...trimmed].length
  const overLimit = count > requestLimit
  const busy = status === 'sending'
  const canAttach = available && !!attachments && !busy
  const invalid = files.length && available && !busy ? validate(files) : undefined
  const tooLarge = useMemo(() => !overLimit && !requestFits(trimmed, files), [overLimit, trimmed, files])
  const message = invalid || (tooLarge && t('requests.frameLimit')) || error
  useEffect(() => {
    if (!available) composing.current = false
  }, [available])

  function validate(next: File[]) {
    if (!attachments) return t('requests.noAttachments')
    if (next.length > attachments.max_files) return t('requests.fileCount', { limit: attachments.max_files })
    if (next.some((file) => file.size > attachments.max_bytes)) {
      return t('requests.fileSize', { limit: fileSize(attachments.max_bytes, number) })
    }
  }

  function add(selected: FileList) {
    if (!canAttach || sending.current || !selected.length) return
    const next = [...files, ...selected]
    const problem = validate(next)
    setStatus(undefined)
    setError(problem)
    if (!problem) setFiles(next)
  }

  async function send() {
    if (!available || composing.current || sending.current || !count || overLimit || tooLarge || invalid) return
    sending.current = true
    setStatus('sending')
    setProgress(0)
    setError(undefined)
    try {
      if (files.length) await request(trimmed, files, setProgress)
      else await request(trimmed)
      setText('')
      setFiles([])
      setStatus('accepted')
    } catch {
      setStatus('failed')
    } finally {
      sending.current = false
    }
  }

  if (!available && !compact) return null
  const attach = available && attachments && <button type="button" class="request-attach"
    title={t('requests.attach')} aria-label={t('requests.attach')} disabled={busy}
    onClick={() => picker.current?.click()}><Icon name="attach" size={17} /></button>

  return <form class={compact ? 'request-form wb-compose' : 'panel wide request-form'} autoComplete="off"
    aria-labelledby="request-label" data-dropping={dragging && canAttach || undefined}
    onPaste={(event) => {
      if (!canAttach || !event.clipboardData?.files.length) return
      event.preventDefault()
      add(event.clipboardData.files)
    }}
    onDragOver={(event) => {
      if (!available || !event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      if (canAttach) setDragging(true)
    }}
    onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
    }}
    onDrop={(event) => {
      if (!available || !event.dataTransfer?.files.length) return
      event.preventDefault()
      setDragging(false)
      add(event.dataTransfer.files)
    }}
    onSubmit={(event) => {
      event.preventDefault()
      void send()
    }}>
    <label id="request-label" class={compact ? 'wb-sr' : undefined} for="request-text">{t('requests.label')}</label>
    {attach && <input ref={picker} type="file" multiple hidden disabled={busy} onChange={(event) => {
      if (event.currentTarget.files) add(event.currentTarget.files)
      event.currentTarget.value = ''
    }} />}
    {compact && <div class="wb-shortcuts">{compact.shortcuts.map((shortcut) =>
      <button key={shortcut.text} type="button" title={shortcut.text} aria-label={shortcut.text}
        disabled={!available || busy} onClick={() => {
          if (composing.current || sending.current) return
          setText(shortcut.text)
          setStatus(undefined)
          input.current?.focus()
        }}>{shortcut.icon}</button>)}{attach}</div>}
    {!!files.length && <AttachmentChips files={previews} disabled={busy} remove={(index) => {
      setFiles(files.filter((_, i) => i !== index))
      setError(undefined)
      setStatus(undefined)
    }} />}
    <textarea ref={input} id="request-text" rows={2} value={text} placeholder={compact?.placeholder} disabled={!available}
      aria-describedby={compact?.reason ? 'request-reason request-limit' : 'request-limit'} aria-invalid={overLimit || tooLarge || undefined}
      readOnly={busy} onInput={(event) => {
        setText(event.currentTarget.value)
        setStatus(undefined)
        setError(undefined)
      }} onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={() => { composing.current = false }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey && (!compact || event.shiftKey || event.altKey))
          || composing.current || event.isComposing || event.keyCode === 229) return
        event.preventDefault()
        if (!event.repeat) void send()
      }} />
    <div class="request-actions">
      {!compact && attach}
      <button class="primary" type="submit" title={compact ? t('requests.send') : undefined}
        aria-label={compact ? t('requests.send') : undefined}
        disabled={!available || !count || overLimit || tooLarge || !!invalid || busy}>{compact ? compact.sendIcon : t('requests.send')}</button>
      <span id="request-limit" class={`muted${overLimit ? ' request-error' : ''}${compact && !count ? ' wb-sr' : ''}`}>
        {t('requests.limit', { count: number.format(count), limit: number.format(requestLimit) })}
      </span>
    </div>
    {compact?.reason && <p id="request-reason">{compact.reason}</p>}
    <p class={`muted request-status${status === 'failed' || message ? ' request-error' : ''}`} role="status">
      {message || (busy && files.length && progress < 100 ? t('requests.uploading', { percent: progress }) : status && t(`requests.${status}`))}
    </p>
  </form>
}
