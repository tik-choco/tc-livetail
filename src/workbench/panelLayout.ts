// Panels tile every screen as a binary tree of splits, after the window layout of tc-note.
export const panelIds = ['tasks', 'main', 'quota', 'host', 'detail', 'chat'] as const
export const schedulePanelIds = ['projects', 'proposals', 'jobs'] as const
export const planPanelIds = ['asks', 'roadmap', 'objectives', 'definitions', 'discussion'] as const
export const reviewPanelIds = ['apps', 'preview', 'tests', 'feedback'] as const
export const orgPanelIds = ['roles', 'tools', 'models', 'guru', 'run'] as const
export const improvePanelIds = ['overview', 'problems', 'issue', 'consult'] as const
export type PanelId = typeof panelIds[number] | typeof schedulePanelIds[number] | typeof planPanelIds[number]
  | typeof reviewPanelIds[number] | typeof orgPanelIds[number] | typeof improvePanelIds[number]
export type Side = 'left' | 'right' | 'top' | 'bottom'
type Direction = 'row' | 'col'
export type LayoutNode = { id: PanelId } | { dir: Direction; ratio: number; a: LayoutNode; b: LayoutNode }
export type Box = { x: number; y: number; w: number; h: number }
export type Size = { w: number; h: number }
export type Sash = { path: string; dir: Direction; box: Box; ratio: number; min: number; max: number }
export type Drop = { at: PanelId; action: 'swap' | Side; box: Box }
/** Every panel keeps its place in the tree, so one that is hidden comes back where it was. */
export type PanelLayout = {
  tree: LayoutNode; closed: readonly PanelId[]
  /** The chat floats over the panels unless it is docked among them. */
  docked?: boolean
}
export type Boxes = Partial<Record<PanelId, Box>>

export const defaultLayout: PanelLayout = {
  tree: {
    dir: 'row', ratio: .72,
    a: {
      dir: 'col', ratio: .83,
      a: { dir: 'row', ratio: .21, a: { id: 'tasks' }, b: { id: 'main' } },
      b: { dir: 'row', ratio: .32, a: { id: 'quota' }, b: { id: 'host' } },
    },
    b: { dir: 'col', ratio: .46, a: { id: 'detail' }, b: { id: 'chat' } },
  },
  closed: [],
}
const row = (ratio: number, a: LayoutNode, b: LayoutNode): LayoutNode => ({ dir: 'row', ratio, a, b })
const col = (ratio: number, a: LayoutNode, b: LayoutNode): LayoutNode => ({ dir: 'col', ratio, a, b })
/** The plan docks its chat from the start, beside everything else. */
export const planLayout: PanelLayout = {
  tree: row(.66,
    col(.32, { id: 'asks' }, col(.45, { id: 'roadmap' }, row(.62, { id: 'objectives' }, { id: 'definitions' }))),
    { id: 'discussion' }),
  closed: [], docked: true,
}
export const reviewLayout: PanelLayout = {
  tree: row(.2, { id: 'apps' }, row(.68, col(.64, { id: 'preview' }, { id: 'tests' }), { id: 'feedback' })),
  closed: [],
}
export const orgLayout: PanelLayout = {
  tree: col(.6, row(.52, { id: 'roles' }, row(.55, { id: 'tools' }, { id: 'models' })), row(.52, { id: 'guru' }, { id: 'run' })),
  closed: [],
}
export const improveLayout: PanelLayout = {
  tree: col(.45, { id: 'overview' }, row(.24, { id: 'problems' }, row(.66, { id: 'issue' }, { id: 'consult' }))),
  closed: [],
}
/** Projects and proposals start 200 and 560 pixels wide, and the jobs take the rest. */
export function scheduleLayout(width: number): PanelLayout {
  return {
    tree: {
      dir: 'row', ratio: clamp(214 / (width + 14), minRatio, 1 - minRatio), a: { id: 'projects' },
      b: { dir: 'row', ratio: clamp(574 / Math.max(1, width - 200), minRatio, 1 - minRatio), a: { id: 'proposals' }, b: { id: 'jobs' } },
    },
    closed: [],
  }
}

const minSizes: Record<PanelId, Size> = {
  tasks: { w: 244, h: 200 }, main: { w: 334, h: 234 }, quota: { w: 264, h: 146 },
  host: { w: 294, h: 160 }, detail: { w: 294, h: 174 }, chat: { w: 294, h: 274 },
  projects: { w: 174, h: 200 }, proposals: { w: 434, h: 200 }, jobs: { w: 534, h: 200 },
  asks: { w: 294, h: 174 }, roadmap: { w: 414, h: 174 }, objectives: { w: 254, h: 174 }, definitions: { w: 234, h: 134 }, discussion: { w: 314, h: 334 },
  apps: { w: 194, h: 174 }, preview: { w: 314, h: 234 }, tests: { w: 294, h: 114 }, feedback: { w: 294, h: 234 },
  roles: { w: 314, h: 174 }, tools: { w: 254, h: 174 }, models: { w: 214, h: 174 }, guru: { w: 254, h: 134 }, run: { w: 234, h: 134 },
  overview: { w: 334, h: 174 }, problems: { w: 214, h: 174 }, issue: { w: 314, h: 174 }, consult: { w: 234, h: 174 },
}
const minRatio = .05
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function mapLeaves(node: LayoutNode, map: (id: PanelId) => LayoutNode): LayoutNode {
  return 'id' in node ? map(node.id) : { ...node, a: mapLeaves(node.a, map), b: mapLeaves(node.b, map) }
}

function remove(node: LayoutNode, id: PanelId): LayoutNode | undefined {
  if ('id' in node) return node.id === id ? undefined : node
  const a = remove(node.a, id)
  const b = remove(node.b, id)
  return a && b ? { ...node, a, b } : a ?? b
}

export function movePanel(tree: LayoutNode, id: PanelId, { at, action }: Pick<Drop, 'at' | 'action'>): LayoutNode {
  if (id === at) return tree
  if (action === 'swap') return mapLeaves(tree, (leaf) => ({ id: leaf === id ? at : leaf === at ? id : leaf }))
  const rest = remove(tree, id)
  if (!rest) return tree
  const first = action === 'left' || action === 'top'
  return mapLeaves(rest, (leaf) => leaf !== at ? { id: leaf } : {
    dir: action === 'left' || action === 'right' ? 'row' : 'col', ratio: .5,
    a: { id: first ? id : at }, b: { id: first ? at : id },
  })
}

export function setRatio(node: LayoutNode, path: string, ratio: number): LayoutNode {
  if ('id' in node) return node
  if (!path) return { ...node, ratio: clamp(ratio, minRatio, 1 - minRatio) }
  const step = path[0] === 'a' ? 'a' : 'b'
  return { ...node, [step]: setRatio(node[step], path.slice(1), ratio) }
}

function minSize(node: LayoutNode, visible: ReadonlySet<PanelId>): Size | undefined {
  if ('id' in node) return visible.has(node.id) ? minSizes[node.id] : undefined
  const a = minSize(node.a, visible)
  const b = minSize(node.b, visible)
  if (!a || !b) return a ?? b
  return node.dir === 'row' ? { w: a.w + b.w, h: Math.max(a.h, b.h) } : { w: Math.max(a.w, b.w), h: a.h + b.h }
}

/** Boxes and dividers as fractions of the area. Its size in pixels, once known, keeps panels usable. */
export function computeLayout(tree: LayoutNode, visible: ReadonlySet<PanelId>, area?: Size) {
  const boxes: Boxes = {}
  const sashes: Sash[] = []
  function visit(node: LayoutNode, box: Box, path: string) {
    if ('id' in node) {
      if (visible.has(node.id)) boxes[node.id] = box
      return
    }
    const a = minSize(node.a, visible)
    const b = minSize(node.b, visible)
    if (!a || !b) {
      visit(a ? node.a : node.b, box, path + (a ? 'a' : 'b'))
      return
    }
    const axis = node.dir === 'row' ? 'w' : 'h'
    const length = area ? box[axis] * area[axis] : 0
    let min = length ? Math.max(minRatio, a[axis] / length) : minRatio
    let max = length ? Math.min(1 - minRatio, 1 - b[axis] / length) : 1 - minRatio
    // Without room for both minimums, share the space in proportion to them.
    if (min > max) min = max = a[axis] / (a[axis] + b[axis])
    const ratio = clamp(node.ratio, min, max)
    sashes.push({ path, dir: node.dir, box, ratio, min, max })
    const size = box[axis] * ratio
    visit(node.a, { ...box, [axis]: size }, path + 'a')
    visit(node.b, axis === 'w' ? { ...box, x: box.x + size, w: box.w - size } : { ...box, y: box.y + size, h: box.h - size }, path + 'b')
  }
  visit(tree, { x: 0, y: 0, w: 1, h: 1 }, '')
  return { boxes, sashes }
}

export function resizeRatio({ min, max }: Sash, ratio: number, tolerance = 0) {
  const snap = [1 / 3, 1 / 2, 2 / 3].find((value) => Math.abs(value - ratio) <= tolerance)
  return clamp(snap ?? ratio, min, max)
}

export function dropTarget(boxes: Boxes, dragged: PanelId, x: number, y: number): Drop | undefined {
  for (const [at, box] of Object.entries(boxes) as [PanelId, Box][]) {
    const u = (x - box.x) / box.w
    const v = (y - box.y) / box.h
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) continue
    if (at === dragged) return
    const nearest = Math.min(u, 1 - u, v, 1 - v)
    if (nearest >= .25) return { at, action: 'swap', box }
    const w = box.w / 2
    const h = box.h / 2
    if (nearest === u) return { at, action: 'left', box: { ...box, w } }
    if (nearest === 1 - u) return { at, action: 'right', box: { ...box, x: box.x + w, w } }
    if (nearest === v) return { at, action: 'top', box: { ...box, h } }
    return { at, action: 'bottom', box: { ...box, y: box.y + h, h } }
  }
}

export function neighbor(boxes: Boxes, id: PanelId, side: Side): PanelId | undefined {
  const from = boxes[id]
  if (!from) return
  const [axis, length, cross, breadth] = side === 'left' || side === 'right' ? ['x', 'w', 'y', 'h'] as const : ['y', 'h', 'x', 'w'] as const
  const forward = side === 'right' || side === 'bottom'
  const middle = (box: Box) => box[cross] + box[breadth] / 2
  return (Object.entries(boxes) as [PanelId, Box][]).flatMap(([other, to]) => {
    if (other === id) return []
    const gap = forward ? to[axis] - from[axis] - from[length] : from[axis] - to[axis] - to[length]
    const overlap = Math.min(from[cross] + from[breadth], to[cross] + to[breadth]) - Math.max(from[cross], to[cross])
    return gap < -1e-6 || overlap < 1e-6 ? [] : [{ other, gap, offset: Math.abs(middle(from) - middle(to)) }]
  }).sort((a, b) => Math.abs(a.gap - b.gap) > 1e-6 ? a.gap - b.gap : a.offset - b.offset)[0]?.other
}

export function parseLayout(raw: string | null, ids: readonly PanelId[] = panelIds, initial = defaultLayout): PanelLayout {
  const seen = new Set<PanelId>()
  const isId = (value: unknown): value is PanelId => ids.some((id) => id === value)
  function parse(value: unknown, depth = 0): LayoutNode {
    if (!value || typeof value !== 'object' || depth > ids.length) throw new Error('Invalid layout')
    const node = value as Record<string, unknown>
    if ('id' in node) {
      if (!isId(node.id) || seen.has(node.id)) throw new Error('Invalid layout')
      seen.add(node.id)
      return { id: node.id }
    }
    if ((node.dir !== 'row' && node.dir !== 'col') || typeof node.ratio !== 'number' || !(node.ratio > 0 && node.ratio < 1)) throw new Error('Invalid layout')
    return { dir: node.dir, ratio: node.ratio, a: parse(node.a, depth + 1), b: parse(node.b, depth + 1) }
  }
  try {
    const value = JSON.parse(raw ?? '')
    const tree = parse(value.tree)
    if (seen.size !== ids.length) return initial
    return { tree, closed: Array.isArray(value.closed) ? value.closed.filter(isId) : [], docked: value.docked === true || undefined }
  } catch { return initial }
}
