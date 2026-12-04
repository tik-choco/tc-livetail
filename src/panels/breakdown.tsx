import { useMemo } from 'preact/hooks'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import type { PanelFrame } from '../components/Dashboard'
import { useFormats, useT } from '../lib/i18n'
import { breakdownTotals } from '../event-metrics'
import type { PanelSpec } from '../view'
import { usePanelTitle } from './shared'

export function Breakdown({ frame, spec }: { frame: PanelFrame; spec: PanelSpec<'breakdown'> }) {
  const { settings, visible } = frame
  const formats = useFormats()
  const number = spec.sum ? formats.compact : formats.number
  const t = useT()
  const title = usePanelTitle(spec, 'panels.breakdown')
  const missing = t('panels.unspecified')
  const rows = useMemo(() => breakdownTotals(visible, spec, settings, missing), [visible, settings, spec, missing])
  const max = Math.max(1, ...rows.map(([, value]) => Math.abs(value)))
  return <Panel className="breakdown-panel">
    <h2><Value value={title} /></h2>
    {rows.length ? <ul class="breakdown">
      {rows.map(([value, count]) => <li key={value}>
        <Value value={value} />
        <span class="meter" aria-hidden="true"><span style={{ '--meter-scale': Math.abs(count) / max }} /></span>
        <strong>{number.format(count)}</strong>
      </li>)}
    </ul> : <p class="muted empty">{t('panels.noMatchingEvents')}</p>}
  </Panel>
}
