import { useMemo } from 'preact/hooks'
import { useFormats, useLocale, useT } from '../lib/i18n'
import { LOCALE_TAGS } from '../lib/i18n/types'
import { localizedTitle, type EntitySettings } from '../view'
import type { Step, Worker } from './activity'
import { dash, hasModelVersion, minute, modelLabel, type Task } from './data'
import type { IconName } from './Icon'

export const stepIcon: Record<Step['kind'], IconName> = {
  test: 'test', build: 'build', lint: 'lint', install: 'install', github: 'github', git: 'git',
  search: 'research', edit: 'edit', web: 'web', delegate: 'overview', run: 'terminal',
}

export function stageIcon(stage?: string): IconName {
  switch (stage?.toLowerCase()) {
    case 'research': case 'investigating': return 'research'
    case 'approval': case 'review': return 'review'
    case 'qa': case 'verifying': case 'checking': case 'fixing': return 'verifying'
    case 'develop': case 'publishing': return 'develop'
    case 'main': case 'releasing': return 'main'
    case 'deploy': case 'deploying': return 'deploy'
    case 'waiting': case 'waiting_dependency': case 'queued': case 'enqueued': return 'wait'
    case 'interrupted': return 'halted'
    default: return 'working'
  }
}

export function taskIcon(task: Task): IconName {
  if (task.failed || task.failure.blocked) return 'blocked'
  if (task.entity.expired || task.type === 'interrupted') return 'halted'
  if (task.status === 'end') return task.entity.closed?.outcome === 'succeeded' ? 'end' : 'halted'
  if (task.status === 'wait') return stageIcon(task.stage) === 'review' ? 'review' : 'wait'
  return task.research ? 'research' : stageIcon(task.stage ?? task.type)
}

export function taskElapsed(task: Task, now: number) {
  return task.duration ?? (task.started === undefined ? undefined : Math.max(0, now - task.started))
}

export function repoName(repo?: string) {
  return repo?.slice(repo.indexOf('/') + 1)
}

export function outcomeName(outcome: string, t: ReturnType<typeof useT>) {
  switch (outcome) {
    case 'succeeded': return t('outcome.succeeded')
    case 'failed': return t('outcome.failed')
    case 'parked': return t('outcome.parked')
    case 'lost': return t('outcome.lost')
    case 'open': return t('outcome.open')
    default: return outcome
  }
}

const failures = ['publish_guru', 'policy_unexpected_change', 'secret_scan', 'worker_incomplete', 'worker_execution',
  'deploy_command', 'deploy_target_missing', 'review_hold', 'review_unrelated_commits', 'review_held_commits',
  'checks_regression', 'push_conflict'] as const
export function failureName(label: string, t: ReturnType<typeof useT>) {
  const key = failures.find((name) => name === label.replace(' · ', '_'))
  return key ? t(`failure.${key}`) : label
}

export function phaseLabel(type: string | undefined, t: ReturnType<typeof useT>) {
  switch (type) {
    case 'checking': case 'fixing': case 'verifying': case 'preparing': case 'recovering':
      return t(`workbench.phase_${type}`)
  }
}

export function modelTitle(model: string, t: ReturnType<typeof useT>) {
  const label = modelLabel(model)
  return !hasModelVersion(model) ? t('workbench.modelUnversioned', { model: label })
    : label === model ? model : `${label} · ${model}`
}

export function useWorkbenchFormats() {
  const formats = useFormats()
  const { locale } = useLocale()
  const t = useT()
  return useMemo(() => {
    const money = new Intl.NumberFormat(LOCALE_TAGS[locale], { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' })
    const unit = (unit: 'minute' | 'hour') => new Intl.NumberFormat(LOCALE_TAGS[locale], { style: 'unit', unit, unitDisplay: 'short' })
    const minutes = unit('minute')
    const hours = unit('hour')
    return {
      ...formats,
      money: (amount?: number) => amount === undefined ? dash : money.format(amount),
      count: (value?: number) => value === undefined ? dash : formats.number.format(value),
      share: (value: number) => formats.percent.format(Math.round(value) / 100),
      quotaWindow: (name: string) => {
        const [, before, period, after] = /^(?:(.+)[ -])?(5h|300m|7d|weekly|10080m)(?: (.+))?$/i.exec(name) ?? []
        if (!period) return name
        const model = [before, after].filter((part) => part && !/^(claude|codex|agy)$/i.test(part)).join(' ')
        return [t(/^(5h|300m)$/i.test(period) ? 'workbench.shortQuota' : 'workbench.weekQuota'), model].filter(Boolean).join(' · ')
      },
      quotaRemaining: (remaining?: number) => remaining === undefined ? t('workbench.quotaUnknown')
        : t('workbench.quotaRemaining', { value: formats.percent.format(remaining / 100) }),
      quotaStatus: (remaining?: number) => remaining === 0 ? t('workbench.quotaExhausted')
        : remaining !== undefined && remaining <= 20 ? t('workbench.quotaLow') : undefined,
      workerMinutes: (elapsed: number | undefined, limit: number) =>
        `${elapsed === undefined ? dash : formats.number.format(Math.floor(elapsed / minute))}/${formats.number.format(limit)}`,
      elapsed: (ms?: number) => {
        if (ms === undefined) return dash
        if (ms < minute) return formats.duration(ms)
        const count = Math.floor(ms / minute)
        if (count < 60) return minutes.format(count)
        return [hours.format(Math.floor(count / 60)), count % 60 ? minutes.format(count % 60) : undefined].filter(Boolean).join(' ')
      },
      stage: (settings: EntitySettings, stage?: string) => {
        if (!stage) return dash
        const title = localizedTitle(settings.stages.find(({ name }) => name === stage)?.title, locale)
        if (title) return title
        switch (stage) {
          case 'queued': case 'waiting': case 'working': case 'verifying': case 'research': case 'review':
            return t(`workbench.${stage}`)
          case 'running': return t('workbench.run')
          default: return stage
        }
      },
    }
  }, [formats, locale, t])
}

export function workerName(worker: Worker, t: ReturnType<typeof useT>) {
  return worker.n === undefined ? worker.id : t('workbench.workerName', { n: worker.n })
}

export function workerPreview(workers: readonly Worker[], expanded: boolean) {
  const limit = 3
  const remaining = Math.max(0, workers.length - limit)
  if (!remaining) return { visible: workers, remaining }
  // Worker events carry a snapshot time and elapsed duration.
  const started = (worker: Worker) => worker.at - (worker.elapsedMs ?? 0)
  const newest = [...workers].sort((a, b) => started(b) - started(a))
  return { visible: expanded ? newest : newest.slice(0, limit), remaining }
}

export function workerElapsed(worker: Worker, now: number, format: ReturnType<typeof useWorkbenchFormats>) {
  const elapsed = worker.state === 'running' ? (worker.elapsedMs ?? 0) + Math.max(0, now - worker.at) : worker.elapsedMs
  if (worker.limitMinutes === undefined) return format.elapsed(elapsed)
  return format.workerMinutes(elapsed, worker.limitMinutes)
}

export function workerTone(worker: Worker, now: number): IconName | 'active-work' {
  if (worker.state === 'failed') return 'blocked'
  if (worker.state === 'done') return 'wait'
  const elapsed = (worker.elapsedMs ?? 0) + Math.max(0, now - worker.at)
  return worker.limitMinutes !== undefined && elapsed >= (worker.limitMinutes - 5) * minute ? 'active-work' : 'worker'
}
