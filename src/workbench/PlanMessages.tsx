import { useFormats, useT } from '../lib/i18n'
import { Markdown } from '../lib/markdown'
import { CopyMessage } from './CopyMessage'
import { QuotedMessage, ReplyButton } from './MessageReply'
import type { Chat, Plan, Proposal } from './plan'

export function ProposalSummary({ op, plan, nested }: { op: Proposal; plan: Plan; nested?: boolean }) {
  const t = useT()
  const { number } = useFormats()
  const objective = 'objective' in op ? plan.objectives.find(({ id }) => id === op.objective) : undefined
  const objectiveTitle = 'objective' in op && !nested
    ? objective?.title ?? (op.objective === '' ? t('plan.noObjective') : op.objective) : undefined
  let values: (string | undefined)[]
  switch (op.op) {
    case 'addObjective': case 'editObjective':
      values = [op.title]
      break
    case 'addEpic': case 'editEpic':
      values = [op.title ?? plan.epics.find(({ id }) => id === op.id)?.title ?? op.id, objectiveTitle,
        op.from && op.to ? `${op.from} – ${op.to}` : op.from ? `${t('plan.from')} ${op.from}` : op.to && `${t('plan.to')} ${op.to}`,
        op.status && t(`plan.${op.status}`)]
      break
    case 'addTask': case 'editTask':
      values = [op.title ?? plan.tasks.find(({ id }) => id === op.id)?.title ?? op.id,
        !nested && op.epic !== undefined ? plan.epics.find(({ id }) => id === op.epic)?.title
          ?? (op.epic || t('plan.noEpic')) : undefined,
        op.repo, op.kind && t(`plan.task_${op.kind}`), op.op === 'editTask' ? op.goal : undefined, op.op === 'editTask' ? op.done : undefined]
      break
    case 'addKr': case 'editKr':
      values = [objectiveTitle, op.text ?? objective?.krs.find(({ id }) => id === op.id)?.text ?? op.id,
        ...(['base', 'cur', 'target'] as const).flatMap((key) =>
          op[key] === undefined && op.op === 'editKr' ? [] : [
            `${t(`plan.${key}`)} ${op[key] == null ? t('plan.unmeasured') : number.format(op[key])}`,
          ]),
        op.unit === undefined ? '' : `${t('plan.unit')} ${op.unit}`,
        op.source === undefined ? '' : `${t('plan.source')} ${op.source}`]
      break
  }
  return <><strong>{t(`plan.${op.op}`)}</strong> · {values.filter(Boolean).join(' · ')}</>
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

