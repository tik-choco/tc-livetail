import { agents, tiers, type OrgRecord, type Tool } from './record'

const models = [
  ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'],
  ['gpt-5-codex', 'gpt-example-mini', 'gpt-example-nano'],
  ['gemini-3-pro', 'gemini-example-flash', 'gemini-example-lite'],
]
function demoTool(name: Tool['name'], i: number): Tool {
  return {
    name, enabled: true, loggedIn: true, version: '0.1.0', latest: i ? '0.2.0' : '0.1.0',
    plan: 'example', plans: ['example', 'example-plus'], efforts: ['low', 'medium', 'high'],
    models: models[i].map((name, n) => ({ name, enabled: true, premium: !n })),
    routes: tiers.map(tier => ({ tier, model: models[i][tier === 'simple' ? 2 : tier === 'normal' ? 1 : 0],
      effort: tier === 'simple' ? 'low' : 'high' })),
  }
}
export const sampleOrg: OrgRecord = {
  rev: 1, commands: ['save', 'apply', 'testGuru'],
  settings: {
    autoUpdate: false, tools: agents.map(demoTool),
    roles: { intake: models[0][1], work: models[0][0], judge: models[0][0] },
    guru: {
      endpoint: 'http://127.0.0.1:11434/v1', endpoints: [
        { url: 'http://127.0.0.1:11434/v1', models: ['example:27b', 'example:9b'] },
        { url: 'https://guru.example.invalid/v1', models: ['example-mini'] },
      ], model: 'example:27b', reasoning: 'none', language: 'ja', mode: 'normal', remote: false, connected: true,
    },
    run: { parallel: 12, minutes: 30, adaptive: true, sync: true },
  },
  issues: [
    { key: 'step:test', title: '映像復帰のテストが続けて失敗', cause: '再接続の直後に映像を検査しています。復帰を待つ条件を見直します。',
      effect: '再検査を減らす', state: 'open', proposals: [{ id: 'verify', title: '検査を厳格にする', path: 'guru.mode', value: 'strict' }] },
    { key: 'task:timeout · deadline', title: '作業が制限時間を超過', cause: 'テストの待ち時間が長く、調整に必要な時間が足りません。',
      state: 'open', proposals: [{ id: 'extend', title: 'worker の上限を延ばす', path: 'run.minutes', value: 45 }] },
    { key: 'task:policy · blocked', title: 'ポリシーにより中断', cause: 'example/mobile の操作権限を確認しています。', state: 'watch', proposals: [] },
  ],
}
