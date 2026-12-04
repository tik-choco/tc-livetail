import { Counter } from '../components/Counter'
import { Panel } from '../components/Panel'
import { useT } from '../lib/i18n'
import { atPath, label, type PanelFrame } from '../view'

export default function InProgress({ visible, settings, work }: PanelFrame) {
  const t = useT()
  let started = 0
  let completed = 0
  for (const event of visible) {
    const type = label(atPath(event.data, settings.typeField), '')
    if (type === settings.duration.start) started++
    if (settings.duration.end.includes(type)) completed++
  }

  return <Panel>
    <h2>{t('panels.inProgress')}</h2>
    <div class="metric-line"><Counter value={work.active} className="metric" /><span>{t('panels.jobsInProgress')}</span></div>
    <dl class="stats">
      <div><dt>{t('panels.started')}</dt><Counter as="dd" value={started} /></div>
      <div><dt>{t('panels.completed')}</dt><Counter as="dd" value={completed} /></div>
    </dl>
  </Panel>
}
