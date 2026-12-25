import { createPortal } from 'preact/compat'
import { useT } from '../../lib/i18n'
import { dash, modelLabel, type latestTelemetry } from '../data'
import { Icon } from '../Icon'
import { PanelCard, usePanelLayout, useScreenPanels, type LayoutSource } from '../Panels'
import { orgLayout, orgPanelIds } from '../panelLayout'
import { useWorkbenchFormats } from '../presentation'
import { representativeQuota } from '../quota'
import { roles, type Observed } from './history'
import { botRoles, modelName, tiers, type Field, type Settings, type Value } from './record'

type Quota = ReturnType<typeof latestTelemetry>['quota']
type Editor = {
  fields: Map<string, Field>; edits: Map<string, Value>; edit: (path: string, value: Value) => void
  disabled: boolean; testDisabled: boolean; test?: () => void
}
type Translate = ReturnType<typeof useT>
const icons = ['discord', 'intake', 'worker', 'verifying', 'develop'] as const

const layoutSource: LayoutSource = { key: 'tc-livetail.org.layout', ids: orgPanelIds, initial: () => orgLayout }

export function fieldName(path: string, settings: Settings, t: Translate) {
  const [prefix, part, suffix] = path.split('.')
  const tool = settings.tools.find(item => item.name === prefix)
  if (tool && part === 'models') return prefix + ' · ' + tool.models[Number(suffix)].name
  const names = ['autoUpdate', 'enabled', 'login', 'version', 'plan', 'endpoint', 'model', 'remote', 'language',
    'reasoning', 'mode', 'parallel', 'minutes', 'sync', 'adaptive', ...tiers, ...botRoles] as const
  return path.split('.').map(key => {
    const name = names.find(n => n === key)
    return name ? t(`org.${name}`) : key
  }).join(' · ')
}
export function display(value: Value, t: Translate) {
  return typeof value === 'boolean' ? t(value ? 'org.on' : 'org.off') : String(value)
}

function Flow({ observed }: { observed: Observed }) {
  const t = useT()
  return <div class="org-flow">{roles.map((role, index) => {
    const models = [...observed.models.get(role) ?? []]
    return <div key={role}>
      <span><Icon name={icons[index]} size={16} /></span><strong>{t(`org.${role}`)}</strong>
      <small class="wb-mono" title={models.join(' / ')}>{models.map(modelLabel).join(' / ') ||
        (role === 'develop' && observed.counts.has(role) ? 'push' : dash)}</small>
    </div>
  })}</div>
}

function Usage({ provider }: { provider?: NonNullable<Quota>['providers'][number] }) {
  const fmt = useWorkbenchFormats()
  const t = useT()
  const quota = provider && representativeQuota(provider.windows)
  if (!quota) return <small>{t('workbench.quotaUnknown')}</small>
  const used = 100 - quota.remaining
  const title = fmt.quotaWindow(quota.name) + ' · ' + fmt.quotaRemaining(quota.remaining)
  return <div class="org-usage" title={title}>
    <small>{fmt.quotaWindow(quota.name)}</small>
    <meter min={0} max={100} low={60} high={85} optimum={0} value={used} aria-label={title} />
    <small>{fmt.percent.format(used / 100)}</small>
  </div>
}

export function Configuration({ settings: s, editor, observed, quota, toolbar }: {
  toolbar?: HTMLElement | null
  settings?: Settings; editor: Editor; observed: Observed; quota?: Quota
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const { fields, edit, edits, disabled, test } = editor
  const guru = s?.guru
  const get = (path: string) => edits.get(path) ?? fields.get(path)!.value
  const name = (path: string) => fieldName(path, s!, t)
  function toggle(path: string) {
    return <button class="org-toggle" role="switch" aria-checked={!!get(path)} aria-label={name(path)}
      title={name(path)} disabled={disabled} onClick={() => edit(path, !get(path))}><span /></button>
  }
  function pick(path: string) {
    return <select aria-label={name(path)} title={String(get(path))} disabled={disabled} value={String(get(path))}
      onChange={e => edit(path, e.currentTarget.value)}>
      {fields.get(path)!.options!.map(option => <option key={option} value={option}>
        {path.endsWith('.model') || path.startsWith('roles.') ? modelLabel(option) : option}
      </option>)}
    </select>
  }
  const count = (n: number) => t('org.runs', { count: format.count(n) })
  const providers = quota?.providers ?? []
  const remaining = providers.filter(p => !s?.tools.some(tool => tool.name.toLowerCase() === p.name.toLowerCase()))
  const outdated = s?.tools.filter(tool => tool.version !== tool.latest) ?? []
  const known = new Set(s?.tools.flatMap(tool => tool.models.map(m => m.name)))
  const activeTiers = tiers.filter(tier => s?.tools.some(tool => tool.routes.some(r => r.tier === tier)))
  const labels = { roles: t('org.roles'), tools: t('org.tools'), models: t('org.models'), guru: 'guru', run: t('org.run') }
  const { panes, overlay, menu } = useScreenPanels(usePanelLayout(layoutSource), labels, { guru: !!s, run: !!s })
  return <div class="org-config">
    {toolbar && createPortal(menu, toolbar)}
    <PanelCard pane={panes.roles} className="org-panel org-roles" icon="orgTree" title={labels.roles}>
      <Flow observed={observed} />
      {s && <>
        <div class="org-matrix" style={{ '--providers': s.tools.length }}>
          <span />{s.tools.map(tool => <strong key={tool.name}>{tool.name}</strong>)}
          {activeTiers.map(tier => <div key={tier} class="org-tier">
            <span>{t(`org.${tier}`)}</span>{s.tools.map(tool => <div key={tool.name}>
              {tool.routes.some(r => r.tier === tier) ? <>
                {pick(tool.name + '.' + tier + '.model')}{pick(tool.name + '.' + tier + '.effort')}
              </> : dash}
            </div>)}
          </div>)}
        </div>
        <div class="org-bot">{botRoles.map(role => <label key={role}>{t(`org.${role}`)}{pick('roles.' + role)}</label>)}</div>
      </>}
    </PanelCard>
    <PanelCard pane={panes.tools} className="org-panel org-tools" icon="terminal" title={labels.tools}>
      {s && <div class="org-row"><span>{t('org.autoUpdate')}</span>{toggle('autoUpdate')}
        {outdated.length > 0 && <button disabled={disabled} onClick={() =>
          outdated.forEach(tool => edit(tool.name + '.version', tool.latest))}>{t('org.updateAll')}</button>}</div>}
      {s?.tools.map(tool => {
        const key = tool.name + '.'
        const update = key + 'version'
        return <div class="org-tool" key={tool.name}>
          <div class="org-row">{toggle(key + 'enabled')}<strong>{tool.name}</strong>
            {tool.loggedIn ? <small class="org-good">{t('org.loggedIn')}</small>
              : <><small>{t('org.login')}</small>{toggle(key + 'login')}</>}
          </div>
          <div class="org-row"><span class="wb-mono">{tool.version}</span>
            {tool.version === tool.latest ? <small>{t('org.latest')}</small> : <>
              <small class="wb-mono">→ {tool.latest}</small>
              <button disabled={disabled} aria-pressed={get(update) === tool.latest}
                onClick={() => edit(update, get(update) === tool.latest ? tool.version : tool.latest)}>
                <Icon name={get(update) === tool.latest ? 'end' : 'develop'} />{t('org.update')}
              </button>
            </>}
          </div>
          <div class="org-row">
            <Usage provider={providers.find(p => p.name.toLowerCase() === tool.name.toLowerCase())} />
            {pick(key + 'plan')}
          </div>
        </div>
      })}
      {remaining.map(p => <div class="org-tool" key={p.name}>
        <strong>{p.name}</strong>{p.model && <small>{p.model}</small>}<Usage provider={p} />
      </div>)}
      {!s && !remaining.length && <small>{t('org.missing')}</small>}
      {quota && <small>{format.dateTime.short(quota.at)}</small>}
    </PanelCard>
    <PanelCard pane={panes.models} className="org-panel org-models" icon="intake" title={labels.models}>
      {s?.tools.map(tool => <div key={tool.name}>
        <small>{tool.name}</small>
        {tool.models.map((m, i) => <div class="org-row" key={m.name}>
          {toggle(tool.name + '.models.' + i)}
          <span title={m.name} class="wb-mono wb-ellipsis">{modelLabel(m.name)}</span>
          {m.premium && <span title={t('org.premium')} role="img" aria-label={t('org.premium')}>☆</span>}
          {observed.runs.has(m.name) && <small>{count(observed.runs.get(m.name)!.size)}</small>}
        </div>)}
      </div>)}
      {[...observed.runs].filter(([name]) => !known.has(name)).map(([name, runs]) => <div key={name} class="org-row">
        <span class="wb-mono wb-ellipsis" title={name}>{modelLabel(name)}</span><small>{count(runs.size)}</small>
      </div>)}
      {!s && !observed.runs.size && <small>{t('org.missing')}</small>}
    </PanelCard>
    {s && <>
      <PanelCard pane={panes.guru} className="org-panel" icon="verifying" title={labels.guru}>
        {guru ? <>
          <div class="org-fields">
            <span>{t('org.endpoint')}</span>{pick('guru.endpoint')}
            <span>{t('org.model')}</span>
            <input aria-label={name('guru.model')} value={String(get('guru.model'))} list="org-model-list" maxLength={80}
              autoComplete="off" spellcheck={false} disabled={disabled} onInput={e => {
                const input = e.currentTarget
                if (input.value && !modelName(input.value.trimEnd())) input.value = ''
                edit('guru.model', input.value)
              }} />
            <datalist id="org-model-list">{guru.endpoints.find(e => e.url === get('guru.endpoint'))?.models.map(m =>
              <option key={m} value={m} />)}</datalist>
            {(['reasoning', 'language', 'mode', 'remote'] as const).map(key =>
              <div class="org-field" key={key}><span>{t(`org.${key}`)}</span>{key === 'remote' ? toggle('guru.remote') : pick('guru.' + key)}</div>)}
            <div class="org-field"><span>{t('org.apiKey')}</span><small>{t('org.apiKeyHost')}</small></div>
            <div class="org-field"><span>{t('org.llmCheck')}</span><small>{t('org.llmCheckAlways')}</small></div>
          </div>
          {get('guru.remote') === true && <small class="org-bad">{t('org.remoteWarning')}</small>}
          <div class="org-row">
            {test && <button disabled={editor.testDisabled || edits.size > 0} onClick={test}><Icon name="run" />{t('org.testGuru')}</button>}
            {guru.connected !== undefined && <small>{t(guru.connected ? 'org.connected' : 'org.disconnected')}</small>}
          </div>
        </> : <small>{t('org.missing')}</small>}
      </PanelCard>
      <PanelCard pane={panes.run} className="org-panel org-run" icon="balancer" title={labels.run}>
        <div class="org-fields">
          {(['parallel', 'minutes', 'adaptive', 'sync'] as const).map(key => {
            const path = 'run.' + key
            return <div class="org-field" key={key}><span>{t(`org.${key}`)}</span>
              {typeof s.run[key] === 'boolean' ? toggle(path) :
                <input type="number" min={1} max={1440} step={1} disabled={disabled} aria-label={name(path)}
                  value={Number.isNaN(get(path)) ? '' : Number(get(path))} onInput={e => edit(path, e.currentTarget.valueAsNumber)} />}
            </div>
          })}
        </div>
      </PanelCard>
    </>}
    {overlay}
  </div>
}
