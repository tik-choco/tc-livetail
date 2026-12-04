import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Panel } from '../components/Panel'
import { useFormats, useT } from '../lib/i18n'
import { reducedMotion } from '../motion'
import type { Event } from '../protocol'
import { eventType, type PanelFrame } from '../view'

export function matches(event: Event, type: string, query: string): boolean {
  const term = query.trim().toLowerCase()
  if (term.startsWith('type:')) return type.toLowerCase() === term.slice(5).trim()
  return !term || type.toLowerCase().includes(term) || JSON.stringify(event.data).toLowerCase().includes(term)
}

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

function EventRow({ event, type, failure, incoming }: {
  event: Event
  type: string
  failure: boolean
  incoming: boolean
}) {
  const ref = useRef<HTMLTableRowElement>(null)
  const animateOnMount = useRef(incoming)
  const { dateTime } = useFormats()
  const data = useMemo(() => JSON.stringify(event.data), [event])

  useLayoutEffect(() => {
    const row = ref.current
    if (!row?.animate || !animateOnMount.current || document.hidden) return
    const scroll = row.closest('.table-scroll')
    const clip = scroll?.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    const header = scroll?.querySelector('thead')?.getBoundingClientRect().height ?? 0
    if (!clip || rect.bottom <= Math.max(clip.top + header, 0)
      || rect.top >= Math.min(clip.bottom, document.documentElement.clientHeight)) return
    const animation = row.animate([
      reducedMotion() ? { opacity: 0 } : { opacity: 0, transform: 'translateY(-5px)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' })
    return () => animation.cancel()
  }, [])

  return <tr ref={ref}>
    <td><time dateTime={new Date(event.at).toISOString()}>{dateTime.format(event.at)}</time></td>
    <td><span class={failure ? 'type failure' : 'type'}>{type}</span></td>
    <td><code>{data}</code></td>
  </tr>
}

export default function Latest({ visible, settings, incoming }: PanelFrame) {
  const t = useT()
  const [query, setQuery] = useState('')
  const events = useMemo(() => [...visible].sort((a, b) => b.at - a.at), [visible])
  const rows = []
  const fallback = t('panels.unspecified')
  for (const event of events) {
    const type = eventType(event, settings, fallback)
    if (matches(event, type, query)) rows.push(
      <EventRow key={eventKey(event)} event={event} type={type} failure={type === settings.failures.type} incoming={incoming.has(event)} />,
    )
    if (rows.length === 75) break
  }
  return <Panel wide className="latest">
    <div class="panel-top">
      <h2>{t('panels.latestEvents')}</h2>
      <input type="search" value={query} aria-label={t('panels.filterEvents')} placeholder={t('panels.filterExample')}
        onInput={(event) => setQuery(event.currentTarget.value)} />
    </div>
    <div class="table-scroll">
      <table>
        <thead><tr>
          <th scope="col">{t('panels.time')}</th><th scope="col">{t('panels.type')}</th><th scope="col">{t('panels.event')}</th>
        </tr></thead>
        <tbody>{rows.length > 0 ? rows : <tr><td colSpan={3}>{t('panels.noMatchingEvents')}</td></tr>}</tbody>
      </table>
    </div>
  </Panel>
}
