import type { CSSProperties } from 'preact/compat'
import { useState } from 'preact/hooks'
import { localizedTitle, type EntitySettings, type PanelSpec } from '../view'
import { useFormats, useLocale, useT } from '../lib/i18n'
import type { Key } from '../lib/i18n/types'
import type { TFunc } from '../lib/i18n/messages'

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
    default: return field
  }
}

export function colorStyle(index: number): CSSProperties {
  return { '--series-color': `var(--series-${index % 8})` }
}

export function stageName(settings: EntitySettings, stage: string, t: TFunc) {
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
