import { Bars } from '../components/Bars'
import { Counter } from '../components/Counter'
import { Panel } from '../components/Panel'
import { useFormats, useT } from '../lib/i18n'
import type { Event } from '../protocol'
import type { PanelFrame, View } from '../view'

export function buckets(events: readonly Event[], view: View, count: number): number[] {
  const values = Array<number>(count).fill(0)
  const width = Math.max(1, (view.end - view.start) / count)
  for (const { at } of events) {
    if (at >= view.start && at <= view.end) {
      values[Math.min(count - 1, Math.floor((at - view.start) / width))]++
    }
  }
  return values
}

export default function Activity(frame: PanelFrame) {
  const t = useT()
  const { time, number } = useFormats()
  const values = buckets(frame.visible, frame, 60)
  const max = Math.max(1, ...values)
  const range = frame.end - frame.start
  const minuteLabels = new Map<number, string>()
  function formatAt(fraction: number) {
    const minute = Math.floor((frame.start + range * fraction) / 60_000)
    const cached = minuteLabels.get(minute)
    if (cached) return cached
    const label = time.format(minute * 60_000)
    minuteLabels.set(minute, label)
    return label
  }

  return <Panel wide>
    <div class="panel-top">
      <h2>{t('panels.eventActivity')}</h2>
      <Counter as="span" className="muted" value={frame.visible.length} format={(count) => t('panels.eventTotal', { count })} />
    </div>
    <div class="activity-grid">
      <div class="axis-y">{Array.from({ length: 5 }, (_, i) =>
        <span key={i}>{number.format(Math.round(max * (1 - i / 4)))}</span>)}</div>
      <Bars values={values} names={values.map((_, i) => formatAt(i / values.length))} height="112px" max={max} />
      <div class="axis">{Array.from({ length: 7 }, (_, i) => <span key={i}>{formatAt(i / 6)}</span>)}</div>
    </div>
  </Panel>
}
