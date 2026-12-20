import type { ComponentChildren } from 'preact'
import { useMemo, useRef, useState } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { entityValue, type Entity, type Visit } from '../entities'
import { EventSeries } from '../event-series'
import { useFormats, useLocale, useT } from '../lib/i18n'
import { httpLink } from '../links'
import { defaultVersionSpec, versionEvents, versionMarkers } from '../version-metrics'
import type { PanelSpec } from '../view'
import { EntityButton, flagTitle, outcomeName, Pagination, stageColor, stageName, usePagination, usePanelTitle, type InspectEntity } from './shared'

const noHistory = [] as const
function detailParts(template: string, values: Record<string, ComponentChildren>) {
  return template.split(/\{(\w+)\}/g).map((part, index) => index % 2 ? values[part] : part)
}

export function Timeline({ frame, spec, inspect }: { frame: PanelFrame; spec: PanelSpec<'timeline'>; inspect: InspectEntity }) {
  const { model, open, settings, end, series } = frame
  const { dateTime, time, duration, compact } = useFormats()
  const t = useT()
  const { locale } = useLocale()
  const title = usePanelTitle(spec, 'panels.timeline')
  const unspecified = t('panels.unspecified')
  const start = end - spec.hours * 3_600_000
  const closed = model.closed.between(start, end)
  const entities = useMemo(() => [...open, ...closed].map((entity) => ({
    entity, lane: entityValue(entity, spec.laneBy) ?? unspecified,
  })).sort((a, b) => a.lane.localeCompare(b.lane) || b.entity.started! - a.entity.started! || a.entity.key.localeCompare(b.entity.key)),
  [open, closed, spec.laneBy, unspecified])
  const pagination = usePagination(entities.length)
  const [selected, select] = useState<{ key: string; stage: string; start: number } | { marker: number }>()
  const detailRef = useRef<HTMLParagraphElement>(null)
  const history = spec.versionMarks ? series.between(0, end) : noHistory
  const markerIndex = useMemo(() => {
    const versions = settings.panels.find((panel) => panel.kind === 'versions') ?? defaultVersionSpec
    const index = new EventSeries<ReturnType<typeof versionMarkers>[number]>(([at]) => at)
    for (const marker of versionMarkers(versionEvents(history, settings, versions))) index.add(marker)
    return index
  }, [history, settings])
  const markers = markerIndex.between(start, end)
  const measures = spec.measures?.filter((name) => settings.entity.measures.has(name)) ?? [...settings.entity.measures.keys()]
  const percent = (at: number) => 100 * Math.max(0, Math.min(1, (at - start) / (end - start)))
  const rows = entities.slice(pagination.offset, pagination.until)
  function detail(entity: Entity, visit: Visit, active: boolean) {
    const outcome = entity.closed ? outcomeName(entity.closed.outcome, t) : undefined
    const values = {
      label: entity.label ?? entity.id, stage: stageName(settings.entity, visit.stage, t, locale),
      start: dateTime.format(visit.start), end: visit.end === undefined ? t('panels.now') : dateTime.format(visit.end),
      duration: duration((visit.end ?? end) - visit.start),
      outcome: outcome ? t('panels.outcome', { outcome }) : '',
    }
    const totals = measures.map((name) => t('panels.visitMeasure', { measure: name, count: compact.format(entity.measures.get(name) ?? 0) })).join('')
    const flags = [...settings.entity.flags.keys()].filter((name) => entity.flags.has(name))
      .map((name) => flagTitle(name, settings.entity, locale))
    const text = t('panels.visitDetail', values) + totals + flags.map((name) => ` · ${name}`).join('')
    if (active) selectedDetail = <>{detailParts(t('panels.visitDetail'), {
      ...values, label: <Value value={values.label} />, stage: <Value value={values.stage} />,
      outcome: outcome ? detailParts(t('panels.outcome'), { outcome: <Value value={outcome} /> }) : '',
    })}{totals}{flags.map((name, index) => <span key={index}> · <Value value={name} className="entity-badge" /></span>)}</>
    return text
  }
  let selectedDetail: ComponentChildren = null

  return <Panel wide className="timeline-panel">
    <h2><Value value={title} /></h2>
    {entities.length > 0 || markers.length > 0 ? <>
      <ul class="series-legend">{settings.entity.stages.map(({ name }) =>
        <li key={name} class="stage-tag" style={stageColor(settings.entity, name)}><span class="swatch" aria-hidden="true" /><Value value={stageName(settings.entity, name, t, locale)} /></li>,
      )}</ul>
      <div class="timeline-scroll"><div class="timeline-plot">
        <div class="timeline-axis axis">
          {[0, 1, 2, 3, 4].map((index) => {
            const at = start + (end - start) * index / 4
            return <time key={index} dateTime={new Date(at).toISOString()} title={dateTime.format(at)}>{time.format(at)}</time>
          })}
        </div>
        {markers.length > 0 && <>
          <div class="timeline-marker-space" />
          <div class="timeline-markers">
            {markers.map(([at, entries]) => {
              const when = dateTime.format(at)
              const label = entries.map(({ version, mark }) => mark ? t('panels.versionMark', {
                version, action: mark.action, time: when,
              }) + (mark.note ? ` · ${mark.note}` : '') : t('panels.versionFirstSeen', { version, time: when })).join(' · ')
              const active = selected && 'marker' in selected && selected.marker === at
              if (active) selectedDetail = entries.map(({ version, mark }, index) => <span key={index}>
                {index > 0 && ' · '}
                {detailParts(t(mark ? 'panels.versionMark' : 'panels.versionFirstSeen'), {
                  version: <Value value={version} />, action: <Value value={mark?.action} />, time: when,
                })}
                {mark?.note && <> · <Value value={mark.note} /></>}
              </span>)
              const activate = () => select({ marker: at })
              return <div class="timeline-marker" key={at} style={{ left: `${percent(at)}%` }}>
                <button type="button" aria-label={label} title={label} onFocus={activate} onMouseEnter={activate}
                  onClick={() => {
                    activate()
                    detailRef.current?.focus()
                  }} />
              </div>
            })}
          </div>
        </>}
        {rows.map(({ entity, lane }, index) => <div key={entity.key}>
          {(index === 0 || rows[index - 1].lane !== lane) && <h3 class="lane"><Value value={lane} /></h3>}
          <div class="timeline-row">
            <div class="timeline-label">
              {httpLink(entity.label ?? entity.id)
                ? <><Value className="cell-text" value={entity.label ?? entity.id} /><EntityButton entity={entity} inspect={inspect} /></>
                : <EntityButton entity={entity} inspect={inspect}><Value className="cell-text" value={entity.label ?? entity.id} /></EntityButton>}
            </div>
            <div class="track">
              {entity.visits.map((visit, visitIndex) => {
                if ((visit.end ?? end) < start || visit.start > end) return null
                const left = percent(visit.start)
                const right = percent(visit.end ?? end)
                const active = !!selected && 'key' in selected && selected.key === entity.key && selected.stage === visit.stage && selected.start === visit.start
                const text = detail(entity, visit, active)
                const activate = () => select({ key: entity.key, stage: visit.stage, start: visit.start })
                return <button key={visitIndex} type="button" class={entity.expired && visit === entity.visits.at(-1) ? 'segment lost-segment' : 'segment'}
                  style={{ ...stageColor(settings.entity, visit.stage), left: `min(${left}%, calc(100% - 3px))`, width: `${right - left}%` }}
                  aria-label={text} title={text} aria-haspopup="dialog"
                  onFocus={activate} onClick={(event) => inspect(entity, event.currentTarget)} onMouseEnter={activate}>
                  {entity.flags.size > 0 && <span class="segment-flag" aria-hidden="true" />}
                </button>
              })}
            </div>
          </div>
        </div>)}
      </div></div>
      <p ref={detailRef} tabIndex={-1} class="timeline-detail muted">{selectedDetail ?? t('panels.timelineHint')}</p>
      <Pagination {...pagination} />
    </> : <p class="muted empty">{t('panels.noVisits')}</p>}
  </Panel>
}
