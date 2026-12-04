import { Fragment } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { outcomeMatrix, outcomeOrder, outcomeTotals } from '../entity-metrics'
import { entityGroup, matchesEntityFilter } from '../entities'
import { useFormats, useLocale, useT } from '../lib/i18n'
import { flagName, type PanelSpec } from '../view'
import { columnName, EntityList, flagTitle, outcomeName, Pagination, usePagination, usePanelTitle, type InspectEntity } from './shared'

export function Outcomes({ frame, spec, inspect }: { frame: PanelFrame; spec: PanelSpec<'outcomes'>; inspect: InspectEntity }) {
  const { open, model, settings, start, end } = frame
  const { by, measure } = spec
  const closed = model.closed.between(start, end)
  const t = useT()
  const { locale } = useLocale()
  const flag = flagName(by)
  const [selection, select] = useState<{ group?: string; outcome: string }>()
  const title = usePanelTitle(spec, 'panels.outcomes')
  const { number, compact } = useFormats()
  const measures = useMemo(() => measure ? [measure] : [...settings.entity.measures.keys()], [measure, settings])
  const { outcomes, rows } = useMemo(() => outcomeMatrix(
    outcomeTotals(open, measures, by, closed, spec.filter), outcomeOrder(settings.entity), measures.length,
  ), [open, closed, by, measures, settings, spec.filter])
  const matches = useMemo(() => !selection ? [] : (selection.outcome === 'open' ? open : closed).filter((entity) =>
    (entity.closed?.outcome ?? 'open') === selection.outcome && (!by || entityGroup(entity, by) === selection.group)
      && matchesEntityFilter(entity, spec.filter),
  ), [selection, open, closed, by, spec.filter])
  const pagination = usePagination(rows.length)
  return <Panel wide className="outcomes-panel">
    <h2><Value value={title} /></h2>
    {rows.length ? <>
      <div class="table-scroll outcome-table" role="region" aria-label={title} tabIndex={0}>
        <table>
          <thead><tr>
            {by && <th scope="col"><Value value={flag ? flagTitle(flag, settings.entity, locale) : columnName(by, t)} /></th>}
            {outcomes.map((outcome) => <th key={outcome} scope="col"><Value value={outcomeName(outcome, t)} /></th>)}
            {measures.flatMap((name) => [
              <th key={name} scope="col">{t('panels.measureSum', { measure: name })}</th>,
              <th key={`${name}-success`} scope="col">{t('panels.measurePerSuccess', { measure: name })}</th>,
              <th key={`${name}-not-succeeded`} scope="col">{t('panels.measureNotSucceeded', { measure: name })}</th>,
            ])}
          </tr></thead>
          <tbody>{rows.slice(pagination.offset, pagination.until).map(({ group, counts, measures: values }) => {
            const expanded = selection && selection.group === group && counts.has(selection.outcome)
            const label = flag ? t(group === 'true' ? 'detail.yes' : 'detail.no') : group ?? t('panels.unspecified')
            return <Fragment key={group ?? null}><tr>
              {by && <th scope="row"><Value value={label} /></th>}
              {outcomes.map((outcome) => {
                const count = counts.get(outcome) ?? 0
                const active = !!expanded && selection.outcome === outcome
                return <td key={outcome} class={outcome === 'lost' && count ? 'lost-outcome' : undefined}>
                  {count ? <button type="button" class="entity-trigger" aria-expanded={active}
                    aria-label={t('detail.showEntities', { label: outcomeName(outcome, t), count: number.format(count) })}
                    onClick={() => select(active ? undefined : { group, outcome })}>{number.format(count)}</button> : number.format(count)}
                </td>
              })}
              {values.flatMap(({ total, perSuccess, notSucceeded }, index) => [
                <td key={measures[index]}>{compact.format(total)}</td>,
                <td key={`${measures[index]}-success`}>{perSuccess === undefined ? '—' : compact.format(perSuccess)}</td>,
                <td key={`${measures[index]}-not-succeeded`}>{compact.format(notSucceeded)}</td>,
              ])}
            </tr>
              {expanded && <tr class="entity-drill-in"><td colSpan={Number(!!by) + outcomes.length + measures.length * 3}>
                <EntityList key={selection.outcome} entities={matches} inspect={inspect} title={outcomeName(selection.outcome, t)} />
              </td></tr>}
            </Fragment>
          })}</tbody>
        </table>
      </div>
      <Pagination {...pagination} />
    </> : <p class="muted empty">{t('panels.noEntities')}</p>}
  </Panel>
}
