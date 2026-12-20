import { useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { Step } from './activity'
import { dash, type Task } from './data'
import { Icon } from './Icon'
import { stepIcon, useWorkbenchFormats } from './presentation'
import { stepElapsed, stepState } from './steps'

const pageSize = 30

export function StepList({ steps, task, now }: { steps: readonly Step[]; task: Task; now: number }) {
  const t = useT()
  const format = useWorkbenchFormats()
  const [failedOnly, setFailedOnly] = useState(false)
  const [limit, setLimit] = useState(pageSize)
  const rows = failedOnly ? steps.filter(({ state }) => state === 'failed') : steps
  return <section class="wb-actions-list" aria-label={t('workbench.actions')}>
    <div class="wb-actions-heading">
      <h3>{t('workbench.actions')}</h3>
      <label><input type="checkbox" checked={failedOnly} onChange={(event) => {
        setFailedOnly(event.currentTarget.checked)
        setLimit(pageSize)
      }} />{t('workbench.actionFailures')}</label>
    </div>
    <div class="wb-actions-scroll" tabIndex={0} role="region" aria-label={t('workbench.actions')}>
      {rows.length ? <ul>{rows.slice(0, limit).map((step) => {
        const state = stepState(step, task)
        return <li key={step.id} data-state={state}>
          <span class="wb-action-icon"><Icon name={stepIcon[step.kind]} /></span>
          <strong>{t(`workbench.action_${step.kind}`)}</strong>
          <span class="wb-action-detail">{step.detail ?? dash}</span>
          <span class="wb-action-state">{t(`workbench.actionState_${state}`)}</span>
          <span class="wb-mono">{format.elapsed(stepElapsed(step, state, now))}</span>
        </li>
      })}</ul> : <p class="wb-empty" role="status">{t('workbench.noActionFailures')}</p>}
      {rows.length > limit && <button type="button" class="wb-more-actions" onClick={() => setLimit(limit + pageSize)}>
        {t('workbench.moreActions')}
      </button>}
    </div>
  </section>
}
