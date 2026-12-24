import type { Outcome, Project, Proposal, ScheduleRecord } from './record'
import { firstRun } from './time'

const hour = 3600_000
const runs = (text: string) => [...text].map((c): Outcome => c === 'o' ? 'done' : c === 'n' ? 'failed' : c === 'w' ? 'waiting' : 'unchanged')

export function sampleSchedule(now: number): ScheduleRecord {
  const timeZone = 'Asia/Tokyo'
  const ago = (hours: number) => new Date(now - hours * hour).toISOString()
  type Sample = Omit<ScheduleRecord['jobs'][number], 'on' | 'goal' | 'projects'> & { repos: number[] }
  const job = ({ repos, ...rest }: Sample) => {
    const { last, runs } = rest
    const next = new Date(firstRun(rest.frequency, now, timeZone)!).toISOString()
    const projects = repos.map((repo): Project => ({ repo, next, last, runs }))
    return { ...rest, on: true, goal: 'develop' as const, next, projects }
  }
  const proposals: Proposal[] = [
    { id: 'e2e-fix', kind: 'test', repo: 0, name: '失敗した E2E を直す', reason: 'screen-share の E2E が 5 回失敗', total: '失敗 5 回',
      series: [0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1], frequency: { every: 1, unit: 'day', time: '06:00' }, goal: 'develop',
      events: [{ at: ago(7), text: '切断後の再共有が失敗' }, { at: ago(18), text: '切断後の再共有が失敗' }, { at: ago(73), text: '再生開始がタイムアウト' }] },
    { id: 'refactor', kind: 'refactor', repo: 3, name: 'リファクタ', reason: 'dashboard の 2 ファイルに修正集中', total: '修正 11 回',
      series: [1, 0, 2, 1, 0, 0, 1, 2, 0, 1, 1, 0, 1, 1], frequency: { every: 1, unit: 'week', time: '02:00', days: [1] }, goal: 'develop',
      events: [{ at: ago(21), text: 'パネル配置の修正' }, { at: ago(50), text: 'サイズ変更の修正' }, { at: ago(92), text: '表示崩れの修正' }] },
    { id: 'stop-docs', kind: 'docs', repo: 2, name: 'ドキュメントを止める', reason: '14 回すべて変更なし', total: 'PR 0 件',
      series: Array<number>(14).fill(1), stop: 'docs',
      events: [{ at: ago(14), text: '変更なし' }, { at: ago(38), text: '変更なし' }, { at: ago(62), text: '変更なし' }] },
  ]
  return {
    rev: 1, commands: ['save', 'run', 'accept', 'dismiss'], timeZone,
    repos: ['screen-share', 'connection', 'notes', 'dashboard', 'mobile'].map(name => `example/${name}`),
    models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'gpt-5-codex', 'gemini-3-pro'],
    jobs: [
      job({ id: 'pr', kind: 'pr', name: 'PR を処理', repos: [0, 1, 2, 3, 4], frequency: { every: 1, unit: 'hour' },
        live: 'test', last: { state: 'done', text: '2 件を Merge' }, runs: runs('oooowooooo') }),
      job({ id: 'bug', kind: 'bug', name: 'バグ修正', repos: [0, 1, 4], frequency: { every: 1, unit: 'day', time: '03:00' },
        last: { state: 'failed', text: 'E2E が失敗' }, runs: runs('ooonooooon') }),
      job({ id: 'deps', kind: 'deps', name: '依存の更新', repos: [0, 1, 2, 3], frequency: { every: 1, unit: 'week', time: '04:00', days: [1] },
        last: { state: 'waiting', text: '確認待ち 1 件' }, runs: runs('ow') }),
      job({ id: 'docs', kind: 'docs', name: 'ドキュメント', repos: [2], frequency: { every: 1, unit: 'day', time: '22:00' },
        last: { state: 'unchanged', text: '変更なし' }, runs: runs('xxxxxxxxxx') }),
    ],
    proposals,
  }
}
