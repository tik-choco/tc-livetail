const duration = 260
const preference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
export const reducedMotion = () => preference?.matches ?? false

interface Counter {
  start: number
  value: number
  target: number
  started: number
  format: (value: number) => string
}

const counters = new WeakMap<HTMLElement, Counter>()
const active = new Map<HTMLElement, Counter>()
let frame = 0

function paint(node: HTMLElement, value: number, format: Counter['format']) {
  const next = format(value)
  if (node.textContent !== next) node.textContent = next
}

function tick(now: number) {
  frame = 0
  for (const [node, counter] of active) {
    const fraction = reducedMotion() || !visiblePanel(node)
      ? 1 : Math.max(0, Math.min(1, (now - counter.started) / duration))
    const progress = 1 - (1 - fraction) ** 3
    counter.value = counter.start + (counter.target - counter.start) * progress
    paint(node, counter.value, counter.format)
    if (fraction === 1) active.delete(node)
  }
  if (active.size) frame = requestAnimationFrame(tick)
}

const plain = (value: number) => String(Math.round(value))

export function countTo(node: HTMLElement, target: number, format = plain, reset = false) {
  let counter = counters.get(node)
  if (!counter) {
    counter = { start: 0, value: 0, target: 0, started: 0, format }
    counters.set(node, counter)
  }
  counter.format = format
  if (reset || reducedMotion() || !visiblePanel(node)) {
    counter.target = counter.value = target
    active.delete(node)
  } else if (counter.target !== target) {
    counter.start = counter.value
    counter.target = target
    counter.started = performance.now()
    active.set(node, counter)
    if (!frame) frame = requestAnimationFrame(tick)
  }
  paint(node, counter.value, format)
}

const viewportObserver = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) target.classList.toggle('in-viewport', isIntersecting)
})

export function observePanel(panel: HTMLElement) {
  viewportObserver?.observe(panel)
  return () => viewportObserver?.unobserve(panel)
}

function visiblePanel(node: HTMLElement) {
  return !document.hidden && !node.closest('[hidden]') && !!node.closest('.current .panel.in-viewport')
}

export function stopCounter(node: HTMLElement) {
  counters.delete(node)
  active.delete(node)
  if (!active.size && frame) {
    cancelAnimationFrame(frame)
    frame = 0
  }
}

export function motionTiming(element: Element): KeyframeAnimationOptions {
  const style = getComputedStyle(element)
  const token = style.getPropertyValue('--motion').trim()
  const ms = parseFloat(token) * (token.endsWith('ms') ? 1 : 1_000)
  return { duration: Number.isFinite(ms) ? ms : duration, easing: style.getPropertyValue('--ease-out').trim() || 'ease-out' }
}

interface RowPosition { node: HTMLTableRowElement; top: number; height: number }

export function animateRows(body: HTMLTableSectionElement, previous: ReadonlyMap<string, RowPosition>) {
  const next = new Map<string, RowPosition>()
  const clip = body.closest<HTMLElement>('.table-scroll')
  const canAnimate = clip && !reducedMotion() && visiblePanel(body) && typeof body.animate === 'function'
  const timing = canAnimate ? motionTiming(body) : undefined
  for (const node of body.querySelectorAll<HTMLTableRowElement>('[data-entity]')) {
    const key = node.dataset.entity
    if (!key) continue
    const { offsetTop: top, offsetHeight: height } = node
    next.set(key, { node, top, height })
    if (!canAnimate || top + height < clip.scrollTop || top > clip.scrollTop + clip.clientHeight) continue
    const old = previous.get(key)
    if (!old) node.animate([{ opacity: 0, transform: 'translateY(-5px)' }, { opacity: 1, transform: 'none' }], timing)
    else if (old.top !== top) {
      const visual = node.getBoundingClientRect().top
      for (const animation of node.getAnimations()) animation.cancel()
      const shift = old.top - top + visual - node.getBoundingClientRect().top
      node.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], timing)
    }
  }
  if (canAnimate) {
    for (const [key, { node, top, height }] of previous) {
      if (next.has(key) || top + height < clip.scrollTop || top > clip.scrollTop + clip.clientHeight) continue
      const overlay = document.createElement('table')
      overlay.className = 'exiting-row'
      overlay.setAttribute('aria-hidden', 'true')
      overlay.inert = true
      overlay.style.top = `${top}px`
      overlay.style.width = `${body.closest('table')?.offsetWidth ?? clip.clientWidth}px`
      const clone = node.cloneNode(true) as HTMLTableRowElement
      overlay.createTBody().append(clone)
      clip.append(overlay)
      const animation = overlay.animate([{ opacity: 0.85, transform: 'none' }, { opacity: 0, transform: 'translateY(5px)' }], timing)
      void animation.finished.then(() => overlay.remove(), () => overlay.remove())
    }
  }
  return next
}
