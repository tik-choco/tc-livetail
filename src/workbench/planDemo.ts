import type { Event } from '../protocol'
import { quarterKey, quarterOf, type Kr } from './plan'

export function planDemoEvents(now: number): Event[] {
  const quarter = quarterOf(new Date(now))
  const at = new Date(now - 6 * 60_000).toISOString()
  const kr = (id: string, text: string, base: number, cur: number, target: number, unit: string, source = ''): Kr =>
    ({ id, text, base, cur, target, unit, source })
  const goals = [
    ['review', 'レビューの待ち時間を減らす', [
      kr('first', '初回レビューまでの時間', 16, 8, 4, '時間', 'レビュー履歴'),
      kr('templates', 'レビュー用テンプレートの利用率', 0, 56, 80, '%'),
      kr('redo', '差し戻しの割合', 20, 14, 8, '%'),
    ]],
    ['mobile', 'モバイルで画面共有を使いやすくする', [
      kr('start', '再生が始まるまでの時間', 6, 5, 2, '秒', '初回フレームの計測ログ'),
      kr('testers', '試用者からの回答数', 0, 2, 12, '件'),
      kr('phones', '動作確認済みの端末', 0, 2, 8, '台'),
    ]],
    ['search', 'ノートの検索を改善する', [
      kr('speed', '検索結果の応答時間', 400, 275, 150, 'ms'),
      kr('empty', '結果のない検索の割合', 18, 9, 3, '%'),
    ]],
    ['release', '定期リリースの間隔を短くする', [
      kr('runs', '月あたりの公開回数', 1, 2, 4, '回'),
      kr('restore', '復旧手順の検証', 0, 1, 5, '件'),
    ]],
    ['alerts', '障害から早く復旧する', [
      kr('coverage', '障害アラートの対象サービス', 0, 6, 10, '件'),
      kr('time', '最初の対応までの時間', 30, 24, 10, '分'),
    ]],
    ['guides', '初めての利用者向けに手順を整理する', [
      kr('setup', 'セットアップ手順の検証', 0, 5, 5, '環境'),
      kr('checks', '手順を試した利用者', 0, 3, 9, '人'),
    ]],
  ] as const
  const roadmap = [
    ['templates', 'レビュー用テンプレートを導入する', 'review', 0, 0, 'doing'],
    ['handoff', 'レビュー担当の引き継ぎを整備する', 'review', 0, 0, 'doing'],
    ['notify', '未レビューの通知を追加する', 'review', 1, 1, 'todo'],
    ['latency', 'モバイルで再生開始の時間を測る', 'mobile', 0, 0, 'review'],
    ['trial', '試用の申し込みを受け付ける', 'mobile', 1, 1, 'todo'],
    ['rollout', '画面共有の試用範囲を広げる', 'mobile', 2, 3, 'todo'],
    ['index', '検索インデックスを更新する', 'search', 0, 0, 'done'],
    ['queries', '結果が空になる検索を調べる', 'search', 0, 1, 'doing'],
  ] as const
  const add = (plan: Record<string, unknown>): Event => ({ at: Date.parse(at), data: { at, type: 'plan', plan: { rev: 1, ...plan } } })
  const tasks = [
    { id: 'measure', epic: 'latency', repo: 'example/screen-share', title: '初回フレームまでの時間を測る', taskKind: 'investigate',
      goal: 'モバイル回線で再生が遅れる箇所を特定する。', done: '主要な端末 3 台で中央値と 95 パーセンタイルを記録する。', state: 'todo', run: '', error: '' },
    { id: 'network', epic: 'latency', repo: 'example/screen-share', title: '低速回線の計測条件をまとめる', taskKind: 'investigate',
      goal: '同じネットワーク条件で測り直せるようにする。', done: '回線の速度と遅延を計測手順に記録する。', state: 'starting', run: '', error: '' },
    { id: 'metrics', epic: 'latency', repo: 'example/screen-share', title: 'プレイヤーに計測イベントを追加する', taskKind: 'implement',
      goal: '初回フレームの表示時刻を記録できるようにする。', done: '計測イベントが各再生で 1 回だけ出ることをテストする。', state: 'started', run: 'demo-0', error: '' },
    { id: 'reconnect', epic: 'latency', repo: 'example/screen-share', title: '再接続テストを実行する', taskKind: 'investigate',
      goal: '通話中に回線が切り替わる場合の復帰時間を測る。', done: '復帰時間と失敗時のログを一覧にする。', state: 'todo', run: '', error: 'Discord の投稿先に接続できませんでした。' },
    { id: 'notes-audit', epic: '', repo: 'example/notes', title: '検索結果が空になる条件を整理する', taskKind: 'investigate',
      goal: '再現する検索語とフィルターの組み合わせを特定する。', done: '条件と再現手順を記録する。', state: 'todo', run: '', error: '' },
  ]
  const asked = { epic: '', taskKind: 'implement', state: 'todo', run: '', error: '' }
  const waiting = [
    { ...asked, id: 'ask-publish', repo: 'example/screen-share', title: '判断待ち: 試用ページを公開する',
      goal: '試用の申し込みを受け付けられるようにする。', done: '公開ページから申し込みが届くことを確認する。',
      ask: { category: 'publish', reason: '公開すると、誰でもページを見られるようになります。' } },
    { ...asked, id: 'ask-owner', repo: 'example/notes', title: '判断待ち: 検索の改善方法を選ぶ',
      goal: '結果のない検索を減らす。', done: '選んだ方法で改善し、前後を比較する。',
      ask: { category: 'owner', reason: '2 つの方法があり、手間と効果が違います。', options: [
        { label: '表記ゆれを直す', text: '表記ゆれの吸収から進めてください。' },
        { label: '候補を出す', text: '検索語の候補表示から進めてください。' },
      ] } },
    { ...asked, id: 'review-player', repo: 'example/screen-share', title: '再生画面の読み込み表示を直す',
      goal: '読み込み中であることが分かるようにする。', done: '遅い回線で表示を確認する。', state: 'review', run: 'demo-1',
      error: '実機での確認がまだです。',
      evaluation: { evidence: 'テストは通りましたが、実機の記録がありません。', met: false, remaining: [], run: 'demo-1' } },
    { ...asked, id: 'done-docs', repo: 'example/notes', title: '検索の使い方を文書にする',
      goal: '初めての人が検索できるようにする。', done: '手順を README に書く。', state: 'done',
      evaluation: { evidence: 'README に手順が追加されています。', met: true, remaining: [], run: '' } },
  ]
  const discussion = { kind: 'chat', at, state: 'ready', auto: false, draft: false, ops: [] }
  return [
    ...goals.map(([id, title, krs]) => add({ kind: 'objective', id, title, krs })),
    ...roadmap.map(([id, title, objective, from, to, status]) => add({
      kind: 'epic', id, title, objective, from: quarterKey(quarter + from), to: quarterKey(quarter + to), status,
      tasks: ({ templates: ['demo-4', 'demo-9'], handoff: ['demo-6'], latency: ['demo-0', 'demo-16'],
        index: ['demo-7'], queries: ['demo-2'] } as Record<string, string[]>)[id] ?? [],
    })),
    ...[...tasks, ...waiting].map((task) => add({ kind: 'task', ...task })),
    add({
      ...discussion, id: 'talk-1', thread: 'mobile-talk', objective: 'mobile', text: '画面共有の再生が遅い原因を切り分けたい。\nまず、どこから測るとよさそう？',
      reply: '共有リンクを開いてから**最初のフレームが出るまで**を測ると、端末間で比較できます。\n\nまず Wi-Fi とモバイル回線でそれぞれ測り、次の 2 つを分けましょう。\n\n1. 接続が確立するまでの時間\n2. そこから映像が表示されるまでの時間\n\n計測点は `src/player/metrics.ts` にまとまっています。',
      refs: ['example/screen-share: docs/playback.md', 'example/screen-share: src/player/metrics.ts'],
    }),
    add({
      ...discussion, id: 'talk-2', thread: 'mobile-talk', objective: 'mobile', state: 'applied',
      text: '初回表示時間の測り方を計画に登録してください。',
      ops: [{ op: 'editKr', id: 'start', objective: 'mobile', source: '初回フレームの計測ログ' }],
      reply: '次の項目を記録しましょう。\n\n- 端末と回線\n- **初回表示までの時間**\n- 再接続の成否\n\n> 試用者の回答も合わせると、時間が長い場合に実際にどんな不便があったか確認できます。',
      refs: ['example/screen-share: docs/trial.md'],
    }),
    add({
      ...discussion, id: 'proposal-1', thread: 'notes-talk', objective: 'search', text: '検索結果が空になるケースを減らしたい',
      reply: 'まず空の結果が出る条件を記録し、同じ検索語で改善前後を比較できるようにしましょう。',
      refs: ['example/notes: docs/search.md'],
    }),
    add({
      ...discussion, id: 'proposal-2', thread: 'notes-talk', objective: 'search', draft: true,
      text: 'これまでの議論をもとに案を作ってください。',
      reply: '空の検索結果を減らす目標を立て、現状の調査を最初の計画項目にします。',
      refs: ['example/notes: docs/search.md'],
      ops: [
        { op: 'addObjective', id: 'reduce-empty', title: '目的のノートを検索で見つけやすくする' },
        { op: 'addKr', id: 'empty-rate', objective: 'reduce-empty', text: '結果が空になる検索の割合',
          base: 18, cur: 18, target: 8, unit: '%', source: '検索イベントの集計' },
        { op: 'addEpic', id: 'review-search', objective: 'reduce-empty', title: '空の検索結果が発生する条件を調べる',
          from: quarterKey(quarter), to: quarterKey(quarter + 1), status: 'todo' },
        { op: 'addTask', id: 'audit-search', epic: 'review-search', repo: 'example/notes', title: '代表的な検索を再現する',
          goal: '空の結果に至る検索語とフィルターを見つける。', done: '頻度の高い原因 3 件と再現手順を記録する。', kind: 'investigate' },
      ],
    }),
    add({
      ...discussion, id: 'pending-1', thread: 'release-talk', objective: 'release',
      at: new Date(now - 45_000).toISOString(), text: 'リリース前の確認手順を短くできるか相談したい',
      state: 'pending', reply: '', refs: [],
    }),
    add({
      ...discussion, id: 'measure', objective: 'mobile', text: '画面共有の KR を見直して',
      reply: '再生時間は端末と回線で変わります。試用者の条件をそろえ、共有リンクを開いてから最初のフレームが出るまでの時間を比較しましょう。',
      ops: [{ op: 'editKr', id: 'start', objective: 'mobile', source: '同一回線での初回表示時間の中央値' }],
    }),
    add({ kind: 'index', objectives: goals.map(([id]) => id), epics: roadmap.map(([id]) => id),
      chats: ['talk-1', 'talk-2', 'proposal-1', 'proposal-2', 'pending-1', 'measure'], tasks: [...tasks, ...waiting].map(({ id }) => id), answers: true }),
  ]
}
