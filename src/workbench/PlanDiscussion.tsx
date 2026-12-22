import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Dialog } from '../components/Dialog'
import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { Icon } from './Icon'
import { excerpt, QuoteBar, quotedText } from './MessageReply'
import { PlanMessage, PlanReferences, ProposalSummary } from './PlanChat'
import { ObjectiveSelect, PlanButton, planId, type PlanActions } from './PlanEditors'
import { TaskFacts } from './PlanTasks'
import { discussionTimeout, planLimits, planText, selectProposal, type Chat, type Plan, type PlanCommand } from './plan'
import { ReplyOptions, useReplySelection } from './ReplyOptions'
import { ResizeGrips } from './ResizeGrips'
import { useFloatingWindow } from './useFloatingWindow'

export type DiscussionEntry = { id: string; objective?: string; context?: string }
type Ask = Extract<PlanCommand, { op: 'ask' }>
type Attempt = { command: Ask; at: number; accepted: boolean }

function appliedLabel(chat: Chat) {
  return !chat.draft && !chat.ops.length ? 'plan.chat_started' : 'plan.chat_applied'
}

function ProposalReview({ chat, plan, actions }: { chat: Chat; plan: Plan; actions: PlanActions }) {
  const t = useT()
  const { number } = useFormats()
  const [selected, setSelected] = useState(() => new Set(chat.ops.map(({ id }) => id)))
  const parentKeys = chat.ops.map((op) => 'objective' in op && op.objective ? `objective:${op.objective}`
    : op.op === 'addTask' && op.epic ? `epic:${op.epic}` : undefined)
  const newParents = new Set(chat.ops.flatMap((op) =>
    op.op === 'addObjective' ? [`objective:${op.id}`] : op.op === 'addEpic' ? [`epic:${op.id}`] : []))
  const existingParents = [...new Set(parentKeys)].filter((key): key is string => !!key && !newParents.has(key))
  const ids = [...new Set(chat.ops.filter(({ id }) => selected.has(id)).map(({ id }) => id))]
  const count = chat.ops.filter(({ id }) => selected.has(id)).length
  const waiting = actions.waiting.some(({ key }) => key === `chats:${chat.id}`)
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
          <span><ProposalSummary op={op} objectives={plan.objectives} epics={plan.epics} nested={!!parent} /></span>
        </label>
        {op.op === 'addTask' && <TaskFacts {...op} taskKind={op.kind} />}
        {key && parentKeys.includes(key) && rows(key)}
      </li>
    })}</ul>
  }
  return <section class="talk-review" aria-label={t('plan.reviewProposal')}>
    <div class="talk-review-content" tabIndex={0}>
      {chat.reply && <Markdown class="plan-answer" text={chat.reply} />}
      <PlanReferences refs={chat.refs} />
      <h3>{t('plan.reviewProposal')}</h3>
      {!chat.ops.length && <p class="plan-muted">{t('plan.noProposal')}</p>}
      {parentKeys.includes(undefined) && rows()}
      {existingParents.map((key) => {
        const [kind, id] = key.split(':')
        const parent = (kind === 'objective' ? plan.objectives : plan.epics).find((item) => item.id === id)
        return <section class="talk-proposal-group" key={key}><h4>{parent?.title ?? id}</h4>{rows(key)}</section>
      })}
    </div>
    <footer class="talk-footer">
      <button type="button" disabled={disabled} onClick={() => void actions.submit({ op: 'dismiss', id: chat.id })}>{t('plan.backToDiscussion')}</button>
      <button type="button" class="plan-primary" disabled={disabled || !ids.length}
        onClick={() => void actions.submit({ op: 'apply', id: chat.id, only: ids })}>{t('plan.createSelected', { count: number.format(count) })}</button>
    </footer>
  </section>
}

export function PlanDiscussion({ plan, actions, open, active, entry, select, close, feedback, demo }: {
  plan: Plan; actions: PlanActions; open: boolean; active: boolean; entry?: DiscussionEntry
  select: (entry: DiscussionEntry) => void; close: () => void; feedback?: string; demo: boolean
}) {
  const t = useT()
  const { time, number } = useFormats()
  const { windowRef, grips, handle, maximized, style, toggleMax } = useFloatingWindow(close, open && active, true)
  const [drafts, setDrafts] = useState<Record<string, { text: string; context?: string; objective?: string; quote?: string }>>({})
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({})
  const replySelection = useReplySelection()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [clock, setClock] = useState(Date.now)
  const composing = useRef(false)
  const sending = useRef(false)
  const focusComposer = useRef(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  const threads = new Map<string, Chat[]>()
  for (const chat of plan.chats) {
    if (!chat.thread) continue
    const turns = threads.get(chat.thread) ?? []
    turns.push(chat)
    threads.set(chat.thread, turns)
  }
  const thread = entry?.id ?? [...threads.keys()][0] ?? ''
  const turns = threads.get(thread) ?? []
  const lastTurn = turns.at(-1)
  const local = Object.hasOwn(drafts, thread) ? drafts[thread] : undefined
  const input = local?.text ?? ''
  const context = local?.context ?? entry?.context
  const objective = local?.objective ?? entry?.objective ?? turns[0]?.objective ?? ''
  const attempt = Object.hasOwn(attempts, thread) ? attempts[thread] : undefined
  const awaiting = attempt?.accepted && !turns.some(({ id }) => id === attempt.command.id) ? attempt : undefined
  const now = Math.max(clock, Date.now())
  const latestPending = turns.findLast((chat) => chat.state === 'pending' && now - chat.at < discussionTimeout)
  const from = awaiting?.at ?? latestPending?.at
  const isWaiting = from !== undefined && now - from < discussionTimeout
  const proposal = turns.findLast((chat) => chat.draft && chat.state === 'ready')
  const hasAnswer = turns.some((chat) => !chat.draft && chat.state === 'ready' && !!chat.reply.trim())
  const applied = turns.findLast((chat) => chat.state === 'applied')
  const writable = !actions.reason
  const busy = actions.sending || isWaiting || actions.waiting.some((item) => item.thread === thread
    && (item.op !== 'ask' || now - item.at < discussionTimeout))
  const stage = proposal ? 1 : !isWaiting && lastTurn?.state === 'applied' ? 2 : 0

  useLayoutEffect(() => {
    if (open && active) heading.current?.focus({ preventScroll: true })
  }, [open, active])
  useLayoutEffect(() => {
    if (focusComposer.current) composer.current?.focus({ preventScroll: true })
    focusComposer.current = false
  }, [thread])
  useLayoutEffect(() => {
    if (open && active && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [open, active, thread, lastTurn, awaiting, proposal])
  useEffect(() => {
    if (!open || !active || !isWaiting) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open, active, isWaiting])
  useLayoutEffect(() => {
    if (open && active && document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [open, active, stage])

  function updateDraft(text: string, selected = objective, quote = local?.quote) {
    setDrafts((current) => ({ ...current, [thread]: { text, context, objective: selected, quote } }))
  }
  function reply(text: string) {
    updateDraft(input, objective, excerpt(text))
    composer.current?.focus()
  }

  const selectedObjective = plan.objectives.some(({ id }) => id === objective) ? objective : ''
  const message = [!turns.length ? context : undefined, quotedText(input.trim(), local?.quote)].filter(Boolean).join('\n\n')
  const tooLong = !planText(message, planLimits.discussion, true)
  async function send(draft: boolean, text: string, { retry, keepDraft }: { retry?: Ask; keepDraft?: boolean } = {}) {
    if (!writable || busy || sending.current || proposal || !thread || composing.current || !planText(text, planLimits.discussion)) return false
    const previous = retry ?? (attempt && !attempt.accepted && attempt.command.draft === draft && attempt.command.text === text
      && (attempt.command.objective ?? '') === selectedObjective ? attempt.command : undefined)
    const command: Ask = previous ?? { op: 'ask', id: planId(), thread, draft, text, auto: false,
      ...(selectedObjective ? { objective: selectedObjective } : {}) }
    const at = Date.now()
    sending.current = true
    try {
      const ok = await actions.submit(command)
      if (ok || !previous) setAttempts((current) => ({ ...current, [thread]: { command, accepted: ok, at } }))
      if (ok && !draft && !retry && !keepDraft) updateDraft('', objective, '')
      return ok
    } finally {
      sending.current = false
    }
  }

  function removeThread() {
    if (!writable || busy) return
    const clear = () => {
      setDrafts(({ [thread]: _draft, ...rest }) => rest)
      setAttempts(({ [thread]: _attempt, ...rest }) => rest)
      setDeleteOpen(false)
      select({ id: planId() })
    }
    if (!turns.length) clear()
    else void actions.submit({ op: 'removeThread', id: thread }).then((ok) => { if (ok) clear() })
  }

  const threadIds = [...new Set([...threads.keys(), ...Object.keys(drafts), ...Object.keys(attempts), ...(thread ? [thread] : [])])]
  const title = (id: string) => {
    const first = threads.get(id)?.[0]?.text ?? (Object.hasOwn(attempts, id) ? attempts[id].command.text : undefined)
      ?? (Object.hasOwn(drafts, id) ? drafts[id].context || drafts[id].text : undefined)
      ?? (id === thread ? context : undefined)
    return first?.split(/\r?\n/, 1)[0].trim().slice(0, 100) || t('plan.newDiscussion')
  }
  return <section id="plan-discussion" ref={windowRef} class="wb-card plan-chat plan-discussion" role="dialog"
    aria-labelledby="plan-discussion-title" hidden={!open} style={style} data-max={maximized || undefined}>
    {open && !maximized && <ResizeGrips {...grips} minWidth={560} minHeight={440} />}
    <header class="talk-header" {...handle}>
      <div class="talk-heading">
        <div class="plan-grip" role="group" onKeyDown={handle.onKeyDown} tabIndex={maximized ? undefined : 0}
          title={t('plan.moveWindow')} aria-label={t('plan.moveWindow')}><Icon name="grip" /></div>
        <h2 id="plan-discussion-title" ref={heading} tabIndex={-1}>{t('plan.discussion')}</h2>
        <PlanButton icon={maximized ? 'restore' : 'maximize'} label={t(maximized ? 'workbench.restore' : 'workbench.maximize')}
          aria-pressed={maximized} onClick={toggleMax} />
        <PlanButton icon="close" label={t('plan.closeChat')} onClick={close} />
      </div>
      <ol class="talk-steps" aria-label={t('plan.discussionStages')}>
        {(['discussion', 'proposal', 'creation'] as const).map((key, index) =>
          <li key={key} aria-current={index === stage ? 'step' : undefined}>{t(`plan.${key}`)}</li>)}
      </ol>
    </header>
    <div class="talk-body">
      <aside class="talk-sidebar">
        <div class="talk-sidebar-heading"><h3>{t('plan.discussions')}</h3>
          {writable && <PlanButton icon="plus" label={t('plan.newDiscussion')} onClick={() => {
            focusComposer.current = true
            select({ id: planId() })
          }} />}</div>
        <nav aria-label={t('plan.discussions')}>
          {threadIds.map((id) => <button key={id} class="talk-thread" type="button" title={title(id)}
            aria-current={id === thread ? 'true' : undefined}
            onClick={() => select({ id, ...(id === thread ? entry : undefined) })}>{title(id)}</button>)}
        </nav>
      </aside>
      <div class="talk-main">
        <div class="talk-current">
          <strong title={title(thread)}>{title(thread)}</strong>
          {writable && !!thread && <PlanButton icon="trash" label={t('plan.removeDiscussion')}
            disabled={busy} onClick={() => setDeleteOpen(true)} />}
        </div>
        {proposal ? <ProposalReview key={`${proposal.id}:${proposal.rev}`} chat={proposal} plan={plan} actions={actions} /> : <>
          <div class="plan-chat-log" ref={log} role="log" aria-label={t('plan.discussion')} tabIndex={0}>
            {!turns.length && !awaiting && <p class="plan-muted">{t('plan.chatEmpty')}</p>}
            {turns.map((chat) => {
              const failed = chat.state === 'failed' || (chat.state === 'pending' && now - chat.at >= discussionTimeout)
              return <article class="plan-chat-entry" key={chat.id}>
                <time dateTime={new Date(chat.at).toISOString()}>{time.format(chat.at)}</time>
                <PlanMessage chat={chat} reply={writable || demo ? reply : undefined} disabled={actions.sending} />
                {writable && !!chat.options?.length && <ReplyOptions id={chat.id} options={chat.options} selection={replySelection}
                  send={(text) => send(false, text, { keepDraft: true })} disabled={chat !== lastTurn || busy || !!awaiting} />}
                <PlanReferences refs={chat.refs} />
                {failed && <div class="plan-row-actions">
                  <span class="plan-error">{t(chat.state === 'failed' ? 'plan.chat_failed' : 'plan.discussionTimedOut')}</span>
                  {writable && <button type="button" disabled={busy} onClick={() => void send(chat.draft, chat.text)}>{t('plan.retryMessage')}</button>}
                </div>}
                {chat.state === 'applied' && <p class="plan-muted">{t(appliedLabel(chat))}</p>}
                {chat.state === 'dismissed' && <p class="plan-muted">{t('plan.chat_dismissed')}</p>}
              </article>
            })}
            {awaiting && <article class="plan-chat-entry">
              <PlanMessage chat={{ text: awaiting.command.text, reply: '' }} reply={writable || demo ? reply : undefined} disabled={actions.sending} />
              {!isWaiting && <div class="plan-row-actions">
                <span class="plan-error">{t('plan.discussionTimedOut')}</span>
                {writable && <button type="button" disabled={busy} onClick={() => void send(!!awaiting.command.draft, awaiting.command.text, { retry: awaiting.command })}>{t('plan.retryMessage')}</button>}
              </div>}
            </article>}
            {isWaiting && <div class="talk-wait">
              <span class="talk-wait-dot" aria-hidden="true" /><span role="status">{t('plan.readingProjects')}</span>
              <span class="wb-mono" role="timer">{number.format(Math.floor(Math.max(0, now - from) / 1000))} / 600 s</span>
            </div>}
          </div>
          <div class="talk-compose">
            {(writable || demo) && <>
              {writable && !turns.length && !awaiting && <div class="talk-starters">
                {!!context && <p class="plan-muted">{context}</p>}
                {!context && plan.objectives.length > 0 && <ObjectiveSelect objectives={plan.objectives} value={selectedObjective}
                  disabled={busy} onChange={(event) => updateDraft(input, event.currentTarget.value)} />}
                <div class="talk-examples">{(['exampleProjects', 'exampleMeasure', 'exampleTasks'] as const).map((key) =>
                  <button key={key} type="button" disabled={busy} onClick={() => { updateDraft(t(`plan.${key}`)); composer.current?.focus() }}>{t(`plan.${key}`)}</button>)}</div>
              </div>}
              {local?.quote && <QuoteBar quote={local.quote} disabled={actions.sending} cancel={() => reply('')} />}
              <div class="talk-input">
                <textarea ref={composer} rows={3} value={input} maxLength={planLimits.discussion * 2} disabled={!writable} readOnly={actions.sending}
                  aria-label={t('plan.discussionMessage')} aria-describedby="talk-keyboard" aria-invalid={tooLong || undefined}
                  placeholder={t('plan.discussionMessage')}
                  onInput={(event) => updateDraft(event.currentTarget.value)}
                  onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.keyCode === 229 || composing.current) return
                    event.preventDefault()
                    if (input.trim()) void send(false, message)
                  }} />
                <PlanButton class="plan-primary" icon="send" label={t('requests.send')}
                  disabled={!writable || busy || !input.trim() || tooLong}
                  onClick={() => { if (input.trim()) void send(false, message) }} />
              </div>
              <small class={tooLong ? 'plan-error' : 'plan-muted'} id="talk-keyboard">
                {tooLong ? t('plan.limit', { count: number.format(planLimits.discussion) }) : t('plan.discussionKeyboard')}
              </small>
            </>}
            <div class="talk-footer">
              <p class="plan-muted">{t(applied ? appliedLabel(applied) : 'plan.nothingCreated')}</p>
              {(writable || demo) && <button type="button" disabled={!writable || !hasAnswer || busy}
                onClick={() => void send(true, t('plan.draftRequest'))}>{t('plan.createProposal')}</button>}
            </div>
          </div>
        </>}
        {feedback && <p class={actions.error ? 'talk-feedback plan-error' : 'talk-feedback plan-muted'} role="status">{feedback}</p>}
        {actions.reason && <p class="talk-feedback plan-muted">{t(actions.reason)}</p>}
      </div>
    </div>
    <Dialog id="plan-remove-thread" className="plan-confirm" open={deleteOpen && open && active} title={t('plan.removeDiscussion')}
      close={() => setDeleteOpen(false)}>
      <p>{t('plan.removePrompt', { title: title(thread) })}</p>
      <div class="plan-row-actions">
        <button type="button" autoFocus onClick={() => setDeleteOpen(false)}>{t('common.close')}</button>
        <button type="button" disabled={!writable || busy} onClick={removeThread}>{t('plan.remove')}</button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
    </Dialog>
  </section>
}
