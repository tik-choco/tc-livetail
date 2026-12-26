import { requestFits } from '../../attachments'
import type { Event } from '../../protocol'
import { distinct, label, list, object, repository, revision } from '../review/guards'

const actions = ['npm', 'login', 'setting', 'device', 'other'] as const
const states = ['running', 'idle', 'paused'] as const
type Bot = { state: typeof states[number]; reason?: string; until?: string }
type Index = { kind: 'index'; rev: number; items: string[]; bot: Bot; answers: boolean }
export type AttentionItem = {
  kind: 'item'; rev: number; id: string; action: typeof actions[number]; repo: string
  title: string; why: string; steps: string[]; url?: string; blocks?: string[]; since: string; auto: boolean
}
export type Attention = { index?: Index; items: readonly AttentionItem[] }
export type AttentionOp = 'done' | 'dismiss'
export const emptyAttention: Attention = { items: [] }

const id = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_-]{1,64}$/i.test(v)
const optional = (v: unknown, valid: (v: unknown) => boolean) => v === undefined || valid(v)
const instruction = (v: unknown, max: number) => typeof v === 'string' && v.length <= max
  && !!v.trim() && !/\p{Cc}/u.test(v.replace(/[\n\r\t]/g, ''))
function instant(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(v)
    || v.slice(11, 13) > '23' || !Number.isFinite(Date.parse(v))) return false
  const day = new Date(`${v.slice(0, 10)}T00:00:00Z`)
  return day.getUTCDate() === Number(v.slice(8, 10))
}

function https(v: unknown) {
  if (typeof v !== 'string' || !/^https:\/\/[^/]/i.test(v) || v.length > 2_048 || /[\s\\\p{Cc}]/u.test(v)) return false
  try {
    const url = new URL(v)
    return !!url.hostname && !url.username && !url.password && url.href.length <= 2_048
  } catch { return false }
}

function bot(v: unknown) {
  return object(v, 'state reason until') && states.some(state => state === v.state)
    && optional(v.reason, reason => instruction(reason, 200)) && optional(v.until, instant)
}

export function parseAttention(data: Event['data']): Index | AttentionItem | undefined {
  if (data.type !== 'attention' || !instant(data.at)) return
  const r = data.attention
  if (object(r, 'kind rev items bot answers') && r.kind === 'index' && revision(r.rev)
    && distinct(r.items, Infinity, id) && typeof r.answers === 'boolean'
    && bot(r.bot)) return r as Index
  if (object(r, 'kind rev id action repo title why steps url blocks since auto') && r.kind === 'item' && revision(r.rev)
    && id(r.id) && actions.some(action => action === r.action) && repository(r.repo) && label(r.title) && instruction(r.why, 300)
    && list(r.steps, 6, step => instruction(step, 200)) && optional(r.url, https)
    && optional(r.blocks, blocks => list(blocks, 5, block => label(block))) && instant(r.since)
    && typeof r.auto === 'boolean') return r as AttentionItem
}

export class AttentionStore {
  private index?: Index
  private readonly items = new Map<string, AttentionItem>()
  snapshot = emptyAttention

  append(events: readonly Event[]) {
    let changed = false
    for (const { data } of events) {
      const row = parseAttention(data)
      if (!row) continue
      if (row.kind === 'index') {
        if (this.index && this.index.rev >= row.rev) continue
        this.index = row
        changed = true
      } else if ((this.items.get(row.id)?.rev ?? 0) < row.rev) {
        this.items.set(row.id, row)
        changed ||= this.index?.items.includes(row.id) ?? false
      }
    }
    if (!changed || !this.index) return
    this.snapshot = { index: this.index, items: this.index.items.flatMap(id => this.items.get(id) ?? []) }
  }
}

export function attentionCommand(attention: Attention, op: AttentionOp, item: AttentionItem) {
  if (!attention.index?.answers || !attention.items.includes(item)) return
  const text = JSON.stringify({ tcAttention: 1, op, id: item.id })
  if (text.length <= 500 && requestFits(text, [])) return text
}
