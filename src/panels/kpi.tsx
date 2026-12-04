import { useMemo } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { kpiTiles } from '../kpi-metrics'
import { useFormats, useLocale, useT } from '../lib/i18n'
import type { Key } from '../lib/i18n/types'
import { localizedTitle, type KpiMetric, type PanelSpec } from '../view'
import { flagTitle, usePanelTitle } from './shared'

const labels: Record<KpiMetric, Key> = {
  successRate: 'panels.successRate', closed: 'kpi.closed', medianDuration: 'kpi.medianDuration',
  measurePerSuccess: 'panels.measurePerSuccess', eventCount: 'kpi.events',
}
const empty = [] as const

export function Kpi({ frame, spec }: { frame: PanelFrame; spec: PanelSpec<'kpi'> }) {
  const { model, settings, open, start, end, visible, series } = frame
  const { locale } = useLocale()
  const t = useT()
  const title = usePanelTitle(spec, 'kpi.title')
  const { compact, percent, duration, number } = useFormats()
  const compareStart = start - (end - start)
  const closed = model.closed.between(start, end)
  const previousClosed = model.closed.between(compareStart, start - 1)
  const needsEvents = spec.tiles.some(({ metric }) => metric === 'eventCount')
  const events = needsEvents ? visible : empty
  const previousEvents = needsEvents ? series.between(compareStart, start - 1) : empty
  const rows = useMemo(() => kpiTiles(spec, { closed, events }, { closed: previousClosed, events: previousEvents }, model, settings),
    // A new open array also signals in-place changes to flags and measures on closed entities.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spec, closed, events, previousClosed, previousEvents, model, settings, open])

  return <Panel wide className="kpi-panel">
    <h2><Value value={title} /></h2>
    <p class="muted kpi-caption">{t('kpi.previousWindow')}</p>
    <dl class="kpi-tiles">{rows.map(({ tile, index, flag, present, value, change }) => {
      const label = localizedTitle(tile.title, locale) ?? t(labels[tile.metric], { measure: tile.measure ?? '' })
      const format = tile.metric === 'successRate' ? percent.format
        : tile.metric === 'medianDuration' ? duration : compact.format
      const difference = change && (tile.metric === 'successRate'
        ? t('kpi.percentagePoints', { value: number.format(Math.round(Math.abs(change.delta) * 1000) / 10) })
        : format(Math.abs(change.delta)))
      return <div class="kpi-tile" key={`${index}-${present}`}>
        <dt><Value value={label} />{flag && <small><Value value={flagTitle(flag, settings.entity, locale)} /> · {t(present ? 'detail.yes' : 'detail.no')}</small>}</dt>
        <dd><strong>{value === undefined ? '—' : format(value)}</strong>
          {change && change.status !== 'unchanged'
            ? <span class={`change-${change.status}`}><span aria-hidden="true">{change.delta > 0 ? '↑' : '↓'} </span>
              {t('kpi.change', { difference: (change.delta > 0 ? '+' : '−') + difference, status: t(change.status === 'better' ? 'panels.better' : 'panels.worse') })}
            </span>
            : <span class="muted">{t(change ? 'kpi.unchanged' : 'kpi.noComparison')}</span>}
        </dd>
      </div>
    })}</dl>
  </Panel>
}
