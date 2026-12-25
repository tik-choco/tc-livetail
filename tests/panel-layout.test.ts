import { expect, test } from 'vitest'
import { computeLayout, defaultLayout, dropTarget, improveLayout, improvePanelIds, movePanel, neighbor, orgLayout, orgPanelIds, panelIds, parseLayout, planLayout, planPanelIds, resizeRatio, reviewLayout, reviewPanelIds, setRatio, type LayoutNode, type PanelId } from '../src/workbench/panelLayout'

const { tree } = defaultLayout
const boxes = (node: LayoutNode, ids: readonly PanelId[] = panelIds, area?: { w: number; h: number }) => computeLayout(node, new Set(ids), area).boxes

test('tiles the area exactly, whichever panels are open', () => {
  for (const ids of [panelIds, ['tasks', 'main'], ['main', 'host', 'chat'], ['detail']] as const) {
    const placed = Object.values(boxes(tree, ids, { w: 1340, h: 690 }))
    expect(placed).toHaveLength(ids.length)
    expect(placed.reduce((sum, { w, h }) => sum + w * h, 0)).toBeCloseTo(1)
  }
  expect(computeLayout(tree, new Set())).toEqual({ boxes: {}, sashes: [] })
})

test('moves a panel beside another or swaps the two', () => {
  const left = boxes(movePanel(tree, 'chat', { at: 'main', action: 'left' }))
  expect(left.chat!.x + left.chat!.w).toBeCloseTo(left.main!.x)
  expect(left.chat!.w).toBeCloseTo(left.main!.w)
  const below = boxes(movePanel(tree, 'tasks', { at: 'main', action: 'bottom' }))
  expect(below.tasks!.y).toBeCloseTo(below.main!.y + below.main!.h)
  const before = boxes(tree)
  const swapped = boxes(movePanel(tree, 'tasks', { at: 'host', action: 'swap' }))
  expect(swapped.tasks).toEqual(before.host)
  expect(swapped.host).toEqual(before.tasks)
  expect(movePanel(tree, 'main', { at: 'main', action: 'left' })).toBe(tree)
})

test('a hidden panel keeps its place while others move', () => {
  const moved = movePanel(tree, 'quota', { at: 'main', action: 'top' })
  const { detail, chat } = boxes(moved)
  expect(detail!.x).toBeCloseTo(.72)
  expect(chat!.y).toBeCloseTo(.46)
})

test('keeps panels at a usable size and shares the space when it runs out', () => {
  const area = { w: 1340, h: 690 }
  const { tasks } = boxes(setRatio(tree, 'aa', .05), panelIds, area)
  expect(tasks!.w * area.w).toBeCloseTo(244)
  for (const { w, h } of Object.values(boxes(tree, panelIds, { w: 400, h: 200 }))) {
    expect(w).toBeGreaterThan(0)
    expect(h).toBeGreaterThan(0)
  }
  const [root] = computeLayout(tree, new Set(panelIds), area).sashes
  expect(resizeRatio(root, .99)).toBe(root.max)
  expect(resizeRatio(root, .497, .01)).toBe(.5)
})

test('finds drop targets and neighbors', () => {
  const placed = boxes(tree)
  const { x, y, w, h } = placed.main!
  const at = (u: number, v: number) => dropTarget(placed, 'tasks', x + w * u, y + h * v)?.action
  expect([at(.5, .5), at(.1, .5), at(.9, .5), at(.5, .1), at(.5, .9)]).toEqual(['swap', 'left', 'right', 'top', 'bottom'])
  expect(dropTarget(placed, 'main', x + w / 2, y + h / 2)).toBeUndefined()
  expect(dropTarget(placed, 'tasks', 1.1, .5)).toBeUndefined()
  expect(neighbor(placed, 'tasks', 'right')).toBe('main')
  expect(neighbor(placed, 'tasks', 'left')).toBeUndefined()
  expect(neighbor(placed, 'chat', 'top')).toBe('detail')
})

test('restores a saved layout and falls back when it is damaged', () => {
  const saved = { tree: movePanel(tree, 'chat', { at: 'tasks', action: 'top' }), closed: ['host'], docked: true }
  expect(parseLayout(JSON.stringify(saved))).toEqual(saved)
  for (const raw of [null, '{', '{"tree":{"id":"main"}}', JSON.stringify({ tree: { dir: 'row', ratio: .5, a: tree, b: tree } }),
    JSON.stringify({ tree: { ...tree, ratio: 4 } })]) expect(parseLayout(raw)).toBe(defaultLayout)
})

test('the layout of every screen holds each of its panels once', () => {
  for (const [start, ids] of [[planLayout, planPanelIds], [reviewLayout, reviewPanelIds], [orgLayout, orgPanelIds], [improveLayout, improvePanelIds]] as const) {
    expect(Object.keys(boxes(start.tree, ids)).sort()).toEqual([...ids].sort())
    expect(parseLayout(JSON.stringify(start), ids, defaultLayout)).toEqual(start)
  }
})
