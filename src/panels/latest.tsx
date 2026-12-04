import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Panel } from '../components/Panel'
import { JsonText, Value } from '../components/Value'
import type { PanelFrame } from '../components/Dashboard'
import type { Entity, TimedEvent } from '../entities'
import { useFormats, useT } from '../lib/i18n'
import { motionTiming, reducedMotion } from '../motion'
import type { Event } from '../protocol'
import { eventValue, matchesFilter, valueLabel, type PanelSpec, type Settings } from '../view'
import { httpLink } from '../links'
import { columnName, EntityButton, inspectRow, usePanelTitle, type InspectEntity } from './shared'

const eventKeys = new WeakMap<Event, number>()
let lastKey = 0

function eventKey(event: Event) {
  let key = eventKeys.get(event)
  if (key === undefined) {
    key = ++lastKey
    eventKeys.set(event, key)
  }
  return key
}

function EventRow({ item: { event, at }, type, settings, columns, incoming, entity, inspect }: {
  item: TimedEvent
  type: string
  settings: Settings
  columns: string[]
  incoming: boolean
  entity?: Entity
  inspect: InspectEntity
}) {
  const ref = useRef<HTMLTableRowElement>(null)
  const animateOnMount = useRef(incoming)
  const { dateTime } = useFormats()
  const data = useMemo(() => columns.includes('data') ? JSON.stringify(event.data) : undefined, [event, columns])

  useLayoutEffect(() => {
    const row = ref.current
    if (!row?.animate || !animateOnMount.current || document.hidden || reducedMotion()) return
    const scroll = row.closest('.table-scroll')
    const clip = scroll?.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    const header = scroll?.querySelector('thead')?.getBoundingClientRect().height ?? 0
    if (!clip || rect.bottom <= Math.max(clip.top + header, 0)
      || rect.top >= Math.min(clip.bottom, document.documentElement.clientHeight)) return
    const animation = row.animate([
      { opacity: 0, transform: 'translateY(-5px)' }, { opacity: 1, transform: 'none' },
    ], motionTiming(row))
    return () => animation.cancel()
  }, [])

  const primary = columns.includes('type') ? 'type' : columns[0]
  return <tr ref={ref} class={entity ? 'linked-event' : undefined} onClick={entity ? inspectRow : undefined}>{columns.map((field) => {
    let content
    if (field === 'at') content = <time dateTime={new Date(at).toISOString()}>{dateTime.format(at)}</time>
    else if (field === 'type') content = <Value value={type} className={settings.entity.done.get(type) === 'failed' ? 'type failure' : 'type'} />
    else if (field === 'data') content = <code class="cell-text event-data" title={data}><JsonText text={data!} /></code>
    else content = <Value className="cell-text" value={valueLabel(eventValue(event, field, settings))} />
    if (entity && field === primary) {
      content = field === 'type' && !httpLink(type)
        ? <EntityButton entity={entity} inspect={inspect} displayLabel={type}>{content}</EntityButton>
        : <>{content}<EntityButton entity={entity} inspect={inspect} /></>
    }
    return <td key={field} class={field === 'type' ? 'event-type' : undefined}>{content}</td>
  })}</tr>
}

export default function Latest({ frame, spec, inspect }: { frame: PanelFrame; spec: PanelSpec<'latest'>; inspect: InspectEntity }) {
  const { settings, visible, incoming, model } = frame
  const t = useT()
  const title = usePanelTitle(spec, 'panels.latestEvents')
  const [query, setQuery] = useState('')
  const fallback = t('panels.unspecified')
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase()
    const result: { item: TimedEvent; type: string }[] = []
    for (let i = visible.length - 1; i >= 0 && result.length < 75; i--) {
      const item = visible[i]
      if (!matchesFilter(item.event, spec.filter, settings)) continue
      const type = valueLabel(eventValue(item.event, 'type', settings)) ?? fallback
      if (term.startsWith('type:') ? type.toLowerCase() === term.slice(5).trim()
        : !term || type.toLowerCase().includes(term) || JSON.stringify(item.event.data).toLowerCase().includes(term)) {
        result.push({ item, type })
      }
    }
    return result
  }, [visible, settings, spec.filter, query, fallback])

  return <Panel wide className="latest">
    <div class="panel-top">
      <h2><Value value={title} /></h2>
      <input type="search" value={query} aria-label={t('panels.filterEvents')} placeholder={t('panels.filterExample')}
        onInput={(event) => setQuery(event.currentTarget.value)} />
    </div>
    <div class="table-scroll" role="region" aria-label={title} tabIndex={0}>
      <table>
        <thead><tr>{spec.columns.map((field) => <th key={field} scope="col">{columnName(field, t)}</th>)}</tr></thead>
        <tbody>{rows.length ? rows.map(({ item, type }) =>
          <EventRow key={eventKey(item.event)} item={item} type={type} settings={settings} columns={spec.columns}
            incoming={incoming.has(item.event)} entity={model.entityForEvent(item.event)} inspect={inspect} />,
        ) : <tr><td colSpan={spec.columns.length}>{t('panels.noMatchingEvents')}</td></tr>}</tbody>
      </table>
    </div>
  </Panel>
}
