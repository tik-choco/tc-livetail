import type { ComponentChildren, JSX } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { EntitySettings } from '../view'
import type { Step, Worker } from './activity'
import { ModelName } from './ModelName'
import { dash, milestones, modelLabel, type Milestone, type Task, type workbenchData } from './data'
import { Icon, type IconName } from './Icon'
import { phaseLabel, repoName, stepIcon, taskElapsed, taskIcon, useWorkbenchFormats, workerElapsed, workerName, workerPreview, workerTone } from './presentation'
import { graphStep, stepElapsed } from './steps'

export type SystemNode = 'discord' | 'intake' | 'queue' | 'balancer' | Milestone
export type InspectChild = (task: Task, child: { worker: string } | { report: true } | { steps: true }, element: HTMLElement) => void
type Point = { x: number; y: number }
type Pan = Point & { zoom: number }
type Edge = { from: string; to: string; d: string; tone?: string; animated?: boolean; returnPath?: boolean; delegation?: boolean }
type NodeInteraction = Pick<JSX.IntrinsicElements['button'], 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'> & { 'data-near'?: boolean }
const desktopWidth = 980
const flow = (from: Point, to: Point, inset = 0) => {
  const offset = (to.x - from.x) / 2
  return `M ${from.x - inset} ${from.y} H ${from.x} C ${from.x + offset} ${from.y}, ${to.x - offset} ${to.y}, ${to.x} ${to.y}`
}

function layoutTasks(tasks: readonly Task[], compact: boolean, workers: ReadonlyMap<string, readonly Worker[]>,
  steps: ReadonlyMap<string, readonly Step[]>, allWorkers: Readonly<Record<string, boolean>>) {
  const repos = new Map<string, Task[]>()
  for (const task of [...tasks].sort((a, b) => (a.started ?? 0) - (b.started ?? 0))) {
    if (!repos.has(task.repo ?? '')) repos.set(task.repo ?? '', [])
    repos.get(task.repo ?? '')!.push(task)
  }
  const actions = new Map(tasks.flatMap((task) => {
    const action = graphStep(steps.get(task.runId) ?? [], task, !!workers.get(task.runId)?.length)
    return action ? [[task.key, action] as const] : []
  }))
  const baseGap = compact || tasks.length > 3 ? 128 : 165
  let top = Math.max(90, 278 - (tasks.length - 1) * 82)
  if (compact) top = 184
  const groups = [...repos.values()].map((items) => {
    const groupTop = top
    const nodes = items.map((task) => {
      const expanded = allWorkers[task.key] ?? false
      const { visible, remaining } = workerPreview(workers.get(task.runId) ?? [], expanded)
      const count = visible.length + Number(remaining > 0) + Number(task.research)
      const action = actions.get(task.key)
      const gap = compact || action || count > 2 ? 50 : 84
      const actionSlot = action ? 90 : 0
      const childHeight = count * gap + actionSlot
      const height = Math.max(task.research ? 140 : baseGap, childHeight + (action ? 12 : 0))
      const inset = height < 150 ? 14 : 6
      const point = { x: compact ? 88 : 470, y: top + height / 2 - inset }
      const childX = compact ? 194 : 660
      const firstChild = top + (height - childHeight + gap) / 2
      const childPoint = (index: number) => ({ x: childX, y: firstChild + index * gap })
      const bottom = top + height
      top += Math.max(baseGap + 5, height + 2)
      return { task, id: `task:${task.key}`, point, bottom,
        children: visible.map((worker, index) => ({ worker, point: childPoint(index), id: `worker:${JSON.stringify([task.key, worker.id])}` })),
        more: remaining ? { id: `more:${task.key}`, point: childPoint(visible.length), expanded, remaining } : undefined,
        report: task.research ? { id: `report:${task.key}`, point: childPoint(visible.length + Number(remaining > 0)) } : undefined,
        action: action && { ...action, id: `action:${task.key}`, point: { x: childX, y: bottom - (height - childHeight) / 2 - actionSlot + 20 } } }
    })
    return { key: items[0].repo ?? '', top: groupTop, nodes, height: nodes.at(-1)!.bottom - groupTop }
  })
  return { groups, sceneHeight: Math.max(compact ? 575 : 640, top + (compact ? 25 : 0)) }
}

export const Overview = memo(function Overview({ active, data, metrics, settings, now, selected, selectedChild, selectedSystem, inspect, inspectSystem, inspectChild, workers, steps, balancer }: {
  active: readonly Task[]
  data: Pick<ReturnType<typeof workbenchData>, 'delivery' | 'intake' | 'intakeModel'>
  metrics: { running: number; waiting: number }
  settings: EntitySettings
  now: number
  selected?: string
  selectedChild?: Parameters<InspectChild>[1]
  selectedSystem?: SystemNode
  inspect: (task: Task, trigger: HTMLElement) => void
  inspectSystem: (id: SystemNode, trigger: HTMLElement) => void
  inspectChild: InspectChild
  workers: ReadonlyMap<string, readonly Worker[]>
  steps: ReadonlyMap<string, readonly Step[]>
  balancer?: { provider?: string; window?: string; remaining: string; status?: string; models: readonly string[] }
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const viewport = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ x: desktopWidth, y: 640 })
  const compact = size.x < 500
  const sceneWidth = compact ? 456 : desktopWidth
  const [allWorkers, setAllWorkers] = useState<Record<string, boolean>>({})
  const { groups, sceneHeight } = useMemo(() => layoutTasks(active, compact, workers, steps, allWorkers), [active, compact, workers, steps, allWorkers])
  const balancerModels = [...new Set(balancer?.models.map(modelLabel))]
  const [pan, setPan] = useState<Pan>()
  const [moving, setMoving] = useState(false)
  const [hovered, setHovered] = useState<string>()
  const [focused, setFocused] = useState<string>()
  const [pointerLast, setPointerLast] = useState(false)
  const [smooth, setSmooth] = useState(false)
  const drag = useRef<{ id: number; start: Point; origin: Pan }>()
  const widthZoom = Math.min(1, Math.max(.03, (size.x - 22) / sceneWidth))
  const gutter = compact ? 118 : 50
  const entireZoom = Math.min(widthZoom, Math.max(.03, (size.y - gutter - 24) / sceneHeight))
  const fitZoom = active.length > 6 || sceneHeight > 1200 ? Math.max(entireZoom, Math.min(widthZoom, .65)) : entireZoom
  const fit = { zoom: Math.max(.03, fitZoom), x: Math.max(8, (size.x - sceneWidth * fitZoom) / 2),
    y: Math.max(gutter, (size.y - sceneHeight * fitZoom + gutter - 24) / 2) }
  const frame = pan ?? fit
  const frameRef = useRef(frame)
  useEffect(() => { frameRef.current = frame }, [frame])
  const center = { x: size.x / 2, y: size.y / 2 }
  const baseline = Math.max(362, sceneHeight / 2)
  const discord = compact ? { x: 51, y: 77 } : { x: 90, y: baseline - 170 }
  const intake = compact ? { x: 154, y: 77 } : { x: 90, y: baseline }
  const queue = compact ? { x: 258, y: 77 } : { x: 260, y: baseline }
  const balance = compact ? { x: 361, y: 77 } : { x: 260, y: baseline - 170 }
  const targets: Record<Milestone, Point> = compact ? {
    develop: { x: 404, y: 228 }, main: { x: 404, y: 339 }, deploy: { x: 404, y: 450 },
  } : {
    develop: { x: 900, y: baseline + 15 }, main: { x: 900, y: baseline + 125 }, deploy: { x: 900, y: baseline + 218 },
  }

  // Stop vertical edges below the two caption lines. Horizontal paths get
  // straight ends so even steep curves stay outside the adjacent labels.
  const edges: Edge[] = [
    { from: 'discord', to: 'intake', d: compact ? flow(discord, intake)
      : flow({ ...discord, y: discord.y + 66 }, intake) },
    { from: 'intake', to: 'queue', d: flow(intake, queue) },
  ]
  if (balancer) edges.push({ from: 'balancer', to: 'queue', d: compact ? flow(balance, queue)
    : flow({ ...balance, y: balance.y + (balancer.models.length ? 100 : 84) }, queue) })
  for (const { nodes } of groups) {
    for (const { task, id, point, children, more, report, action } of nodes) {
      const icon = taskIcon(task)
      edges.push({ from: 'queue', to: id, tone: icon === 'working' ? 'active-work' : icon, animated: true,
        d: compact ? `M ${queue.x + 30} ${queue.y} H 309 V 157 Q 309 171 295 171 H 26 Q 12 171 12 185 V ${point.y - 24} Q 12 ${point.y} 36 ${point.y} H ${point.x - 30}`
          : `M ${queue.x + 28} ${queue.y} H 302 C 376 ${queue.y} 350 ${point.y} 427 ${point.y} H ${point.x - 30}` })
      const connect = (child: { id: string; point: Point }, tone?: string, animated?: boolean, delegation?: boolean) => {
        const start = point.x + (compact ? 64 : 80)
        edges.push({ from: id, to: child.id, tone, animated, delegation,
          d: flow({ x: start, y: point.y }, { x: child.point.x - 16, y: child.point.y }, start - point.x - 30) })
      }
      for (const child of children) connect(child, 'verifying', child.worker.state === 'running', true)
      if (more) connect(more, 'verifying', false, true)
      if (report) connect(report, 'report', true)
      if (action) connect(action, 'working', action.step.state === 'running')
      const hasChildren = children.length || report || action
      const start = hasChildren ? (compact ? 342 : 818) : point.x + 30
      const bend = compact ? 353 : 840
      const end = targets.develop
      edges.push({ from: id, to: 'develop', tone: 'develop', animated: task.milestone === 'develop',
        d: `M ${start} ${point.y} H ${bend} C ${bend + 12} ${point.y} ${bend + 12} ${end.y} ${end.x - 26} ${end.y}` })
    }
  }
  const delivering = new Set(active.map((task) => task.milestone))
  edges.push(
    { from: 'develop', to: 'main', tone: 'main', animated: delivering.has('main'), d: deliveryPath(targets.develop, targets.main) },
    { from: 'main', to: 'deploy', tone: 'deploy', animated: delivering.has('deploy'), d: deliveryPath(targets.main, targets.deploy) },
    { from: 'develop', to: 'discord', tone: 'deploy', animated: delivering.has('develop'), returnPath: true,
      d: compact ? `M 404 202 Q 430 181 430 147 V 72 Q 430 23 360 23 H 86 Q 51 23 51 51`
        : `M 900 ${targets.develop.y - 26} V 145 Q 900 48 774 48 Q 90 48 90 ${discord.y - 26}` },
  )

  const touches = ({ from, to }: Edge, id?: string) => from === id || to === id
  const candidates = pointerLast ? [hovered, focused] : [focused, hovered]
  const focus = moving || selected || selectedSystem ? undefined : candidates.find((id) => id !== undefined && edges.some((edge) => touches(edge, id)))
  const near = new Set<string>()
  if (focus) for (const edge of edges) {
    if (touches(edge, focus)) {
      near.add(edge.from)
      near.add(edge.to)
    }
  }

  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const measure = () => setSize({ x: el.clientWidth, y: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      setSmooth(false)
      setPan((current) => zoomAt(current ?? frameRef.current, Math.exp(-delta * .0015),
        { x: event.clientX - rect.left, y: event.clientY - rect.top }))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { observer.disconnect(); el.removeEventListener('wheel', wheel) }
  }, [])

  function fitAll(): Pan {
    return entireZoom === fit.zoom ? fit
      : { zoom: entireZoom, x: Math.max(8, (size.x - sceneWidth * entireZoom) / 2), y: gutter }
  }

  function zoom(factor: number) {
    setSmooth(true)
    setPan((current) => zoomAt(current ?? frame, factor, center))
  }

  function interaction(id: string): NodeInteraction {
    return {
      'data-near': near.has(id) || undefined,
      onPointerEnter: (event) => {
        if (event.pointerType === 'touch') return
        setHovered(id)
        setPointerLast(true)
      },
      onPointerLeave: () => setHovered((current) => current === id ? undefined : current),
      onFocus: () => { setFocused(id); setPointerLast(false) },
      onBlur: () => setFocused((current) => current === id ? undefined : current),
    }
  }

  function node(point: Point, id: SystemNode, label: string, caption: ComponentChildren, icon: IconName, lit: boolean, model?: string, description?: string) {
    return <button key={id} type="button" class="wb-node" {...interaction(id)} data-tone={icon} data-live={lit || undefined}
      style={{ left: point.x, top: point.y }} aria-current={selectedSystem === id || undefined} title={description ?? label}
      aria-label={t('workbench.details', { name: label })} aria-description={description} aria-haspopup="dialog"
      onClick={(event) => inspectSystem(id, event.currentTarget)}>
      <span class="wb-node-circle"><Icon name={icon} size={20} /></span>
      <strong>{label}{model && <ModelName model={model} />}</strong>
      <small>{caption}</small>
    </button>
  }

  return <div class="wb-graph" ref={viewport} tabIndex={0} role="region" aria-label={t('workbench.overview')} aria-describedby="wb-graph-keys" data-focus={focus}
    onPointerDown={(event) => {
      if (event.button !== 0 || (event.target as Element).closest('button, .wb-zoom')) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: frame }
      setSmooth(false)
    }}
    onPointerMove={(event) => {
      const state = drag.current
      if (!state || state.id !== event.pointerId) return
      const dx = event.clientX - state.start.x
      const dy = event.clientY - state.start.y
      if (Math.hypot(dx, dy) < 4 && !moving) return
      setHovered(undefined)
      setMoving(true)
      setPan({ x: state.origin.x + dx, y: state.origin.y + dy, zoom: state.origin.zoom })
    }}
    onLostPointerCapture={() => { drag.current = undefined; setMoving(false) }}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return
      if (event.key === '+' || event.key === '=') zoom(1.25)
      else if (event.key === '-') zoom(.8)
      else if (event.key === 'Home') { setSmooth(true); setPan(fitAll()) }
      else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        setSmooth(false)
        const dx = event.key === 'ArrowLeft' ? -48 : event.key === 'ArrowRight' ? 48 : 0
        const dy = event.key === 'ArrowUp' ? -48 : event.key === 'ArrowDown' ? 48 : 0
        setPan((current) => ({ ...(current ?? frame), x: (current ?? frame).x + dx, y: (current ?? frame).y + dy }))
      } else return
      event.preventDefault()
    }} data-moving={moving || undefined} data-compact={compact || undefined}>
    <span class="wb-sr" id="wb-graph-keys">{t('workbench.graphKeys')}</span>
    <div class="wb-scene" data-compact={compact || undefined} data-smooth={smooth || undefined} style={{ width: sceneWidth, height: sceneHeight,
      transform: `translate(${frame.x}px, ${frame.y}px) scale(${frame.zoom})` }}>
      {groups.map((group) => <div class="wb-lane" key={group.key} style={{ top: group.top, height: group.height }} />)}
      <svg aria-hidden="true" class="wb-edges" width={sceneWidth} height={sceneHeight}>
        {edges.map((edge) => <path key={JSON.stringify([edge.from, edge.to])} d={edge.d} data-tone={edge.tone}
          class={`${edge.animated ? 'wb-flow' : ''}${edge.returnPath ? ' wb-return' : ''}`} data-delegation={edge.delegation}
          data-near={touches(edge, focus) || undefined} />)}
      </svg>
      {node(discord, 'discord', t('workbench.discord'), t('workbench.discordCaption'), 'discord', false)}
      {node(intake, 'intake', t('workbench.intake'), t('workbench.intakeCount', { count: format.count(data.intake) }), 'intake', !!data.intake, data.intakeModel)}
      {balancer && node(balance, 'balancer', t('workbench.balancer'), <>
        {balancer.window && <span class="wb-balancer-caption"><span>{balancer.provider}</span><span>{balancer.window}</span></span>}
        <span class="wb-balancer-caption"><span>{balancer.remaining}</span>
          {balancer.status && <span class="wb-quota-status">{balancer.status}</span>}</span>
        {!compact && balancer.models.length > 0 && <span class="wb-balancer-caption wb-balancer-models">{balancerModels.slice(0, 2).join(' · ')}
          {balancerModels.length > 2 && ` +${format.count(balancerModels.length - 2)}`}</span>}
      </>, 'balancer', true, undefined, [balancer.provider, balancer.window, balancer.remaining, balancer.status, ...balancerModels].filter(Boolean).join(' · '))}
      {node(queue, 'queue', t('workbench.queue'), t('workbench.queueCounts', {
        running: format.count(metrics.running), waiting: format.count(metrics.waiting),
      }), 'queue', !!(active.length || metrics.waiting))}
      {milestones.map((name) => {
        const count = data.delivery.get(name)?.size ?? 0
        return node(targets[name], name, t(`workbench.milestone_${name}`), t('workbench.taskCount', { count: format.count(count) }), name, delivering.has(name))
      })}
      {groups.flatMap(({ nodes }) => nodes.map(({ task, id, point, children, more, report, action }) => {
        const icon = taskIcon(task)
        const stage = phaseLabel(task.type, t) ?? format.stage(settings, task.stage)
        const description = `${t(`workbench.${task.status}`)} · ${stage}`
        const moreLabel = more?.expanded ? t('workbench.fewerWorkers') : more && t('workbench.moreWorkers', { count: format.count(more.remaining) })
        return <div key={task.key}>
          <button type="button" class="wb-node wb-task-node" {...interaction(id)}
            title={`${task.title} · ${description}`} aria-label={t('workbench.details', { name: task.title })}
            aria-description={description} aria-haspopup="dialog"
            data-tone={icon === 'working' ? 'active-work' : icon} data-live="true" aria-current={selected === task.key && !selectedChild || undefined}
            style={{ left: point.x, top: point.y }} onClick={(event) => inspect(task, event.currentTarget)}>
            <span class="wb-node-circle"><Icon name={icon} size={24} /></span>
            <strong><span class="wb-ellipsis">{repoName(task.repo) || task.title}</span>{task.model && <ModelName model={task.model} />}</strong>
            <small>{stage} · {format.elapsed(taskElapsed(task, now))}</small>
          </button>
          {children.map(({ worker, point, id }) => {
            const name = workerName(worker, t)
            const state = t(`workbench.worker_${worker.state}`)
            return <button key={id} type="button" class="wb-child-node wb-worker-node" {...interaction(id)}
              data-tone={workerTone(worker, now)} data-live={worker.state === 'running' || undefined} style={{ left: point.x, top: point.y }}
              aria-current={selected === task.key && selectedChild && 'worker' in selectedChild && selectedChild.worker === worker.id || undefined}
              title={[name, worker.title, state].filter(Boolean).join(' · ')}
              aria-label={t('workbench.details', { name })} aria-description={state} aria-haspopup="dialog"
              onClick={(event) => inspectChild(task, { worker: worker.id }, event.currentTarget)}>
              <span class="wb-node-circle"><Icon name="worker" /></span>
              <span class="wb-child-copy"><strong>{name}</strong>{worker.model && <ModelName model={worker.model} />}
                <small><span class="wb-ellipsis">{worker.title}</span><span>{worker.title && ' · '}{worker.state === 'running'
                  ? workerElapsed(worker, now, format) : state}</span></small></span>
            </button>
          })}
          {more && <button key={more.id} type="button" class="wb-child-node wb-worker-more-node" {...interaction(more.id)} data-tone="wait"
            style={{ left: more.point.x, top: more.point.y }} aria-expanded={more.expanded}
            aria-label={moreLabel} aria-description={task.title} title={moreLabel}
            onClick={() => setAllWorkers((previous) => ({ ...previous, [task.key]: !previous[task.key] }))}>
            <span class="wb-node-circle"><Icon name={more.expanded ? 'collapse' : 'expand'} /></span>
            <span class="wb-child-copy"><strong>{moreLabel}</strong></span>
          </button>}
          {report && <button type="button" class="wb-child-node" data-tone="report" {...interaction(report.id)}
            style={{ left: report.point.x, top: report.point.y }}
            aria-current={selected === task.key && selectedChild && 'report' in selectedChild || undefined}
            aria-label={t('workbench.researchReport')} title={t('workbench.researchReport')} aria-haspopup="dialog"
            onClick={(event) => inspectChild(task, { report: true }, event.currentTarget)}>
            <span class="wb-node-circle"><Icon name="report" /></span>
            <span class="wb-child-copy"><strong>{t('workbench.researchReport')}</strong></span>
          </button>}
          {action && <ActionNode action={action} now={now} interaction={interaction(action.id)}
            selected={selected === task.key && selectedChild && 'steps' in selectedChild}
            inspect={(element) => inspectChild(task, { steps: true }, element)} />}
        </div>
      }))}
    </div>
    {!active.length && <p class="wb-graph-empty">{t('workbench.noActive')}</p>}
    <div class="wb-zoom">
      <button type="button" title={t('workbench.zoomIn')} aria-label={t('workbench.zoomIn')} onClick={() => zoom(1.25)}><Icon name="plus" /></button>
      <button type="button" title={t('workbench.zoomOut')} aria-label={t('workbench.zoomOut')} onClick={() => zoom(.8)}><Icon name="minus" /></button>
      <button type="button" title={t('workbench.fit')} aria-label={t('workbench.fit')} onClick={() => { setSmooth(true); setPan(fitAll()) }}><Icon name="fit" /></button>
      <output>{Number.isFinite(frame.zoom) ? format.percent.format(frame.zoom) : dash}</output>
    </div>
  </div>
})

function ActionNode({ action, now, selected, inspect, interaction }: {
  action: NonNullable<ReturnType<typeof graphStep>> & { point: Point }
  now: number
  selected?: boolean
  inspect: (element: HTMLElement) => void
  interaction: NodeInteraction
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const { step, point, more, history } = action
  const running = step.state === 'running'
  const result = (kind: Step['kind'], state: Step['state']) =>
    t('workbench.actionResult', { kind: t(`workbench.action_${kind}`), state: t(`workbench.actionState_${state}`) })
  const label = running ? t(`workbench.actionLive_${step.kind}`) : result(step.kind, step.state)
  const elapsed = format.elapsed(stepElapsed(step, step.state, now))
  const extra = more ? t('workbench.moreRunningActions', { count: format.count(more) }) : undefined
  return <button type="button" class="wb-child-node wb-action-node" data-state={step.state} {...interaction}
    data-tone={running ? 'working' : 'wait'} data-live={running || undefined} style={{ left: point.x, top: point.y }}
    aria-current={selected || undefined} aria-haspopup="dialog"
    aria-label={[t('workbench.currentAction'), label, step.detail, elapsed, extra].filter(Boolean).join(' · ')}
    aria-description={history.map(({ kind, state }) => result(kind, state)).join(' · ') || undefined}
    title={step.detail ? `${label} · ${step.detail}` : label} onClick={(event) => inspect(event.currentTarget)}>
    <span class="wb-node-circle"><Icon name={stepIcon[step.kind]} /></span>
    <span class="wb-action-copy">
      <strong>{label}</strong>
      {step.detail && <span class="wb-action-node-detail">{step.detail}</span>}
      <small>{[elapsed, extra].filter(Boolean).join(' · ')}</small>
      {!!history.length && <span class="wb-action-history" aria-hidden="true">{history.map(({ kind, state }, index) =>
        <i key={index} data-state={state} title={result(kind, state)} />)}</span>}
    </span>
  </button>
}

function deliveryPath(from: Point, to: Point) {
  return `M ${from.x} ${from.y + 66} V ${to.y - 20}`
}

function zoomAt(current: Pan, factor: number, point: Point): Pan {
  const zoom = Math.min(2.5, Math.max(Math.min(.4, current.zoom), current.zoom * factor))
  const ratio = zoom / current.zoom
  return { zoom, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio }
}
