import { Counter } from '../components/Counter'
import { Panel } from '../components/Panel'
import { useT } from '../lib/i18n'
import type { Event } from '../protocol'
import { atPath, inWindow, label, topCounts, type PanelFrame, type View } from '../view'

function failureCounts(events: readonly Event[], settings: View['settings'], fallback?: string) {
  return topCounts(events
    .filter((event) => label(atPath(event.data, settings.typeField), '') === settings.failures.type)
    .map((event) => label(atPath(event.data, settings.failures.path), fallback)))
}

export function failures(events: readonly Event[], view: View): [string, number][] {
  return failureCounts(inWindow(events, view), view.settings)
}

export default function Failures({ visible, settings }: PanelFrame) {
  const t = useT()
  const groups = failureCounts(visible, settings, t('panels.unspecified'))
  const sum = groups.reduce((total, [, count]) => total + count, 0)
  return <Panel>
    <h2>{t('panels.failureCategories')}</h2>
    {groups.length === 0 ? <p class="muted empty">{t('panels.noFailures')}</p> :
      <>
        <Counter as="p" className="muted" value={sum} format={(count) => t('panels.failedTotal', { count })} />
        <ul class="failure-list">
          {groups.slice(0, 5).map(([name, value], index) => <li key={index}>
            <span class="ellipsis" title={name}>{name}</span>
            <span class="meter" aria-hidden="true"><span style={{ '--meter-scale': value / sum }} /></span>
            <Counter key={name} value={value} />
          </li>)}
        </ul>
      </>}
  </Panel>
}
