import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import type { EntitySettings } from '../view'
import type { Step, Worker } from './activity'
import { dash, milestones, type Milestone, type Task, type workbenchData } from './data'
import { Icon, type IconName } from './Icon'
import { phaseLabel, repoName, stepIcon, taskElapsed, taskIcon, useWorkbenchFormats, workerElapsed, workerName, workerTone } from './presentation'
import { graphStep, stepElapsed } from './steps'

export type SystemNode = 'discord' | 'intake' | 'queue' | 'balancer' | Milestone
export type InspectChild = (task: Task, child: { worker: string } | { report: true } | { steps: true }, element: HTMLElement) => void
type Point = { x: number; y: number }
type Pan = Point & { zoom: number }
const desktopWidth = 980
const flow = (from: Point, to: Point) => {
  const offset = (to.x - from.x) / 2
  return `M ${from.x} ${from.y} C ${from.x + offset} ${from.y}, ${to.x - offset} ${to.y}, ${to.x} ${to.y}`
}

function layoutTasks(tasks: readonly Task[], compact: boolean, workers: ReadonlyMap<string, readonly Worker[]>,
  steps: ReadonlyMap<string, readonly Step[]>) {
  const repos = new Map<string, Task[]>()
  for (const task of [...tasks].sort((a, b) => (a.started ?? 0) - (b.started ?? 0))) {
    if (!repos.has(task.repo ?? '')) repos.set(task.repo ?? '', [])
    repos.get(task.repo ?? '')!.push(task)
  }
  const actions = new Map(tasks.flatMap((task) => {
    const action = graphStep(steps.get(task.runId) ?? [], task, !!workers.get(task.runId)?.length)
    return action ? [[task.key, action] as const] : []
  }))
  const baseGap = compact ? 120 : 165
  let top = tasks.length === 3 ? 124 : Math.max(95, 280 - (tasks.length - 1) * 82)
  if (compact) top = actions.size ? 186 : 163
  const groups = [...repos.values()].map((items) => {
    const groupTop = top
    const nodes = items.map((task) => {
      const children = workers.get(task.runId) ?? []
      const count = children.length + Number(task.research)
      const action = actions.get(task.key)
      const gap = compact || action ? 52 : 84
      const actionSlot = action ? 88 : 0
      const childHeight = count * gap + actionSlot
      const height = Math.max(!compact && task.research ? 140 : baseGap, childHeight + (compact || action ? 16 : 0))
      const inset = compact ? 12 : task.research ? 2 : taskIcon(task) === 'working' ? 0 : 6
      const point = { x: compact ? 96 : 470, y: top + height / 2 - inset }
      const childX = compact ? 194 : 661
      const childPoint = (index: number) => ({ x: childX, y: point.y - childHeight / 2 + (index + .5) * gap })
      const bottom = top + height
      top += Math.max(baseGap + 5, height + 2)
      return { task, point, bottom, children: children.map((worker, index) => ({ worker, point: childPoint(index) })),
        report: task.research ? childPoint(children.length) : undefined,
        action: action && { ...action, point: { x: childX, y: point.y + count * gap / 2 - 8 } } }
    })
    return { key: items[0].repo ?? '', top: groupTop, nodes, height: nodes.at(-1)!.bottom - groupTop }
  })
  return { groups, hasActions: actions.size > 0, sceneHeight: Math.max(compact ? 575 : 640, top + (compact ? 25 : 0)) }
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
  balancer?: { provider?: string; window?: string; remaining: string; status?: string }
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const viewport = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ x: desktopWidth, y: 640 })
  const compact = size.x < 500
  const sceneWidth = compact ? 416 : desktopWidth
  const { groups, hasActions, sceneHeight } = useMemo(() => layoutTasks(active, compact, workers, steps), [active, compact, workers, steps])
  const [pan, setPan] = useState<Pan>()
  const [moving, setMoving] = useState(false)
  const [smooth, setSmooth] = useState(false)
  const drag = useRef<{ id: number; start: Point; origin: Pan }>()
  const centered = size.x >= sceneWidth && size.y >= sceneHeight + 30
  const widthZoom = Math.min(1, Math.max(.03, (size.x - 22) / sceneWidth))
  const entireZoom = Math.min(widthZoom, Math.max(.03, (size.y - 74) / sceneHeight))
  const fitZoom = sceneHeight > 720 ? Math.max(entireZoom, Math.min(widthZoom, .65)) : entireZoom
  const fit = { zoom: Math.max(.03, fitZoom), x: centered ? 0 : Math.max(8, (size.x - sceneWidth * fitZoom) / 2),
    y: centered ? 29 : Math.max(45, (size.y - sceneHeight * fitZoom) / 2) }
  const frame = pan ?? fit
  const frameRef = useRef(frame)
  useEffect(() => { frameRef.current = frame }, [frame])
  const center = { x: size.x / 2, y: size.y / 2 }
  const baseline = 362
  const discord = compact ? { x: 51, y: 77 } : { x: 90, y: baseline - 170 }
  const intake = compact ? { x: 154, y: 77 } : { x: 90, y: baseline }
  const queue = compact ? { x: 258, y: 77 } : { x: 260, y: baseline }
  const balance = compact ? { x: 361, y: 77 } : { x: 260, y: baseline - 170 }
  const targets: Record<Milestone, Point> = compact ? {
    develop: { x: 375, y: 228 }, main: { x: 375, y: 339 }, deploy: { x: 375, y: 450 },
  } : {
    develop: { x: 900, y: baseline + 15 }, main: { x: 900, y: baseline + 125 }, deploy: { x: 900, y: baseline + 218 },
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
      : { zoom: entireZoom, x: Math.max(8, (size.x - sceneWidth * entireZoom) / 2), y: 45 }
  }

  function zoom(factor: number) {
    setSmooth(true)
    setPan((current) => zoomAt(current ?? frame, factor, center))
  }

  function node(point: Point, id: SystemNode, label: string, caption: ComponentChildren, icon: IconName, lit: boolean, model?: string, description?: string) {
    return <button key={id} type="button" class="wb-node" data-tone={icon} data-live={lit || undefined}
      style={{ left: point.x, top: point.y }} aria-current={selectedSystem === id || undefined} title={description ?? label}
      aria-label={t('workbench.details', { name: label })} aria-description={description} aria-haspopup="dialog"
      onClick={(event) => inspectSystem(id, event.currentTarget)}>
      <span class="wb-node-circle"><Icon name={icon} size={20} /></span>
      <strong>{label}{model && <span class="wb-model">{model}</span>}</strong>
      <small>{caption}</small>
    </button>
  }

  return <div class="wb-graph" ref={viewport} tabIndex={0} role="region" aria-label={t('workbench.overview')} aria-describedby="wb-graph-keys"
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
    }} data-moving={moving || undefined} data-actions={hasActions || undefined}>
    <span class="wb-sr" id="wb-graph-keys">{t('workbench.graphKeys')}</span>
    <div class="wb-scene" data-compact={compact || undefined} data-smooth={smooth || undefined} style={{ width: sceneWidth, height: sceneHeight,
      transform: `translate(${frame.x}px, ${frame.y}px) scale(${frame.zoom})` }}>
      {groups.map((group) => <div class="wb-lane" key={group.key} style={{ top: group.top, height: group.height }} />)}
      <svg aria-hidden="true" class="wb-edges" width={sceneWidth} height={sceneHeight}>
        <path d={flow(discord, intake)} />
        <path d={flow(intake, queue)} />
        {balancer !== undefined && <path d={flow(balance, queue)} />}

        {groups.flatMap(({ nodes }) => nodes.map(({ task, point, children, report, action }) => {
          const target = task.milestone && targets[task.milestone]
          const icon = taskIcon(task)
          return <g key={task.key}>
            <path class="wb-flow" data-tone={icon === 'working' ? 'active-work' : icon} d={compact ? `M ${queue.x} ${queue.y + 25} V 148 H 24 V ${point.y} H ${point.x - 30}` : flow({ x: queue.x + 28, y: queue.y }, { x: point.x - 30, y: point.y })} />
            {children.map(({ point: child, worker }) => <path key={worker.id} class={worker.state === 'running' ? 'wb-flow' : undefined}
              data-tone={workerTone(worker, now)} d={flow({ x: point.x + 30, y: point.y }, { x: child.x - 16, y: child.y })} />)}
            {report && <path class="wb-flow" data-tone="report" d={flow({ x: point.x + 30, y: point.y }, { x: report.x - 16, y: report.y })} />}
            {action && <path class={action.step.state === 'running' ? 'wb-flow' : undefined} data-tone="working"
              d={flow({ x: point.x + 30, y: point.y }, { x: action.point.x - 16, y: action.point.y })} />}
            {target && !children.length && !report && !action && <path class="wb-flow" data-tone={task.milestone}
              d={flow({ x: point.x + 30, y: point.y }, { x: target.x - 20, y: target.y })} />}
          </g>
        }))}
        <path class={data.delivery.get('main')?.size ? 'wb-flow' : undefined} data-tone="main" d={deliveryPath(targets.develop, targets.main)} />
        <path class={data.delivery.get('deploy')?.size ? 'wb-flow' : undefined} data-tone="deploy" d={deliveryPath(targets.main, targets.deploy)} />
        {!!data.delivery.get('develop')?.size && <path class="wb-return wb-flow" data-tone="deploy"
          d={compact ? `M ${targets.develop.x} ${targets.develop.y - 25} C 406 177 428 31 371 31 H 78 Q 51 31 51 ${discord.y - 25}`
            : `M ${targets.develop.x} ${targets.develop.y - 26} Q ${targets.develop.x} 67 650 67 Q 110 70 ${discord.x} ${discord.y - 26}`} />}
      </svg>
      {node(discord, 'discord', t('workbench.discord'), t('workbench.discordCaption'), 'discord', false)}
      {node(intake, 'intake', t('workbench.intake'), t('workbench.intakeCount', { count: format.count(data.intake) }), 'intake', !!data.intake, data.intakeModel)}
      {balancer && node(balance, 'balancer', t('workbench.balancer'), <>
        {balancer.window && <span class="wb-balancer-caption"><span>{balancer.provider}</span><span>{balancer.window}</span></span>}
        <span class="wb-balancer-caption"><span>{balancer.remaining}</span>
          {balancer.status && <span class="wb-quota-status">{balancer.status}</span>}</span>
      </>, 'balancer', true, undefined, [balancer.provider, balancer.window, balancer.remaining, balancer.status].filter(Boolean).join(' · '))}
      {node(queue, 'queue', t('workbench.queue'), t('workbench.queueCounts', {
        running: format.count(metrics.running), waiting: format.count(metrics.waiting),
      }), 'queue', !!(active.length || metrics.waiting))}
      {milestones.map((name) => {
        const count = data.delivery.get(name)?.size ?? 0
        return node(targets[name], name, t(`workbench.milestone_${name}`), t('workbench.taskCount', { count: format.count(count) }), name, !!count)
      })}
      {groups.flatMap(({ nodes }) => nodes.map(({ task, point, children, report, action }) => <div key={task.key}><button type="button" key={task.key} class="wb-node wb-task-node"
        title={task.title} aria-label={t('workbench.details', { name: task.title })} aria-haspopup="dialog"
        data-tone={taskIcon(task) === 'working' ? 'active-work' : taskIcon(task)} data-live="true" aria-current={selected === task.key && !selectedChild || undefined}
        style={{ left: point.x, top: point.y }} onClick={(event) => inspect(task, event.currentTarget)}>
        <span class="wb-node-circle"><Icon name={taskIcon(task)} size={24} /></span>
        <strong><span class="wb-ellipsis">{repoName(task.repo) || task.title}</span>{task.model && <span class="wb-model">{task.model}</span>}</strong>
        <small>{phaseLabel(task.type, t) ?? format.stage(settings, task.stage)} · {format.elapsed(taskElapsed(task, now))}</small>
      </button>
        {children.map(({ worker, point }) => <button key={worker.id} type="button" class="wb-child-node"
          data-tone={workerTone(worker, now)} data-live={worker.state === 'running' || undefined} style={{ left: point.x, top: point.y }}
          aria-current={selected === task.key && selectedChild && 'worker' in selectedChild && selectedChild.worker === worker.id || undefined}
          title={worker.title} aria-label={t('workbench.details', { name: workerName(worker, t) })} aria-haspopup="dialog"
          onClick={(event) => inspectChild(task, { worker: worker.id }, event.currentTarget)}>
          <span class="wb-node-circle"><Icon name="worker" /></span>
          <span class="wb-child-copy"><strong>{workerName(worker, t)}</strong>{worker.model && <span class="wb-model">{worker.model}</span>}
            <small><span class="wb-ellipsis">{worker.title}</span><span>{worker.title && ' · '}{worker.state === 'running'
              ? workerElapsed(worker, now, format) : t(`workbench.worker_${worker.state}`)}</span></small></span>
        </button>)}
        {report && <button type="button" class="wb-child-node" data-tone="report" style={{ left: report.x, top: report.y }}
          aria-current={selected === task.key && selectedChild && 'report' in selectedChild || undefined}
          aria-label={t('workbench.researchReport')} aria-haspopup="dialog"
          onClick={(event) => inspectChild(task, { report: true }, event.currentTarget)}>
          <span class="wb-node-circle"><Icon name="report" /></span>
          <span class="wb-child-copy"><strong>{t('workbench.researchReport')}</strong></span>
        </button>}
        {action && <ActionNode action={action} now={now}
          selected={selected === task.key && selectedChild && 'steps' in selectedChild}
          inspect={(element) => inspectChild(task, { steps: true }, element)} />}
      </div>))}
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

function ActionNode({ action, now, selected, inspect }: {
  action: NonNullable<ReturnType<typeof graphStep>> & { point: Point }
  now: number
  selected?: boolean
  inspect: (element: HTMLElement) => void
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
  return <button type="button" class="wb-child-node wb-action-node" data-state={step.state}
    data-tone={running ? 'working' : 'wait'} data-live={running || undefined} style={{ left: point.x, top: point.y }}
    aria-current={selected || undefined} aria-haspopup="dialog"
    aria-label={[t('workbench.currentAction'), label, step.detail, elapsed, extra].filter(Boolean).join(' · ')}
    aria-description={history.map(({ kind, state }) => result(kind, state)).join(' · ') || undefined}
    title={step.detail} onClick={(event) => inspect(event.currentTarget)}>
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
  return `M ${from.x + 18} ${from.y + 14} C ${from.x + 37} ${from.y + 36}, ${to.x + 37} ${to.y - 28}, ${to.x + 16} ${to.y - 14}`
}

function zoomAt(current: Pan, factor: number, point: Point): Pan {
  const zoom = Math.min(2.5, Math.max(Math.min(.16, current.zoom), current.zoom * factor))
  const ratio = zoom / current.zoom
  return { zoom, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio }
}
