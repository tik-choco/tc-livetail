import type { JSX } from 'preact'
import { Counter } from '../components/Counter'
import { Panel } from '../components/Panel'
import { useT } from '../lib/i18n'
import { atPath, eventType, label, topCounts, type PanelFrame } from '../view'

const colors = ['#6b32c9', '#9458f6', '#b896f8', '#d6c7f3', '#7147a6', '#bdb8cb']

export default function ByType({ visible, settings }: PanelFrame) {
  const t = useT()
  const fallback = t('panels.unspecified')
  const counts = topCounts(visible.map((event) =>
    [eventType(event, settings, fallback), ...settings.groupBy.map((path) => label(atPath(event.data, path), fallback))].join(' / '),
  ))
  const groups = counts.slice(0, 5)
  if (counts.length > 5) groups.push([t('panels.other'), counts.slice(5).reduce((sum, item) => sum + item[1], 0)])

  const slices: JSX.CSSProperties = {}
  let position = 0
  for (let i = 0; i < colors.length - 1; i++) {
    position += groups[i]?.[1] ?? 0
    slices[`--slice-${i + 1}`] = `${visible.length ? position / visible.length * 100 : 0}%`
  }

  return <Panel>
    <h2>{t('panels.eventsByType')}</h2>
    {visible.length === 0 ? <p class="muted empty">{t('panels.noEvents')}</p> :
      <div class="donut-layout">
        <div class="donut" style={slices}>
          <div class="donut-center">
            <Counter value={visible.length} />
            <span>{t('panels.events')}</span>
          </div>
        </div>
        <ul class="legend">
          {groups.map(([name, value], i) => <li key={i}>
            <span class="swatch" style={{ backgroundColor: colors[i] }} />
            <span class="ellipsis" title={name}>{name}</span>
            <Counter key={name} value={value} />
          </li>)}
        </ul>
      </div>}
  </Panel>
}
