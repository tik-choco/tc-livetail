import { createPortal } from 'preact/compat'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import { repoPrefix } from '../activity'
import { dash } from '../data'
import { Icon } from '../Icon'
import { PanelCard, usePanelLayout, useScreenPanels, type LayoutSource, type Pane } from '../Panels'
import { improveLayout, improvePanelIds } from '../panelLayout'
import { failureName, useWorkbenchFormats } from '../presentation'
import { useSubmission } from '../review/submission'
import type { ScreenProps } from '../screens'
import { BulkRequest } from './BulkRequest'
import { display } from './Configuration'
import { issueDays, roles, type History, type Observed, type Problem } from './history'
import type { Analysis, Field, Proposal } from './record'

export type Item = Problem & { analysis?: Analysis; requested?: boolean }
const layoutSource: LayoutSource = { key: 'tc-livetail.improve.layout', ids: improvePanelIds, initial: () => improveLayout }
type Props = {
  screen: ScreenProps; history: History; problems: Item[]; observed: Observed; fields: Map<string, Field>
  dismiss: (key: string) => void; markRequested: (keys: string[]) => void; apply?: (proposals: Proposal[]) => void; disabled: boolean
}

function Bars({ bars, label }: { bars: { to: number; value?: number; title: string }[]; label: string }) {
  const fmt = useWorkbenchFormats()
  const max = Math.max(0, ...bars.map(b => b.value ?? 0))
  if (!bars.some(b => b.value !== undefined)) return null
  return <div class="org-bars" role="img" aria-label={label + ' · ' + bars.map(b => b.title).join(' / ')}>
    {bars.map(b => <span key={b.to} title={fmt.dateTime.short(b.to) + ' · ' + b.title}>
      <i style={{ height: (max && b.value ? 100 * b.value / max : 0) + '%' }} />
    </span>)}
  </div>
}

function Metrics({ history: { current, days, previous, start, end } }: { history: History }) {
  const t = useT()
  const fmt = useWorkbenchFormats()
  if (!current) return <small>{t('org.missing')}</small>
  return <div class="org-metrics">
    {(['successRate', 'median', 'perSuccess', 'complete'] as const).map(key => {
      const label = key === 'complete' ? t('org.complete') : t(`workbench.${key}`)
      const format = (v?: number) => v === undefined ? dash
        : key === 'successRate' ? fmt.percent.format(v) : key === 'median' ? fmt.elapsed(v)
          : key === 'perSuccess' ? fmt.money(v) : fmt.count(v)
      const value = current[key]
      const before = previous?.[key]
      const change = value !== undefined && before !== undefined ? value - before : undefined
      const gain = change && (key === 'successRate' || key === 'complete' ? change > 0 : change < 0)
      return <div key={key}>
        <div><small>{label}</small><strong class="wb-mono">{format(value)}</strong>
          {change !== undefined && <small class={change === 0 ? '' : gain ? 'org-good' : 'org-bad'}>
            {t('org.previous')} {change > 0 ? '+' : change < 0 ? '−' : ''}
            {key === 'successRate' ? fmt.number.format(Math.abs(change * 100)) + ' pt' : format(Math.abs(change))}
          </small>}
        </div>
        <Bars label={label} bars={days.map(d => ({ to: d.to, value: d.values[key], title: format(d.values[key]) }))} />
      </div>
    })}
    <small>{fmt.dateTime.short(start)} – {fmt.dateTime.short(end)}</small>
  </div>
}

export function issueTitle({ key, name, analysis }: Item, t: ReturnType<typeof useT>) {
  if (analysis) return analysis.title
  const step = (['test', 'build', 'lint'] as const).find(kind => key === 'step:' + kind)
  if (step) return t(`workbench.action_${step}`) + ' · ' + t('outcome.failed')
  if (key.startsWith('worker:')) return [...new Set(['worker', name]), t('outcome.failed')].join(' · ')
  return name === 'failed' || name === 'lost' ? t(`outcome.${name}`) : name === 'blocked' ? t('workbench.blocked') : failureName(name, t)
}

function Consult({ issue, screen, pane }: { issue: Item; screen: ScreenProps; pane: Pane }) {
  const t = useT()
  const [draft, setDraft] = useState('')
  const { submit, busy, reason, status } = useSubmission(screen)
  const title = issueTitle(issue, t)
  const repos = new Set(issue.events.map(e => e.task.repo))
  const repo = repos.size === 1 ? issue.events[0].task.repo : undefined
  async function ask() {
    const runs = [...new Set(issue.events.map(e => e.task.runId))].slice(0, 5)
    const text = [t('org.ask', { title }), issue.key, runs.join(', '), draft.trim()].filter(Boolean).join('\n')
    if (await submit((repo ? repoPrefix(repo) : '') + text)) {
      setDraft('')
      screen.openChat({ repo })
    }
  }
  return <PanelCard pane={pane} className="org-panel org-consult" icon="discord" title={t('org.consult')}>
    <div>{title}</div>
    <form onSubmit={e => { e.preventDefault(); void ask() }}>
      <input aria-label={t('org.question')} placeholder={t('org.question')} value={draft} maxLength={1500}
        disabled={!!reason || busy} onInput={e => setDraft(e.currentTarget.value)} />
      <button class="wb-approve" disabled={!!reason || busy} title={t('requests.send')} aria-label={t('requests.send')}>
        <Icon name="send" size={16} /></button>
    </form>
    <small role="status">{status ?? reason}</small>
  </PanelCard>
}

export function Improve({ screen, history, problems, observed, fields, dismiss, markRequested, apply, disabled }: Props) {
  const t = useT()
  const format = useWorkbenchFormats()
  const [selected, select] = useState<string>()
  const [picks, setPicks] = useState(new Map<string, boolean>())
  const issue = problems.find(p => p.key === selected) ?? problems[0]
  const analysis = issue?.analysis
  const title = (item: Item) => issueTitle(item, t)
  const chosen = (item: Item) => item.analysis?.state === 'open' ? item.analysis.proposals.filter(p =>
    fields.get(p.path)?.value !== p.value && (picks.get(p.id) ?? true)) : []
  const all = problems.flatMap(chosen)
  const proposals = issue ? chosen(issue) : []
  const ranked = problems.filter(p => p.analysis)
  const count = (n: number) => t('org.runs', { count: format.count(n) })
  const [limit, setLimit] = useState(6)
  const layout = usePanelLayout(layoutSource)
  const labels = { overview: t('org.overview'), problems: t('org.recent'), issue: t('org.detail'), consult: t('org.consult') }
  const { panes, overlay, menu } = useScreenPanels(layout, labels, { issue: !!issue, consult: !!issue })
  const heading = useRef<HTMLHeadingElement>(null)
  const focusIssue = useRef(false)
  useLayoutEffect(() => {
    // The panel has to be on the screen before its heading can take the focus.
    if (focusIssue.current) heading.current?.focus()
    focusIssue.current = false
  })
  function open(key: string) {
    select(key)
    setLimit(6)
    layout.reveal('issue')
  }
  return <div class="org-improve">
    {screen.toolbar && createPortal(menu, screen.toolbar)}
    <PanelCard pane={panes.overview} className="org-panel org-overview" icon="perSuccess" title={labels.overview}>
      <Metrics history={history} />
      <div class="org-insights">
        <div class="org-map">
          {roles.map(role => {
            const issues = problems.filter(p => p.events.some(e => e.role === role))
            const size = observed.counts.get(role)?.size
            const label = t(`org.${role}`)
            const info = <><strong>{label}</strong>{!!issues.length && <b>{issues.length}</b>}
              <span>{size === undefined ? dash : count(size)}</span>
              {role === 'worker' && [...observed.workers].map(([name, n]) =>
                <small key={name}>{name} · {format.count(n)}</small>)}
            </>
            return <div key={role}>{issues.length ? <button title={issues.map(title).join(' · ')}
              onClick={() => {
                focusIssue.current = true
                open(issues[(issues.findIndex(p => p === issue) + 1) % issues.length].key)
              }}>{info}</button> : <div>{info}</div>}</div>
          })}
        </div>
        {apply && !!all.length ? <div class="org-ranked">
          <div class="org-row"><small>{t('org.proposals')}</small>
            <button disabled={disabled} onClick={() => apply(all)}>{t('org.applyAll')}</button>
          </div>
          {ranked.map((p, index) => <button key={p.key} aria-pressed={p === issue} onClick={() => open(p.key)}>
            <span>{index + 1} · {title(p)}</span><small>{p.analysis?.effect}</small>
          </button>)}
        </div> : !!problems.length &&
          <BulkRequest screen={screen} problems={problems} markRequested={markRequested} />}
      </div>
    </PanelCard>
    <PanelCard pane={panes.problems} className="org-panel org-problems" icon="issues" title={labels.problems}>
      {!issue && <small>{t('org.none')}</small>}
      {problems.map(p => <button key={p.key} aria-pressed={p === issue}
        onClick={() => open(p.key)}>
        <strong>{title(p)}</strong>
        <small>{p.events[0].task.repo} · {count(p.events.length)}</small>
        <small class={p.requested || p.analysis?.state === 'watch' ? 'org-good' : 'org-bad'}>
          {t(p.requested ? 'org.requested' : p.analysis?.state === 'watch' ? 'org.watch' : 'org.unresolved')}
        </small>
      </button>)}
    </PanelCard>
    {issue && <>
      <PanelCard pane={panes.issue} className="org-panel org-detail" icon="end" title={labels.issue}>
        <h3 ref={heading} tabIndex={-1}>{title(issue)}</h3>
        <div class="org-event-info">
          <div>
            <small>{t('org.happened')}</small>
            {issue.events.slice(0, limit).map(({ at, task, detail }, index) =>
              <button key={index} title={task.title} onClick={() => screen.showTask(task.runId)}>
                <time>{format.dateTime.short(at)}</time><span>{detail} {task.repo && ' · ' + task.repo}</span>
              </button>)}
            {issue.events.length > limit && <button onClick={() => setLimit(limit + 20)}>{t('org.more')}</button>}
            {analysis && <><small>{t('org.cause')}</small><p>{analysis.cause}</p></>}
          </div>
          <div><small>{t('org.frequency')}</small>
            <Bars label={t('org.frequency')} bars={issueDays(issue, history).map(b => ({ ...b, title: count(b.value) }))} />
            {count(issue.events.length)}
          </div>
        </div>
        {analysis?.proposals.length ? <>
          <small>{t('org.proposals')}</small>
          {analysis.proposals.map(p => {
            const from = fields.get(p.path)!.value
            return <label key={p.id}>
              <input type="checkbox" checked={proposals.includes(p)}
                disabled={!apply || disabled || from === p.value || analysis.state === 'watch'}
                onChange={e => setPicks(new Map(picks).set(p.id, e.currentTarget.checked))} />
              {p.title}<small>{display(from, t)} → {display(p.value, t)}</small>
            </label>
          })}
        </> : !analysis && <small>{t('org.cause')} · {t('org.missing')}</small>}
        <div class="org-row">
          {apply && analysis?.state === 'open' && !!analysis.proposals.length &&
            <button class="wb-approve" disabled={disabled || !proposals.length} onClick={() => apply(proposals)}>
              <Icon name="end" />{t('org.apply')}</button>}
          <button onClick={() => dismiss(issue.key)}>{t('org.dismiss')}</button>
        </div>
      </PanelCard>
      <Consult key={issue.key} pane={panes.consult} issue={issue} screen={screen} />
    </>}
    {overlay}
  </div>
}
