import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { preview } from '../attachments'
import { AttachmentChips } from '../components/RequestForm'
import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { CopyMessage } from './CopyMessage'
import { excerpt, QuoteBar, QuotedMessage, quotedText, ReplyButton } from './MessageReply'
import { Icon } from './Icon'
import { ObjectiveSelect, PlanButton, PlanForm, planId, type PlanActions } from './PlanEditors'
import { planLimits, planText, type Chat, type Epic, type Objective, type Proposal } from './plan'
import { ResizeGrips } from './ResizeGrips'
import { useFloatingWindow } from './useFloatingWindow'

const shortcuts = [['quickMeasure', 'ruler'], ['quickMissing', 'addCircle'], ['quickRoadmap', 'calendar']] as const

export function ProposalSummary({ op, objectives, epics = [], nested }: {
  op: Proposal; objectives: readonly Objective[]; epics?: readonly Epic[]; nested?: boolean
}) {
  const t = useT()
  const { number } = useFormats()
  if (op.op === 'addObjective') return <><strong>{t('plan.addObjective')}</strong> · {op.title}</>
  if (op.op === 'addTask') return <>
    <strong>{t('plan.addTask')}</strong> · {op.title}
    {op.epic && !nested && <span class="plan-muted"> · {epics.find(({ id }) => id === op.epic)?.title ?? op.epic}</span>}
  </>
  const objective = objectives.find(({ id }) => id === op.objective)
  const kr = objective?.krs.find(({ id }) => id === op.id)
  const values = op.op === 'addEpic'
    ? [op.title, `${op.from} – ${op.to}`, t(`plan.${op.status}`)]
    : [op.text ?? kr?.text ?? op.id, ...(['base', 'cur', 'target'] as const).flatMap((key) =>
      op[key] === undefined && op.op === 'editKr' ? [] : [
        `${t(`plan.${key}`)} ${op[key] == null ? t('plan.unmeasured') : number.format(op[key])}`,
      ]),
    op.unit === undefined ? '' : `${t('plan.unit')} ${op.unit}`, op.source === undefined ? '' : `${t('plan.source')} ${op.source}`]
  return <><strong>{t(`plan.${op.op}`)}</strong> {[nested ? '' : objective?.title ?? op.objective, ...values].filter(Boolean).join(' · ')}</>
}

export function PlanMessage({ chat, reply, disabled }: {
  chat: Pick<Chat, 'text' | 'reply'>; reply?: (text: string) => void; disabled?: boolean
}) {
  const tools = (text: string) => <span class="plan-message-tools">
    <CopyMessage text={text} />
    {reply && <ReplyButton compact disabled={disabled} reply={() => reply(text)} />}
  </span>
  return <>
    <div class="plan-message plan-message-question"><p class="plan-question"><QuotedMessage text={chat.text} /></p>{tools(chat.text)}</div>
    {chat.reply && <div class="plan-message"><Markdown class="plan-answer" text={chat.reply} />{tools(chat.reply)}</div>}
  </>
}

export function PlanReferences({ refs }: { refs: readonly string[] }) {
  const t = useT()
  return refs.length > 0 && <details class="plan-references">
    <summary>{t('plan.references', { count: refs.length })}</summary>
    <ul>{refs.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
  </details>
}

export function PlanChat({ chats, objectives, actions, open, active, close, feedback, creating }: {
  chats: readonly Chat[]; objectives: readonly Objective[]; actions: PlanActions; open: boolean; active: boolean
  close: () => void; feedback?: string; creating?: ComponentChildren
}) {
  const t = useT()
  const { time, number } = useFormats()
  const { windowRef, grips, handle, maximized, style, toggleMax } = useFloatingWindow(close, open && active, true)
  const [objective, setObjective] = useState(() => chats.at(-1)?.objective ?? '')
  const [draft, setDraft] = useState('')
  const [quote, setQuote] = useState<string>()
  const message = quotedText(draft.trim(), quote)
  const tooLong = !planText(message, planLimits.text, true)
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const { attachments, attachReason } = actions
  const canAttach = !actions.sending && !attachReason
  function addFiles(added: Iterable<File>) {
    if (!attachments || !canAttach) return
    const next = [...files, ...added]
    if (next.length > attachments.max_files) setFileError(t('requests.fileCount', { limit: attachments.max_files }))
    else if (next.some((file) => file.size > attachments.max_bytes)) setFileError(t('requests.fileSize', { limit: `${number.format(Math.floor(attachments.max_bytes / 1024 ** 2 * 10) / 10)} MiB` }))
    else {
      setFiles(next)
      setFileError('')
      id.current = undefined
    }
  }
  const [auto, setAuto] = useState(false)
  const id = useRef<string>()
  const log = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(open)
  const composer = useRef<HTMLInputElement>(null)
  const selected = objectives.some((item) => item.id === objective) ? objective : ''
  const disabled = !!actions.reason || actions.sending
  const shown = selected ? chats.filter((chat) => chat.objective === selected) : chats
  useEffect(() => {
    const thread = log.current
    if (open && active && thread) thread.scrollTop = thread.scrollHeight
  }, [open, active, chats, selected])
  useEffect(() => {
    if (open && active && !wasOpen.current) windowRef.current?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open, active, windowRef])

  return <section id="plan-chat" ref={windowRef} tabIndex={-1} class="wb-card plan-chat" role="dialog" aria-label={t('plan.chat')}
    onDragOver={(event) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault() }}
    onDrop={(event) => {
      if (!event.dataTransfer?.files.length) return
      event.preventDefault()
      addFiles([...event.dataTransfer.files])
    }}
    hidden={!open} style={style} data-max={maximized || undefined}>
    {open && !maximized && <ResizeGrips {...grips} minHeight={330} />}
    <header class="plan-chat-header" {...handle}>
      <div class="plan-chat-tools">
        <div class="plan-grip" role="group" onKeyDown={handle.onKeyDown} tabIndex={maximized ? undefined : 0} title={t('plan.moveWindow')} aria-label={t('plan.moveWindow')}>
          <Icon name="grip" />
        </div>
        <label class="plan-auto" title={t('plan.auto')}><input type="checkbox" aria-label={t('plan.auto')}
          checked={auto} disabled={disabled} onChange={(event) => { setAuto(event.currentTarget.checked); id.current = undefined }} /><Icon name="intake" />{t('plan.autoLabel')}</label>
        <PlanButton icon={maximized ? 'restore' : 'maximize'} label={t(maximized ? 'workbench.restore' : 'workbench.maximize')}
          aria-pressed={maximized} onClick={toggleMax} />
      </div>
      <ObjectiveSelect objectives={objectives} value={selected} disabled={actions.sending} onChange={(event) => {
        setObjective(event.currentTarget.value)
        setQuote(undefined)
        id.current = undefined
      }} />
    </header>
    <div class="plan-chat-log" ref={log} role="log" aria-label={t('plan.chat')} tabIndex={0}>
      {shown.map((chat, index) => {
        const waiting = actions.waiting.some((item) => item.key === `chats:${chat.id}`)
        return <article key={chat.id} class="plan-chat-entry">
          <time dateTime={new Date(chat.at).toISOString()}>{time.format(chat.at)}</time>
          <PlanMessage chat={chat} disabled={actions.sending || !!creating} reply={(text) => {
            setQuote(excerpt(text, 60))
            id.current = undefined
            composer.current?.focus()
          }} />
          <PlanReferences refs={chat.refs} />
          {(!!chat.ops.length || chat.state === 'ready') && <div class="plan-proposal"><ul>
            {chat.ops.map((op, i) => <li key={`${op.id}-${i}`}><ProposalSummary op={op} objectives={objectives} /></li>)}
          </ul>
            {chat.state === 'ready' && <div class="plan-row-actions">
              <PlanButton class="plan-primary" icon="end" label={t('plan.apply')} caption={t('plan.applyLabel')} disabled={disabled || waiting}
                onClick={() => { void actions.submit({ op: 'apply', id: chat.id }) }} />
              <PlanButton icon="close" label={t('plan.dismiss')} caption={t('plan.dismissLabel')} disabled={disabled || waiting}
                onClick={() => { void actions.submit({ op: 'dismiss', id: chat.id }) }} />
            </div>}
          </div>}
          {chat.state !== 'ready' && <p class={chat.state === 'failed' ? 'plan-error' : 'plan-muted'}>{t(`plan.chat_${chat.state}`)}</p>}
          {index === shown.length - 1 && waiting && <p class="plan-muted">{t('plan.waiting')}</p>}
        </article>
      })}
      {!shown.length && <p class="plan-muted">{t('plan.chatEmpty')}</p>}
    </div>
    {creating || <PlanForm className="plan-chat-compose" disabled={disabled} label={t('plan.chat')} save={() => {
      if (!draft.trim() || tooLong) return
      id.current ??= planId()
      void actions.submit({ op: 'ask', id: id.current, ...(selected ? { objective: selected } : {}), text: message, auto }, files).then((ok) => {
        if (ok) { setDraft(''); setFiles([]); setQuote(undefined); id.current = undefined }
      })
    }}>
      <div class="plan-shortcuts">{shortcuts.map(([key, icon]) => <PlanButton key={key} icon={icon} label={t(`plan.${key}`)} caption={t(`plan.${key}Label`)}
        disabled={disabled} onClick={() => { setDraft(t(`plan.${key}`)); id.current = undefined; composer.current?.focus() }} />)}</div>
      {quote && <QuoteBar quote={quote} disabled={actions.sending} cancel={() => {
        setQuote(undefined)
        id.current = undefined
        composer.current?.focus()
      }} />}
      {!!files.length && <AttachmentChips files={files.map(preview)} disabled={actions.sending} remove={(index) => {
        setFiles(files.filter((_, i) => i !== index))
        setFileError('')
        id.current = undefined
      }} />}
      {fileError && <p class="plan-error" role="alert">{fileError}</p>}
      <input ref={picker} type="file" multiple hidden disabled={!canAttach} onChange={(event) => {
        addFiles([...event.currentTarget.files ?? []])
        event.currentTarget.value = ''
      }} />
      <div class="plan-title-form">
        <PlanButton class="plan-attach" icon="attach" label={attachReason ? t(attachReason) : t('requests.attach')} disabled={!canAttach}
          onClick={() => picker.current?.click()} />
        <input ref={composer} onPaste={(event) => {
          const pasted = [...event.clipboardData?.files ?? []]
          if (!pasted.length || !canAttach) return
          event.preventDefault()
          addFiles(pasted)
        }} aria-label={t('plan.question')} placeholder={t('plan.questionPlaceholder')} value={draft}
          disabled={disabled} maxLength={planLimits.text * 2} onInput={(event) => {
            setDraft(event.currentTarget.value)
            id.current = undefined
          }} />
        <PlanButton class="plan-primary" type="submit" icon="send" label={t('requests.send')} disabled={disabled || !draft.trim() || tooLong} />
      </div>
      {tooLong && <p class="plan-error" role="status">{t('plan.limit', { count: planLimits.text })}</p>}
      {(feedback || actions.reason) && <p class={actions.error ? 'plan-error' : 'plan-muted'}>{feedback ?? t(actions.reason!)}</p>}
      <button type="button" class="wb-sr plan-chat-close" onClick={close}>{t('common.close')}</button>
    </PlanForm>}
  </section>
}
