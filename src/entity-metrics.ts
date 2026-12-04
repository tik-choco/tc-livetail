import { entityGroup, matchesEntityFilter, type Entity } from './entities'
import type { EntitySettings, Filter } from './view'

export function outcomeOrder(settings: EntitySettings) {
  return [...new Set([...settings.outcomes, 'open', 'lost'])]
}

export function outcomeTotals(entities: Iterable<Entity>, measures: readonly string[], by?: string, closed?: Iterable<Entity>, filter?: Filter) {
  const groups = new Map<string | undefined, Map<string, { count: number; totals: number[] }>>()
  const add = (entity: Entity) => {
    if (filter && !matchesEntityFilter(entity, filter)) return
    const group = by ? entityGroup(entity, by) : undefined
    const outcome = entity.closed?.outcome ?? 'open'
    let outcomes = groups.get(group)
    if (!outcomes) groups.set(group, outcomes = new Map())
    let row = outcomes.get(outcome)
    if (!row) outcomes.set(outcome, row = { count: 0, totals: measures.map(() => 0) })
    row.count++
    measures.forEach((measure, index) => { row.totals[index] += entity.measures.get(measure) ?? 0 })
  }
  for (const entity of entities) add(entity)
  if (closed) for (const entity of closed) add(entity)
  return groups
}

export function outcomeMatrix(groups: ReturnType<typeof outcomeTotals>, order: readonly string[], measureCount: number) {
  const present = new Set<string>()
  const rows = [...groups].flatMap(([group, outcomes]) => {
    const counts = new Map<string, number>()
    for (const [outcome, { count }] of outcomes) {
      if (!count) continue
      counts.set(outcome, count)
      present.add(outcome)
    }
    if (!counts.size) return []
    const succeeded = outcomes.get('succeeded')
    const measures = Array.from({ length: measureCount }, (_, index) => {
      let total = 0
      for (const { totals } of outcomes.values()) total += totals[index]
      return {
        total,
        perSuccess: succeeded?.count ? succeeded.totals[index] / succeeded.count : undefined,
        notSucceeded: ['failed', 'parked', 'lost'].reduce((sum, outcome) => sum + (outcomes.get(outcome)?.totals[index] ?? 0), 0),
      }
    })
    return [{ group, counts, measures }]
  })
  rows.sort(({ group: a }, { group: b }) => {
    if (a === b) return 0
    if (a === undefined) return 1
    if (b === undefined) return -1
    return a.localeCompare(b)
  })
  return { rows, outcomes: order.filter((outcome) => present.has(outcome)) }
}
