import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { preview, type AttachmentLimits, type AttachmentPreview, type SendRequest } from '../attachments'
import { requestLimit } from '../live'
import { messageLimit, splitRequest, type RequestPart } from '../requestParts'
import { useFormats, useLocale, useT } from '../lib/i18n'
import { Dialog } from './Dialog'
import { Icon } from '../workbench/Icon'
import { QuoteBar, quotedText } from '../workbench/MessageReply'

function fileSize(bytes: number, number: Intl.NumberFormat) {
  const unit = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : 2
  return number.format(Math.round(10 * bytes / 1024 ** unit) / 10) + ' ' + ['B', 'KiB', 'MiB'][unit]
}

function PreviewImage({ image, name }: { image: Blob; name: string }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(image)
    if (ref.current) ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [image])
  return <img ref={ref} alt={name} loading="lazy" decoding="async" />
}

export function AttachmentChips({ files, remove, disabled }: {
  files: AttachmentPreview[]
  remove?: (index: number) => void
  disabled?: boolean
}) {
  const t = useT()
  const { number } = useFormats()
  const [opened, setOpened] = useState<{ name: string; image: Blob }>()
  return <div class="request-files">
    {files.map(({ name, image, size }, index) => image && !remove
      ? <button key={index} class="request-file request-image" type="button" title={name} aria-label={name}
        aria-haspopup="dialog" onClick={() => setOpened({ name, image })}><PreviewImage image={image} name={name} /></button>
      : <div class="request-file" key={index}>
        {image ? <PreviewImage image={image} name={name} /> : <Icon name="attach" />}
        <bdi title={name}>{name}</bdi>
        <small>{fileSize(size, number)}</small>
        {remove && <button type="button" disabled={disabled} title={t('requests.remove', { name })} aria-label={t('requests.remove', { name })}
          onClick={() => remove(index)}><Icon name="close" /></button>}
      </div>)}
    {opened && <Dialog id="request-image-dialog" open title={opened.name} close={() => setOpened(undefined)}>
      <PreviewImage image={opened.image} name={opened.name} />
    </Dialog>}
  </div>
}

type Draft = {
  text: string
  files: File[]
  reply?: { quote: string; prefix: string }
  retry?: RequestPart[]
  status?: 'accepted' | 'failed' | 'attachment'
  error?: string
}
const emptyDraft: Draft = { text: '', files: [] }

export function RequestForm({ available, request, attachments, placeholder, reason, attachReason, shortcuts, children, prefix, route, open }: {
  available: boolean
  request: SendRequest
  attachments?: AttachmentLimits
  placeholder: string
  reason?: string
  attachReason?: string
  children: (reply: (quote: string, prefix: string) => void, busy: boolean) => ComponentChildren
  open: boolean
  prefix: string
  route: string
  shortcuts: readonly { text: string; label: string; icon: ComponentChildren }[]
}) {
  const t = useT()
  const { locale } = useLocale()
  const { number } = useFormats()
  const [drafts, setDrafts] = useState(new Map<string, Draft>())
  const { text, files, retry, status, error, reply } = drafts.get(route) ?? emptyDraft
  function save(nextDraft: Draft) {
    const draft = { reply, ...nextDraft }
    setDrafts((previous) => {
      const next = new Map(previous)
      if (draft.text || draft.files.length || draft.status || draft.error || draft.reply) next.set(route, draft)
      else next.delete(route)
      return next
    })
  }
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [busy, setBusy] = useState(false)
  const composing = useRef(false)
  const sending = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const previews = useMemo(() => files.map(preview), [files])
  const content = text.trim() ? text : files.length ? '📎 ' + previews.map(({ name }) => name).join(', ') : ''
  const body = quotedText(content, reply?.quote)
  const count = [...quotedText(text, reply?.quote)].length
  const overLimit = count > messageLimit
  const routing = reply?.prefix ?? prefix
  const parts = useMemo(() => retry ?? splitRequest(body, routing, files, locale), [retry, body, routing, files, locale])
  const nearLimit = count + [...routing].length >= requestLimit * .9
  const canAttach = available && !!attachments && !busy
  const showHint = !busy && status === 'attachment'
  const invalid = files.length && available && !busy ? validate(files) : undefined
  const tooLarge = !!body && !overLimit && !parts.length
  const failure = retry && status === 'failed' ? t('requests.partFailed', { part: retry[0].part, total: retry[0].total }) : error
  const message = (showHint && attachReason) || invalid || (tooLarge && t('requests.frameLimit')) || (!busy && failure)
  useLayoutEffect(() => {
    const field = input.current
    if (!field || !open) return
    field.style.height = 'auto'
    field.style.height = text ? field.scrollHeight + 2 + 'px' : ''
  }, [text, open])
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
    if (sending.current || !selected.length) return
    if (!canAttach) {
      save({ text, files, retry, status: 'attachment' })
      return
    }
    const next = [...files, ...selected]
    const problem = validate(next)
    save(problem ? { text, files, retry, error: problem } : { text, files: next })
  }

  async function send() {
    if (!available || composing.current || sending.current || !parts.length || overLimit || invalid) return
    sending.current = true
    setBusy(true)
    setProgress(undefined)
    let index = 0
    try {
      for (const part of parts) {
        if (files.length && part.part === part.total) {
          setProgress(0)
          await request(part.text, files, setProgress)
        } else await request(part.text)
        index++
      }
      save({ ...emptyDraft, reply: undefined, status: 'accepted' })
    } catch {
      const remaining = parts.slice(index)
      save(parts[index].total > 1
        ? { text: index ? remaining.map(({ body }) => body).join('') : text, files, retry: remaining, status: 'failed' }
        : { text, files, status: 'failed' })
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return <aside class="wb-card wb-requests" aria-label={t('requests.label')} data-dropping={dragging || undefined}
    onDragOver={(event) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      setDragging(true)
    }}
    onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
    }}
    onDrop={(event) => {
      setDragging(false)
      const data = event.dataTransfer
      if (!data || (!data.files.length && !data.types.includes('Files'))) return
      event.preventDefault()
      event.stopPropagation()
      add(data.files)
    }}>
    {children((quote, prefix) => {
      save({ text, files, reply: { quote, prefix } })
      input.current?.focus()
    }, busy)}
    <form class="request-form wb-compose" autoComplete="off" aria-labelledby="request-label"
      onPaste={(event) => {
        if (!event.clipboardData?.files.length) return
        event.preventDefault()
        add(event.clipboardData.files)
      }}
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}>
      <label id="request-label" class="wb-sr" for="request-text">{t('requests.label')}</label>
      <input ref={picker} type="file" multiple hidden disabled={busy} onChange={(event) => {
        if (event.currentTarget.files) add(event.currentTarget.files)
        event.currentTarget.value = ''
      }} />
      <div class="wb-shortcuts">{shortcuts.map((shortcut) =>
        <button key={shortcut.text} type="button" title={shortcut.text} aria-label={shortcut.label}
          disabled={!available || busy} onClick={() => {
            if (composing.current || sending.current) return
            save({ text: shortcut.text, files })
            input.current?.focus()
          }}>{shortcut.icon}{shortcut.label}</button>)}
      </div>
      {reply && <QuoteBar quote={reply.quote} disabled={busy} cancel={() => {
        save({ text, files, reply: undefined })
        input.current?.focus()
      }} />}
      {!!files.length && <AttachmentChips files={previews} disabled={busy} remove={(index) => {
        save({ text, files: files.filter((_, i) => i !== index) })
      }} />}
      <button type="button" class="request-attach" title={t('requests.attach')} aria-label={t('requests.attach')}
        aria-disabled={!canAttach} aria-describedby={canAttach ? undefined : 'request-status'}
        onClick={() => {
          if (canAttach) picker.current?.click()
          else if (!sending.current) save({ text, files, retry, status: 'attachment' })
        }}><Icon name="attach" size={17} /></button>
      <textarea ref={input} id="request-text" rows={1} value={text} placeholder={placeholder} disabled={!available}
        aria-describedby={reason ? 'request-reason request-limit' : 'request-limit'} aria-invalid={overLimit || tooLarge || undefined}
        readOnly={busy} onInput={(event) => {
          save({ text: event.currentTarget.value, files })
        }} onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey && (event.shiftKey || event.altKey))
            || composing.current || event.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (!event.repeat) void send()
        }} />
      <div class="request-actions">
        <button class="primary" type="submit" title={t('requests.send')}
          aria-label={t('requests.send')}
          disabled={!available || !parts.length || overLimit || !!invalid || busy}><Icon name="send" /></button>
        <span id="request-limit" class={`muted${overLimit ? ' request-error' : ''}${!nearLimit && parts.length < 2 ? ' wb-sr' : ''}`}>
          {parts.length > 1 ? t('requests.parts', { count: parts.length })
            : t('requests.limit', { count: number.format(count), limit: number.format(messageLimit) })}
        </span>
      </div>
      {reason && <p id="request-reason" class={showHint ? 'wb-sr' : undefined}>{reason}</p>}
      <p id="request-status" class={`muted request-status${(!busy && status === 'failed') || message ? ' request-error' : ''}`} role="status">
        {busy ? progress !== undefined && progress < 100 ? t('requests.uploading', { percent: progress }) : t('requests.sending')
          : message || (status && status !== 'attachment' && t(`requests.${status}`))}
      </p>
    </form>
  </aside>
}
