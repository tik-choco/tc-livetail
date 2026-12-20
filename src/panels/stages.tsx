import { useMemo } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { visitDurations } from '../entities'
import { outcomeOrder, outcomeTotals } from '../entity-metrics'
import { useFormats, useLocale, useT } from '../lib/i18n'
import type { PanelSpec } from '../view'
import { outcomeName, stageColor, stageName, usePanelTitle } from './shared'

interface OpenStage { count: number; oldest: number }

function StageOutcomes({ frame }: { frame: PanelFrame }) {
  const { open, model, settings, start, end } = frame
  const closed = model.closed.between(start, end)
  const t = useT()
  const title = t('panels.outcomes')
  const { number, compact } = useFormats()
  const rows = useMemo(() => {
    const measures = [...settings.entity.measures.keys()]
    const counts = outcomeTotals(open, measures, undefined, closed).get(undefined)
    return outcomeOrder(settings.entity).flatMap((outcome) => {
      const row = counts?.get(outcome)
      return row?.count ? [{ outcome, ...row }] : []
    })
  }, [open, closed, settings])
  if (!rows.length) return <p class="muted empty">{t('panels.noEntities')}</p>
  return <div class="table-scroll outcome-table" role="region" aria-label={title} tabIndex={0}>
    <table><caption>{title}</caption>
      <thead><tr>
        <th scope="col">{t('panels.outcomeColumn')}</th>
        <th scope="col">{t('panels.entities')}</th>
        {[...settings.entity.measures.keys()].map((measure) => <th key={measure} scope="col">{t('panels.measureSum', { measure })}</th>)}
      </tr></thead>
      <tbody>{rows.map(({ outcome, count, totals }) => <tr key={outcome} class={outcome === 'lost' ? 'lost-outcome' : undefined}>
        <th scope="row"><Value value={outcomeName(outcome, t)} /></th>
        <td>{number.format(count)}</td>
        {totals.map((total, index) => <td key={index}>{compact.format(total)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}

function StageRow({ frame, name, open, bottleneck }: {
  frame: PanelFrame; name: string; open?: OpenStage; bottleneck: boolean
}) {
  const t = useT()
  const { locale } = useLocale()
  const { number, duration } = useFormats()
  const { model, settings, start, end } = frame
  const visits = model.completed.get(name)!.between(start, end)
  const { median, p90 } = useMemo(() => visitDurations(visits), [visits])
  return <tr class={bottleneck ? 'bottleneck' : undefined}>
    <th scope="row"><span class="stage-tag" style={stageColor(settings.entity, name)}>
      <span class="swatch" aria-hidden="true" /><Value value={stageName(settings.entity, name, t, locale)} /></span>
      {bottleneck && <span class="bottleneck-badge">{t('panels.bottleneck')}</span>}
    </th>
    <td>{number.format(open?.count ?? 0)}</td>
    <td>{number.format(visits.length)}</td>
    <td>{median === undefined ? '—' : duration(median)}</td>
    <td>{p90 === undefined ? '—' : duration(p90)}</td>
    <td>{open ? duration(end - open.oldest) : '—'}</td>
  </tr>
}

export function Stages({ frame, spec }: { frame: PanelFrame; spec: PanelSpec<'stages'> }) {
  const t = useT()
  const title = usePanelTitle(spec, 'panels.stages')
  const { open, end, settings } = frame
  const work = useMemo(() => {
    const counts = new Map<string, OpenStage>()
    for (const { current } of open) {
      const { stage, start } = current!
      const known = counts.get(stage)
      if (known) {
        known.count++
        known.oldest = Math.min(known.oldest, start)
      } else counts.set(stage, { count: 1, oldest: start })
    }
    return counts
  }, [open])
  let highest = 0
  let bottleneck: string | undefined
  for (const { name } of settings.entity.stages) {
    const stage = work.get(name)
    const score = stage ? stage.count * Math.max(0, end - stage.oldest) : 0
    if (score <= highest) continue
    highest = score
    bottleneck = name
  }
  return <Panel wide className="stages-panel">
    <h2><Value value={title} /></h2>
    <div class="table-scroll">
      <table><thead><tr>
        <th scope="col">{t('panels.stage')}</th>
        <th scope="col">{t('panels.wip')}</th>
        <th scope="col">{t('panels.throughput')}</th>
        <th scope="col">{t('panels.median')}</th>
        <th scope="col">{t('panels.p90')}</th>
        <th scope="col">{t('panels.oldest')}</th>
      </tr></thead>
        <tbody>{settings.entity.stages.map(({ name }) =>
          <StageRow key={name} frame={frame} name={name} open={work.get(name)} bottleneck={bottleneck === name} />,
        )}</tbody>
      </table>
    </div>
    <StageOutcomes frame={frame} />
  </Panel>
}
