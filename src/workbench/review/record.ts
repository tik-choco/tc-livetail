import { runId } from '../plan'
import { distinct, label, list, object, revision, uint } from './guards'

export function previewUrl(value: unknown) {
  if (!label(value, 2048) || !/^https?:\/\/[^/\\\s]/i.test(value) || /[\\\s]/.test(value)) return
  try {
    const url = new URL(value)
    if (url.username || url.password || url.href.length > 2048) return
    if (url.protocol === 'https:' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?([/?#]|$)/i.test(value)) return url.href
  } catch { /* Incomplete address. */ }
}

export function sandboxFor(url: string, origin: string) {
  return new URL(url).origin === origin ? 'allow-scripts allow-forms allow-popups'
    : 'allow-scripts allow-same-origin allow-forms allow-popups'
}

const repository = (value: unknown): value is string => typeof value === 'string'
  && /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(value)

export function pagesUrl(repo: string) {
  if (!repository(repo)) return
  const [owner, name] = repo.split('/')
  return `https://${owner}.github.io/${name}/`
}

export type FlowStep = {
  name: string; state: 'done' | 'failed' | 'running' | 'skipped'
  expected?: string; actual?: string; thumbnail?: string
}
export type Flow = { name: string; steps: FlowStep[]; elapsedMs?: number }
export type ReviewRecord = {
  rev: number; repo: string; task: string; commands: string[]
  preview?: { running: boolean; url?: string }
  commits?: { sha: string; title: string }[]
  checklist?: string[]; flows?: Flow[]
}

function step(s: unknown) {
  return object(s, 'name state expected actual thumbnail') && label(s.name)
    && ['done', 'failed', 'running', 'skipped'].some(state => state === s.state)
    && (s.expected === undefined || label(s.expected, 500))
    && (s.actual === undefined || label(s.actual, 500))
    && (s.thumbnail === undefined || (typeof s.thumbnail === 'string' && s.thumbnail.length <= 4096
      && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(s.thumbnail)))
}

export function parseReview(r: unknown): ReviewRecord | undefined {
  if (!object(r, 'rev repo task commands preview commits checklist flows') || !revision(r.rev)
    || !repository(r.repo) || !runId(r.task) || !distinct(r.commands, 2, c => c === 'start' || c === 'stop')) return
  const p = r.preview
  if (p !== undefined && !(object(p, 'running url') && typeof p.running === 'boolean'
    && (p.url === undefined || previewUrl(p.url)))) return
  if (r.commits !== undefined && !list(r.commits, 32, c => object(c, 'sha title')
    && typeof c.sha === 'string' && /^[0-9a-f]{5,64}$/i.test(c.sha) && label(c.title))) return
  if (r.checklist !== undefined && !distinct(r.checklist, 32, item => label(item))) return
  if (r.flows !== undefined && !list(r.flows, 24, f => object(f, 'name steps elapsedMs')
    && label(f.name) && (f.elapsedMs === undefined || uint(f.elapsedMs, 86_400_000))
    && list(f.steps, 24, step) && f.steps.length > 0)) return
  return r as ReviewRecord
}

export function previewCommand(r: ReviewRecord) {
  if (!r.preview) return
  const op = r.preview.running ? 'stop' : 'start'
  if (r.commands.includes(op)) return JSON.stringify({ tcReview: 1, op, repo: r.repo, rev: r.rev })
}
