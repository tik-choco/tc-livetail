import type { Event } from '../protocol'
import { bars, el, heading, inWindow, number, time, type Panel, type View } from '../view'

export function buckets(events: readonly Event[], view: View, count: number): number[] {
  const values = Array<number>(count).fill(0)
  const width = Math.max(1, (view.end - view.start) / count)
  for (const event of inWindow(events, view)) {
    values[Math.min(count - 1, Math.floor((event.at - view.start) / width))]++
  }
  return values
}

export default {
  order: 10,
  wide: true,
  mount(container) {
    const top = el('div', undefined, 'panel-top')
    const total = el('span', undefined, 'muted')
    top.append(heading('Event activity'), total)
    const axis = el('div', undefined, 'axis-y')
    const grid = el('div', undefined, 'activity-grid')
    const plot = el('div')
    const labels = el('div', undefined, 'axis')
    grid.append(axis, plot, labels)
    container.append(top, grid)
    return (events, view) => {
      const values = buckets(events, view, 60)
      const max = Math.max(1, ...values)
      const range = view.end - view.start
      const names = values.map((_, i) => time.format(view.start + range * i / values.length))
      total.textContent = `${number.format(values.reduce((sum, count) => sum + count, 0))} events`
      axis.replaceChildren(...[1, 0.75, 0.5, 0.25, 0].map((part) => el('span', String(Math.round(max * part)))))
      plot.replaceChildren(bars(values, names, '112px'))
      labels.replaceChildren(...Array.from({ length: 7 }, (_, i) => el('span', time.format(view.start + range * i / 6))))
    }
  },
} satisfies Panel
