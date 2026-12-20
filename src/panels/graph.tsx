import { useMemo } from 'preact/hooks'
import type { PanelFrame } from '../components/Dashboard'
import { Panel } from '../components/Panel'
import { Value } from '../components/Value'
import { entityValue, isStale, matchesEntityFilter, type Entity } from '../entities'
import { useFormats, useLocale, useT } from '../lib/i18n'
import type { PanelSpec } from '../view'
import { ActorChip, EntityButton, outcomeName, stageName, usePanelTitle, type InspectEntity } from './shared'

const visibleVisits = 6

export function Graph({ frame, spec, inspect }: { frame: PanelFrame; spec: PanelSpec<'graph'>; inspect: InspectEntity }) {
  const { open, model, settings: { entity: config }, start, end } = frame
  const { locale } = useLocale()
  const t = useT()
  const { compact, duration, number } = useFormats()
  const title = usePanelTitle(spec, 'panels.graph')
  const active = useMemo(() => open.filter((entity) => matchesEntityFilter(entity, spec.filter))
    .sort((a, b) => a.current!.start - b.current!.start || a.key.localeCompare(b.key)), [open, spec])
  const closed = model.closed.between(start, end)
  const recent = useMemo(() => {
    const rows = []
    for (let i = closed.length - 1; i >= 0 && rows.length < spec.recent; i--) {
      if (matchesEntityFilter(closed[i], spec.filter)) rows.push(closed[i])
    }
    return rows
  }, [closed, spec])
  const counts = new Map<string, number>()
  for (const { current } of active) counts.set(current!.stage, (counts.get(current!.stage) ?? 0) + 1)
  const measures = [...config.measures.keys()]
  const groups = new Map<string | undefined, Entity[]>()
  for (const entity of [...active, ...recent]) {
    const group = entityValue(entity, spec.groupBy)
    const entities = groups.get(group)
    if (entities) entities.push(entity)
    else groups.set(group, [entity])
  }

  return <Panel wide className="graph-panel">
    <h2><Value value={title} /></h2>
    {!active.length && <p class="muted empty">{t('panels.graphEmpty')}</p>}
    {(active.length > 0 || recent.length > 0) && <div class="graph-scroll" role="region" aria-label={title} tabIndex={0}>
      {active.length > 0 && <ul class="graph-counts" aria-label={t('panels.wip')}>
        {config.stages.map(({ name }) => counts.has(name) && <li key={name}>
          {stageName(config, name, t, locale)} <strong>{number.format(counts.get(name)!)}</strong>
        </li>)}
      </ul>}
      <ul class="graph-groups">{[...groups].map(([group, entities]) => <li key={group ?? ''} class="graph-branch">
        <span class="graph-node graph-group" title={group}><span>{group?.slice(group.lastIndexOf('/') + 1) || group || t('panels.unspecified')}</span></span>
        <ul class="graph-jobs">{entities.map((entity) => {
          const label = entityValue(entity, 'label')!
          const stale = isStale(entity, end, config.staleAfterMinutes)
          const skipped = entity.visits.length - visibleVisits
          const outcome = entity.closed && outcomeName(entity.closed.outcome, t)
          return <li key={entity.key} class={`graph-row${outcome ? ' graph-closed' : ''}`}>
            <div class="graph-node graph-job">
              <EntityButton entity={entity} inspect={inspect}><span title={label}>{label}</span></EntityButton>
              <ActorChip entity={entity} settings={config} />
              <div class="graph-metrics">
                <span>{t('panels.totalTime')} {duration((entity.closed?.at ?? end) - entity.started!)}</span>
                {measures.map((measure) => <span key={measure}>{measure} {compact.format(entity.measures.get(measure) ?? 0)}</span>)}
              </div>
            </div>
            {skipped > 0 && <span class="graph-node graph-skipped" role="img" title={t('panels.graphSkipped', { count: number.format(skipped) })}
              aria-label={t('panels.graphSkipped', { count: number.format(skipped) })}>+{number.format(skipped)}</span>}
            {entity.visits.slice(-visibleVisits).map((visit) => {
              const name = stageName(config, visit.stage, t, locale)
              const current = visit.end === undefined
              return <span key={`${visit.stage}-${visit.start}`} class={`graph-node graph-stage${current ? ' graph-current' : ''}${current && stale ? ' possibly-stuck' : ''}`}>
                <span class="graph-stage-name" title={name}>{name}</span>
                <span class="graph-stage-time">{current && `${t('panels.now')} · `}{duration((visit.end ?? end) - visit.start)}</span>
                {current && stale && <span class="stale-badge">{t('panels.possiblyStuck')}</span>}
              </span>
            })}
            {outcome && <span class="graph-node graph-outcome"><span title={outcome}>{outcome}</span></span>}
          </li>
        })}</ul>
      </li>)}</ul>
    </div>}
  </Panel>
}
