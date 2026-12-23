import type { HistoryStatus } from '../../hooks/useActivityHistory'
import { HistoryNotice } from '../HistoryNotice'
import { useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import { repoPrefix, type Step } from '../activity'
import { Icon } from '../Icon'
import { useWorkbenchFormats } from '../presentation'
import type { Flow } from './record'
import type { useSubmission } from './submission'

export function Tests({ steps, flows, repo, request, sample, history }: {
  steps: Step[]; history?: HistoryStatus; flows?: Flow[]; repo: string; request: ReturnType<typeof useSubmission>; sample: boolean
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const [open, setOpen] = useState(true)
  const [selected, select] = useState<string>()
  const failures = flows?.flatMap((flow, i) => flow.steps.flatMap((step, j) =>
    step.state === 'failed' ? [{ id: i + ':' + j, flow, step }] : [])) ?? []
  const failure = failures.find(f => f.id === selected) ?? failures[0]
  const toggle = t(open ? 'workbench.hideDetails' : 'workbench.showDetails')
  const disabled = !!request.reason || request.busy
  const send = (text: string) => request.submit(repoPrefix(repo) + text)
  return <section class="rv-tests">
    <div class="rv-totals">
      <strong>{t('review.tests')}</strong>
      {!!flows?.length && <span>E2E <b data-fail={!!failures.length}>{flows.filter(f => f.steps.every(s => s.state === 'done')).length} / {flows.length}</b></span>}
      {(['test', 'build', 'lint'] as const).map(kind => {
        const group = steps.filter(s => s.kind === kind)
        return !!group.length && <span key={kind}>{t(`workbench.action_${kind}`)} <b data-fail={group.some(s => s.state === 'failed')}>
          {group.filter(s => s.state === 'done').length} / {group.length}</b></span>
      })}
      <div class="rv-bar">{steps.map(step => {
        const label = [step.kind, step.detail, t(`workbench.actionState_${step.state}`)].filter(Boolean).join(' · ')
        return <i key={step.id} data-state={step.state} role="img" title={label} aria-label={label} />
      })}</div>
      <button disabled={disabled} onClick={() => void send(t('review.runRequest'))}><Icon name="run" />{t('review.run')}</button>
      {!!flows?.length && <button title={toggle} aria-label={toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevron' : 'right'} /></button>}
    </div>
    <HistoryNotice status={history} />
    {!flows?.length && <small>E2E · {t('review.missing')}</small>}
    {open && !!flows?.length && <div class="rv-flows">
      {flows.map((flow, i) => {
        const failed = flow.steps.some(s => s.state === 'failed')
        return <div class="rv-flow" key={i} data-fail={failed}>
          <div><strong>{flow.name}</strong><small>{failed ? t('outcome.failed') : format.elapsed(flow.elapsedMs)}</small></div>
          <div class="rv-path">{flow.steps.map((step, j) => {
            const id = i + ':' + j
            const state = step.state === 'skipped' ? t('review.skipped') : t(`workbench.actionState_${step.state}`)
            const title = step.name + ' · ' + state
            return <div key={id} data-state={step.state}>
              {step.state === 'failed' ? <button title={title} aria-label={title} aria-pressed={id === failure?.id}
                onClick={() => select(id)}><Icon name="close" /></button>
                : <span title={title} role="img" aria-label={title}><Icon name={step.state === 'done' ? 'end' : step.state === 'running' ? 'wait' : 'minus'} /></span>}
              <small>{step.name}</small>
            </div>
          })}</div>
        </div>
      })}
      {failure && <div class="rv-failure" aria-live="polite">
        <div><strong>{failure.flow.name} › {failure.step.name} {format.elapsed(failure.flow.elapsedMs)}</strong>
          {failure.step.expected && <div>{t('review.expected')} · {failure.step.expected}</div>}
          {failure.step.actual && <div>{t('review.actual')} · {failure.step.actual}</div>}
        </div>
        {failure.step.thumbnail ? <img src={failure.step.thumbnail} alt={failure.step.name} />
          : sample && <div class="rv-example-image" aria-hidden="true"><span /></div>}
        <button disabled={disabled} onClick={() => void send([t('review.failureRequest'), failure.flow.name + ' › ' + failure.step.name,
          failure.step.expected && t('review.expected') + ' · ' + failure.step.expected,
          failure.step.actual && t('review.actual') + ' · ' + failure.step.actual].filter(Boolean).join('\n'))}>{t('review.fixFailure')}</button>
      </div>}
    </div>}
  </section>
}
