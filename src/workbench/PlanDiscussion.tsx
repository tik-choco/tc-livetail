import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { preview } from '../attachments'
import { AttachmentChips } from '../components/RequestForm'
import { Dialog } from '../components/Dialog'
import { useFormats, useT } from '../lib/i18n'
import { Icon } from './Icon'
import { excerpt, QuoteBar, quotedText } from './MessageReply'
import type { Pane } from './Panels'
import { PlanMessage, PlanReferences, ProposalSummary } from './PlanMessages'
import { clearFound, PlanSearch, showMessage, type FoundMessage } from './PlanSearch'
import { ObjectiveEditor, PlanButton, planId, type PlanActions } from './PlanEditors'
import { TaskFacts } from './PlanTasks'
import { discussionTimeout, planLimits, planText, proposalParent, selectProposal, type Chat, type Plan, type PlanCommand } from './plan'
import { ReplyOptions, useReplySelection } from './ReplyOptions'
import { ResizeGrips } from './ResizeGrips'
import { useFloatingWindow } from './useFloatingWindow'
import { useStickyScroll } from './useStickyScroll'

export type DiscussionEntry = { id?: string; focus?: 'composer' | 'heading' }
export type DiscussionContext = { title: string; text: string; objective?: string }
type Ask = Extract<PlanCommand, { op: 'ask' }> & { thread: string; draft: false }
type Attempt = { command: Ask; at: number; accepted: boolean; files?: readonly File[] }
type Draft = { text?: string; quote?: string; files?: readonly File[] }

function ProposalList({ chat, plan }: { chat: Chat; plan: Plan }) {
  return <ul>{chat.ops.map((op, i) => <li key={i}><ProposalSummary op={op} plan={plan} /></li>)}</ul>
}

function ProposalReview({ chat, plan, actions }: { chat: Chat; plan: Plan; actions: PlanActions }) {
  const t = useT()
  const { number } = useFormats()
  const [selected, setSelected] = useState(() => new Set(chat.ops.map(({ id }) => id)))
  const parentKeys = chat.ops.map((op) => {
    const parent = proposalParent(op)
    return parent && `${parent.kind}:${parent.id}`
  })
  const newParents = new Set(chat.ops.flatMap((op) =>
    op.op === 'addObjective' ? [`objective:${op.id}`] : op.op === 'addEpic' ? [`epic:${op.id}`] : []))
  const existingParents = [...new Set(parentKeys)].filter((key): key is string => !!key && !newParents.has(key))
  const ids = [...new Set(chat.ops.filter(({ id }) => selected.has(id)).map(({ id }) => id))]
  const count = chat.ops.filter(({ id }) => selected.has(id)).length
  const waiting = actions.waiting.some(({ thread }) => thread === chat.thread)
  const disabled = !!actions.reason || actions.sending || waiting
  function rows(parent?: string) {
    return <ul class="plan-proposal-tree">{chat.ops.map((op, index) => {
      if (parentKeys[index] !== parent) return null
      const key = op.op === 'addObjective' ? `objective:${op.id}` : op.op === 'addEpic' ? `epic:${op.id}` : undefined
      return <li key={index}>
        <label class="plan-proposal-choice">
          <input type="checkbox" checked={selected.has(op.id)} disabled={disabled}
            onChange={(event) => {
              const { checked } = event.currentTarget
              setSelected((current) => selectProposal(chat.ops, current, op.id, checked))
            }} />
          <span><ProposalSummary op={op} plan={plan} nested={!!parent} /></span>
        </label>
        {op.op === 'addTask' && <TaskFacts {...op} taskKind={op.kind} />}
        {key && parentKeys.includes(key) && rows(key)}
      </li>
    })}</ul>
  }
  return <section class="talk-review" aria-label={t('plan.reviewProposal')}>
    <h3>{t('plan.reviewProposal')}</h3>
    {!chat.ops.length && <p class="plan-muted">{t('plan.noProposal')}</p>}
    {parentKeys.includes(undefined) && rows()}
    {existingParents.map((key) => {
      const [kind, id] = key.split(':')
      const parent = (kind === 'objective' ? plan.objectives : plan.epics).find((item) => item.id === id)
      return <section class="talk-proposal-group" key={key}><h4>{parent?.title ?? id}</h4>{rows(key)}</section>
    })}
    <footer class="talk-footer">
      <button type="button" disabled={disabled} onClick={() => void actions.submit({ op: 'dismiss', id: chat.id })}>{t('plan.backToDiscussion')}</button>
      <button type="button" class="plan-primary" disabled={disabled || !ids.length}
        onClick={() => void actions.submit({ op: 'apply', id: chat.id, only: ids })}>{t('plan.createSelected', { count: number.format(count) })}</button>
    </footer>
  </section>
}

export function PlanDiscussion({ plan, actions, open, active, entry, select, context, clearContext, close, feedback, demo, objectiveFull, pane, dock }: {
  plan: Plan; actions: PlanActions; open: boolean; active: boolean; entry?: DiscussionEntry
  select: (entry: DiscussionEntry) => void; context?: DiscussionContext; clearContext: (id: string) => void
  close: () => void; feedback?: string; demo: boolean; objectiveFull: boolean
  /** Set while the chat is docked among the panels. Without it the chat floats. */
  pane?: Pane; dock?: (docked: boolean) => void
}) {
  const t = useT()
  const { time, number } = useFormats()
  const floating = useFloatingWindow(close, open && active, 8)
  const { windowRef, grips, handle, style } = floating
  const { maximized, toggleMax } = pane ?? floating
  const [firstThread] = useState(planId)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({})
  const replySelection = useReplySelection()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [formThread, setFormThread] = useState<string>()
  const [fileError, setFileError] = useState<{ thread: string; message: string }>()
  const [clock, setClock] = useState(Date.now)
  const composing = useRef(false)
  const sending = useRef(false)
  const focusedEntry = useRef<DiscussionEntry>()
  const composer = useRef<HTMLTextAreaElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const formLink = useRef<HTMLButtonElement>(null)

  const threads = new Map<string, Chat[]>()
  const legacy: Chat[] = []
  for (const chat of plan.chats) {
    if (!chat.thread) {
      legacy.push(chat)
      continue
    }
    const turns = threads.get(chat.thread) ?? []
    turns.push(chat)
    threads.set(chat.thread, turns)
  }
  const writable = !actions.reason
  const canSend = writable && !!plan.index?.tasks
  const pendingLegacy = legacy.filter((chat) => chat.state === 'ready' && chat.ops.length).length
  const thread = entry?.id ?? threads.keys().next().value ?? (legacy.length && !canSend ? '' : firstThread)
  const isLegacy = thread === ''
  const turns = isLegacy ? legacy : threads.get(thread) ?? []
  const lastTurn = turns.at(-1)
  const lastAnswer = turns.findLast((chat) => !(chat.draft && chat.state === 'dismissed'))
  const local = Object.hasOwn(drafts, thread) ? drafts[thread] : undefined
  const input = local?.text ?? ''
  const attempt = Object.hasOwn(attempts, thread) ? attempts[thread] : undefined
  const awaiting = attempt?.accepted && !turns.some(({ id }) => id === attempt.command.id) ? attempt : undefined
  const now = Math.max(clock, Date.now())
  const latestPending = !isLegacy && turns.findLast((chat) => chat.state === 'pending' && now - chat.at < discussionTimeout)
  const from = awaiting?.at ?? (latestPending ? latestPending.at : undefined)
  const isWaiting = from !== undefined && now - from < discussionTimeout
  const hasProposal = !isLegacy && turns.some((chat) => chat.draft && chat.state === 'ready')
  const busy = actions.sending || isWaiting || actions.waiting.some((item) => item.thread === thread
    && (item.op !== 'ask' || now - item.at < discussionTimeout))
  const isNew = !isLegacy && !turns.length && !awaiting
  const manual = writable && isNew && !objectiveFull && formThread === thread
  const showComposer = !isLegacy && !hasProposal && !manual && (canSend || demo)
  const canAttach = showComposer && !busy && !actions.attachReason

  useLayoutEffect(() => {
    if (!open || !active || !entry?.focus || focusedEntry.current === entry) return
    focusedEntry.current = entry
    const target = entry.focus === 'composer' ? composer.current ?? formLink.current ?? heading.current : heading.current
    target?.focus({ preventScroll: true })
  }, [open, active, entry])
  useLayoutEffect(() => { composing.current = false }, [thread])
  const scroll = useStickyScroll<HTMLDivElement>({ view: thread, open: open && active, jump: !isNew })
  // After the scroll hook, which opens another conversation at its end.
  const found = useRef<{ message: FoundMessage; query: string }>()
  useLayoutEffect(() => {
    const target = found.current
    if (!target || target.message.chat.thread !== thread || !scroll.ref.current) return
    found.current = undefined
    showMessage(scroll.ref.current, target.message, target.query)
  })
  useEffect(() => {
    if (!open || !active || !isWaiting) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open, active, isWaiting])

  function newDiscussion() {
    select({ id: planId(), focus: 'composer' })
  }
  function updateDraft(changes: Draft) {
    setDrafts((current) => ({ ...current, [thread]: { ...(Object.hasOwn(current, thread) ? current[thread] : undefined), ...changes } }))
  }
  function reply(text: string) {
    updateDraft({ quote: excerpt(text) })
    composer.current?.focus()
  }
  function addFiles(added: Iterable<File>) {
    const { attachments } = actions
    if (!attachments || !canAttach) return
    const files = [...local?.files ?? [], ...added]
    const error = files.length > attachments.max_files ? t('requests.fileCount', { limit: attachments.max_files })
      : files.some((file) => file.size > attachments.max_bytes)
        ? t('requests.fileSize', { limit: `${number.format(Math.floor(attachments.max_bytes / 1024 ** 2 * 10) / 10)} MiB` }) : ''
    setFileError(error ? { thread, message: error } : undefined)
    if (!error) updateDraft({ files })
  }

  const objective = plan.objectives.some(({ id }) => id === context?.objective) ? context?.objective : undefined
  const withContext = (text: string) => [isNew ? context?.text : undefined, text].filter(Boolean).join('\n\n')
  const message = withContext(quotedText(input.trim(), local?.quote))
  const textLimit = plan.index?.long ? planLimits.longDiscussion : planLimits.discussion
  const tooLong = !planText(message, textLimit, true)
  async function send(text: string, { retry, keepDraft, files }: { retry?: Ask; keepDraft?: boolean; files?: readonly File[] } = {}) {
    if (!canSend || busy || sending.current || hasProposal || isLegacy || composing.current || !planText(text, textLimit)) return false
    const previous = retry ?? (attempt && !attempt.accepted && attempt.command.text === text
      && attempt.command.objective === objective && attempt.files === files ? attempt.command : undefined)
    const command: Ask = previous ?? { op: 'ask', id: planId(), thread, draft: false, text, auto: false,
      ...(objective ? { objective } : {}) }
    const at = Date.now()
    sending.current = true
    // Pin the implicit conversation before it receives its first record.
    if (!entry?.id) select({ id: thread })
    scroll.follow()
    try {
      const ok = await actions.submit(command, files)
      if (ok || !previous) setAttempts((current) => ({ ...current, [thread]: { command, accepted: ok, at, files } }))
      if (ok && !retry && !keepDraft) {
        updateDraft({ text: '', quote: '', files: undefined })
        setFileError(undefined)
      }
      return ok
    } finally {
      sending.current = false
    }
  }

  function removeThread() {
    if (!canSend || busy || isLegacy) return
    const clear = () => {
      setDrafts(({ [thread]: _draft, ...rest }) => rest)
      setAttempts(({ [thread]: _attempt, ...rest }) => rest)
      clearContext(thread)
      setDeleteOpen(false)
      newDiscussion()
    }
    if (!turns.length) clear()
    else void actions.submit({ op: 'removeThread', id: thread }).then((ok) => { if (ok) clear() })
  }

  const threadIds = [...new Set([...threads.keys(), ...Object.keys(drafts), ...Object.keys(attempts), ...(thread ? [thread] : [])])]
  const title = (id: string) => {
    const first = threads.get(id)?.[0]?.text ?? (Object.hasOwn(attempts, id) ? attempts[id].command.text : undefined)
      ?? (id === thread ? context?.title : undefined) ?? (Object.hasOwn(drafts, id) ? drafts[id].text : undefined)
    return first?.split(/\r?\n/, 1)[0].trim().slice(0, 100) || t('plan.newDiscussion')
  }
  const starters = plan.objectives.length ? ['exampleReview', 'exampleMeasure', 'exampleTasks'] as const
    : ['exampleDecide', 'exampleProjects'] as const
  const canRegister = canSend && lastAnswer?.state === 'ready' && !lastAnswer.draft && !!lastAnswer.reply.trim()
    && !lastAnswer.options?.length && !awaiting && !hasProposal && !isLegacy

  return <section id="plan-discussion" ref={windowRef} class="wb-card plan-discussion" role="dialog"
    onDragOver={(event) => { if (showComposer && event.dataTransfer?.types.includes('Files')) event.preventDefault() }}
    onDrop={(event) => {
      if (!showComposer || !event.dataTransfer?.files.length) return
      event.preventDefault()
      addFiles([...event.dataTransfer.files])
    }}
    aria-labelledby="plan-discussion-title" hidden={!open} {...(pane?.root ?? { style, 'data-max': maximized || undefined })}>
    {pane ? pane.grip : open && !maximized && <ResizeGrips {...grips} minWidth={560} minHeight={440} />}
    <header class="talk-header" {...(pane?.header ?? handle)}>
      <div class="talk-heading">
        {!pane && <div class="plan-grip" role="group" onKeyDown={handle.onKeyDown} tabIndex={maximized ? undefined : 0}
          title={t('plan.moveWindow')} aria-label={t('plan.moveWindow')}><Icon name="grip" /></div>}
        <h2 id="plan-discussion-title" ref={heading} tabIndex={-1}>{t('plan.discussion')}</h2>
        {plan.chats.length > 0 && <PlanSearch chats={plan.chats} title={(id) => id ? title(id) : t('plan.legacyDiscussions')}
          choose={(message, query) => {
            found.current = { message, query }
            select({ id: message.chat.thread })
          }} />}
        {dock && <PlanButton class="talk-dock" icon={pane ? 'overlay' : 'dock'} label={t(pane ? 'workbench.floatChat' : 'workbench.dockChat')}
          onClick={() => dock(!pane)} />}
        <PlanButton class="talk-maximize" icon={maximized ? 'restore' : 'maximize'} label={t(maximized ? 'workbench.restore' : 'workbench.maximize')}
          aria-pressed={maximized} onClick={toggleMax} />
        <PlanButton icon="close" label={t('plan.closeChat')} onClick={close} />
      </div>
    </header>
    <div class="talk-body">
      <aside class="talk-sidebar">
        <div class="talk-sidebar-heading"><h3>{t('plan.discussions')}</h3>
          {writable && <PlanButton icon="plus" label={t('plan.newDiscussion')} onClick={newDiscussion} />}
        </div>
        <nav aria-label={t('plan.discussions')}>
          {(legacy.length > 0 || isLegacy) && <button type="button" class="talk-thread talk-legacy" aria-current={isLegacy ? 'true' : undefined}
            aria-label={pendingLegacy ? `${t('plan.legacyDiscussions')} · ${t('plan.pendingSuggestions', { count: number.format(pendingLegacy) })}` : undefined}
            onClick={() => select({ id: '' })}>{t('plan.legacyDiscussions')}
            {pendingLegacy > 0 && <span class="talk-count" aria-hidden="true">{number.format(pendingLegacy)}</span>}
          </button>}
          {threadIds.map((id) => <button key={id} class="talk-thread" type="button" title={title(id)}
            aria-current={id === thread ? 'true' : undefined} onClick={() => select({ id })}>{title(id)}</button>)}
        </nav>
      </aside>
      <div class="talk-main">
        {!isNew && !isLegacy && <div class="talk-current">
          <strong title={title(thread)}>{title(thread)}</strong>
          {canSend && <PlanButton icon="trash" label={t('plan.removeDiscussion')} disabled={busy} onClick={() => setDeleteOpen(true)} />}
        </div>}
        <div class="plan-chat-log" ref={scroll.ref} onScroll={scroll.onScroll} onBlur={(event) => clearFound(event.currentTarget)} role="log" aria-label={t('plan.discussion')} tabIndex={0}>
          {isNew && writable && <div class="talk-starters">
            <h3>{t('plan.discussionPrompt')}</h3>
            {canSend && <>
              <p>{t('plan.discussionIntro')}</p>
              <div class="talk-examples">{starters.map((key) =>
                <button key={key} type="button" disabled={busy || manual}
                  onClick={() => void send(withContext(t(`plan.${key}`)), { keepDraft: true })}>{t(`plan.${key}`)}</button>
              )}</div>
            </>}
            {!objectiveFull && <button type="button" ref={formLink} class="talk-form-link" aria-expanded={manual}
              onClick={() => setFormThread(manual ? undefined : thread)}>{t('plan.manualObjective')}</button>}
            {manual && <div class="plan-add-objective"><ObjectiveEditor actions={actions} close={() => {
              setFormThread(undefined)
              formLink.current?.focus({ preventScroll: true })
            }} /></div>}
          </div>}
          {turns.map((chat) => {
            const failed = chat.state === 'failed' || (!isLegacy && chat.state === 'pending' && now - chat.at >= discussionTimeout)
            const legacyProposal = isLegacy && chat.state === 'ready' && chat.ops.length > 0
            const savedProposal = !isLegacy && chat.draft && chat.state === 'ready'
            const waiting = actions.waiting.some(({ key }) => key === `chats:${chat.id}`)
            return <article class="plan-chat-entry" key={chat.id} data-chat={chat.id}>
              <time dateTime={new Date(chat.at).toISOString()}>{time.format(chat.at)}</time>
              <PlanMessage chat={chat} reply={showComposer ? reply : undefined} disabled={actions.sending} />
              <PlanReferences refs={chat.refs} />
              {chat.state === 'applied' && (chat.ops.length ? <div class="plan-proposal">
                <h3>{t('plan.chat_applied')}</h3>
                <ProposalList chat={chat} plan={plan} />
              </div> : <p class="plan-muted">{t(chat.draft || isLegacy ? 'plan.chat_applied' : 'plan.chat_started')}</p>)}
              {savedProposal && <ProposalReview key={`${chat.id}:${chat.rev}`} chat={chat} plan={plan} actions={actions} />}
              {canSend && !!chat.options?.length && <ReplyOptions id={chat.id} options={chat.options} selection={replySelection}
                send={(text) => send(text, { keepDraft: true })} disabled={chat !== lastTurn || busy || !!awaiting || hasProposal} />}
              {canRegister && chat === lastAnswer && <button type="button" class="talk-register" disabled={busy}
                onClick={() => void send(t('plan.registerRequest'), { keepDraft: true })}>{t('plan.registerPlan')}</button>}
              {legacyProposal && <div class="plan-proposal">
                <ProposalList chat={chat} plan={plan} />
                <div class="plan-row-actions">
                  <PlanButton class="plan-primary" icon="end" label={t('plan.apply')} caption={t('plan.applyLabel')}
                    disabled={!writable || actions.sending || waiting} onClick={() => void actions.submit({ op: 'apply', id: chat.id })} />
                  <PlanButton icon="close" label={t('plan.dismiss')} caption={t('plan.dismissLabel')}
                    disabled={!writable || actions.sending || waiting} onClick={() => void actions.submit({ op: 'dismiss', id: chat.id })} />
                </div>
              </div>}
              {failed && <div class="plan-row-actions">
                <span class="plan-error">{t(chat.state === 'failed' ? 'plan.chat_failed' : 'plan.discussionTimedOut')}</span>
                {canSend && !isLegacy && !chat.draft && <button type="button" disabled={busy || hasProposal}
                  onClick={() => void send(chat.text, { keepDraft: true, files: attempt?.command.id === chat.id ? attempt.files : undefined })}>{t('plan.retryMessage')}</button>}
              </div>}
              {chat.state === 'dismissed' && <p class="plan-muted">{t('plan.chat_dismissed')}</p>}
              {isLegacy && chat.state === 'pending' && <p class="plan-muted">{t('plan.chat_pending')}</p>}
            </article>
          })}
          {awaiting && <article class="plan-chat-entry">
            <PlanMessage chat={{ text: awaiting.command.text, reply: '' }} reply={reply} disabled={actions.sending} />
            {!isWaiting && <div class="plan-row-actions">
              <span class="plan-error">{t('plan.discussionTimedOut')}</span>
              {canSend && <button type="button" disabled={busy}
                onClick={() => void send(awaiting.command.text, { retry: awaiting.command, files: awaiting.files })}>{t('plan.retryMessage')}</button>}
            </div>}
          </article>}
          {isWaiting && <div class="talk-wait">
            <span class="talk-wait-dot" aria-hidden="true" /><span role="status">{t('plan.readingProjects')}</span>
            <span class="wb-mono" role="timer">{number.format(Math.floor(Math.max(0, now - from) / 1000))} / 600 s</span>
          </div>}
        </div>
        {isLegacy && writable && <div class="talk-compose">
          <button type="button" onClick={newDiscussion}>{t('plan.newDiscussion')}</button>
        </div>}
        {showComposer && <div class="talk-compose">
          {context && <div class="talk-context">
            <span>{t('plan.contextChip', { title: context.title })}</span>
            <PlanButton icon="close" label={t('plan.clearContext')} disabled={busy} onClick={() => {
              clearContext(thread)
              composer.current?.focus({ preventScroll: true })
            }} />
          </div>}
          {local?.quote && <QuoteBar quote={local.quote} disabled={actions.sending} cancel={() => reply('')} />}
          {!!local?.files?.length && <AttachmentChips files={local.files.map(preview)} disabled={busy} remove={(index) => {
            updateDraft({ files: local.files?.filter((_, i) => i !== index) })
            setFileError(undefined)
          }} />}
          {fileError?.thread === thread && <p class="plan-error" role="alert">{fileError.message}</p>}
          <input ref={picker} type="file" hidden multiple disabled={!canAttach} onChange={(event) => {
            addFiles([...event.currentTarget.files ?? []])
            event.currentTarget.value = ''
          }} />
          <div class="talk-input">
            <textarea ref={composer} rows={2} value={input} maxLength={planLimits.longDiscussion * 2} disabled={!canSend} readOnly={actions.sending}
              aria-label={t('plan.discussionMessage')} aria-describedby="talk-keyboard" aria-invalid={tooLong || undefined}
              placeholder={t('plan.discussionPlaceholder')}
              onFocus={() => { if (!entry?.id) select({ id: thread }) }}
              onInput={(event) => updateDraft({ text: event.currentTarget.value })}
              onPaste={(event) => {
                const files = [...event.clipboardData?.files ?? []]
                if (!files.length || !canAttach) return
                event.preventDefault()
                addFiles(files)
              }}
              onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.keyCode === 229 || composing.current) return
                event.preventDefault()
                if (input.trim()) void send(message, { files: local?.files })
              }} />
            {(actions.attachments || local?.files?.length) && <PlanButton class="plan-attach" icon="attach"
              label={actions.attachReason ? t(actions.attachReason) : t('requests.attach')} disabled={!canAttach} onClick={() => picker.current?.click()} />}
            <PlanButton class="plan-primary" icon="send" label={t('requests.send')}
              disabled={!canSend || busy || !input.trim() || tooLong}
              onClick={() => { if (input.trim()) void send(message, { files: local?.files }) }} />
          </div>
          <small class={tooLong ? 'plan-error' : 'plan-muted'} id="talk-keyboard">
            {tooLong ? [
              t('requests.limit', { count: number.format([...message].length), limit: number.format(textLimit) }),
              !plan.index?.long && t('plan.noLong'),
            ].filter(Boolean).join(' · ') : t('plan.discussionKeyboard')}
          </small>
        </div>}
        {feedback && <p class={actions.error ? 'talk-feedback plan-error' : 'talk-feedback plan-muted'} role="status">{feedback}</p>}
        {actions.reason && <p class="talk-feedback plan-muted">{t(actions.reason)}</p>}
      </div>
    </div>
    <Dialog id="plan-remove-thread" className="plan-confirm" open={deleteOpen && open && active} title={t('plan.removeDiscussion')}
      close={() => setDeleteOpen(false)}>
      <p>{t('plan.removePrompt', { title: title(thread) })}</p>
      <div class="plan-row-actions">
        <button type="button" autoFocus onClick={() => setDeleteOpen(false)}>{t('common.close')}</button>
        <button type="button" disabled={!canSend || busy} onClick={removeThread}>{t('plan.remove')}</button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
    </Dialog>
  </section>
}
