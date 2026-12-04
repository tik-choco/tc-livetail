import type { Event } from '../protocol'
import { atPath, el, empty, eventType, heading, inWindow, label, number, topCounts, type Panel, type View } from '../view'

export function failures(events: readonly Event[], view: View): [string, number][] {
  return topCounts(inWindow(events, view)
    .filter((event) => eventType(event, view.settings) === view.settings.failures.type)
    .map((event) => label(atPath(event.data, view.settings.failures.path))))
}

export default {
  order: 50,
  mount(container) {
    const body = el('div')
    container.append(heading('Failure categories'), body)
    return (events, view) => {
      const groups = failures(events, view)
      if (!groups.length) { body.replaceChildren(empty('No failures in this window.')); return }
      const total = groups.reduce((sum, [, count]) => sum + count, 0)
      const list = el('ul', undefined, 'failure-list')
      for (const [name, count] of groups.slice(0, 5)) {
        const row = el('li')
        const title = el('span', name, 'ellipsis')
        title.title = name
        const meter = el('progress')
        meter.max = total
        meter.value = count
        meter.setAttribute('aria-label', name)
        row.append(title, meter, el('strong', number.format(count)))
        list.append(row)
      }
      body.replaceChildren(el('p', `${number.format(total)} failed events`, 'muted'), list)
    }
  },
} satisfies Panel
