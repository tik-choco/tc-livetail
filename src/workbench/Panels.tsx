import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import { Icon } from './Icon'
import { computeLayout, defaultLayout, dropTarget, movePanel, neighbor, panelIds, parseLayout, resizeRatio, setRatio,
  type Box, type Drop, type LayoutNode, type PanelId, type PanelLayout, type Sash, type Side, type Size } from './panelLayout'

type LayoutSource = { key: string; ids: readonly PanelId[]; initial: () => PanelLayout }
const progressSource: LayoutSource = { key: 'tc-livetail.panel.layout', ids: panelIds, initial: () => defaultLayout }
const gap = 14
const arrows: Record<string, Side | undefined> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }

// Matches the media query that shows one panel at a time in workbench.css.
const narrowQuery = '(max-width: 850px), (max-height: 520px)'
export const narrow = () => matchMedia(narrowQuery).matches

export function useNarrow() {
  const [matches, setMatches] = useState(narrow)
  useEffect(() => {
    const media = matchMedia(narrowQuery)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return matches
}

export function usePanelLayout({ key, ids, initial }: LayoutSource = progressSource) {
  const [start] = useState(initial)
  const [state, setState] = useState<PanelLayout & { maximized?: PanelId }>(() => {
    try { return parseLayout(localStorage.getItem(key), ids, start) } catch { return start }
  })
  const { tree, closed, docked } = state
  useEffect(() => {
    try {
      if (tree === start.tree && !closed.length && !docked) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify({ tree, closed, docked }))
    } catch { /* Storage may be unavailable. */ }
  }, [key, start, tree, closed, docked])
  const actions = useMemo(() => ({
    setTree: (change: (tree: LayoutNode) => LayoutNode) => setState((current) => ({ ...current, tree: change(current.tree) })),
    /** Opens a panel and brings it out from behind a maximized one. */
    reveal: (id: PanelId) => setState((current) => {
      const covered = current.maximized && current.maximized !== id
      if (!covered && !current.closed.includes(id)) return current
      return { ...current, closed: current.closed.filter((other) => other !== id), maximized: covered ? undefined : current.maximized }
    }),
    hide: (id: PanelId) => setState((current) => ({ ...current, closed: [...current.closed.filter((other) => other !== id), id] })),
    maximize: (id?: PanelId) => setState((current) => ({ ...current, maximized: current.maximized === id ? undefined : id })),
    /** Docks the chat among the panels, in front of a maximized one, or lets it float over them. */
    dock: (docked: boolean) => setState((current) => ({ ...current, docked: docked || undefined, maximized: undefined })),
    reset: () => setState(start),
  }), [start])
  return { ...state, ...actions, ids }
}

export type Pane = ReturnType<typeof usePanels>['panes'][PanelId]
type Drag = { pointer: number; handle: HTMLElement; x: number; y: number; moved: boolean }
  & ({ id: PanelId } | { sash: Sash; length: number })

const boxStyle = ({ x, y, w, h }: Box) => ({ '--x': x, '--y': y, '--w': w, '--h': h })

export function usePanels(layout: ReturnType<typeof usePanelLayout>, open: Partial<Record<PanelId, boolean>>, labels: Partial<Record<PanelId, string>>) {
  const { ids, tree, maximized, setTree, maximize, hide, reset } = layout
  const t = useT()
  const [area, setArea] = useState<HTMLElement | null>(null)
  const [size, setSize] = useState<Size>()
  const key = ids.filter((id) => open[id]).join()
  const { boxes, sashes } = useMemo(() => computeLayout(tree, new Set(key.split(',') as PanelId[]), size), [tree, key, size])
  const [preview, setPreview] = useState<{ sash: string } | { drop?: Drop }>()
  const drag = useRef<Drag>()
  const latest = useRef({ boxes, maximized, area })
  useLayoutEffect(() => { latest.current = { boxes, maximized, area } })

  useLayoutEffect(() => {
    if (!area) return
    const measure = () => {
      const w = area.clientWidth
      const h = area.clientHeight
      setSize(w && h ? { w: w + gap, h: h + gap } : undefined)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [area])
  useLayoutEffect(() => {
    if (maximized && !boxes[maximized]) maximize()
  }, [maximized, boxes, maximize])

  const handlers = useMemo(() => {
    function finish(cancel: boolean) {
      const current = drag.current
      if (!current) return
      drag.current = undefined
      window.removeEventListener('keydown', escape, true)
      setPreview(undefined)
      if (cancel && current.moved && 'sash' in current) setTree((tree) => setRatio(tree, current.sash.path, current.sash.ratio))
      if (current.handle.hasPointerCapture(current.pointer)) current.handle.releasePointerCapture(current.pointer)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish(true)
    }
    function start(event: JSX.TargetedPointerEvent<HTMLElement>, gesture: { id: PanelId } | { sash: Sash; length: number }) {
      if (event.button || drag.current || narrow()) return
      const handle = event.currentTarget
      handle.setPointerCapture(event.pointerId)
      drag.current = { ...gesture, handle, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
      window.addEventListener('keydown', escape, true)
    }
    function dropAt(id: PanelId, event: PointerEvent) {
      const rect = latest.current.area?.getBoundingClientRect()
      return rect && dropTarget(latest.current.boxes, id, (event.clientX - rect.left) / (rect.width + gap), (event.clientY - rect.top) / (rect.height + gap))
    }
    function move(event: PointerEvent) {
      const current = drag.current
      if (!current || current.pointer !== event.pointerId) return
      const dx = event.clientX - current.x
      const dy = event.clientY - current.y
      current.moved ||= Math.hypot(dx, dy) >= ('sash' in current ? 1 : 5)
      if (!current.moved) return
      if ('sash' in current) {
        const { sash, length } = current
        setPreview((previous) => previous ?? { sash: sash.path })
        const ratio = resizeRatio(sash, sash.ratio + (sash.dir === 'row' ? dx : dy) / length, 8 / length)
        setTree((tree) => setRatio(tree, sash.path, ratio))
      } else {
        const drop = dropAt(current.id, event)
        setPreview((previous) => previous && 'drop' in previous && previous.drop?.at === drop?.at && previous.drop?.action === drop?.action
          ? previous : { drop })
      }
    }
    const gestures = {
      onPointerMove: move,
      onPointerUp(event: PointerEvent) {
        const current = drag.current
        if (!current || current.pointer !== event.pointerId) return
        const drop = current.moved && 'id' in current ? dropAt(current.id, event) : undefined
        finish(false)
        if (drop && 'id' in current) setTree((tree) => movePanel(tree, current.id, drop))
      },
      onPointerCancel: () => finish(true),
      onLostPointerCapture: () => finish(true),
    }
    return { start, finish, gestures }
  }, [setTree])
  useEffect(() => () => handlers.finish(true), [handlers])

  const names = ids.map((id) => labels[id]).join('\n')
  const panes = useMemo(() => {
    const name = names.split('\n')
    return Object.fromEntries(ids.map((id, index) => {
      const isMax = maximized === id
      const box = boxes[id]
      const begin = (event: JSX.TargetedPointerEvent<HTMLElement>) => { if (!latest.current.maximized) handlers.start(event, { id }) }
      const label = t('workbench.movePanel', { name: name[index] })
      const maxLabel = t(isMax ? 'workbench.restore' : 'workbench.maximize')
      const closeLabel = t('workbench.closePanel', { name: name[index] })
      const toggleMax = () => maximize(id)
      return [id, {
        root: { 'data-pane': id, 'data-closed': !box || undefined, 'data-max': isMax || undefined,
          style: box && boxStyle(isMax ? { x: 0, y: 0, w: 1, h: 1 } : box) },
        maximized: isMax, toggleMax,
        header: {
          ...handlers.gestures,
          onPointerDown(event: JSX.TargetedPointerEvent<HTMLElement>) {
            if (!(event.target as Element).closest('button, input, select, label')) begin(event)
          },
          onDblClick(event: MouseEvent) { if (!(event.target as Element).closest('button, input, select, label')) toggleMax() },
        },
        grip: <button type="button" class="wb-pane-grip" title={label} aria-label={label} {...handlers.gestures}
          onPointerDown={begin} onDblClick={toggleMax} onKeyDown={(event) => {
            const side = arrows[event.key]
            if (!side || drag.current || latest.current.maximized) return
            event.preventDefault()
            const at = neighbor(latest.current.boxes, id, side)
            if (at) setTree((tree) => movePanel(tree, id, { at, action: 'swap' }))
          }} />,
        tools: <span class="wb-pane-tools">
          <button type="button" title={maxLabel} aria-label={maxLabel} aria-pressed={isMax} onClick={toggleMax}><Icon name={isMax ? 'restore' : 'maximize'} /></button>
          <button type="button" title={closeLabel} aria-label={closeLabel} onClick={() => {
            hide(id)
            document.getElementById('layout-button')?.focus({ preventScroll: true })
          }}><Icon name="close" /></button>
        </span>,
      }]
    })) as unknown as Record<PanelId, {
      root: Record<string, unknown>; maximized: boolean; toggleMax: () => void
      header: JSX.HTMLAttributes<HTMLElement>; grip: JSX.Element; tools: JSX.Element
    }>
  }, [ids, boxes, maximized, names, t, handlers, maximize, hide, setTree])

  const drop = preview && 'drop' in preview ? preview.drop : undefined
  const sashLabel = t('workbench.resizePanels')
  const overlay = <>
    <div class="wb-area" ref={setArea} data-live={!!preview || undefined}>
      {!key && <p class="wb-empty">{t('workbench.allClosed')} <button type="button" onClick={reset}>{t('workbench.resetLayout')}</button></p>}
    </div>
    {!maximized && sashes.map((sash) => <div key={sash.path} class="wb-sash" data-dir={sash.dir} role="separator" tabIndex={0}
      data-active={preview && 'sash' in preview && preview.sash === sash.path || undefined}
      aria-orientation={sash.dir === 'row' ? 'vertical' : 'horizontal'} title={sashLabel} aria-label={sashLabel}
      aria-valuemin={Math.round(sash.min * 100)} aria-valuemax={Math.round(sash.max * 100)} aria-valuenow={Math.round(sash.ratio * 100)}
      style={boxStyle(sash.dir === 'row' ? { ...sash.box, x: sash.box.x + sash.box.w * sash.ratio } : { ...sash.box, y: sash.box.y + sash.box.h * sash.ratio })}
      {...handlers.gestures}
      onPointerDown={(event) => {
        const length = size && (sash.dir === 'row' ? sash.box.w * size.w : sash.box.h * size.h)
        if (length) handlers.start(event, { sash, length })
      }}
      onDblClick={() => setTree((tree) => setRatio(tree, sash.path, resizeRatio(sash, .5)))}
      onKeyDown={(event) => {
        const side = arrows[event.key]
        if (!side || drag.current || (side === 'left' || side === 'right') !== (sash.dir === 'row')) return
        event.preventDefault()
        const step = side === 'left' || side === 'top' ? -.02 : .02
        setTree((tree) => setRatio(tree, sash.path, resizeRatio(sash, sash.ratio + step)))
      }} />)}
    {drop && <div class="wb-drop" style={boxStyle(drop.box)} aria-hidden="true">
      <span>{t(drop.action === 'swap' ? 'workbench.dropSwap' : 'workbench.dropHere')}</span></div>}
  </>
  return { panes, boxes, overlay, live: !!preview }
}
