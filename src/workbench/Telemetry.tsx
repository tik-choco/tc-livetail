import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { asTime } from '../view'
import { useT } from '../lib/i18n'
import { dash, modelBadge, telemetryAge, type latestTelemetry } from './data'
import { Icon, type IconName } from './Icon'
import { useWorkbenchFormats } from './presentation'
import { nextQuotaReset, providerPaused, remainingPercent, representativeQuota } from './quota'

type Readings = ReturnType<typeof latestTelemetry>

export type ProviderActivity = ReadonlyMap<string, { running: number; models: ReadonlySet<string> }>

export function Telemetry({ host, quota, now, activity }: Readings & { now: number; activity: ProviderActivity }) {
  if (!host && !quota) return null
  return <div class="wb-telemetry">
    {quota && <Quota data={quota} activity={activity} now={now} stale={now - quota.at >= telemetryAge} />}
    {host && <Host data={host} stale={now - host.at >= telemetryAge} />}
  </div>
}

function ReadingsCard({ kind, stale, at, summary, details }: {
  kind: 'quota' | 'host'
  stale: boolean
  at: number
  summary: ComponentChildren
  details: ComponentChildren
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const [expanded, setExpanded] = useState(false)
  return <section class={`wb-card wb-reading wb-${kind}`} data-stale={stale || undefined} aria-labelledby={`wb-${kind}-title`}>
    <h2 class="wb-sr" id={`wb-${kind}-title`}>{t(`workbench.${kind}`)}</h2>
    {stale && <time class="wb-reading-time" dateTime={new Date(at).toISOString()}>
      {t('workbench.staleReading', { time: format.dateTime.format(at) })}
    </time>}
    {expanded ? <div class="wb-reading-details">{details}</div> : summary}
    <button type="button" class="wb-reading-toggle" aria-expanded={expanded}
      title={t(expanded ? 'workbench.hideDetails' : 'workbench.showDetails')}
      aria-label={t(expanded ? 'workbench.hideDetails' : 'workbench.showDetails')} onClick={() => setExpanded(!expanded)}>
      <Icon name="chevron" />
    </button>
  </section>
}

function Meter({ ratio }: { ratio?: number }) {
  return <span class="wb-meter" aria-hidden="true"><span style={{ width: `${(ratio ?? 0) * 100}%` }} /></span>
}

function QuotaMeter({ name, remaining, reset }: { name?: string; remaining?: number; reset?: number }) {
  const t = useT()
  const format = useWorkbenchFormats()
  const value = format.quotaRemaining(remaining)
  const status = format.quotaStatus(remaining)
  const tone = remaining === undefined ? undefined : remaining > 50 ? 'high' : remaining > 20 ? 'mid' : 'low'
  return <div class="wb-quota-window" data-remaining={tone}>
    {name && <span class="wb-quota-window-name">{format.quotaWindow(name)}</span>}
    {remaining !== undefined && <span class="wb-meter" role="meter"
      aria-label={name ? format.quotaWindow(name) : t('workbench.quota')}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining}
      aria-valuetext={[value, status].filter(Boolean).join(' · ')}>
      <span style={{ width: `${remaining}%` }} />
    </span>}
    <span class="wb-quota-value wb-mono">{value}</span>
    {status && <small class="wb-quota-status">{status}</small>}
    {reset !== undefined && <time dateTime={new Date(reset).toISOString()} class="wb-quota-reset">
      {t('workbench.resets', { value: format.dateTime.format(reset) })}
    </time>}
  </div>
}

const Quota = memo(function Quota({ data, stale, activity, now }: {
  data: NonNullable<Readings['quota']>; stale: boolean; activity: ProviderActivity; now: number
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  return <ReadingsCard kind="quota" stale={stale} at={data.at} summary={
    data.providers.length ? <ul class="wb-providers">{data.providers.map((provider, index) => {
      const window = representativeQuota(provider.windows)
      const reset = nextQuotaReset(provider.windows, now)
      const badge = modelBadge(provider.name)
      return <li key={index}>
        <div class="wb-provider-heading">
          <span class="wb-model" data-model={badge}>{badge}</span><ProviderName name={provider.name} version={provider.model} activity={activity} />
          {providerPaused(provider) && <small class="wb-provider-paused">{t('workbench.paused')}</small>}
          {provider.share !== undefined && <small class="wb-provider-share">{t('workbench.share')} {format.percent.format(provider.share / 100)}</small>}
        </div>
        <QuotaMeter name={window?.name} remaining={window?.remaining} />
        {reset !== undefined && <time class="wb-quota-reset" dateTime={new Date(reset).toISOString()}>
          {t('workbench.nextReset', { value: format.dateTime.short(reset) })}
        </time>}
      </li>
    })}</ul> : <p class="wb-empty">{t('workbench.telemetryEmpty')}</p>
  } details={<QuotaDetails data={data} activity={activity} />} />
})

function ProviderName({ name, version, activity }: { name: string; version?: string; activity: ProviderActivity }) {
  const backend = modelBadge(name)
  const display = ({ CL: 'Claude', CX: 'Codex', AG: 'Antigravity' } as Record<string, string>)[backend] ?? name
  const versions = version ?? [...activity.get(backend)?.models ?? []].join(' · ')
  return <span class="wb-ellipsis wb-provider-name" title={versions ? `${display} · ${versions}` : display}>
    {display}{versions && <small class="wb-mono"> {versions}</small>}
  </span>
}

export function QuotaDetails({ data, activity }: { data?: Readings['quota']; activity: ProviderActivity }) {
  const t = useT()
  const format = useWorkbenchFormats()
  if (!data?.providers.length) return <p class="wb-empty">{t('workbench.telemetryEmpty')}</p>
  return <>{data.providers.map((provider, index) => {
    const { name, windows, share, running, model: version } = provider
    const badge = modelBadge(name)
    const count = running ?? activity.get(badge)?.running
    return <section class="wb-provider-detail" key={index} aria-label={name}>
      <header class="wb-provider-heading">
        <span class="wb-model" data-model={badge}>{badge}</span><ProviderName name={name} version={version} activity={activity} />
        {providerPaused(provider) && <small class="wb-provider-paused">{t('workbench.paused')}</small>}
        <small class="wb-provider-share">{[count === undefined ? undefined : `${t('workbench.run')} ${format.count(count)}`,
          share === undefined ? undefined : `${t('workbench.share')} ${format.percent.format(share / 100)}`].filter(Boolean).join(' · ')}</small>
      </header>
      <ul>{windows.map((window, i) => <li key={i}>
        <QuotaMeter name={window.name} remaining={remainingPercent(window.usedPercent)} reset={asTime(window.resetsAt)} />
      </li>)}</ul>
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
  const top = data.top.command ? data.top : leading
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
      <div><span title={label} aria-label={label}><Icon name={icon} size={13} />{icon === 'disk' && label}</span><span>{value}</span></div>
      <Meter ratio={ratio} />
    </li>)}</ul>
    <p class="wb-host-line">{load}
      {top && <span>{t('workbench.top')} {top.command ?? dash} {percent(top.cpu)}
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
