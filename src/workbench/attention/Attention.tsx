import { useCallback, useRef, useState } from 'preact/hooks'
import { Dialog } from '../../components/Dialog'
import { useFormats, useT } from '../../lib/i18n'
import { Icon } from '../Icon'
import { PlanAsks } from '../PlanAsks'
import type { PlanActions } from '../PlanEditors'
import type { Plan } from '../plan'
import type { useAttentionActions } from './actions'
import type { Attention, AttentionItem, AttentionOp } from './record'
import './attention.css'

export function AttentionSummary({ index, count, active, open }: {
  index: NonNullable<Attention['index']>; count: number; active: boolean; open: () => void
}) {
  const t = useT()
  const { dateTime, number } = useFormats()
  const { state, reason, until } = index.bot
  const label = count ? t('attention.count', { count: number.format(count) }) : t('attention.none')
  return <div class="attention-summary">
    <div role="status" aria-atomic="true">{count ? <button type="button" aria-current={active ? 'page' : undefined} onClick={open}>
      <Icon name="issues" />{label}<Icon name="right" />
    </button> : <strong>{label}</strong>}</div>
    <p class="attention-bot">
      {state === 'paused' && reason ? t('attention.pausedReason', { reason }) : t(`attention.${state}`)}
      {state === 'paused' && until && t('attention.resume', { time: dateTime.short(Date.parse(until)) })}
    </p>
  </div>
}

function ItemCard({ item, answerable, locked, waiting, choose }: {
  item: AttentionItem; answerable: boolean; locked: boolean; waiting: boolean; choose: (op: AttentionOp, trigger: HTMLButtonElement) => void
}) {
  const t = useT()
  const { dateTime } = useFormats()
  const href = item.url && new URL(item.url)
  return <article class="attention-item" aria-label={item.title}>
    <header><h3>{item.title}</h3><span class="attention-kind">{t(`attention.action_${item.action}`)}</span></header>
    <code>{item.repo}</code>
    <p class="attention-text">{item.why}</p>
    {!!item.steps.length && <div>
      <h4>{t('attention.steps')}</h4>
      <ol class="attention-steps" role="list">{item.steps.map((step, i) => <li key={i}><code>{step}</code></li>)}</ol>
    </div>}
    {href && <a href={href.href} target="_blank" rel="noopener noreferrer">{t('attention.link', { host: href.hostname })}</a>}
    {!!item.blocks?.length && <div>
      <h4>{t('attention.blocks')}</h4>
      <ul class="attention-blocks" role="list">{item.blocks.map((task, i) => <li key={i}>{task}</li>)}</ul>
    </div>}
    <p class="attention-muted">{t('attention.since')} <time dateTime={item.since}>{dateTime.format(Date.parse(item.since))}</time></p>
    {item.auto && <p class="attention-muted">{t('attention.auto')}</p>}
    {answerable && <div class="attention-actions" role="group" aria-label={item.title}>
      <button type="button" disabled={locked} onClick={event => choose('done', event.currentTarget)}>{t('attention.done')}</button>
      <button type="button" disabled={locked} onClick={event => choose('dismiss', event.currentTarget)}>{t('attention.dismiss')}</button>
    </div>}
    {waiting && <p class="attention-muted" role="status">{t('review.waiting')}</p>}
  </article>
}

export function AttentionList({ attention, plan, planActions, demo, actions, count }: {
  attention: Attention; plan: Plan; planActions: PlanActions; demo: boolean; actions: ReturnType<typeof useAttentionActions>; count: number
}) {
  const t = useT()
  const [pending, setPending] = useState<{ op: AttentionOp; item: AttentionItem }>()
  const trigger = useRef<HTMLButtonElement>()
  const heading = useRef<HTMLHeadingElement>(null)
  const answerable = !!attention.index?.answers
  const locked = (item: AttentionItem) => (!!actions.reason && !demo) || actions.sending || actions.waiting.includes(item)
  const target = answerable && pending && attention.items.includes(pending.item) ? pending : undefined
  const restoreFocus = useCallback(() => {
    if (trigger.current?.isConnected && !trigger.current.disabled) trigger.current.focus({ preventScroll: true })
    else heading.current?.focus({ preventScroll: true })
  }, [])
  const close = () => setPending(undefined)
  return <section class="attention-view wb-card" aria-labelledby="attention-title">
    <h1 id="attention-title" ref={heading} tabIndex={-1}>{t('attention.title')}</h1>
    {!count && <p class="attention-muted">{t('attention.none')}</p>}
    {!!attention.items.length && <section class="attention-items" aria-labelledby="attention-items-title">
      <h2 id="attention-items-title">{t('attention.actions')}</h2>
      {answerable && actions.reason && <p class="attention-muted">{t(actions.reason)}</p>}
      {actions.failed && <p class="plan-error" role="status">{t('requests.failed')}</p>}
      <div class="attention-cards">
        {attention.items.map(item => <ItemCard key={item.id} item={item} answerable={answerable}
          locked={locked(item)} waiting={actions.waiting.includes(item)} choose={(op, button) => {
            if (demo || op === 'dismiss') {
              trigger.current = button
              setPending({ op, item })
            } else void actions.submit(op, item)
          }} />)}
      </div>
    </section>}
    <PlanAsks active plan={plan} actions={planActions} demo={demo} />
    <Dialog id="attention-confirm" className="plan-confirm" open={!!target} restoreFocus={restoreFocus}
      title={t(target?.op === 'done' ? 'attention.done' : 'attention.confirmDismiss')} close={close}>
      {target && <>
        <strong>{target.item.title}</strong>
        <p><code>{target.item.repo}</code></p>
        <p>{t(demo ? 'attention.demo' : 'attention.dismissHint')}</p>
        <div class="attention-actions">
          <button type="button" onClick={close}>{t(demo ? 'common.close' : 'common.cancel')}</button>
          {!demo && <button type="button" disabled={locked(target.item)} onClick={() => {
            close()
            void actions.submit(target.op, target.item)
          }}>{t('attention.dismiss')}</button>}
        </div>
      </>}
    </Dialog>
  </section>
}
