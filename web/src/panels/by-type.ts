import { atPath, colors, el, empty, eventType, heading, inWindow, label, number, topCounts, type Panel } from '../view'

export default {
  order: 20,
  mount(container) {
    const body = el('div')
    container.append(heading('Events by type'), body)
    return (events, view) => {
      const visible = inWindow(events, view)
      if (!visible.length) { body.replaceChildren(empty()); return }
      const counts = topCounts(visible.map((event) =>
        [eventType(event, view.settings), ...view.settings.groupBy.map((path) => label(atPath(event.data, path)))].join(' / '),
      ))
      const groups = counts.slice(0, 5)
      if (counts.length > 5) groups.push(['Other', counts.slice(5).reduce((sum, item) => sum + item[1], 0)])
      const layout = el('div', undefined, 'donut-layout')
      const donut = el('div', undefined, 'donut')
      const center = el('div', undefined, 'donut-center')
      center.append(el('strong', number.format(visible.length)), el('span', 'events'))
      donut.append(center)
      let position = 0
      donut.style.background = `conic-gradient(${groups.map(([, count], i) => {
        const start = position
        position += count / visible.length * 100
        return `${colors[i]} ${start}% ${position}%`
      }).join(', ')})`
      const list = el('ul', undefined, 'legend')
      groups.forEach(([name, count], index) => {
        const item = el('li')
        const swatch = el('span', undefined, 'swatch')
        swatch.style.backgroundColor = colors[index]
        const title = el('span', name, 'ellipsis')
        title.title = name
        item.append(swatch, title, el('strong', number.format(count)))
        list.append(item)
      })
      layout.append(donut, list)
      body.replaceChildren(layout)
    }
  },
} satisfies Panel
