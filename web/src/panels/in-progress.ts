import { el, eventType, heading, inWindow, jobs, number, type Panel } from '../view'

export default {
  order: 30,
  mount(container) {
    const count = el('strong', '0', 'metric')
    const line = el('div', undefined, 'metric-line')
    line.append(count, el('span', 'jobs in progress'))
    const rows = el('dl', undefined, 'stats')
    container.append(heading('In progress'), line, rows)
    return (events, view) => {
      const { settings } = view
      count.textContent = number.format(jobs(events, settings).active)
      const types = inWindow(events, view).map((event) => eventType(event, settings))
      rows.replaceChildren(...[
        ['Started', types.filter((type) => type === settings.duration.start).length],
        ['Completed', types.filter((type) => settings.duration.end.includes(type)).length],
      ].map(([title, value]) => {
        const row = el('div')
        row.append(el('dt', String(title)), el('dd', number.format(Number(value))))
        return row
      }))
    }
  },
} satisfies Panel
