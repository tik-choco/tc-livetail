import { useMemo } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { outcomeMatrix, outcomeOrder, outcomeTotals } from '../entity-metrics'
import { useFormats, useT } from '../lib/i18n'
import type { PanelSpec } from '../view'
import { columnName, outcomeName, Pagination, usePagination, usePanelTitle } from './shared'

export function Outcomes({ frame, spec }: { frame: PanelFrame; spec: PanelSpec<'outcomes'> }) {
  const { open, model, settings, start, end } = frame
  const { by, measure } = spec
  const closed = model.closed.between(start, end)
  const t = useT()
  const title = usePanelTitle(spec, 'panels.outcomes')
  const { number, compact } = useFormats()
  const measures = useMemo(() => measure ? [measure] : [...settings.entity.measures.keys()], [measure, settings])
  const { outcomes, rows } = useMemo(() => outcomeMatrix(
    outcomeTotals(open, measures, by, closed), outcomeOrder(settings.entity), measures.length,
  ), [open, closed, by, measures, settings])
  const pagination = usePagination(rows.length)
  return <Panel wide className="outcomes-panel">
    <h2>{title}</h2>
    {rows.length ? <>
      <div class="table-scroll outcome-table" role="region" aria-label={title} tabIndex={0}>
        <table>
          <thead><tr>
            {by && <th scope="col">{columnName(by, t)}</th>}
            {outcomes.map((outcome) => <th key={outcome} scope="col">{outcomeName(outcome, t)}</th>)}
            {measures.flatMap((name) => [
              <th key={name} scope="col">{t('panels.measureSum', { measure: name })}</th>,
              <th key={`${name}-success`} scope="col">{t('panels.measurePerSuccess', { measure: name })}</th>,
              <th key={`${name}-not-succeeded`} scope="col">{t('panels.measureNotSucceeded', { measure: name })}</th>,
            ])}
          </tr></thead>
          <tbody>{rows.slice(pagination.offset, pagination.until).map(({ group, counts, measures: values }) =>
            <tr key={group ?? null}>
              {by && <th scope="row">{group ?? t('panels.unspecified')}</th>}
              {outcomes.map((outcome) => <td key={outcome} class={outcome === 'lost' && counts.has(outcome) ? 'lost-outcome' : undefined}>
                {number.format(counts.get(outcome) ?? 0)}
              </td>)}
              {values.flatMap(({ total, perSuccess, notSucceeded }, index) => [
                <td key={measures[index]}>{compact.format(total)}</td>,
                <td key={`${measures[index]}-success`}>{perSuccess === undefined ? '—' : compact.format(perSuccess)}</td>,
                <td key={`${measures[index]}-not-succeeded`}>{compact.format(notSucceeded)}</td>,
              ])}
            </tr>,
          )}</tbody>
        </table>
      </div>
      <Pagination {...pagination} />
    </> : <p class="muted empty">{t('panels.noEntities')}</p>}
  </Panel>
}
