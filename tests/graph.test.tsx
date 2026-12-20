import { render } from 'preact'
import { afterEach, expect, test } from 'vitest'
import { Graph } from '../src/panels/graph'
import { EntityModel, type TimedEvent } from '../src/entities'
import { EventSeries } from '../src/event-series'
import { LocaleProvider } from '../src/lib/i18n'
import { localizedTitle, settingsFrom } from '../src/view'

afterEach(() => {
  render(null, document.body)
  localStorage.clear()
})

test('parses stage titles and graph defaults, limits and nested grouping fields', () => {
  const { entity, panels } = settingsFrom({
    entity: {
      fields: ['project'],
      stages: [
        { name: 'queued', on: ['queue'], title: { en: 'Waiting', ja: '待機中', zh: '等待中' } },
        { name: 'running', on: ['run'], title: 'Executing' },
        { name: 'review', on: ['review'], title: { en: '', ja: 1 } },
      ],
    },
    panels: [
      { kind: 'graph' },
      { kind: 'graph', groupBy: 'meta.repo', recent: 50 },
      { kind: 'graph', groupBy: 'meta..repo', recent: 51 },
      { kind: 'graph', groupBy: 'repo', recent: 1 },
    ],
  })
  expect(panels).toMatchObject([
    { groupBy: 'project', recent: 8 }, { groupBy: 'meta.repo', recent: 50 },
    { groupBy: 'project', recent: 8 }, { groupBy: 'repo', recent: 1 },
  ])
  expect(settingsFrom({ panels: [{ kind: 'graph' }] }).panels[0]).toMatchObject({ groupBy: 'repo' })
  expect(localizedTitle(entity.stages[0].title, 'ja')).toBe('待機中')
  expect(localizedTitle(entity.stages[1].title, 'zh')).toBe('Executing')
  expect(entity.stages[2].title).toBeUndefined()
})

test('renders sorted open chains, stale and collapsed stages, and the latest closed outcome', () => {
  localStorage.setItem('tc-livetail:locale', 'ja')
  const settings = settingsFrom({
    entity: {
      stages: [{ name: 'run', on: ['started'], title: { ja: '実行中' } }, { name: 'check', on: ['check'], title: 'Check' }],
      actor: ['model'],
      measures: { input: 'tokens.in', output: 'tokens.out', cost: 'cost' },
      staleAfterMinutes: 1,
    },
    panels: [{ kind: 'graph', groupBy: 'meta.repo', recent: 1 }],
  })
  const spec = settings.panels[0]
  if (spec.kind !== 'graph') throw new Error('Expected a graph')
  const model = new EntityModel(settings)
  const id = 'b5151702c106b9450685b347d893b08d7c9db03d139feee38'
  const event = (id: string, type: string, at: number, data = {}) => ({
    at, event: { at, data: { id, type, ...data } },
  })
  model.append([
    ...Array.from({ length: 8 }, (_, i) => event(id, i % 2 ? 'check' : 'started', 1_000 * (i + 1), i ? {} : {
      meta: { repo: 'owner/area/project' }, model: 'model-a', tokens: { in: 24_000, out: 560 }, cost: 0.12,
    })),
    event('new', 'started', 70_000, { title: 'New job' }),
    event('earlier-close', 'started', 2_000), event('earlier-close', 'finished', 3_000),
    event('last-close', 'started', 4_000), event('last-close', 'failed', 12_000),
  ])
  let inspected: string | undefined
  render(<LocaleProvider><Graph spec={spec} frame={{
    settings, model, open: [...model.open].reverse(), start: 0, end: 75_000,
    visible: [], series: new EventSeries<TimedEvent>((event) => event.at), incoming: new Set(),
  }} inspect={(entity) => { inspected = entity.id }} /></LocaleProvider>, document.body)
  const rows = [...document.querySelectorAll('.graph-row')]
  expect(rows.map((row) => row.querySelector('[data-inspect]')?.textContent)).toEqual([id, 'New job', 'last-close'])
  expect([...document.querySelectorAll('.graph-branch')].map((group) => group.querySelectorAll('.graph-row').length)).toEqual([1, 2])
  expect(document.querySelector('.graph-counts')?.textContent).toContain('実行中 1')
  expect(rows[0].closest('.graph-branch')?.querySelector('.graph-group')?.textContent).toBe('project')
  expect(rows[0].closest('.graph-branch')?.querySelector('.graph-group')?.getAttribute('title')).toBe('owner/area/project')
  expect(rows[0].querySelector('[data-inspect] span')?.getAttribute('title')).toBe(id)
  expect(rows[0].querySelector('.actor-chip')?.textContent).toBe('model-a')
  expect(rows[0].querySelector('.graph-metrics')?.textContent).toMatch(/input .*output 560cost 0\.12/)
  expect(rows[0].querySelectorAll('.graph-stage')).toHaveLength(6)
  expect(rows[0].querySelector('.graph-skipped')?.textContent).toBe('+2')
  expect(rows[0].querySelector('.graph-current.possibly-stuck .stale-badge')).not.toBeNull()
  expect(rows[0].querySelector('.graph-stage-time')?.textContent).toBe('1s')
  expect(rows[2].classList.contains('graph-closed')).toBe(true)
  expect(rows[2].querySelector('.graph-outcome')?.textContent).toBe('失敗')
  expect(rows[2].querySelector('.graph-current')).toBeNull()
  rows[0].querySelector<HTMLButtonElement>('button[data-inspect]')!.click()
  expect(inspected).toBe(id)
})
