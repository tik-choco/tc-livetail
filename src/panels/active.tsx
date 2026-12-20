import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { entityValue, isStale, type Entity } from '../entities'
import { useFormats, useLocale, useT } from '../lib/i18n'
import { animateRows } from '../motion'
import type { PanelSpec } from '../view'
import { httpLink } from '../links'
import { ActorChip, columnName, EntityButton, EntityFlags, inspectRow, Pagination, stageColor, stageName, usePagination, usePanelTitle, type InspectEntity } from './shared'

function order(a: Entity, b: Entity, field: string, measure: boolean) {
  if (field === 'elapsed') return a.current!.start - b.current!.start
  if (field === 'total') return a.started! - b.started!
  if (field === 'entered') return b.current!.start - a.current!.start
  if (field === 'flags') return a.flags.size - b.flags.size
  if (measure) return (a.measures.get(field) ?? 0) - (b.measures.get(field) ?? 0)
  return (entityValue(a, field) ?? '').localeCompare(entityValue(b, field) ?? '', undefined, { numeric: true })
}

export function Active({ frame, spec, inspect }: { frame: PanelFrame; spec: PanelSpec<'active'>; inspect: InspectEntity }) {
  const { open, settings, end } = frame
  const t = useT()
  const { locale } = useLocale()
  const title = usePanelTitle(spec, 'panels.active')
  const { dateTime, duration, compact } = useFormats()
  const [sort, setSort] = useState<{ spec: typeof spec; field: string; reverse: boolean }>()
  const field = sort?.spec === spec ? sort.field : spec.sort
  const direction = sort?.spec === spec && sort.reverse ? -1 : 1
  const measure = settings.entity.measures.has(field)
  const entities = useMemo(() => [...open].sort((a, b) => direction * order(a, b, field, measure) || a.key.localeCompare(b.key)),
    [open, direction, field, measure])
  const pagination = usePagination(entities.length)
  const { offset, until, choose } = pagination
  const rows = useMemo(() => entities.slice(offset, until), [entities, offset, until])
  const body = useRef<HTMLTableSectionElement>(null)
  const previous = useRef<ReturnType<typeof animateRows>>(new Map())
  useLayoutEffect(() => {
    if (body.current) previous.current = animateRows(body.current, previous.current)
  }, [rows])

  const descending = ['elapsed', 'total', 'entered'].includes(field) === (direction === 1)
  const staleVisible = !spec.columns.includes('stage')
  const primary = spec.columns.includes('label') ? 'label' : spec.columns.includes('id') ? 'id' : spec.columns[0]
  return <Panel wide className="active-panel">
    <h2><Value value={title} /></h2>
    <div class="table-scroll" role="region" aria-label={title} tabIndex={0}>
      <table>
        <thead><tr>{spec.columns.map((column) => <th key={column} scope="col"
          aria-sort={field === column ? (descending ? 'descending' : 'ascending') : undefined}>
          <button type="button" class="sort-button" onClick={() => {
            choose(0)
            setSort({ spec, field: column, reverse: field === column && direction === 1 })
          }}>{columnName(column, t)}{field === column && <span aria-hidden="true"> {descending ? '↓' : '↑'}</span>}</button>
        </th>)}</tr></thead>
        <tbody ref={body}>{rows.length ? rows.map((entity) => {
          const current = entity.current!
          const stale = isStale(entity, end, settings.entity.staleAfterMinutes)
          const stage = stageName(settings.entity, current.stage, t, locale)
          return <tr key={entity.key} data-entity={entity.key} class={stale ? 'possibly-stuck' : undefined} onClick={inspectRow}>
            {spec.columns.map((column, index) => {
              let content
              switch (column) {
                case 'stage': content = <span class="stage-tag" style={stageColor(settings.entity, current.stage)}>
                  <span class="swatch" aria-hidden="true" /><Value className="cell-text" value={stage} />
                </span>; break
                case 'flags': content = entity.flags.size ? <EntityFlags entity={entity} settings={settings.entity} /> : '—'; break
                case 'elapsed': content = duration(end - current.start); break
                case 'total': content = duration(end - entity.started!); break
                case 'entered': content = <time dateTime={new Date(current.start).toISOString()}>{dateTime.format(current.start)}</time>; break
                default: {
                  const value = entityValue(entity, column)
                  content = settings.entity.measures.has(column)
                    ? compact.format(entity.measures.get(column) ?? 0)
                    : <Value className="cell-text" value={value} />
                }
              }
              if (column === primary && (column === 'id' || column === 'label') && !httpLink(entityValue(entity, column))) {
                content = <EntityButton entity={entity} inspect={inspect} displayLabel={entityValue(entity, column)}>{content}</EntityButton>
              } else if (column === primary) {
                content = <>{content}<EntityButton entity={entity} inspect={inspect} /></>
              }
              return <td key={column}>{content}{stale && (column === 'stage' || (staleVisible && index === 0))
                && <span class="stale-badge">{t('panels.possiblyStuck')}</span>}
                {column === primary && <div class="entity-row-meta">
                  <ActorChip entity={entity} settings={settings.entity} />
                  {!spec.columns.includes('flags') && <EntityFlags entity={entity} settings={settings.entity} />}
                </div>}
              </td>
            })}
          </tr>
        }) : <tr><td colSpan={spec.columns.length}>{t('panels.noActive')}</td></tr>}</tbody>
      </table>
    </div>
    <Pagination {...pagination} />
  </Panel>
}
