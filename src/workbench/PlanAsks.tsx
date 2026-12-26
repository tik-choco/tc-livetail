import { useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import { Dialog } from '../components/Dialog'
import { answerTextLimit, askTitle, planText, type Plan, type PlanCommand, type TaskAsk, type TaskDefinition } from './plan'
import { PanelCard, type Pane } from './Panels'
import type { PlanActions } from './PlanEditors'

type Asking = TaskDefinition & { ask: TaskAsk }
type Answer = Extract<PlanCommand, { op: 'answerTask' }>
type Pending = { command: Answer; label: string; asked: string }
const hardToUndo: readonly TaskAsk['category'][] = ['publish', 'release', 'cost', 'destructive']

function Folded({ text }: { text: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const long = text.length > 120 || text.split('\n').length > 3
  return <>
    <span class="plan-fold" data-folded={(long && !open) || undefined}>{text}</span>
    {long && <button type="button" class="plan-fold-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      {t(open ? 'plan.showLess' : 'plan.showMore')}
    </button>}
  </>
}

function AskCard({ task, answerable, disabled, waiting, choose }: {
  task: Asking; answerable: boolean; disabled: boolean; waiting: boolean; choose: (command: Answer, label: string) => void
}) {
  const t = useT()
  const [note, setNote] = useState('')
  const extra = note.trim()
  const title = askTitle(task.title)
  const join = (text?: string) => [text, extra].filter(Boolean).join('\n')
  const fits = (text?: string) => !join(text) || planText(join(text), answerTextLimit)
  const choices: readonly { label: string; text?: string }[] = task.ask.options ?? [{ label: t('plan.approve') }]
  const tooLong = !fits() || choices.some(({ text }) => !fits(text))
  function button(choice: Answer['choice'], label: string, key: string | number, text?: string) {
    return <button key={key} type="button" class={choice === 'approve' ? 'plan-primary' : undefined} title={text ?? label}
      disabled={disabled || !fits(text)} onClick={() => {
        const value = join(text)
        choose({ op: 'answerTask', id: task.id, choice, ...(value ? { text: value } : {}) }, label)
      }}>{label}</button>
  }
  return <article class="plan-ask" aria-label={title}>
    <div class="plan-task-heading">
      <h3>{title}</h3>
      <span class="plan-task-state">{t(`plan.ask_${task.ask.category}`)}</span>
    </div>
    <code>{task.repo}</code>
    <dl class="plan-task-facts">
      <div><dt>{t('plan.askReason')}</dt><dd><Folded text={task.ask.reason} /></dd></div>
      <div><dt>{t('plan.taskGoal')}</dt><dd><Folded text={task.goal} /></dd></div>
      <div><dt>{t('plan.taskDone')}</dt><dd><Folded text={task.done} /></dd></div>
    </dl>
    {answerable && <>
      <label class="plan-ask-note">{t('plan.askNote')}
        <textarea rows={2} value={note} disabled={disabled} aria-invalid={tooLong || undefined}
          onInput={(event) => setNote(event.currentTarget.value)} />
      </label>
      {tooLong && <p class="plan-error" role="status">{t('plan.askTooLong')}</p>}
      <div class="plan-row-actions" role="group" aria-label={title}>
        {choices.map(({ label, text }, index) => button('approve', label, index, text))}
        {button('decline', t('plan.decline'), 'decline')}
      </div>
      {waiting && <p class="plan-muted" role="status">{t('plan.waiting')}</p>}
    </>}
  </article>
}

export function PlanAsks({ active, plan, actions, demo, pane }: {
  pane?: Pane
  active: boolean; plan: Plan; actions: PlanActions; demo: boolean
}) {
  const t = useT()
  const [pending, setPending] = useState<Pending>()
  const tasks = plan.tasks.filter((task): task is Asking => !!task.ask)
  if (!tasks.length) return null
  const answerable = !!plan.index?.answers
  const waiting = (id: string) => actions.waiting.some(({ key }) => key === `tasks:${id}`)
  const locked = (id: string) => (!!actions.reason && !demo) || actions.sending || waiting(id)
  // A confirmation only stands while the question it was opened for is unchanged.
  const target = tasks.find(({ id, ask }) => id === pending?.command.id && JSON.stringify(ask) === pending?.asked)
  const content = <>
    {answerable && actions.reason && <p class="plan-muted">{t(actions.reason)}</p>}
    {actions.error && <p class="plan-error" role="status">{t(actions.error)}</p>}
    <div class="plan-ask-list">
      {tasks.map((task) => <AskCard key={task.id} task={task} answerable={answerable}
        disabled={locked(task.id)} waiting={waiting(task.id)} choose={(command, label) => {
          if (demo || (command.choice === 'approve' && hardToUndo.includes(task.ask.category))) {
            setPending({ command, label, asked: JSON.stringify(task.ask) })
          } else void actions.submit(command)
        }} />)}
    </div>
    <Dialog id={pane ? 'plan-answer' : 'attention-plan-answer'} className="plan-confirm" open={active && !!target} title={t('plan.askConfirm')}
      close={() => setPending(undefined)}>
      {target && pending && <>
        <strong>{askTitle(target.title)}</strong>
        <p><code>{target.repo}</code></p>
        <p>{pending.label}</p>
        {pending.command.text && <p class="plan-ask-answer">{pending.command.text}</p>}
        <p>{t(demo ? 'plan.askDemo' : 'plan.askIrreversible')}</p>
        <div class="plan-row-actions">
          <button type="button" autoFocus onClick={() => setPending(undefined)}>{t(demo ? 'common.close' : 'common.cancel')}</button>
          {!demo && <button type="button" class="plan-primary" disabled={locked(target.id)} onClick={() => {
            setPending(undefined)
            void actions.submit(pending.command)
          }}>{t('plan.askSend')}</button>}
        </div>
      </>}
    </Dialog>
  </>
  return pane ? <PanelCard pane={pane} id="plan-asks" icon="issues" title={t('plan.asks')} className="plan-asks">{content}</PanelCard>
    : <section class="plan-asks" aria-labelledby="attention-asks-title">
      <h2 id="attention-asks-title">{t('plan.asks')}</h2>
      {content}
    </section>
}
