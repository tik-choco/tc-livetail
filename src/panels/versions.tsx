import { Fragment } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { outcomeOrder } from '../entity-metrics'
import { useFormats, useT } from '../lib/i18n'
import { truncateLabel, versionEvents, versionMetrics } from '../version-metrics'
import type { PanelSpec } from '../view'
import { EntityList, outcomeName, Pagination, usePagination, usePanelTitle, type InspectEntity } from './shared'

function Comparison({ value, previous, format, higherIsBetter = false }: {
  value?: number
  previous?: number
  format: (value: number) => string
  higherIsBetter?: boolean
}) {
  const t = useT()
  if (value === undefined) return <>—</>
  if (previous === undefined || previous === value) return <>{format(value)}</>
  const up = value > previous
  const better = up === higherIsBetter
  return <>{format(value)} <span class={better ? 'change-better' : 'change-worse'}>
    <span aria-hidden="true">{up ? '↑' : '↓'} </span>
    {t(better ? 'panels.better' : 'panels.worse')}
  </span></>
}

export function Versions({ frame, spec, inspect }: { frame: PanelFrame; spec: PanelSpec<'versions'>; inspect: InspectEntity }) {
  const { end, series, settings, model, open } = frame
  const t = useT()
  const title = usePanelTitle(spec, 'panels.versions')
  const { dateTime, number, compact, percent, duration } = useFormats()
  const history = series.between(0, end)
  const closed = model.closed.between(0, end)
  const versions = useMemo(() => versionEvents(history, settings, spec), [history, settings, spec])
  const rows = useMemo(() => versionMetrics(versions, open, closed, spec), [versions, open, closed, spec])
  const outcomes = useMemo(() => [...new Set(['succeeded', 'failed', 'parked', ...outcomeOrder(settings.entity)])], [settings])
  const pagination = usePagination(rows.length)
  const [selected, select] = useState<string>()
  return <Panel wide className="versions-panel">
    <h2><Value value={title} /></h2>
    {rows.length ? <>
      <div class="table-scroll" role="region" aria-label={title} tabIndex={0}>
        <table><thead><tr>
          <th scope="col">{t('panels.version')}</th>
          <th scope="col">{t('panels.firstSeen')}</th>
          <th scope="col">{t('panels.lastSeen')}</th>
          {spec.marks && <th scope="col">{t('panels.marks')}</th>}
          <th scope="col">{t('panels.started')}</th>
          {outcomes.map((outcome) => <th key={outcome} scope="col"><Value value={outcomeName(outcome, t)} /></th>)}
          <th scope="col">{t('panels.successRate')}</th>
          <th scope="col">{t('panels.median')}</th>
          <th scope="col">{t('panels.p90')}</th>
          {spec.measure && <th scope="col">{t('panels.measurePerSuccess', { measure: spec.measure })}</th>}
          {spec.failureBy && <th scope="col">{t('panels.topFailure')}</th>}
        </tr></thead>
          <tbody>{rows.slice(pagination.offset, pagination.until).map((row, index) => {
            const previous = rows[pagination.offset + index + 1]
            const expanded = selected === row.version
            return <Fragment key={row.version}><tr>
              <th scope="row"><code title={row.version}><Value value={row.version} label={truncateLabel(row.version, spec.short, '')} /></code>
                {row.note && <Value className="version-note" value={row.note} />}
              </th>
              <td><time dateTime={new Date(row.first).toISOString()}>{dateTime.format(row.first)}</time></td>
              <td><time dateTime={new Date(row.last).toISOString()}>{dateTime.format(row.last)}</time></td>
              {spec.marks && <td>{row.marks.length ? <ul class="version-marks">
                {row.marks.map((mark, index) => <li key={index} tabIndex={mark.note ? 0 : undefined}
                  aria-label={mark.note ? `${mark.action} · ${dateTime.format(mark.at)} · ${mark.note}` : undefined}
                  class={mark.note ? 'has-mark-note' : undefined}>
                  <Value value={mark.action} /> <time dateTime={new Date(mark.at).toISOString()}>{dateTime.format(mark.at)}</time>
                  {mark.note && <Value className="version-mark-note" value={mark.note} />}
                </li>)}
              </ul> : '—'}</td>}
              <td>{row.started ? <button type="button" class="entity-trigger" aria-expanded={expanded}
                aria-label={t('detail.showEntities', { label: row.version, count: number.format(row.started) })}
                onClick={() => select(expanded ? undefined : row.version)}>{number.format(row.started)}</button> : number.format(0)}</td>
              {outcomes.map((outcome) => <td key={outcome} class={outcome === 'lost' ? 'lost-outcome' : undefined}>
                {number.format(row.outcomes.get(outcome) ?? 0)}
              </td>)}
              <td><Comparison value={row.successRate} previous={previous?.successRate} format={percent.format} higherIsBetter /></td>
              <td><Comparison value={row.median} previous={previous?.median} format={duration} /></td>
              <td><Comparison value={row.p90} previous={previous?.p90} format={duration} /></td>
              {spec.measure && <td><Comparison value={row.perSuccess} previous={previous?.perSuccess} format={compact.format} /></td>}
              {spec.failureBy && <td>{row.topFailure ? <><Value value={row.topFailure[0]} /> ({number.format(row.topFailure[1])})</> : '—'}</td>}
            </tr>{expanded && row.started > 0 && <tr class="entity-drill-in">
              <td colSpan={7 + outcomes.length + Number(!!spec.marks) + Number(!!spec.measure) + Number(!!spec.failureBy)}>
                <EntityList entities={row.entities} inspect={inspect} title={row.version} />
              </td>
            </tr>}</Fragment>
          })}</tbody>
        </table>
      </div>
      <Pagination {...pagination} />
    </> : <p class="muted empty">{t('panels.noVersions')}</p>}
  </Panel>
}
