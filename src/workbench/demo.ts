import type { Event } from '../protocol'
import type { Step } from './activity'

export const workbenchDemoView = {
  window: '24h',
  entity: {
    staleAfterMinutes: 55,
    stages: [
      { name: 'queued', on: ['queued', 'waiting_dependency', 'interrupted'] },
      { name: 'research', on: ['preparing'] },
      { name: 'review', on: ['waiting'] },
      { name: 'working', on: ['started', 'working', 'recovering'] },
      { name: 'verifying', on: ['checking', 'verifying', 'fixing'] },
      { name: 'develop', on: ['publishing'] },
      { name: 'main', on: ['releasing'] },
      { name: 'deploy', on: ['deploying'] },
    ],
  },
}

export function workbenchDemoEvents(now: number): Event[] {
  const events: Event[] = []
  const add = (minutesAgo: number, data: Record<string, unknown>) => {
    const at = now - minutesAgo * 60_000
    events.push({ at, data: { at: new Date(at).toISOString(), ...data } })
  }
  const projects = ['screen-share', 'connection', 'notes', 'mobile', 'dashboard']
  const models = ['claude-opus-5-6', 'gpt-5-codex', 'claude-sonnet-5-6', 'gemini-3-pro']
  const names = ['画面共有の再生タイミングを調整', '再接続時の待ち時間を調整', 'ノートの検索インデックスを調査',
    'モバイル向けの映像設定を確認', 'ダッシュボードの表示を整理']
  function task(id: number, project: number, name: string) {
    return { task: `demo-${id}`, repo: `example/${projects[project]}`, name, model: models[id % models.length] }
  }
  const screen = { ...task(0, 0, names[0]), branch: 'develop', budgetSeconds: 3 * 3600 }
  add(48, { ...screen, type: 'queued' })
  add(47, { ...screen, kind: 'intake', model: 'claude-sonnet-5-6', turns: 3, costUsd: .13, result: 'success' })
  add(41, { ...screen, type: 'started' })
  add(34, { ...screen, type: 'working', stage: 'ICE' })
  add(23, { ...screen, kind: 'work', turns: 38, costUsd: 1.1, result: 'success' })
  add(16, { ...screen, type: 'verifying', stage: 'unit tests' })
  add(13, { ...screen, type: 'fixing', attempt: 1 })
  add(9, { ...screen, kind: 'fix', turns: 9, costUsd: .39, result: 'success' })
  add(5, { ...screen, type: 'checking', stage: '統合チェック', verified: true })
  add(3, { ...screen, kind: 'verify', turns: 4, costUsd: .16, result: 'success' })
  const reconnect = { ...task(1, 1, names[1]), branch: 'develop', budgetSeconds: 3600 }
  add(40, { ...reconnect, type: 'queued' })
  add(38, { ...reconnect, type: 'started' })
  add(17, { ...reconnect, kind: 'work', turns: 21, costUsd: 2.2, result: 'success' })
  add(15, { ...reconnect, type: 'working' })
  const search = { ...task(2, 2, names[2]), kind: 'investigate' }
  add(12, { ...search, type: 'preparing' })
  const mobile = { ...task(16, 3, 'スマートフォンの映像品質を調べる'), kind: 'investigate' }
  add(33, { ...mobile, type: 'started' })
  add(10, { ...mobile, type: 'done', durationMs: 23 * 60_000 })
  function log(at: number, task: { task: string; repo: string }, role: string, text: string) {
    add(at, { task: task.task, repo: task.repo, type: 'log', role, text })
  }
  log(48, screen, 'user', '共有画面の映像が途中から黒くなるので、再生のタイミングを見直して')
  log(41, screen, 'ai', '接続完了と最初の映像フレームを待つ順序を確認します。検証用の再現テストも用意します。')
  log(40, screen, 'tool', 'Read src/media/preview.ts')
  log(28, screen, 'ai', '接続の待ち合わせと試験の追加をそれぞれ委譲しました。')
  log(27, screen, 'tool', 'delegate worker-1 · 接続の待ち合わせ')
  log(20, screen, 'tool', 'delegate worker-2 · プレビュー試験')
  log(9, screen, 'tool', 'npm run typecheck')
  log(8, screen, 'out', '型検査完了。再生の統合試験は 14 件通過。')
  log(4, screen, 'sys', 'テスト環境での映像確認を開始')
  log(13, search, 'user', 'ノート検索の応答が遅い理由を先に調べて')
  log(9, search, 'ai', '検索インデックスを作成するタイミングを調べています。')
  log(8, search, 'out', '起動時のインデックス読み込みを計測しました。')
  function worker(at: number, task: { task: string; repo: string }, n: number, title: string,
    backend: string, model: string, state: string, elapsedMs?: number) {
    add(at, { task: task.task, repo: task.repo, type: 'worker',
      worker: { id: `delegate-${n}`, n, title, backend, model, tier: 'standard', state, limitMinutes: 30, elapsedMs } })
  }
  worker(19, screen, 1, '接続の待ち合わせを修正', 'codex', 'gpt-5-codex', 'running')
  worker(7, screen, 2, 'プレビュー試験を追加', 'claude', 'claude-sonnet-5-6', 'running')
  worker(27, reconnect, 3, '接続状態を計測', 'agy', 'gemini-3-pro', 'running')
  worker(21, reconnect, 4, '接続履歴を整理', 'claude', 'claude-haiku-5-5', 'done', 8 * 60_000)
  function step(at: number, source: { task: string; repo: string }, id: string, kind: Step['kind'], state: Step['state'], detail?: string, elapsedMs?: number) {
    add(at, { type: 'step', task: source.task, repo: source.repo, step: { id, kind, state, detail, elapsedMs } })
  }
  step(35, screen, 'read-preview', 'search', 'done', 'src/media/preview.ts', 6800)
  step(19, screen, 'delegate-preview', 'delegate', 'done', 'プレビュー試験の追加', 900)
  step(15, screen, 'preview-test', 'test', 'running', '最初の映像フレームを確認')
  step(14, screen, 'preview-test', 'test', 'failed', '最初の映像フレームを確認', 38_400)
  step(11, screen, 'fix-preview', 'edit', 'done', 'src/media/preview.ts', 73_000)
  step(6, screen, 'preview-lint', 'lint', 'done', '再生処理の型検査', 4200)
  step(14, reconnect, 'connection-search', 'search', 'done', '接続のタイムアウトを調査', 9200)
  step(12, reconnect, 'connection-test', 'test', 'failed', '接続直後の映像復帰を確認', 17_800)
  step(8, reconnect, 'connection-edit', 'edit', 'done', 'src/connection/retry.ts', 85_000)
  step(2.1, reconnect, 'connection-lint', 'lint', 'running', '再接続処理の型検査')
  step(.65, reconnect, 'connection-retest', 'test', 'running', '再接続のテストを実行')
  function message(at: number, id: string, from: string, text: string, source: { task: string; repo: string }, kind?: string) {
    add(at, { type: 'message', message: { id, from, text, task: source.task, repo: source.repo, kind } })
  }
  message(49, 'discord-1', 'user', '共有画面の映像が途中から黒くなるので、再生のタイミングを見直して', screen)
  message(48, 'discord-2', 'bot', '画面共有の作業に追加しました。', screen)
  message(42, 'discord-3', 'user', '再接続直後に待ち時間が長くなるので調整して', reconnect)
  message(40, 'discord-4', 'bot', '待ち時間の計測と調整を始めます。', reconnect)
  message(34, 'discord-5', 'user', 'モバイルで映像が粗くなる条件を、実装の前に調べて', mobile)
  message(9, 'discord-6', 'bot', '調査が終わりました。回線の切り替え時にビットレートが瞬間的に落ちます。復帰までの時間を計測し、画質を段階的に戻す方法を試せます。', mobile, 'investigate')
  add(8, { ...task(3, 3, names[3]), type: 'waiting' })
  add(7, { ...task(4, 4, names[4]), type: 'queued' })
  for (let i = 0; i < 10; i++) {
    const project = i % projects.length
    const row = task(i + 5, project, `${projects[project]} / ${['ログ出力の調整', '起動時の表示を改善'][Math.floor(i / 5)]}`)
    const from = 1380 - i * 137
    const duration = [23, 127, 18, 43, 28, 62, 29, 16, 31, 25][i]
    add(from, { ...row, type: 'started' })
    add(from - duration + 4, { ...row, kind: 'work', costUsd: .28 + i * .12, turns: 12 + i, result: 'success' })
    if (i === 1 || i === 8) {
      add(from - duration, { ...row, type: 'failed', failure: i === 8 ? { class: 'policy', code: 'blocked', blocked: true } : { class: 'timeout', code: 'deadline' } })
    } else {
      add(from - duration + 3, { ...row, type: 'publishing' })
      if (i % 2 === 0) {
        add(from - duration + 2, { ...row, type: 'releasing' })
        add(from - duration + 1, { ...row, type: 'deploying' })
      }
      add(from - duration, { ...row, type: 'done' })
    }
  }
  const stalled = task(15, 3, '接続ログを確認')
  add(110, { ...stalled, type: 'interrupted', failure: { code: 'dependency_pending' } })
  add(0, { type: 'host', cpu: 47.2, load: [4.9, 4.1, 3.8],
    cores: [23, 49, 74, 33, 68, 19, 40, 58, 21, 56, 37, 46, 51, 63, 30, 86],
    processes: 284, running: 6, uptime: 425_246,
    procs: [
      { pid: 27521, command: 'claude --resume', cpu: 128.4, mem: 6.3, seconds: 2402, task: 'screen-share' },
      { pid: 29320, command: 'codex exec', cpu: 91, mem: 2.5, seconds: 970, task: 'screen-share · worker-1' },
      { pid: 28882, command: 'npm test', cpu: 72.4, mem: 2.1, seconds: 64, task: 'screen-share' },
      { pid: 30154, command: 'gemini', cpu: 58.2, mem: 3.8, seconds: 1450, task: 'connection · worker-3' },
      { pid: 21772, command: 'task-runner', cpu: 3.4, mem: .9, seconds: 24118 },
    ], mem: { used: 21 * 1024 ** 3, total: 64 * 1024 ** 3 },
    swap: { used: 256 * 1024 ** 2, total: 8 * 1024 ** 3 },
    disks: [{ name: '/data', free: 680 * 1024 ** 3, total: 900 * 1024 ** 3 }, { name: '/', free: 172 * 1024 ** 3, total: 256 * 1024 ** 3 }],
    top: { command: 'claude', cpu: 128.4 } })
  const reset = (hours: number) => new Date(now + hours * 3600_000).toISOString()
  add(0, { type: 'quota', providers: [
    { name: 'Claude', model: 'opus 5.6 · sonnet 5.6', share: 48, running: 2,
      windows: [{ name: '5h', usedPercent: 36, resetsAt: reset(2) }, { name: '7d', usedPercent: 26, resetsAt: reset(42) }] },
    { name: 'Codex', model: 'gpt-5-codex', share: 52, running: 2,
      windows: [{ name: '5h', usedPercent: 61, resetsAt: reset(3) }, { name: '7d', usedPercent: 86, resetsAt: reset(57) }] },
    { name: 'Antigravity', model: 'gemini-3-pro', share: 0, running: 1, paused: true,
      windows: [{ name: 'gemini-pro', usedPercent: 44, resetsAt: reset(1) },
        { name: 'gemini-flash', usedPercent: 14, resetsAt: reset(1) }, { name: '3p-sonnet', usedPercent: 100, resetsAt: reset(7) }] },
  ] })
  return events
}
