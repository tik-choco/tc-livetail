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
  const next = format(Math.round(value))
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

const plain = (value: number) => String(value)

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
