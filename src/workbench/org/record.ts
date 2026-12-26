import { requestFits } from '../../attachments'
import { distinct, label, list, object, revision, uint } from '../review/guards'
import { previewUrl } from '../review/record'

export const tiers = ['lead', 'simple', 'normal', 'hard', 'expert'] as const
export const botRoles = ['intake', 'work', 'judge'] as const
export const agents = ['Claude', 'Codex', 'Antigravity'] as const
export type Tool = {
  name: typeof agents[number]; enabled: boolean; loggedIn: boolean; version: string; latest: string
  plan: string; plans: string[]; efforts: string[]
  models: { name: string; enabled: boolean; premium: boolean }[]
  routes: { tier: typeof tiers[number]; model: string; effort: string }[]
}
export type Settings = {
  autoUpdate: boolean; tools: Tool[]; roles: Record<typeof botRoles[number], string>
  // Omitted when the host cannot publish its guru connection, such as a LAN address.
  guru?: {
    endpoint: string; endpoints: { url: string; models: string[] }[]; model: string
    reasoning: string; language: string; mode: string; remote: boolean; connected?: boolean
  }
  run: { parallel: number; minutes: number; adaptive: boolean; sync: boolean }
}
export type Value = string | boolean | number
export type Change = { path: string; value: Value }
export type Proposal = Change & { id: string; title: string }
export type Analysis = {
  key: string; title: string; cause: string; effect?: string; state: 'open' | 'watch'; proposals: Proposal[]
}
export type OrgRecord = { rev: number; commands: string[]; settings?: Settings; issues?: Analysis[]; notice?: string }

const includes = (values: readonly unknown[], item: unknown) => values.includes(item)
const flag = (v: unknown) => typeof v === 'boolean'
export const modelName = (v: unknown) => typeof v === 'string'
  && /^(?!sk-|gh[pousr]_|github_pat_|AIza|AKIA)[a-z0-9][a-z0-9:_.+ /-]{0,79}$/i.test(v) && v.trim() === v
const token = (v: unknown) => modelName(v) && label(v, 32)
const unique = <T>(values: T[]) => new Set(values).size === values.length
const bounded = (v: unknown) => uint(v, 1440) && v > 0
const reasoning = ['none', 'low', 'medium', 'high']
const languages = ['ja', 'en', 'zh']
const modes = ['normal', 'strict']
function tool(v: unknown): v is Tool {
  if (!object(v, 'name enabled loggedIn version latest plan plans efforts models routes')
    || !includes(agents, v.name) || !flag(v.enabled) || !flag(v.loggedIn)
    || !token(v.version) || !token(v.latest)
    || !distinct(v.plans, 16, token) || !includes(v.plans, v.plan)
    || !distinct(v.efforts, 12, token) || !v.efforts.length
    || !list(v.models, 32, m => object(m, 'name enabled premium') && modelName(m.name) && flag(m.enabled) && flag(m.premium))) return false
  const models = (v.models as Tool['models']).map(m => m.name)
  const efforts = v.efforts
  return !!models.length && unique(models) && list(v.routes, 5, r => object(r, 'tier model effort')
    && includes(tiers, r.tier) && includes(models, r.model) && includes(efforts, r.effort))
    && unique((v.routes as Tool['routes']).map(r => r.tier))
}
function guru(g: unknown): g is NonNullable<Settings['guru']> {
  if (!object(g, 'endpoint endpoints model reasoning language mode remote connected')
    || !modelName(g.model) || !flag(g.remote) || (g.connected !== undefined && !flag(g.connected))
    || !includes(reasoning, g.reasoning) || !includes(languages, g.language) || !includes(modes, g.mode)
    || !list(g.endpoints, 8, e => object(e, 'url models') && label(e.url, 256) && !!previewUrl(e.url)
      && /^https?:\/\/[\w.:-]+(?:\/v1)?\/?$/.test(e.url) && distinct(e.models, 32, modelName))) return false
  const urls = (g.endpoints as NonNullable<Settings['guru']>['endpoints']).map(e => e.url)
  return unique(urls) && includes(urls, g.endpoint)
}
function settings(v: unknown): v is Settings {
  if (!object(v, 'autoUpdate tools roles guru run') || !flag(v.autoUpdate)
    || !list(v.tools, 3, tool) || !v.tools.length) return false
  const tools = v.tools as Tool[]
  const models = tools.flatMap(t => t.models.map(m => m.name))
  const { roles, run } = v
  return unique(tools.map(t => t.name)) && object(roles, 'intake work judge')
    && botRoles.every(role => includes(models, roles[role]))
    && object(run, 'parallel minutes adaptive sync') && bounded(run.parallel) && bounded(run.minutes)
    && flag(run.adaptive) && flag(run.sync)
    && (v.guru === undefined || guru(v.guru))
}

export type Field = { value: Value; options?: string[]; accepts: (value: unknown) => boolean }
// Paths are opaque keys, never interpreted as object access supplied by the host.
export function settingsFields(s?: Settings) {
  const fields = new Map<string, Field>()
  if (!s) return fields
  function add(path: string, value: Value, options?: string[]) {
    const accepts = options ? (v: unknown) => includes(options, v)
      : typeof value === 'boolean' ? flag : typeof value === 'number' ? bounded : modelName
    fields.set(path, { value, options, accepts })
  }
  add('autoUpdate', s.autoUpdate)
  for (const tool of s.tools) {
    const key = tool.name + '.'
    add(key + 'enabled', tool.enabled)
    if (!tool.loggedIn) add(key + 'login', false)
    if (tool.latest !== tool.version) add(key + 'version', tool.version, [tool.version, tool.latest])
    add(key + 'plan', tool.plan, tool.plans)
    tool.models.forEach((model, i) => add(key + 'models.' + i, model.enabled))
    for (const route of tool.routes) {
      add(key + route.tier + '.model', route.model, tool.models.map(m => m.name))
      add(key + route.tier + '.effort', route.effort, tool.efforts)
    }
  }
  const models = [...new Set(s.tools.flatMap(t => t.models.map(m => m.name)))]
  for (const role of botRoles) add('roles.' + role, s.roles[role], models)
  const g = s.guru
  if (g) {
    add('guru.endpoint', g.endpoint, g.endpoints.map(e => e.url))
    add('guru.model', g.model)
    add('guru.reasoning', g.reasoning, reasoning)
    add('guru.language', g.language, languages)
    add('guru.mode', g.mode, modes)
    add('guru.remote', g.remote)
  }
  for (const [k, value] of Object.entries(s.run)) add('run.' + k, value)
  return fields
}

export function parseOrg(r: unknown): OrgRecord | undefined {
  if (!object(r, 'rev commands settings issues notice') || !revision(r.rev)
    || !distinct(r.commands, 3, c => includes(['save', 'apply', 'testGuru'], c))
    || (r.notice !== undefined && !label(r.notice, 300))
    || (r.settings !== undefined && !settings(r.settings)) || (!r.settings && !r.issues)) return
  const fields = settingsFields(r.settings)
  const ids = new Set<string>()
  const keys = new Set<string>()
  if (r.issues !== undefined && !list(r.issues, 32, issue => {
    if (!object(issue, 'key title cause effect state proposals') || !label(issue.key, 256) || keys.has(issue.key)
      || !label(issue.title) || !label(issue.cause, 500) || (issue.effect !== undefined && !label(issue.effect, 80))
      || !includes(['open', 'watch'], issue.state)) return false
    keys.add(issue.key)
    return list(issue.proposals, 8, p => {
      if (!object(p, 'id title path value') || typeof p.id !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(p.id)
        || ids.has(p.id) || !label(p.title) || typeof p.path !== 'string' || !fields.get(p.path)?.accepts(p.value)) return false
      ids.add(p.id)
      return true
    })
  })) return
  return r as OrgRecord
}

export function settingsDiff(fields: Map<string, Field>, edits: Map<string, Value>) {
  return [...edits].flatMap(([path, value]) => fields.get(path)?.value === value ? [] : [{ path, value }])
}

export type Operation = { op: 'save'; changes: Change[] } | { op: 'apply'; ids: string[] } | { op: 'testGuru' }
export function orgCommand(record: OrgRecord | undefined, action: Operation) {
  if (!record?.commands.includes(action.op) || !record.settings) return
  if (action.op === 'testGuru' && !record.settings.guru) return
  const fields = settingsFields(record.settings)
  const proposals = record.issues?.filter(i => i.state === 'open').flatMap(i => i.proposals) ?? []
  const changes = action.op === 'save' ? action.changes : action.op === 'apply'
    ? proposals.filter(p => action.ids.includes(p.id)) : []
  if (action.op === 'apply' && changes.length !== action.ids.length) return
  if (action.op !== 'testGuru' && (!changes.length || !unique(changes.map(c => c.path))
    || changes.some(({ path, value }) => !fields.get(path)?.accepts(value) || value === fields.get(path)?.value))) return
  const payload = JSON.stringify({ tcOrg: 1, op: action.op, rev: record.rev,
    ...action.op === 'save' && { changes: changes.map(({ path, value }) => ({ path, value })) },
    ...action.op === 'apply' && { ids: action.ids } })
  return [...payload].length <= 4000 && requestFits(payload, []) ? payload : undefined
}
