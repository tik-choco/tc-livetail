import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { asTime } from '../view'
import { useT } from '../lib/i18n'
import { ModelName } from './ModelName'
import { dash, modelBadge, modelLabel, modelTitle, telemetryAge, type latestTelemetry } from './data'
import { Icon, type IconName } from './Icon'
import { useWorkbenchFormats } from './presentation'
import { ResizeGrips, usePanelSize } from './ResizeGrips'
import { providerPaused, remainingPercent, representativeQuota } from './quota'

type Readings = ReturnType<typeof latestTelemetry>

export type ProviderActivity = ReadonlyMap<string, { running: number; models: ReadonlyMap<string, number>; recent: ReadonlySet<string> }>

// Running models of one agent, or the models it used most recently when none is running.
function agentModels(activity: ProviderActivity, key: string) {
  const agent = activity.get(key)
  return agent ? [...agent.models.size ? agent.models.keys() : agent.recent] : []
}

export function activeModels(activity: ProviderActivity) {
  const running = [...activity.values()].flatMap(({ models }) => [...models.keys()])
  return running.length ? running : [...activity.values()].flatMap(({ recent }) => [...recent])
}
type PanelGrips = ReturnType<typeof usePanelSize>['grips']
type ShowBalancer = (element: HTMLElement) => void

export function Telemetry({ host, quota, now, activity, showBalancer }: Readings & {
  now: number; activity: ProviderActivity; showBalancer: ShowBalancer
}) {
  const height = usePanelSize('telemetry', 0, 90)
  const width = usePanelSize('quota', 240)
  if (!host && !quota) return null
  return <div class="wb-telemetry" style={{ '--telemetry-height': height.height, '--reading-width': width.width }}>
    <ResizeGrips {...height.grips} directions={['n']} />
    {quota && <Quota data={quota} grips={host && width.grips} activity={activity} stale={now - quota.at >= telemetryAge} showBalancer={showBalancer} />}
    {host && <Host data={host} stale={now - host.at >= telemetryAge} />}
  </div>
}

function ReadingsCard({ kind, stale, at, summary, details, showBalancer, grips }: {
  kind: 'quota' | 'host'
  stale: boolean
  at: number
  summary: ComponentChildren
  details: ComponentChildren
  showBalancer?: ShowBalancer
  grips?: PanelGrips
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const [expanded, setExpanded] = useState(false)
  const label = t('workbench.balancer') + ' · ' + t('settings.auto')
  return <section class={`wb-card wb-reading wb-${kind}`} data-stale={stale || undefined} aria-labelledby={`wb-${kind}-title`}>
    {grips && <ResizeGrips {...grips} directions={['e']} />}
    <div class="wb-reading-content">
      <h2 class="wb-sr" id={`wb-${kind}-title`}>{t(`workbench.${kind}`)}</h2>
      {stale && <time class="wb-reading-time" dateTime={new Date(at).toISOString()}>
        {t('workbench.staleReading', { time: format.dateTime.format(at) })}
      </time>}
      {expanded ? <div class="wb-reading-details">{details}</div> : summary}
      <div class="wb-reading-actions">
        {showBalancer && <button type="button" class="wb-auto" title={label} aria-label={label} aria-haspopup="dialog"
          onClick={({ currentTarget }) => showBalancer(currentTarget)}><Icon name="balancer" />{t('settings.auto')}</button>}
        <button type="button" class="wb-reading-toggle" aria-expanded={expanded}
          title={t(expanded ? 'workbench.hideDetails' : 'workbench.showDetails')}
          aria-label={t(expanded ? 'workbench.hideDetails' : 'workbench.showDetails')} onClick={() => setExpanded(!expanded)}>
          <Icon name="chevron" />
        </button>
      </div>
    </div>
  </section>
}

function Meter({ ratio }: { ratio?: number }) {
  return <span class="wb-meter" aria-hidden="true"><span style={{ width: `${(ratio ?? 0) * 100}%` }} /></span>
}

function QuotaMeter({ name, remaining, reset, compact }: { name?: string; remaining?: number; reset?: number; compact?: boolean }) {
  const t = useT()
  const format = useWorkbenchFormats()
  const value = format.quotaRemaining(remaining)
  const status = format.quotaStatus(remaining)
  const tone = remaining === undefined ? undefined : remaining > 50 ? 'high' : remaining > 20 ? 'mid' : 'low'
  return <div class="wb-quota-window" data-remaining={tone}>
    {!compact && name && <span class="wb-quota-window-name">{format.quotaWindow(name)}</span>}
    {remaining !== undefined && <span class="wb-meter" role="meter"
      aria-label={name ? format.quotaWindow(name) : t('workbench.quota')}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining}
      aria-valuetext={[value, status].filter(Boolean).join(' · ')}>
      <span style={{ width: `${remaining}%` }} />
    </span>}
    <span class="wb-quota-value wb-mono">{compact ? remaining === undefined ? dash : format.percent.format(remaining / 100) : value}</span>
    {!compact && status && <small class="wb-quota-status">{status}</small>}
    {reset !== undefined && <time dateTime={new Date(reset).toISOString()} class="wb-quota-reset">
      {t('workbench.resets', { value: format.dateTime.format(reset) })}
    </time>}
  </div>
}

const Quota = memo(function Quota({ data, stale, activity, showBalancer, grips }: {
  data: NonNullable<Readings['quota']>; stale: boolean; activity: ProviderActivity; showBalancer: ShowBalancer; grips?: PanelGrips
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  return <ReadingsCard kind="quota" grips={grips} stale={stale} at={data.at} showBalancer={showBalancer} summary={
    data.providers.length ? <ul class="wb-providers">{data.providers.map((provider, index) => {
      const window = representativeQuota(provider.windows)
      const badge = modelBadge(provider.name)
      const paused = providerPaused(provider)
      const share = provider.share === undefined ? format.quotaStatus(window?.remaining)
        : `${t('workbench.share')} ${format.share(provider.share)}`
      const title = provider.windows.map(({ name, usedPercent, resetsAt }) => {
        const reset = asTime(resetsAt)
        const remaining = remainingPercent(usedPercent)
        return [format.quotaWindow(name), format.quotaRemaining(remaining), format.quotaStatus(remaining),
          reset !== undefined && t('workbench.resets', { value: format.dateTime.format(reset) })].filter(Boolean).join(' · ')
      }).join('\n')
      return <li key={index} title={title}>
        <span class="wb-model">{badge}</span>
        <ProviderName name={provider.name} version={provider.model} activity={activity} />
        <QuotaMeter compact name={window?.name} remaining={window?.remaining} />
        <small class={paused ? 'wb-provider-paused' : 'wb-provider-share wb-mono'}>{paused ? t('workbench.paused') : share ?? dash}</small>
      </li>
    })}</ul> : <p class="wb-empty">{t('workbench.telemetryEmpty')}</p>
  } details={<QuotaDetails data={data} activity={activity} />} />
})

function ProviderName({ name, version, activity }: { name: string; version?: string; activity: ProviderActivity }) {
  const backend = modelBadge(name)
  const display = ({ CL: 'Claude', CX: 'Codex', AG: 'Antigravity' } as Record<string, string>)[backend] ?? name
  const versions = version ?? [...new Set(agentModels(activity, backend).map(modelLabel))].join(' · ')
  return <span class="wb-ellipsis wb-provider-name" title={versions ? `${display} · ${versions}` : display}>
    {display}{versions && <small class="wb-mono"> {versions}</small>}
  </span>
}

function QuotaWindows({ windows }: { windows: NonNullable<Readings['quota']>['providers'][number]['windows'] }) {
  return <ul>{windows.map((window, i) => <li key={i}>
    <QuotaMeter name={window.name} remaining={remainingPercent(window.usedPercent)} reset={asTime(window.resetsAt)} />
  </li>)}</ul>
}

export function Allocation({ data, activity }: { data?: Readings['quota']; activity: ProviderActivity }) {
  const t = useT()
  const format = useWorkbenchFormats()
  const providers = new Map(data?.providers.map((provider) => [modelBadge(provider.name), provider]))
  const keys = [...new Set([...providers.keys(), ...[...activity].flatMap(([key, { running }]) => running ? [key] : [])])]
  const total = [...activity.values()].reduce((sum, value) => sum + value.running, 0)
  if (!keys.length) return <p class="wb-empty">{t('workbench.telemetryEmpty')}</p>
  const share = (key: string) => total ? (activity.get(key)?.running ?? 0) / total : (providers.get(key)?.share ?? 0) / 100
  return <div class="wb-allocation">
    <p>{t(total ? 'workbench.observed' : 'workbench.share')}</p>
    <div class="wb-allocation-bar" aria-hidden="true">{keys.map((key) =>
      <span key={key} data-agent={key} style={{ width: share(key) * 100 + '%' }} />)}</div>
    {keys.map((key) => {
      const provider = providers.get(key)
      const name = provider?.name ?? key
      const observed = activity.get(key)
      const tightest = provider && representativeQuota(provider.windows)
      return <section class="wb-provider-detail" data-agent={key} key={key}>
        <header class="wb-provider-heading">
          <ProviderName name={name} version="" activity={activity} />
          {total > 0 && <small>{t('workbench.run')} {format.count(observed?.running ?? 0)}</small>}
          <strong>{total || provider?.share !== undefined ? format.share(share(key) * 100) : dash}</strong>
        </header>
        {observed && [...observed.models].map(([model, count]) =>
          <div class="wb-allocation-model wb-mono" key={model}>
            <span class="wb-ellipsis" title={modelTitle(model, t)}>{modelLabel(model)}</span><Meter ratio={count / total} />
            <span>{format.percent.format(count / total)}</span>
          </div>)}
        {!observed?.running && (provider?.model ? <small class="wb-mono">{provider.model}</small>
          : !!observed?.recent.size && <small class="wb-allocation-recent">{t('workbench.recentModels')} {[...observed.recent].map((model) =>
            <ModelName key={model} model={model} />)}</small>)}
        {provider && providerPaused(provider) && <p class="wb-provider-paused">
          {t('workbench.paused')} · {format.quotaRemaining(tightest?.remaining)}
        </p>}
        {provider && provider.windows.length > 0 && <details>
          <summary>{tightest ? [format.quotaWindow(tightest.name), format.quotaRemaining(tightest.remaining),
            format.quotaStatus(tightest.remaining)].filter(Boolean).join(' · ') : t('workbench.quota')}</summary>
          <QuotaWindows windows={provider.windows} />
        </details>}
      </section>
    })}
  </div>
}

function QuotaDetails({ data, activity }: { data?: Readings['quota']; activity: ProviderActivity }) {
  const t = useT()
  const format = useWorkbenchFormats()
  if (!data?.providers.length) return <p class="wb-empty">{t('workbench.telemetryEmpty')}</p>
  return <>{data.providers.map((provider, index) => {
    const { name, windows, share, running, model: version } = provider
    const badge = modelBadge(name)
    const count = running ?? (activity.get(badge)?.running || undefined)
    return <section class="wb-provider-detail" key={index} aria-label={name}>
      <header class="wb-provider-heading">
        <span class="wb-model" data-model={badge}>{badge}</span><ProviderName name={name} version={version} activity={activity} />
        {providerPaused(provider) && <small class="wb-provider-paused">{t('workbench.paused')}</small>}
        <small class="wb-provider-share">{[count === undefined ? undefined : `${t('workbench.run')} ${format.count(count)}`,
          share === undefined ? undefined : `${t('workbench.share')} ${format.share(share)}`].filter(Boolean).join(' · ')}</small>
      </header>
      <QuotaWindows windows={windows} />
    </section>
  })}</>
}

const Host = memo(function Host({ data, stale }: { data: NonNullable<Readings['host']>; stale: boolean }) {
  const t = useT()
  const format = useWorkbenchFormats()
  function bytes(value?: number) {
    if (value === undefined) return dash
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
    const unit = Math.min(units.length - 1, value > 1 ? Math.floor(Math.log(value) / Math.log(1024)) : 0)
    return `${format.number.format(Math.round(value / 1024 ** unit * 10) / 10)} ${units[unit]}`
  }
  function percent(value?: number) {
    return value === undefined ? dash : format.percent.format(value / 100)
  }
  function free({ total, amount }: typeof data.mem) {
    return total !== undefined && amount !== undefined && amount <= total ? total - amount : undefined
  }
  function time(seconds?: number) {
    if (seconds === undefined) return dash
    const pad = (value: number) => String(Math.floor(value)).padStart(2, '0')
    const hours = Math.floor(seconds / 3600)
    return `${hours ? `${hours}:` : ''}${pad(seconds % 3600 / 60)}:${pad(seconds % 60)}`
  }
  function uptime(seconds: number) {
    const days = Math.floor(seconds / 86400)
    const hours = String(Math.floor(seconds % 86400 / 3600)).padStart(2, '0')
    const minutes = String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')
    return days ? t('workbench.daysTime', { days: format.count(days), time: `${hours}:${minutes}` }) : `${hours}:${minutes}`
  }
  const load = `${t('workbench.load')} ${data.load.length ? data.load.map(format.count).join(' ') : dash}`
  const leading = data.procs.reduce<typeof data.procs[number] | undefined>((top, proc) =>
    (proc.cpu ?? -1) > (top?.cpu ?? -1) ? proc : top, undefined)
  const matches = leading && leading.cpu === data.top.cpu &&
    (leading.command === data.top.command || leading.command?.startsWith(data.top.command + ' '))
  const top = data.top.command && !matches ? data.top : leading ?? data.top
  const stats = [
    ['Mem', data.mem, 'memory'], ['Swap', data.swap, 'memory'],
  ] as const
  const items: { icon: IconName; label: string; value: string; ratio?: number }[] = [
    { icon: 'cpu', label: t('workbench.cpu'), value: percent(data.cpu), ratio: data.cpu === undefined ? undefined : data.cpu / 100 },
    { icon: 'memory', label: t('workbench.memory'), value: t('workbench.free', { value: bytes(free(data.mem)) }), ratio: data.mem.ratio },
    ...data.disks.map((disk) => ({ icon: 'disk' as const, label: disk.name,
      value: t('workbench.free', { value: bytes(disk.amount) }), ratio: disk.ratio })),
  ]
  return <ReadingsCard kind="host" stale={stale} at={data.at} summary={<>
    <ul class="wb-host-meters">{items.map(({ icon, label, value, ratio }, index) => <li key={index} data-meter={icon}>
      <div><span class="wb-ellipsis" title={label} aria-label={label}><Icon name={icon} size={14} />{label}</span><span>{value}</span></div>
      <Meter ratio={ratio} />
    </li>)}</ul>
    <p class="wb-host-line">{load}
      {top.command && <span>{t('workbench.top')} {top.command} {percent(top.cpu)}
        {'task' in top && top.task ? ` (${top.task})` : ''}</span>}
    </p>
  </>} details={<>
    <p class="wb-host-line">{load}
      {data.processes !== undefined && <span>{t('workbench.processes', { count: format.count(data.processes) })}</span>}
      {data.running !== undefined && <span>{t('workbench.run')} {format.count(data.running)}</span>}
      {data.uptime !== undefined && <span>{t('workbench.uptime', { value: uptime(data.uptime) })}</span>}
    </p>
    <div class="wb-host-grid">
      <div class="wb-host-bars">
        {!!data.cores.length && <ul class="wb-cores" style={{ '--core-rows': Math.ceil(data.cores.length / 2) }}>
          {data.cores.map((cpu, index) => <li key={index} aria-label={t('workbench.core', { n: index + 1 })}>
            <span>{index + 1}</span><Meter ratio={cpu === undefined ? undefined : cpu / 100} /><span>{percent(cpu)}</span>
          </li>)}
        </ul>}
        <ul class="wb-capacity">
          {stats.map(([label, capacity, tone]) => <li key={label} data-meter={tone}>
            <span title={t(label === 'Mem' ? 'workbench.memory' : 'workbench.swap')}>{label}</span>
            <Meter ratio={capacity.ratio} />
            <span>{t('workbench.used', { value: bytes(capacity.amount) })} · {t('workbench.free', { value: bytes(free(capacity)) })}</span>
          </li>)}
          {data.disks.length > 0 && <li class="wb-capacity-heading">{t('workbench.storage')}</li>}
          {data.disks.map((disk, index) => <li key={index} data-meter="disk"><span>{disk.name}</span>
            <Meter ratio={disk.ratio} /><span>{t('workbench.free', { value: bytes(disk.amount) })} / {bytes(disk.total)}</span>
          </li>)}
        </ul>
      </div>
      {!!data.procs.length && <div class="wb-processes" tabIndex={0} role="region"
        aria-label={t('workbench.processes', { count: format.count(data.processes ?? data.procs.length) })}>
        <table class="wb-table wb-mono"><thead><tr>
          {['PID', 'CPU%', 'MEM%', 'TIME+', 'COMMAND', t('workbench.processTask')].map((label) => <th key={label} scope="col">{label}</th>)}
        </tr></thead><tbody>
          {data.procs.map((proc, index) => <tr key={`${proc.pid}:${index}`}>
            <td>{proc.pid}</td><td>{format.count(proc.cpu)}</td><td>{format.count(proc.mem)}</td>
            <td>{time(proc.seconds)}</td><td>{proc.command}</td><td>{proc.task ?? dash}</td>
          </tr>)}
        </tbody></table>
      </div>}
    </div>
  </>} />
})
