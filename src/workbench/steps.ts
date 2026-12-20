import type { Step } from './activity'
import type { Task } from './data'

const executionPhases = new Set(['started', 'working', 'preparing', 'recovering', 'fixing'])

export function stepState(step: Step, task: Task): Step['state'] | 'unknown' {
  if (step.state !== 'running') return step.state
  return task.status === 'run' && executionPhases.has(task.type ?? '') && task.latestWork && task.latestWork.at <= step.at
    ? 'running' : 'unknown'
}

export function stepElapsed(step: Step, state: ReturnType<typeof stepState>, now: number) {
  return state === 'running' ? (step.elapsedMs ?? 0) + Math.max(0, now - step.at) : step.elapsedMs
}

export function graphStep(steps: readonly Step[], task: Task, hasWorkers: boolean) {
  let current: Step | undefined
  let latestFinished: Step | undefined
  let running = 0
  const history: Pick<Step, 'kind' | 'state'>[] = []
  let historyFull = false
  for (const step of steps) {
    if (hasWorkers && step.kind === 'delegate') continue
    const state = stepState(step, task)
    if (state === 'running') {
      current ??= step
      running++
    } else if (state !== 'unknown' && !historyFull) {
      latestFinished ??= step
      const previous = history.at(-1)
      if (previous?.kind === step.kind) {
        if (state === 'failed') previous.state = state
      } else if (history.length < 5) history.push({ kind: step.kind, state })
      else historyFull = true
    }
  }
  const step = current ?? latestFinished
  if (step) return { step, more: Math.max(0, running - 1), history: history.reverse() }
}
