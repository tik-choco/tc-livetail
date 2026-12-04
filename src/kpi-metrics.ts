import { durationStats, matchesEntityFilter, type Entity, type EntityModel, type TimedEvent } from './entities'
import { flagName, matchesFilter, type Filter, type KpiTile, type PanelSpec, type Scalar, type Settings } from './view'

export function kpiValue(tile: KpiTile, entities: readonly Entity[], eventCount: number) {
  switch (tile.metric) {
    case 'eventCount': return eventCount
    case 'closed': return entities.length
    case 'medianDuration': return durationStats(entities.map((entity) => entity.closed!.at - entity.started!)).median
    case 'successRate': {
      const succeeded = new Set(tile.successOutcomes)
      const failed = new Set(tile.failureOutcomes)
      let successes = 0
      let failures = 0
      for (const { closed } of entities) {
        if (succeeded.has(closed!.outcome)) successes++
        else if (failed.has(closed!.outcome)) failures++
      }
      return successes + failures ? successes / (successes + failures) : undefined
    }
    case 'measurePerSuccess': {
      const succeeded = new Set(tile.successOutcomes)
      let successes = 0
      let total = 0
      for (const entity of entities) {
        if (!succeeded.has(entity.closed!.outcome)) continue
        successes++
        total += entity.measures.get(tile.measure!) ?? 0
      }
      return successes ? total / successes : undefined
    }
  }
}

export function kpiChange(value: number | undefined, previous: number | undefined, better: KpiTile['better']) {
  if (value === undefined || previous === undefined) return
  const delta = value - previous
  if (!delta) return { delta, status: 'unchanged' } as const
  return { delta, status: (delta > 0) === (better === 'higher') ? 'better' : 'worse' } as const
}

type KpiWindow = { closed: readonly Entity[]; events: readonly TimedEvent[] }

function eventFilters(filter: Filter) {
  const flags = new Map<string, readonly Scalar[]>()
  const fields = new Map<string, readonly Scalar[]>()
  for (const [field, allowed] of filter) (flagName(field) ? flags : fields).set(field, allowed)
  return { flags, fields }
}

export function kpiTiles(spec: PanelSpec<'kpi'>, current: KpiWindow, previous: KpiWindow, model: EntityModel, settings: Settings) {
  const panelFilter = eventFilters(spec.filter)
  return spec.tiles.flatMap((tile, index) => {
    const flag = tile.by ?? spec.by
    const groups = flag ? [true, false].filter((present) => {
      const key = `flag:${flag}`
      return (spec.filter.get(key)?.includes(present) ?? true) && (tile.filter.get(key)?.includes(present) ?? true)
    }) : [undefined]
    const tileFilter = eventFilters(tile.filter)
    return groups.map((present) => {
      const inGroup = (entity?: Entity) => !flag || (entity?.flags.has(flag) ?? false) === present
      const valueFor = ({ closed, events }: KpiWindow) => {
        if (tile.metric !== 'eventCount') {
          return kpiValue(tile, closed.filter((entity) => inGroup(entity)
            && matchesEntityFilter(entity, spec.filter) && matchesEntityFilter(entity, tile.filter)), 0)
        }
        let count = 0
        for (const { event } of events) {
          if (!matchesFilter(event, panelFilter.fields, settings) || !matchesFilter(event, tileFilter.fields, settings)) continue
          const entity = flag || panelFilter.flags.size || tileFilter.flags.size ? model.entityForEvent(event) : undefined
          if (inGroup(entity) && matchesEntityFilter(entity, panelFilter.flags) && matchesEntityFilter(entity, tileFilter.flags)) count++
        }
        return kpiValue(tile, [], count)
      }
      const value = valueFor(current)
      return { tile, index, flag, present, value, change: kpiChange(value, valueFor(previous), tile.better) }
    })
  })
}
