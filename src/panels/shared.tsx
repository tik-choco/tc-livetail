import type { ComponentChildren, JSX } from 'preact'
import type { CSSProperties } from 'preact/compat'
import { useState } from 'preact/hooks'
import { localizedTitle, type EntitySettings, type PanelSpec } from '../view'
import { useFormats, useLocale, useT } from '../lib/i18n'
import type { Key, Locale } from '../lib/i18n/types'
import type { TFunc } from '../lib/i18n/messages'
import { Value } from '../components/Value'
import { entityValue, type Entity } from '../entities'
import { httpLink } from '../links'

export type InspectEntity = (entity: Entity, trigger: HTMLElement) => void

export function usePanelTitle(spec: PanelSpec, fallback: Key) {
  const { locale } = useLocale()
  const t = useT()
  return localizedTitle(spec.title, locale) ?? t(fallback)
}

export function outcomeName(outcome: string, t: TFunc) {
  switch (outcome) {
    case 'succeeded': return t('panels.succeeded')
    case 'failed': return t('panels.failed')
    case 'parked': return t('panels.parked')
    case 'lost': return t('panels.lost')
    case 'open': return t('panels.open')
    default: return outcome
  }
}

export function columnName(field: string, t: TFunc) {
  switch (field) {
    case 'at': return t('panels.time')
    case 'type': return t('panels.type')
    case 'data': return t('panels.event')
    case 'label': return t('panels.job')
    case 'id': return t('panels.id')
    case 'stage': return t('panels.stage')
    case 'elapsed': return t('panels.stageTime')
    case 'total': return t('panels.totalTime')
    case 'entered': return t('panels.entered')
    case 'flags': return t('detail.flags')
    default: return field
  }
}

export function flagTitle(name: string, settings: EntitySettings, locale: Locale) {
  return localizedTitle(settings.flags.get(name)?.title, locale) ?? name
}

export function EntityFlags({ entity, settings }: { entity: Entity; settings: EntitySettings }) {
  const { locale } = useLocale()
  if (!entity.flags.size) return null
  return <span class="entity-flags">{[...settings.flags.keys()].filter((name) => entity.flags.has(name)).map((name) =>
    <Value key={name} className="entity-badge" value={flagTitle(name, settings, locale)} />,
  )}</span>
}

export function ActorChip({ entity, settings }: { entity: Entity; settings: EntitySettings }) {
  const t = useT()
  const values = settings.actor.flatMap((field) => {
    const value = entity.fields.get(field)
    return value === undefined ? [] : [{ field, value }]
  })
  if (!values.length) return null
  return <span class="actor-chip" role="group" aria-label={t('detail.actor')}>
    {values.map(({ field, value }, index) => <span key={field}>{index > 0 && <span aria-hidden="true"> · </span>}<Value value={value} /></span>)}
  </span>
}

export function EntityButton({ entity, inspect, children, displayLabel }: {
  entity: Entity; inspect: InspectEntity; children?: ComponentChildren; displayLabel?: string
}) {
  const t = useT()
  const label = entityValue(entity, 'label')!
  const action = t('detail.inspect', { label })
  return <button type="button" class={children ? 'entity-trigger' : 'entity-trigger inspect-icon'}
    data-inspect aria-haspopup="dialog" aria-label={displayLabel && displayLabel !== label ? `${displayLabel} · ${action}` : action}
    onClick={(event) => inspect(entity, event.currentTarget)}>{children}</button>
}

export function inspectRow(event: JSX.TargetedMouseEvent<HTMLTableRowElement>) {
  if (event.target instanceof Element && event.target.closest('a, button')) return
  event.currentTarget.querySelector<HTMLButtonElement>('button[data-inspect]')?.click()
}

export function EntityList({ entities, inspect, title }: { entities: readonly Entity[]; inspect: InspectEntity; title: string }) {
  const pagination = usePagination(entities.length)
  return <section class="entity-list" aria-label={title}>
    <h3>{title}</h3>
    <ul>{entities.slice(pagination.offset, pagination.until).map((entity) => {
      const label = entityValue(entity, 'label')!
      return <li key={entity.key}>{httpLink(label)
        ? <><Value value={label} /><EntityButton entity={entity} inspect={inspect} /></>
        : <EntityButton entity={entity} inspect={inspect}>{label}</EntityButton>}</li>
    })}</ul>
    <Pagination {...pagination} />
  </section>
}

export function colorStyle(index: number): CSSProperties {
  return { '--series-color': `var(--series-${index % 8})` }
}

export function stageName(settings: EntitySettings, stage: string, t: TFunc, locale: Locale) {
  const title = localizedTitle(settings.stages.find(({ name }) => name === stage)?.title, locale)
  if (title) return title
  if (settings.defaultStages) {
    if (stage === 'queued') return t('panels.queued')
    if (stage === 'running') return t('panels.running')
  }
  return stage
}

export function stageColor(settings: EntitySettings, stage: string) {
  return colorStyle(settings.stages.findIndex(({ name }) => name === stage))
}

export function usePagination(count: number, size = 40) {
  const [chosen, choose] = useState(0)
  const last = Math.max(0, Math.ceil(count / size) - 1)
  const page = Math.min(last, chosen)
  const offset = page * size
  return { page, last, choose, offset, until: Math.min(offset + size, count), count }
}

export function Pagination({ page, last, choose, offset, until, count }: ReturnType<typeof usePagination>) {
  const t = useT()
  const { number } = useFormats()
  if (!last) return null
  return <div class="pagination">
    <span class="muted">{t('panels.rowRange', {
      start: number.format(offset + 1), end: number.format(until), count: number.format(count),
    })}</span>
    <button type="button" disabled={!page} onClick={() => choose(page - 1)}>{t('panels.previous')}</button>
    <button type="button" disabled={page === last} onClick={() => choose(page + 1)}>{t('panels.next')}</button>
  </div>
}
