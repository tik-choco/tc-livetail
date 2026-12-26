import type { Event } from '../../protocol'

export function attentionDemoEvents(now: number): Event[] {
  const at = new Date(now).toISOString()
  const since = new Date(now - 18 * 60_000).toISOString()
  const event = (attention: Record<string, unknown>): Event => ({ at: now, data: { at, type: 'attention', attention } })
  return [
    event({ kind: 'item', rev: 1, id: 'npm-approval', action: 'npm', repo: 'example/notes',
      title: 'npm の公開を承認する', why: 'パッケージの公開に、管理者アカウントでの承認が必要です。',
      steps: ['npm の画面を開き、保留中の公開を承認します。', 'パッケージの公開状態を確認します。\nnpm view @example/notes version'],
      url: 'https://example.com/npm/approvals', blocks: ['ノート検索パッケージを公開する'], since, auto: true }),
    event({ kind: 'item', rev: 1, id: 'mobile-playback', action: 'device', repo: 'example/screen-share',
      title: 'スマートフォンで共有画面を確認する', why: '実機で再生が始まることを確認すると、配信前のチェックを進められます。',
      steps: ['スマートフォンで共有リンクを開きます。', '再生を押して、画面が表示されることを確かめます。'],
      blocks: ['画面共有の配信前チェック'], since, auto: false }),
    event({ kind: 'index', rev: 1, items: ['npm-approval', 'mobile-playback'],
      bot: { state: 'paused', reason: '公開の承認を待っています。', until: new Date(now + 60 * 60_000).toISOString() }, answers: true }),
  ]
}
