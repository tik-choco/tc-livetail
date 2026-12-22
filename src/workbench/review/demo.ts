import type { ReviewRecord } from './record'

export const sampleMessages = ['こんにちは', '画面共有を開始します']

export const sampleReview: ReviewRecord = {
  repo: 'example/screen-share', rev: 1, task: 'demo-0', commands: ['start', 'stop'],
  preview: { running: true },
  commits: [
    { sha: 'a41f9', title: '最初のフレームを待つ' }, { sha: 'c02d1', title: '再接続時の映像復帰を調整' },
    { sha: '9be37', title: '切断後の再共有テストを追加' },
  ],
  checklist: ['画面共有がすぐ映る', '切断後にもう一度共有できる', 'メッセージが送れる'],
  flows: [
    { name: '画面を共有する', elapsedMs: 2300, steps: ['開く', '参加', '共有', '映る'].map(name => ({ name, state: 'done' })) },
    { name: '切断後に再共有', elapsedMs: 5000, steps: [
      { name: '共有', state: 'done' }, { name: '切断', state: 'done' }, { name: '復帰', state: 'done' },
      { name: '映る', state: 'failed', expected: '映像が 5 秒以内に表示される', actual: '黒い画面のまま' },
    ] },
    { name: 'メッセージを送る', elapsedMs: 400, steps: ['入力', '送信', '表示'].map(name => ({ name, state: 'done' })) },
  ],
}
