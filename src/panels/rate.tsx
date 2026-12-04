import { useCallback, useMemo } from 'preact/hooks'
import { Counter } from '../components/Counter'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import type { PanelFrame } from '../components/Dashboard'
import { useFormats, useT } from '../lib/i18n'
import { rateTotals } from '../event-metrics'
import type { PanelSpec } from '../view'
import { colorStyle, usePanelTitle } from './shared'

export function Rate({ frame, spec }: { frame: PanelFrame; spec: PanelSpec<'rate'> }) {
  const { settings, visible, start, end } = frame
  const { dateTime, time, number, compact } = useFormats()
  const t = useT()
  const title = usePanelTitle(spec, 'panels.rate')
  const format = spec.sum ? compact : number
  const missing = t('panels.unspecified')
  const size = spec.bucketMinutes * 60_000
  const first = Math.floor(start / size) * size
  const last = Math.floor(end / size) * size
  const { keys, overflow, buckets, total, positive, negative, peak } = useMemo(
    () => rateTotals(visible, spec, settings, missing), [visible, settings, spec, missing],
  )
  const other = t('panels.other')
  const groups = useMemo(() => overflow ? [...keys, other] : keys, [overflow, keys, other])
  const description = t('panels.rateDetail', { minutes: number.format(spec.bucketMinutes), peak: format.format(peak) })
  const formatTotal = useCallback((count: string) => spec.sum
    ? t('panels.measureTotal', { measure: spec.sum, count })
    : t('panels.eventTotal', { count }), [spec.sum, t])
  const bars = useMemo(() => buckets.size ? Array.from({ length: (last - first) / size + 1 }, (_, index) => {
    const at = first + index * size
    const bucket = buckets.get(at)
    const detail = bucket?.flatMap((count, i) => count ? [`${groups[i]} · ${format.format(count)}`] : []) ?? []
    return <div key={at} class="rate-bar" title={[dateTime.format(at), ...detail].join('\n')}>
      <div class="rate-positive" style={{ flex: positive || Number(!negative) }}>
        {bucket?.map((value, i) => value > 0 && <span key={i} style={{ ...colorStyle(i), height: `${100 * value / positive}%` }} />)}
      </div>
      {negative > 0 && <div class="rate-negative" style={{ flex: negative }}>
        {bucket?.map((value, i) => value < 0 && <span key={i} style={{ ...colorStyle(i), height: `${-100 * value / negative}%` }} />)}
      </div>}
    </div>
  }) : [], [buckets, dateTime, first, format, groups, last, negative, positive, size])

  return <Panel className="rate-panel">
    <div class="panel-top">
      <h2><Value value={title} /></h2>
      <Counter className="muted" as="span" value={total} format={formatTotal} compact={!!spec.sum} />
    </div>
    {buckets.size ? <>
      <p class="muted rate-description">{description}</p>
      <ul class="series-legend">{groups.map((group, index) =>
        <li key={index} class="stage-tag" style={colorStyle(index)}><span class="swatch" aria-hidden="true" /><Value value={group} /></li>,
      )}</ul>
      <div class="rate-scroll">
        <div class="rate-chart" role="img" aria-label={description}>
          {bars}
        </div>
        <div class="axis"><time title={dateTime.format(first)}>{time.format(first)}</time>
          <time title={dateTime.format(last)}>{time.format(last)}</time></div>
      </div>
    </> : <p class="muted empty">{t('panels.noEvents')}</p>}
  </Panel>
}
