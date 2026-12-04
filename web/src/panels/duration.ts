import { bars, el, empty, heading, jobs, type Panel } from '../view'

const limits = [1_000, 5_000, 10_000, 30_000, 60_000, Infinity]
const labels = ['<1s', '1–5s', '5–10s', '10–30s', '30–60s', '≥60s']

export function distribution(ms: number[]): number[] {
  const result = limits.map(() => 0)
  for (const duration of ms) result[limits.findIndex((limit) => duration < limit)]++
  return result
}

export default {
  order: 40,
  mount(container) {
    const body = el('div')
    container.append(heading('Duration distribution'), body)
    return (events, view) => {
      const values = jobs(events, view.settings).durations.filter(({ at }) => at >= view.start && at <= view.end)
      if (!values.length) { body.replaceChildren(empty('No completed jobs in this window.')); return }
      const counts = distribution(values.map(({ ms }) => ms))
      const axis = el('div', undefined, 'axis axis-centered')
      axis.append(...labels.map((name) => el('span', name)))
      body.replaceChildren(bars(counts, labels, '108px'), axis)
    }
  },
} satisfies Panel
