import { useMemo, useState } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { entityValue, type Entity, type Visit } from '../entities'
import { EventSeries } from '../event-series'
import { useFormats, useT } from '../lib/i18n'
import { defaultVersionSpec, versionEvents, versionMarkers } from '../version-metrics'
import type { PanelSpec } from '../view'
import { outcomeName, Pagination, stageColor, stageName, usePagination, usePanelTitle } from './shared'

const noHistory = [] as const

export function Timeline({ frame, spec }: { frame: PanelFrame; spec: PanelSpec<'timeline'> }) {
  const { model, open, settings, end, series } = frame
  const { dateTime, time, duration, compact } = useFormats()
  const t = useT()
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
  const detail = (entity: Entity, visit: Visit) => t('panels.visitDetail', {
    label: entity.label ?? entity.id, stage: stageName(settings.entity, visit.stage, t),
    start: dateTime.format(visit.start), end: visit.end === undefined ? t('panels.now') : dateTime.format(visit.end),
    duration: duration((visit.end ?? end) - visit.start),
    outcome: entity.closed ? t('panels.outcome', { outcome: outcomeName(entity.closed.outcome, t) }) : '',
  }) + measures.map((name) => t('panels.visitMeasure', { measure: name, count: compact.format(entity.measures.get(name) ?? 0) })).join('')
  let selectedText = ''

  return <Panel wide className="timeline-panel">
    <h2>{title}</h2>
    {entities.length > 0 || markers.length > 0 ? <>
      <ul class="series-legend">{settings.entity.stages.map(({ name }) =>
        <li key={name} class="stage-tag" style={stageColor(settings.entity, name)}><span class="swatch" aria-hidden="true" />{stageName(settings.entity, name, t)}</li>,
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
              if (active) selectedText = label
              const activate = () => select({ marker: at })
              return <div class="timeline-marker" key={at} style={{ left: `${percent(at)}%` }}>
                <button type="button" aria-label={label} aria-pressed={!!active} title={label}
                  onFocus={activate} onClick={activate} onMouseEnter={activate} />
              </div>
            })}
          </div>
        </>}
        {rows.map(({ entity, lane }, index) => <div key={entity.key}>
          {(index === 0 || rows[index - 1].lane !== lane) && <h3 class="lane">{lane}</h3>}
          <div class="timeline-row">
            <span class="timeline-label" title={entity.label ?? entity.id}>{entity.label ?? entity.id}</span>
            <div class="track">
              {entity.visits.map((visit, visitIndex) => {
                if ((visit.end ?? end) < start || visit.start > end) return null
                const left = percent(visit.start)
                const right = percent(visit.end ?? end)
                const text = detail(entity, visit)
                const active = !!selected && 'key' in selected && selected.key === entity.key && selected.stage === visit.stage && selected.start === visit.start
                if (active) selectedText = text
                const activate = () => select({ key: entity.key, stage: visit.stage, start: visit.start })
                return <button key={visitIndex} type="button" class={entity.expired && visit === entity.visits.at(-1) ? 'segment lost-segment' : 'segment'}
                  style={{ ...stageColor(settings.entity, visit.stage), left: `min(${left}%, calc(100% - 3px))`, width: `${right - left}%` }}
                  aria-label={text} title={text} aria-pressed={active}
                  onFocus={activate} onClick={activate} onMouseEnter={activate} />
              })}
            </div>
          </div>
        </div>)}
      </div></div>
      <p class="timeline-detail muted">{selectedText || t('panels.timelineHint')}</p>
      <Pagination {...pagination} />
    </> : <p class="muted empty">{t('panels.noVisits')}</p>}
  </Panel>
}
