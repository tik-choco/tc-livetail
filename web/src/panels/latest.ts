import type { Event } from '../protocol'
import { el, eventType, heading, inWindow, type Panel, type View } from '../view'

export function matches(event: Event, type: string, query: string): boolean {
  const term = query.trim().toLowerCase()
  if (term.startsWith('type:')) return type.toLowerCase() === term.slice(5).trim()
  return !term || type.toLowerCase().includes(term) || JSON.stringify(event.data).toLowerCase().includes(term)
}

export default {
  order: 60,
  wide: true,
  mount(container) {
    container.classList.add('latest')
    const top = el('div', undefined, 'panel-top')
    const filter = el('input')
    filter.type = 'search'
    filter.placeholder = 'Filter events (e.g. type:failed)'
    filter.setAttribute('aria-label', 'Filter events')
    top.append(heading('Latest events'), filter)
    const scroll = el('div', undefined, 'table-scroll')
    const table = el('table')
    const row = table.createTHead().insertRow()
    for (const title of ['Time', 'Type', 'Event']) {
      const th = el('th', title)
      th.scope = 'col'
      row.append(th)
    }
    const body = table.createTBody()
    scroll.append(table)
    container.append(top, scroll)
    let events: readonly Event[] = []
    let view: View | undefined
    const draw = () => {
      if (!view) return
      const { settings } = view
      const shown = inWindow(events, view)
        .sort((a, b) => b.at - a.at)
        .filter((event) => matches(event, eventType(event, settings), filter.value)).slice(0, 75)
      body.replaceChildren()
      for (const event of shown) {
        const type = eventType(event, settings)
        const row = body.insertRow()
        const stamp = new Date(event.at).toISOString().replace('T', ' ').replace('Z', ' UTC')
        row.insertCell().append(el('time', stamp))
        row.insertCell().append(el('span', type, type === settings.failures.type ? 'type failure' : 'type'))
        row.insertCell().append(el('code', JSON.stringify(event.data)))
      }
      if (!shown.length) {
        const cell = body.insertRow().insertCell()
        cell.colSpan = 3
        cell.textContent = 'No matching events.'
      }
    }
    filter.addEventListener('input', draw)
    return (next, settings) => {
      events = next
      view = settings
      draw()
    }
  },
} satisfies Panel
