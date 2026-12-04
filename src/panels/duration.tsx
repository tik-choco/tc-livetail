import { Bars } from '../components/Bars'
import { Panel } from '../components/Panel'
import { useFormats, useT } from '../lib/i18n'
import type { PanelFrame } from '../view'

const limits = [1_000, 5_000, 10_000, 30_000, 60_000, Infinity]

export function distribution(ms: number[]): number[] {
  const result = limits.map(() => 0)
  for (const duration of ms) result[limits.findIndex((limit) => duration < limit)]++
  return result
}

export default function Duration({ work, start, end }: PanelFrame) {
  const t = useT()
  const { number } = useFormats()
  const durations = work.durations.filter(({ at }) => at >= start && at <= end)
  const names = limits.map((limit, index) => {
    if (index === 0) return t('panels.durationUnder', { end: number.format(limit / 1000) })
    const start = number.format(limits[index - 1] / 1000)
    if (limit === Infinity) return t('panels.durationOver', { start })
    return t('panels.durationRange', { start, end: number.format(limit / 1000) })
  })
  return <Panel>
    <h2>{t('panels.durationDistribution')}</h2>
    {durations.length === 0 ? <p class="muted empty">{t('panels.noCompletedJobs')}</p> :
      <>
        <Bars values={distribution(durations.map(({ ms }) => ms))} names={names} height="108px" />
        <div class="axis axis-centered">{names.map((name) => <span key={name}>{name}</span>)}</div>
      </>}
  </Panel>
}
