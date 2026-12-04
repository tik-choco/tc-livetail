import type { Event } from './protocol'

import { asTime } from './view'

export const demoView = {
  window: '1h',
  typeField: ['type', 'action'],
  entity: {
    id: ['jobId', 'runId'],
    label: 'title',
    fields: ['repo', 'pipeline'],
    stages: [
      { name: 'queued', on: ['enqueued'] },
      { name: 'running', on: ['started'] },
      { name: 'review', on: ['review_ready'] },
      { name: 'merging', on: ['merge_started'] },
    ],
    done: { succeeded: ['merged'], failed: ['failed'], parked: ['parked'] },
    measures: { tokens: 'total' },
    staleAfterMinutes: 12,
    expireAfterMinutes: 25,
  },
  panels: [
    { kind: 'active', columns: ['label', 'stage', 'repo', 'pipeline', 'elapsed', 'total', 'tokens'] },
    { kind: 'stages' },
    { kind: 'timeline', laneBy: 'repo', hours: 1, versionMarks: true },
    { kind: 'outcomes', by: 'pipeline', measure: 'tokens' },
    {
      kind: 'versions', title: { en: 'Versions', ja: 'バージョンの歴史', zh: '版本历史' }, field: 'version', short: 7,
      marks: { filter: { file: ['changes'] }, by: 'action', note: 'reason' },
      notes: { filter: { type: ['version_note'] }, text: 'subject' },
      measure: 'tokens', failureBy: 'error.category',
    },
    { kind: 'rate', bucketMinutes: 5 },
    { kind: 'breakdown', filter: { type: ['failed'] }, by: 'error.category' },
    { kind: 'breakdown', title: { en: 'Tokens by tool', ja: 'ツール別トークン', zh: '按工具统计令牌' }, filter: { type: ['usage'] }, by: 'tool', sum: 'total' },
    { kind: 'rate', title: { en: 'Token usage over time', ja: 'トークン使用量の推移', zh: '令牌使用趋势' }, filter: { type: ['usage'] }, by: 'tool', sum: 'total' },
    { kind: 'latest', columns: ['at', 'type', 'file', 'repo', 'title', 'data'] },
  ],
}

export function jsonl(text: string, fallback = Date.now()): { events: Event[]; skipped: number } {
  const events: Event[] = []
  let skipped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      if (line.length > 262_144) throw new Error('Line too long')
      const data: unknown = JSON.parse(line)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected an event object')
      const event = data as Record<string, unknown>
      events.push({ at: asTime(event.timestamp) ?? fallback, data: event })
    } catch {
      skipped++
    }
  }
  return { events, skipped }
}
