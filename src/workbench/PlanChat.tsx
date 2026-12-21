import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { Icon } from './Icon'
import { ObjectiveSelect, PlanButton, PlanForm, planId, type PlanActions } from './PlanEditors'
import { planLimits, type Chat, type Epic, type Objective, type Proposal } from './plan'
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

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    // The Clipboard API is missing outside secure contexts, so fall back to a hidden selection.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  document.body.append(area)
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error('copy failed')
  } finally {
    area.remove()
  }
}

export function CopyMessage({ text }: { text: string }) {
  const t = useT()
  const [status, setStatus] = useState<'plan.messageCopied' | 'plan.messageCopyFailed'>()
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [status])
  const label = t(status ?? 'plan.copyMessage')
  return <span class="plan-copy">
    <PlanButton icon={status === 'plan.messageCopied' ? 'end' : 'copy'} label={label} onClick={() => {
      writeClipboard(text).then(() => setStatus('plan.messageCopied'), () => setStatus('plan.messageCopyFailed'))
    }} />
    <span class="wb-sr" role="status">{status && t(status)}</span>
  </span>
}

export function PlanMessage({ chat }: { chat: Pick<Chat, 'text' | 'reply'> }) {
  return <>
    <div class="plan-message plan-message-question"><p class="plan-question">{chat.text}</p><CopyMessage text={chat.text} /></div>
    {chat.reply && <div class="plan-message"><Markdown class="plan-answer" text={chat.reply} /><CopyMessage text={chat.reply} /></div>}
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
  const { time } = useFormats()
  const { windowRef, handle, maximized, style, toggleMax } = useFloatingWindow(close, open && active, true)
  const [objective, setObjective] = useState(() => chats.at(-1)?.objective ?? '')
  const [draft, setDraft] = useState('')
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
    hidden={!open} style={style} data-max={maximized || undefined}>
    <header class="plan-chat-header">
      <div class="plan-chat-tools">
        <div class="plan-grip" role="group" {...handle} tabIndex={maximized ? undefined : 0} title={t('plan.moveWindow')} aria-label={t('plan.moveWindow')}>
          <Icon name="grip" />
        </div>
        <label class="plan-auto" title={t('plan.auto')}><input type="checkbox" aria-label={t('plan.auto')}
          checked={auto} disabled={disabled} onChange={(event) => { setAuto(event.currentTarget.checked); id.current = undefined }} /><Icon name="intake" /></label>
        <PlanButton icon={maximized ? 'restore' : 'maximize'} label={t(maximized ? 'workbench.restore' : 'workbench.maximize')}
          aria-pressed={maximized} onClick={toggleMax} />
      </div>
      <ObjectiveSelect objectives={objectives} value={selected} disabled={actions.sending} onChange={(event) => {
        setObjective(event.currentTarget.value)
        id.current = undefined
      }} />
    </header>
    <div class="plan-chat-log" ref={log} role="log" aria-label={t('plan.chat')} tabIndex={0}>
      {shown.map((chat, index) => {
        const waiting = actions.waiting.some((item) => item.key === `chats:${chat.id}`)
        return <article key={chat.id} class="plan-chat-entry">
          <time dateTime={new Date(chat.at).toISOString()}>{time.format(chat.at)}</time>
          <PlanMessage chat={chat} />
          <PlanReferences refs={chat.refs} />
          {(!!chat.ops.length || chat.state === 'ready') && <div class="plan-proposal"><ul>
            {chat.ops.map((op, i) => <li key={`${op.id}-${i}`}><ProposalSummary op={op} objectives={objectives} /></li>)}
          </ul>
            {chat.state === 'ready' && <div class="plan-row-actions">
              <PlanButton class="plan-primary" icon="end" label={t('plan.apply')} disabled={disabled || waiting}
                onClick={() => { void actions.submit({ op: 'apply', id: chat.id }) }} />
              <PlanButton icon="close" label={t('plan.dismiss')} disabled={disabled || waiting}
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
      if (!draft.trim()) return
      id.current ??= planId()
      void actions.submit({ op: 'ask', id: id.current, ...(selected ? { objective: selected } : {}), text: draft.trim(), auto }).then((ok) => {
        if (ok) { setDraft(''); id.current = undefined }
      })
    }}>
      <div class="plan-shortcuts">{shortcuts.map(([key, icon]) => <PlanButton key={key} icon={icon} label={t(`plan.${key}`)}
        disabled={disabled} onClick={() => { setDraft(t(`plan.${key}`)); id.current = undefined; composer.current?.focus() }} />)}</div>
      <div class="plan-title-form">
        <input ref={composer} aria-label={t('plan.question')} placeholder={t('plan.questionPlaceholder')} value={draft}
          disabled={disabled} maxLength={planLimits.text * 2} onInput={(event) => {
            setDraft(event.currentTarget.value)
            id.current = undefined
          }} />
        <PlanButton class="plan-primary" type="submit" icon="send" label={t('requests.send')} disabled={disabled || !draft.trim()} />
      </div>
      {(feedback || actions.reason) && <p class={actions.error ? 'plan-error' : 'plan-muted'} aria-hidden="true">{feedback ?? t(actions.reason!)}</p>}
      <button type="button" class="wb-sr plan-chat-close" onClick={close}>{t('common.close')}</button>
    </PlanForm>}
  </section>
}
