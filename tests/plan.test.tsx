import { requestFits, type AttachmentLimits } from '../src/attachments'
import { render } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useEvents } from '../src/hooks/useEvents'
import { LocaleProvider } from '../src/lib/i18n'
import type { Event as LivetailEvent } from '../src/protocol'
import { Workbench } from '../src/workbench/Workbench'
import { useRequestHistory, type RequestAccess } from '../src/workbench/Requests'
import {
  emptyPlan, encodeLongAsk, encodePlanCommand, epicTaskCounts, krProgress, objectiveProgress, PlanStore,
  quarterKey, quarterNumber, quarterOf, quarterSpan, selectProposal, type Plan, type PlanCommand, updatedByAi, type Chat,
} from '../src/workbench/plan'

const at = '2027-01-15T12:00:00Z'
const event = (plan: unknown): LivetailEvent => ({ at: Date.parse(at), data: { type: 'plan', at, plan } })
const index = (rev: number, objectives: string[] = [], epics: string[] = [], chats: string[] = []) =>
  event({ kind: 'index', rev, objectives, epics, chats })
const kr = { id: 'speed', text: 'Find notes faster', base: 10, cur: 5, target: 0, unit: 's', source: 'Timing log' }
const objective = (id: string, rev: number, title = id) => event({ kind: 'objective', id, rev, title, krs: [kr] })
const planOf = (...rows: LivetailEvent[]) => {
  const store = new PlanStore()
  store.append(rows)
  return store.snapshot
}

beforeEach(() => {
  localStorage.setItem('tc-livetail:locale', 'en')
  history.replaceState(null, '', '/tc-livetail/?screen=plan#entity=saved-task')
})
afterEach(() => {
  render(null, document.body)
  localStorage.clear()
  history.replaceState(null, '', '/tc-livetail/')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function mount(element: Parameters<typeof render>[0]) {
  render(<LocaleProvider>{element}</LocaleProvider>, document.body)
}

test('uses the highest revisions, index order and membership, including out-of-order and split records', () => {
  const store = new PlanStore()
  store.append([objective('a', 4, 'New'), objective('b', 1), objective('orphan', 3), objective('a', 2, 'Old')])
  expect(store.snapshot).toBe(emptyPlan)
  store.append([index(4, ['b', 'a', 'b']), index(3, ['orphan'])])
  expect(store.snapshot.objectives.map(({ title }) => title)).toEqual(['b', 'New'])
  const common = { kind: 'objective', id: 'a', rev: 6, title: 'Split', parts: 2 }
  store.append([event({ ...common, part: 2, krs: [{ ...kr, id: 'second' }] })])
  expect(store.snapshot.objectives[1].rev).toBe(4)
  store.append([event({ ...common, part: 1, krs: [kr] })])
  expect(store.snapshot.objectives[1].krs.map(({ id }) => id)).toEqual(['speed', 'second'])
  const part = { kind: 'index', rev: 7, epics: [], chats: [], parts: 2 }
  store.append([event({ ...part, part: 2, objectives: [] })])
  expect(store.snapshot.index?.rev).toBe(4)
  store.append([event({ ...part, part: 1, objectives: ['a'] })])
  expect(store.snapshot.index?.rev).toBe(7)
  expect(store.snapshot.objectives.map(({ id }) => id)).toEqual(['a'])
})

test('rejects invalid records and omits invalid nested values', () => {
  const chat = { kind: 'chat', rev: 0, id: 'chat', at, objective: '', state: 'ready', auto: false, text: 'Help', reply: 'Here' }
  const rows = [
    event(null), event({ kind: 'index', rev: 2, objectives: [] }), index(0, ['valid', 'bad', 'epic'], ['epic'], ['chat']),
    objective('bad', 2, ' '.repeat(8)), objective('valid', Infinity), objective('valid', -3),
    event({ kind: 'objective', rev: 1, id: 'valid', title: 'Valid', krs: [null, { ...kr, id: 'bad name' }, { ...kr, base: '7' }, kr] }),
    event({ kind: 'epic', rev: 2, id: 'epic', title: 'Bad dates', objective: '', from: '2027Q2', to: '2027Q1', status: 'todo' }),
    event({ ...chat, rev: 3, at: '2027-02-30T12:00:00Z', ops: [] }),
    event({ ...chat, ops: [{ op: 'removeKr', id: 'speed' }, { op: 'editKr', id: 'speed', objective: 'valid', cur: 3 }] }),
  ]
  const plan = planOf(...rows)
  expect(plan.index?.rev).toBe(0)
  expect(plan.objectives.map(({ krs }) => krs)).toEqual([[kr]])
  expect(plan.epics).toEqual([])
  expect(plan.chats[0].ops).toEqual([{ op: 'editKr', id: 'speed', objective: 'valid', cur: 3 }])
  expect(planOf(event({ kind: 'index', rev: 1, objectives: null, epics: [], chats: [] })).index).toBeUndefined()
})

test('retains plans across a window change and event eviction, and clears them on reset', async () => {
  vi.useFakeTimers()
  let api!: ReturnType<typeof useEvents>
  function Harness() {
    const state = useEvents(false)
    useLayoutEffect(() => { api = state }, [state])
    return null
  }
  mount(<Harness />)
  api.append([objective('a', 1), index(1, ['a'])])
  await vi.advanceTimersByTimeAsync(300)
  const original = api.plan
  api.setWindowMs(5 * 60_000)
  api.append(Array.from({ length: 100_001 }, () => ({ at: Date.now(), data: {} })))
  await vi.advanceTimersByTimeAsync(300)
  expect(api.frame.visible.some(({ event }) => event.data.type === 'plan')).toBe(false)
  expect(api.plan).toBe(original)
  const session = api.planSession
  api.reset()
  await vi.advanceTimersByTimeAsync(30)
  expect(api.plan).toBe(emptyPlan)
  expect(api.planSession).toBe(session + 1)
})

test('measures progress in both directions, handles equality and extreme finite inputs, and clips spans', () => {
  expect(krProgress(kr)).toBe(.5)
  expect(krProgress({ ...kr, cur: -3 })).toBe(1)
  expect(krProgress({ ...kr, cur: 15 })).toBe(0)
  expect(krProgress({ ...kr, base: 5, target: 5 })).toBe(1)
  expect(krProgress({ ...kr, base: 5, target: 5, cur: 4 })).toBe(0)
  expect(krProgress({ ...kr, base: -Number.MAX_VALUE, cur: 0, target: Number.MAX_VALUE })).toBe(.5)
  expect(objectiveProgress({ kind: 'objective', rev: 1, id: 'a', title: 'A', krs: [kr, { ...kr, cur: 0 }] })).toBe(.75)
  const q = quarterOf(new Date(2026, 11, 31))
  expect(quarterKey(q)).toBe('2026Q4')
  expect(quarterKey(q + 1)).toBe('2027Q1')
  expect(quarterNumber('2027Q5')).toBeUndefined()
  expect(quarterSpan('2026Q3', '2027Q4', q)).toEqual({ column: 2, end: 6 })
  expect(quarterSpan('2027Q4', '2027Q4', q)).toBeUndefined()
})

test('retains unmeasured KRs and averages progress across measured KRs only', () => {
  const { cur: _cur, ...missing } = { ...kr, id: 'missing' }
  const unmeasured = [{ ...kr, id: 'null', cur: null, target: kr.base }, missing]
  const plan = planOf(index(1, ['a', 'b']),
    event({ kind: 'objective', rev: 1, id: 'a', title: 'Mixed', krs: [...unmeasured, kr, { ...kr, id: 'zero', cur: 0 }] }),
    event({ kind: 'objective', rev: 1, id: 'b', title: 'Unmeasured', krs: [...unmeasured, { ...kr, cur: '5' }] }))
  expect(plan.objectives[1].krs).toEqual(unmeasured)
  expect(unmeasured.map(krProgress)).toEqual([undefined, undefined])
  expect(objectiveProgress(plan.objectives[0])).toBe(.75)
  expect(objectiveProgress(plan.objectives[1])).toBeUndefined()
})

test('serializes every operation with the reserved marker first and validates length and fields', () => {
  const commands: PlanCommand[] = [
    { op: 'addObjective', id: 'a', title: 'One' }, { op: 'editObjective', id: 'a', title: 'Two' }, { op: 'removeObjective', id: 'a' },
    { op: 'addKr', ...kr, objective: 'a' }, { op: 'editKr', id: kr.id, objective: 'a', cur: 7 }, { op: 'removeKr', id: kr.id, objective: 'a' },
    { op: 'addEpic', id: 'e', title: 'Launch', objective: 'a', from: '2027Q1', to: '2027Q2', status: 'review' },
    { op: 'editEpic', id: 'e', status: 'done' }, { op: 'removeEpic', id: 'e' },
    { op: 'ask', id: 'c', text: 'Help', auto: false }, { op: 'apply', id: 'c' }, { op: 'dismiss', id: 'c' },
  ]
  for (const command of commands) {
    const payload = encodePlanCommand(command)!
    expect(payload.startsWith('{"tcPlan":1,')).toBe(true)
    expect(JSON.parse(payload)).toEqual({ tcPlan: 1, ...command })
  }
  expect(encodePlanCommand({ op: 'editKr', id: 'speed', objective: 'a', cur: NaN })).toBeUndefined()
  expect(encodePlanCommand({ op: 'editEpic', id: 'e' })).toBeUndefined()
  expect(encodePlanCommand({ op: 'addObjective', id: 'a', title: '🚀'.repeat(161) })).toBeUndefined()
  expect(encodePlanCommand({ op: 'addKr', ...kr, objective: 'a', text: '\u0000'.repeat(160),
    source: '\u0000'.repeat(200), unit: '\u0000'.repeat(20) })).toBeDefined()
})

function View({ plan, access, send, planPreview, attachments }: {
  plan: Plan; access: RequestAccess; send: (text: string) => Promise<void>; planPreview?: boolean; attachments?: AttachmentLimits
}) {
  const { frame } = useEvents(false)
  const history = useRequestHistory(send)
  return <Workbench frame={frame} theme="dark" controls={null} changeTheme={() => {}} plan={plan} planPreview={planPreview}
    requests={{ ...history, session: 0, access }} planTransport={{ access, send, attachments }} />
}
const findButton = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const editInput = (element: HTMLInputElement, value: string) => {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
}
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))

test('clears a measured KR and accepts a Bot receipt without a current value', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const rows = index(1, ['a'])
  mount(<View plan={planOf(rows, objective('a', 1, 'Find notes'))} access="available" send={send} />)
  findButton('Objective details').click()
  await vi.waitFor(() => expect(buttonText('Update current value')).toBeDefined())
  buttonText('Update current value').click()
  const currentInput = () => document.querySelector<HTMLInputElement>('.plan-kr-form input[name="cur"]')
  await vi.waitFor(() => expect(currentInput()?.value).toBe('5'))
  const current = currentInput()!
  current.value = ''
  expect(current.form!.checkValidity()).toBe(true)
  submit(current.form!)
  expect(send).toHaveBeenCalledTimes(1)
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'editKr', id: kr.id, objective: 'a', cur: null })
  await vi.waitFor(() => expect(buttonText('Update current value').disabled).toBe(true))

  const { cur: _cur, ...missing } = kr
  const updated = event({ kind: 'objective', rev: 2, id: 'a', title: 'Find notes', krs: [missing] })
  mount(<View plan={planOf(rows, updated)} access="available" send={send} />)
  await vi.waitFor(() => expect(buttonText('Update current value').disabled).toBe(false))
  expect(document.querySelector('.plan-objective header')?.textContent).toContain('Unmeasured')
  expect(document.querySelector('.plan-kr')?.textContent).toContain('Unmeasured')
  expect(document.querySelector('.plan-kr-detail')?.textContent).toContain('Unmeasured / 0')
  expect(document.querySelector('.plan-objective :is(.plan-ring, .wb-meter)')).toBeNull()
  buttonText('Update current value').click()
  await vi.waitFor(() => expect(currentInput()?.value).toBe(''))
  submit(currentInput()!.form!)
  expect(send).toHaveBeenCalledTimes(1)
})

test('never sends without an index or for demo, shared or request-disabled connections', () => {
  const send = vi.fn()
  for (const access of ['available', 'demo', 'shared', 'unavailable'] as const) {
    mount(<View plan={access === 'available' ? emptyPlan : planOf(index(0))} access={access} send={send} />)
    expect(findButton('Add objective').disabled).toBe(true)
    const form = document.querySelector<HTMLFormElement>('.plan-epic-form')!
    form.querySelector('input')!.value = 'Would send if enabled'
    submit(form)
    const reason = document.querySelector('#plan-action-reason')!.textContent
    expect(reason).toBeTruthy()
    expect(form.querySelector('button')?.title).toBe(reason)
    expect(document.querySelector('.plan-header-status')?.textContent).not.toContain(reason)
  }
  expect(send).not.toHaveBeenCalled()
})

test('retains failed input and ID, waits for plan confirmation, and excludes plan commands from request history', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('Refused')).mockResolvedValue(undefined)
  const initial = planOf(index(0))
  mount(<View plan={initial} access="available" send={send} />)
  findButton('Add objective').click()
  await vi.waitFor(() => expect(buttonText('Enter an objective manually', discussion())).toBeTruthy())
  buttonText('Enter an objective manually', discussion()).click()
  const editor = () => document.querySelector<HTMLInputElement>('.plan-add-objective input')!
  await vi.waitFor(() => expect(editor()).not.toBeNull())
  editInput(editor(), 'Search project')
  expect(send).not.toHaveBeenCalled()
  submit(editor().form!)
  await vi.waitFor(() => expect(document.querySelector('.plan-header [role="status"]')?.textContent).toMatch(/try again/i))
  expect(editor().value).toBe('Search project')
  submit(editor().form!)
  await vi.waitFor(() => expect(document.querySelector('.plan-header [role="status"]')?.textContent).toMatch(/waiting/i))
  expect(send.mock.calls[0][0]).toBe(send.mock.calls[1][0])
  const cmd = JSON.parse(send.mock.calls[0][0])
  expect(cmd).toEqual({ tcPlan: 1, op: 'addObjective', id: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), title: 'Search project' })
  expect(document.querySelector('.plan-objective')).toBeNull()
  mount(<View plan={planOf(index(1, [cmd.id]), objective(cmd.id, 1, cmd.title))} access="available" send={send} />)
  await vi.waitFor(() => expect(document.querySelector('.plan-objective h3')?.textContent).toBe('Search project'))
  expect(document.querySelector('.plan-header [role="status"]')).toBeNull()
  findButton('Progress').click()
  await vi.waitFor(() => expect(document.querySelector('.wb-thread')).not.toBeNull())
  expect(document.querySelector('.wb-message')).toBeNull()
  expect(location.hash).toBe('#entity=saved-task')
})

test('assembles split epic links, validates RunIDs, and encodes link and unlink operations', () => {
  const header = { kind: 'epic', rev: 2, id: 'item', title: 'Roadmap item', objective: '', from: '2027Q1', to: '2027Q2', status: 'doing' }
  const store = new PlanStore()
  store.append([index(1, [], ['item']), event({ ...header, rev: 1 }), event({ ...header, parts: 2, part: 2, tasks: ['r.1', 'r_2', 'bad id'] })])
  expect(store.snapshot.epics[0].tasks).toEqual([])
  store.append([event({ ...header, parts: 2, part: 1, tasks: [null, 'r.1', 'r'.repeat(201)] })])
  expect(store.snapshot.epics[0].tasks).toEqual(['r.1', 'r_2'])
  for (const op of ['linkTask', 'unlinkTask'] as const) {
    expect(encodePlanCommand({ op, id: 'item', task: 'r.1' })).toBe(`{"tcPlan":1,"op":"${op}","id":"item","task":"r.1"}`)
    expect(encodePlanCommand({ op, id: 'item', task: 'bad id' })).toBeUndefined()
  }
})

const taskFields = { epic: '', title: 'Check playback', repo: 'example/player',
  goal: 'Understand startup latency', done: 'Record first frame timing', taskKind: 'investigate' }
const chatFields = { kind: 'chat', id: 'turn', rev: 2, at, objective: '', state: 'ready',
  auto: false, thread: 'discussion', draft: false, text: 'Can we measure playback?', reply: 'Measure first frame timing.', refs: [], ops: [] }
const modernIndex = (chats: string[] = [], tasks: string[] = [], rev = 2) =>
  event({ kind: 'index', rev, objectives: [], epics: [], chats, tasks })
const latestTask = (fields = {}) => event({ kind: 'task', id: 'task', rev: 2, ...taskFields, state: 'todo', run: '', error: '', ...fields })
const ops = [
  { op: 'addTask', id: 'task', epic: 'epic', repo: 'example/player', title: 'Investigate playback',
    goal: 'Measure playback', done: 'Record tests', kind: 'investigate' },
  { op: 'addEpic', id: 'epic', title: 'Playback rollout', objective: 'objective', from: '2027Q1', to: '2027Q2', status: 'todo' },
  { op: 'addKr', ...kr, objective: 'objective' },
  { op: 'addObjective', id: 'objective', title: 'Faster playback' },
]

const buttonText = (label: string, root: ParentNode = document) => [...root.querySelectorAll('button')].find((node) => node.textContent?.trim() === label)!
const discussion = () => document.querySelector<HTMLElement>('#plan-discussion')!

const askIndex = (tasks: string[], rev = 2, answers = true) =>
  event({ kind: 'index', rev, objectives: [], epics: [], chats: [], tasks, ...(answers ? { answers: true } : {}) })
const askTask = (id: string, category = 'access', fields = {}) => latestTask({
  id, title: `判断待ち: ${id}`, ask: { category, reason: `Reason for ${id}` }, ...fields,
})
const askCard = (title: string) => document.querySelector<HTMLElement>(`.plan-ask[aria-label="${title}"]`)!
const confirmation = () => document.querySelector<HTMLDialogElement>('#plan-answer')!
const settle = () => new Promise((resolve) => setTimeout(resolve))

test('reads done and review tasks and drops an ask outside todo and review', () => {
  const ask = { category: 'owner', reason: 'Choose' }
  const ids = ['done', 'merged', 'review', 'silent', 'norun']
  const plan = planOf(askIndex(ids),
    latestTask({ id: 'done', state: 'done', ask }), latestTask({ id: 'merged', state: 'done', run: 'run1' }),
    latestTask({ id: 'review', state: 'review', run: 'run2', error: 'Check failed', ask }),
    latestTask({ id: 'silent', state: 'review', run: 'run3' }),
    latestTask({ id: 'norun', state: 'review', error: 'Check failed' }))
  expect(plan.tasks.map(({ id, state, ask }) => [id, state, !!ask])).toEqual([
    ['done', 'done', false], ['merged', 'done', false], ['review', 'review', true],
  ])
})

test('attaches an evaluation sent in a part of its own and ignores a broken one', () => {
  const evaluation = { evidence: 'Tests passed', met: true, remaining: [{ title: 'a', goal: 'b', done: 'c' }], run: 'run1' }
  const split = (value: unknown) => planOf(askIndex(['task']),
    event({ kind: 'task', id: 'task', rev: 3, part: 2, parts: 2, evaluation: value }),
    latestTask({ rev: 3, state: 'done', part: 1, parts: 2 }))
  expect(split(evaluation).tasks[0].evaluation).toEqual(evaluation)
  expect(split({ ...evaluation, met: 'yes' }).tasks[0]).toMatchObject({ id: 'task', state: 'done' })
  expect(split({ ...evaluation, met: 'yes' }).tasks[0].evaluation).toBeUndefined()
  expect(planOf(askIndex(['task']), event({ kind: 'task', id: 'task', rev: 3, evaluation })).tasks).toEqual([])
})

test('ignores an invalid ask while keeping its task', () => {
  const option = { label: 'A', text: 'Do A' }
  const asks = [
    { category: 'other', reason: 'Choose' }, { category: 'owner', reason: '' }, { category: 'owner', reason: 'x'.repeat(301) },
    { category: 'owner', reason: 'Choose', options: [option] }, { category: 'owner', reason: 'Choose', options: 'A' }, null,
  ]
  const ids = asks.map((_, index) => `task${index}`)
  const plan = planOf(askIndex(ids), ...asks.map((ask, index) => latestTask({ id: ids[index], ask })))
  expect(plan.tasks.map(({ id }) => id)).toEqual(ids)
  expect(plan.tasks.every(({ ask }) => !ask)).toBe(true)
})

test('lists decisions without buttons until the Bot accepts answers', () => {
  mount(<View plan={planOf(askIndex(['deploy'], 2, false), askTask('deploy'))} access="available" send={vi.fn()} />)
  expect(askCard('deploy').textContent).toContain('Reason for deploy')
  expect(askCard('deploy').textContent).not.toContain('判断待ち')
  expect(askCard('deploy').querySelector('textarea')).toBeNull()
  expect(buttonText('Approve and proceed', askCard('deploy'))).toBeUndefined()
  expect(buttonText('Decline', askCard('deploy'))).toBeUndefined()
})

test('sends approvals, chosen options and declines with the written note', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const options = [{ label: 'First', text: 'Use the first' }, { label: 'Second', text: 'Use the second' }]
  const plan = planOf(askIndex(['plain', 'choice', 'skip']), askTask('plain'),
    askTask('choice', 'owner', { ask: { category: 'owner', reason: 'Choose', options } }), askTask('skip'))
  mount(<View plan={plan} access="available" send={send} />)
  const write = async (title: string, value: string) => {
    const input = askCard(title).querySelector('textarea')!
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }
  const answer = async (title: string, label: string) => {
    await vi.waitFor(() => expect(buttonText(label, askCard(title)).disabled).toBe(false))
    buttonText(label, askCard(title)).click()
  }
  await answer('plain', 'Approve and proceed')
  await write('choice', 'x'.repeat(490))
  expect(buttonText('Second', askCard('choice')).disabled).toBe(true)
  expect(askCard('choice').textContent).toContain('Too long to send')
  await write('choice', 'Keep it small')
  await answer('choice', 'Second')
  await write('skip', 'Not now')
  await answer('skip', 'Decline')
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
  expect(send.mock.calls.map(([text]) => JSON.parse(text))).toEqual([
    { tcPlan: 1, op: 'answerTask', id: 'plain', choice: 'approve' },
    { tcPlan: 1, op: 'answerTask', id: 'choice', choice: 'approve', text: 'Use the second\nKeep it small' },
    { tcPlan: 1, op: 'answerTask', id: 'skip', choice: 'decline', text: 'Not now' },
  ])
  await vi.waitFor(() => expect(buttonText('Decline', askCard('skip')).disabled).toBe(true))
})

test.each(['publish', 'release', 'cost', 'destructive'])('confirms once before approving %s', async (category) => {
  const send = vi.fn().mockResolvedValue(undefined)
  mount(<View plan={planOf(askIndex(['risky']), askTask('risky', category))} access="available" send={send} />)
  buttonText('Approve and proceed', askCard('risky')).click()
  await vi.waitFor(() => expect(confirmation().open).toBe(true))
  expect(confirmation().textContent).toContain('risky')
  expect(confirmation().textContent).toContain(taskFields.repo)
  expect(send).not.toHaveBeenCalled()
  buttonText('Approve', confirmation()).click()
  expect(send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ tcPlan: 1, op: 'answerTask', id: 'risky', choice: 'approve' }))
})

test('counts decisions in the navigation, the overview button and the tab title', async () => {
  history.replaceState(null, '', '/tc-livetail/')
  document.title = 'Livetail'
  const show = (plan: Plan) => mount(<View plan={plan} access="available" send={vi.fn()} />)
  show(planOf(askIndex(['one', 'two']), askTask('one'), askTask('two')))
  expect(findButton('Plan · 2 decisions waiting')).toBeTruthy()
  await vi.waitFor(() => expect(document.title).toBe('(2) Livetail'))
  findButton('2 decisions waiting').click()
  await vi.waitFor(() => expect(document.activeElement?.id).toBe('plan-asks'))
  show(planOf(askIndex(['one'], 3), latestTask({ id: 'one', title: '判断待ち: one' })))
  await vi.waitFor(() => expect(document.title).toBe('Livetail'))
  expect(document.querySelector('#plan-asks')).toBeNull()
  expect(document.querySelector('.wb-badge')).toBeNull()
  expect(findButton('Plan')).toBeTruthy()
  expect(document.querySelector('.plan-task-state')?.textContent).toBe('AI is checking')
})

test('shows threaded KR proposals with either null or missing current values', async () => {
  const { cur: _cur, ...missing } = kr
  const proposals = [
    { op: 'addKr', ...missing, objective: 'objective' },
    { op: 'addKr', ...missing, id: 'other', objective: 'objective', cur: null },
  ]
  const draft = event({ ...chatFields, id: 'draft', draft: true, ops: [...proposals, ops[3]] })
  const plan = planOf(modernIndex(['turn', 'draft']), event(chatFields), draft)
  expect(plan.chats[1].ops).toEqual([...proposals, ops[3]])
  mount(<View plan={plan} access="available" send={vi.fn()} />)
  findButton('Start a discussion').click()
  const labels = () => [...discussion().querySelectorAll('.plan-proposal-choice')].map((node) => node.textContent)
  await vi.waitFor(() => expect(labels().filter((label) => label?.includes('Current Unmeasured'))).toHaveLength(2))
})

const editMessage = (value: string) => {
  const textarea = discussion().querySelector('textarea')!
  textarea.value = value
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  return textarea
}
const keyMessage = (element: HTMLTextAreaElement, options: KeyboardEventInit = {}) =>
  element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }))

test('combines threaded text, replies, references and operations in part order and preserves repeated legacy content', () => {
  const store = new PlanStore()
  const draft = { ...chatFields, draft: true, parts: 2 }
  store.append([modernIndex(['turn', 'legacy']), event({ ...draft, part: 2, text: ' play?', reply: '\nSecond line',
    refs: ['example/player: docs/guide.md'], ops: ops.slice(2) })])
  expect(store.snapshot.chats).toEqual([])
  store.append([event({ ...draft, part: 1, text: 'Should we', reply: 'First line',
    refs: ['example/player: README.md'], ops: ops.slice(0, 2) })])
  const legacy = { ...draft, thread: '', draft: false, id: 'legacy', reply: 'Repeated', text: 'Question' }
  store.append([event({ ...legacy, part: 2, ops: ops.slice(2) }), event({ ...legacy, part: 1, ops: ops.slice(0, 2) })])
  expect(store.snapshot.chats.map(({ text, reply, refs }) => ({ text, reply, refs }))).toEqual([
    { text: 'Should we play?', reply: 'First line\nSecond line', refs: ['example/player: README.md', 'example/player: docs/guide.md'] },
    { text: 'Question', reply: 'Repeated', refs: [] },
  ])
  expect(store.snapshot.chats.map((chat) => chat.ops)).toEqual([ops, ops])
})

test('validates modern capability, task fields and untrusted references and strips discussion operations', () => {
  const plan = planOf(modernIndex(['turn', 'bad'], ['task', 'wrong', 'bad-run']),
    event({ ...chatFields, refs: ['example/player: docs/guide.md', 'example/player: /tmp/readme', 'example/player: docs/../readme', 'no repo: README.md', {}], ops }),
    event({ ...chatFields, id: 'bad', draft: 'false' }), latestTask(),
    latestTask({ id: 'wrong', repo: '../player' }), latestTask({ id: 'bad-run', state: 'started', run: '' }))
  expect(plan.index?.tasks).toEqual(['task', 'wrong', 'bad-run'])
  expect(plan.tasks.map(({ id }) => id)).toEqual(['task'])
  expect(plan.chats).toHaveLength(1)
  expect(plan.chats[0]).toMatchObject({ refs: ['example/player: docs/guide.md'], ops: [] })
  expect(planOf(event({ kind: 'index', rev: 1, objectives: [], epics: [], chats: [], tasks: null }))).toBe(emptyPlan)
  expect(encodePlanCommand({ op: 'ask', id: 'a', text: '字'.repeat(2000), auto: false, thread: 't', draft: false })).toBeDefined()
  expect(encodePlanCommand({ op: 'ask', id: 'a', text: '字'.repeat(2001), auto: false, thread: 't', draft: false })).toBeUndefined()
})

test('parses and summarizes Bot edits while dropping an unknown operation from the turn', async () => {
  const edits = [
    { op: 'editObjective', id: 'existing', title: 'A clearer objective' },
    { op: 'editKr', id: 'speed', objective: 'existing', base: 5, cur: null, target: 2, source: 'Timing log', text: 'Search latency', unit: 's' },
    { op: 'editEpic', id: 'existing-epic', objective: 'objective', from: '2027Q1', status: 'doing' },
    { op: 'editTask', id: 'existing-task', epic: 'epic', repo: 'example/player', title: 'New title', goal: 'New purpose',
      done: 'New criteria', kind: 'implement' },
  ]
  const plan = planOf(modernIndex(['turn']), event({ ...chatFields, state: 'applied',
    ops: [edits[0], { op: 'futureOperation', id: 'unknown' }, ...edits.slice(1)] }))
  expect(plan.chats[0]).toMatchObject({ reply: chatFields.reply, ops: edits })
  const proposal = planOf(modernIndex(['turn']), event({ ...chatFields, draft: true, ops: [...edits, ops[1], ops[3]] })).chats[0].ops
  expect([...selectProposal(proposal, new Set(), 'existing-task', true)]).toEqual(['existing-task', 'epic', 'objective'])
  expect([...selectProposal(proposal, new Set(['existing-epic', 'existing-task', 'epic', 'objective']), 'objective', false)]).toEqual([])
  mount(<View plan={plan} access="available" send={vi.fn()} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  expect([...discussion().querySelectorAll('.plan-proposal li')].map((item) => item.textContent)).toEqual([
    expect.stringContaining('A clearer objective'),
    expect.stringContaining('Baseline 5 · Current Unmeasured · Target 2'),
    expect.stringContaining('Start quarter 2027Q1 · In progress'),
    expect.stringContaining('New purpose · New criteria'),
  ])
})

test('assembles valid discussion choices in part order and omits them for drafts and incomplete answers', () => {
  const option = (label: string) => ({ label, text: 'Send ' + label })
  const first = { ...chatFields, parts: 3, part: 1, reply: 'Answer', options: [option('First'), null] }
  const second = { ...chatFields, parts: 3, part: 2, text: '', reply: '', options: [option('Second'), { label: '', text: 'Broken' }] }
  const third = { ...chatFields, parts: 3, part: 3, text: '', reply: '', options: [option('Third'), option('Fourth'), option('Fifth')] }
  const store = new PlanStore()
  store.append([modernIndex(['turn', 'draft', 'pending', 'blank', 'legacy', 'plain']), event(third), event(second)])
  expect(store.snapshot.chats).toHaveLength(0)
  store.append([event(first),
    event({ ...chatFields, id: 'draft', draft: true, options: [option('Draft')] }),
    event({ ...chatFields, id: 'pending', state: 'pending', options: [option('Pending')] }),
    event({ ...chatFields, id: 'blank', reply: '', options: [option('Blank')] }),
    event({ ...chatFields, id: 'legacy', thread: '', options: [option('Legacy')] }),
    event({ ...chatFields, id: 'plain' }),
  ])
  expect(store.snapshot.chats[0].options?.map(({ label }) => label)).toEqual(['First', 'Second', 'Third', 'Fourth'])
  for (const chat of store.snapshot.chats.slice(1)) expect(chat).not.toHaveProperty('options')
  const laterOnly = planOf(modernIndex(['turn']), event({ ...third, part: 2, parts: 2, options: [option('Later')] }),
    event({ ...first, parts: 2, options: undefined }))
  expect(laterOnly.chats[0].options).toEqual([option('Later')])
})

test('finds messages in every conversation from the top of the plan chat and opens the chosen one', async () => {
  const long = `${'Background. '.repeat(20)}Compare **ＷｉＦｉ** and mobile.`
  const plan = planOf(modernIndex(['a1', 'a2', 'b1', 'old']),
    event({ ...chatFields, id: 'a1', thread: 'a', text: 'Can we measure playback?' }),
    event({ ...chatFields, id: 'a2', thread: 'a', at: '2027-01-15T12:01:00Z', text: 'What next?', reply: 'Share the playback report.' }),
    event({ ...chatFields, id: 'b1', thread: 'b', at: '2027-01-15T12:02:00Z', text: 'Pick a network', reply: long }),
    event({ ...chatFields, id: 'old', thread: '', text: 'Earlier network question', reply: '' }))
  mount(<View plan={plan} access="available" send={vi.fn()} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  const input = discussion().querySelector<HTMLInputElement>('header [role=combobox]')!
  const list = () => discussion().querySelector<HTMLElement>('.wb-search-list')!
  const options = () => [...list().querySelectorAll<HTMLButtonElement>('[role=option]')]
  const found = () => [...discussion().querySelectorAll('[data-found]')].map((node) => node.closest<HTMLElement>('[data-chat]')!.dataset.chat)
  const press = (key: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const search = (value: string) => {
    input.focus()
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  input.focus()
  expect(list().hidden).toBe(true)
  search('PLAYBACK')
  await vi.waitFor(() => expect(options()).toHaveLength(2))
  expect(options().map((node) => node.querySelector('mark')?.textContent)).toEqual(['playback', 'playback'])
  search('wifi mobile')
  await vi.waitFor(() => expect(options()).toHaveLength(1))
  expect(options()[0].querySelector('mark')?.textContent).toBe('ＷｉＦｉ')
  expect(options()[0].textContent).toContain('Pick a network')
  press('Enter')
  await vi.waitFor(() => expect(found()).toEqual(['b1']))
  expect(input.value).toBe('')
  expect(document.activeElement).toBe(discussion().querySelector('[role=log]'))
  search('measure playback')
  await vi.waitFor(() => expect(options()).toHaveLength(1))
  expect(found()).toEqual([])
  options()[0].click()
  await vi.waitFor(() => expect(found()).toEqual(['a1']))
  search('earlier')
  await vi.waitFor(() => expect(options()).toHaveLength(1))
  options()[0].click()
  await vi.waitFor(() => expect(found()).toEqual(['old']))
  search('missing')
  await vi.waitFor(() => expect(list().textContent).toBe('No matching messages'))
  press('Escape')
  await vi.waitFor(() => expect(list().hidden).toBe(true))
  expect(discussion().hidden).toBe(false)
})

test('shows applied discussion replies and lets the user continue by choice or free text', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  mount(<View plan={planOf(modernIndex())} access="available" send={send} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  const input = editMessage('Investigate playback.')
  await vi.waitFor(() => expect(discussion().querySelector<HTMLButtonElement>('button[aria-label="Send request"]')!.disabled).toBe(false))
  keyMessage(input, { ctrlKey: true })
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const { id, thread, text } = JSON.parse(send.mock.calls[0][0])
  await vi.waitFor(() => expect(discussion().querySelector('[role="timer"]')).toBeTruthy())

  const options = [{ label: 'Start the next task', text: 'Proceed with the next task.' }]
  const applied = event({ ...chatFields, id, thread, text, state: 'applied', reply: 'Added and started the investigation.', ops: [ops[0]], options })
  const plan = planOf(modernIndex([id], ['task'], 3), applied, latestTask())
  expect(plan.chats[0]).toMatchObject({ state: 'applied', draft: false, ops: [ops[0]], options })
  mount(<View plan={plan} access="available" send={send} />)
  const entry = () => discussion().querySelector('.plan-chat-entry')!
  const option = () => buttonText(options[0].label, entry())
  await vi.waitFor(() => expect(option()?.disabled).toBe(false))
  expect(entry().textContent).toContain('Added and started the investigation.')
  expect(entry().querySelector('.plan-proposal h3')?.textContent).toBe('Added to the plan')
  expect(entry().querySelector('.plan-proposal li')?.textContent).toContain('Investigate playback')
  expect(entry().querySelector('.talk-register')).toBeNull()
  expect(discussion().querySelector('.talk-review')).toBeNull()
  option().click()
  expect(JSON.parse(send.mock.calls[1][0])).toMatchObject({ op: 'ask', thread, draft: false, text: options[0].text })

  const next = JSON.parse(send.mock.calls[1][0])
  const started = event({ ...chatFields, id: next.id, thread, text: next.text, state: 'applied', reply: 'Started the next task.', ops: [] })
  const updated = planOf(modernIndex([id, next.id], ['task'], 4), applied, started, latestTask())
  expect(updated.chats[1]).toMatchObject({ state: 'applied', draft: false, ops: [] })
  mount(<View plan={updated} access="available" send={send} />)
  await vi.waitFor(() => expect(discussion().querySelector('.plan-chat-entry:last-child')?.textContent).toContain('Task started'))
  expect(discussion().querySelector('.plan-chat-entry:last-child')?.textContent).toContain('Started the next task.')
  const followUp = editMessage('How is it going?')
  await vi.waitFor(() => expect(discussion().querySelector<HTMLButtonElement>('button[aria-label="Send request"]')!.disabled).toBe(false))
  keyMessage(followUp, { ctrlKey: true })
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
  expect(JSON.parse(send.mock.calls[2][0])).toMatchObject({ op: 'ask', thread, draft: false, text: 'How is it going?' })
})

test('sends a selected option as a same-thread ask, retries refusal, and preserves a free-text draft', async () => {
  const current = { ...chatFields, id: 'current', options: [
    { label: 'Measure', text: 'Please measure startup.' }, { label: 'Defer', text: 'Leave it for later.' },
  ] }
  const old = { ...chatFields, options: [{ label: 'Old', text: 'Old reply.' }] }
  const plan = planOf(modernIndex(['turn', 'current']), event(old), event(current))
  let refuse!: (error: Error) => void
  let accept!: () => void
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { refuse = reject }))
    .mockImplementationOnce(() => new Promise<void>((resolve) => { accept = resolve }))
  mount(<View plan={plan} access="shared" send={send} />)
  findButton('View discussions').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  expect(discussion().textContent).toContain(chatFields.reply)
  expect(discussion().querySelector('.wb-reply-options, .talk-register')).toBeNull()

  mount(<View plan={plan} access="available" send={send} />)
  const option = (text: string) => discussion().querySelector<HTMLButtonElement>(`.wb-reply-options button[title="${text}"]`)!
  const measure = () => option('Please measure startup.')
  const defer = () => option('Leave it for later.')
  await vi.waitFor(() => expect(measure().disabled).toBe(false))
  expect(option('Old reply.').disabled).toBe(true)
  expect(discussion().querySelector('.talk-register')).toBeNull()
  const textarea = editMessage('My own draft')
  measure().click()
  defer().click()
  expect(send).toHaveBeenCalledTimes(1)
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'ask', id: expect.any(String), text: 'Please measure startup.',
    thread: 'discussion', draft: false, auto: false })
  await vi.waitFor(() => {
    expect(measure().disabled).toBe(true)
    expect(defer().disabled).toBe(true)
    expect(measure().getAttribute('aria-pressed')).toBe('false')
  })
  refuse(new Error('Request refused'))
  await vi.waitFor(() => {
    expect(measure().disabled).toBe(false)
    expect(defer().disabled).toBe(false)
  })
  measure().click()
  expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0])
  accept()
  await vi.waitFor(() => expect(measure().textContent).toBe('Measure (selected)'))
  expect(measure().disabled).toBe(true)
  expect(defer().disabled).toBe(true)
  expect(textarea.value).toBe('My own draft')
})

test('keeps a draft across discussion and screen changes and sends only on a non-IME shortcut', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const plan = planOf(modernIndex(['turn']), event({ ...chatFields, ops }))
  mount(<View plan={plan} access="available" send={send} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  expect(discussion().querySelector('button[aria-label="Apply suggestion"]')).toBeNull()
  expect(buttonText('Add this to the plan', discussion()).disabled).toBe(false)
  const text = 'First line\nSecond line'
  editMessage(text)
  findButton('New conversation').click()
  await vi.waitFor(() => expect(discussion().querySelector('textarea')!.value).toBe(''))
  expect(discussion().querySelector('.talk-register')).toBeNull()
  buttonText(chatFields.text, discussion()).click()
  await vi.waitFor(() => expect(discussion().querySelector('textarea')!.value).toBe(text))
  findButton('Progress').click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.roadmap')!.hidden).toBe(true))
  findButton('Plan').click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.roadmap')!.hidden).toBe(false))
  const textarea = discussion().querySelector('textarea')!
  expect(textarea.value).toBe(text)
  expect(keyMessage(textarea)).toBe(true)
  textarea.dispatchEvent(new Event('compositionstart', { bubbles: true }))
  keyMessage(textarea, { ctrlKey: true })
  textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
  keyMessage(textarea, { ctrlKey: true, isComposing: true })
  expect(send).not.toHaveBeenCalled()
  keyMessage(textarea, { metaKey: true })
  keyMessage(textarea, { ctrlKey: true })
  await vi.waitFor(() => expect(discussion().textContent).toContain('Reading projects and thinking'))
  expect(send).toHaveBeenCalledTimes(1)
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'ask', id: expect.any(String),
    text, auto: false, thread: 'discussion', draft: false })
  expect(discussion().querySelector('.talk-register')).toBeNull()
})

test('registers the discussion directly, retries a failed turn, and can dismiss an old proposal', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const plan = planOf(modernIndex(['turn', 'failed']), event(chatFields),
    event({ ...chatFields, id: 'failed', state: 'failed', reply: 'Temporary problem', text: 'Can we try again?' }))
  mount(<View plan={plan} access="available" send={send} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(buttonText('Send again', discussion())).toBeTruthy())
  buttonText('Send again', discussion()).click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const retry = JSON.parse(send.mock.calls[0][0])
  expect(retry).toMatchObject({ op: 'ask', text: 'Can we try again?', draft: false })
  expect(retry.id).not.toBe('failed')
  mount(<View plan={planOf(modernIndex(['turn', retry.id]), event(chatFields), event({ ...chatFields, id: retry.id }))}
    access="available" send={send} />)
  await vi.waitFor(() => expect(buttonText('Add this to the plan', discussion()).disabled).toBe(false))
  buttonText('Add this to the plan', discussion()).click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  const registration = JSON.parse(send.mock.calls[1][0])
  expect(registration).toMatchObject({ op: 'ask', thread: 'discussion', draft: false, auto: false,
    text: 'Based on our discussion, add the objectives, key results, roadmap items, and tasks we need to the plan.' })
  const proposal = { id: 'old-proposal' }
  const next = (state: string) => planOf(modernIndex(['turn', retry.id, registration.id, proposal.id], [], 3), event(chatFields),
    event({ ...chatFields, id: retry.id }), event({ ...chatFields, id: registration.id, text: registration.text }),
    event({ ...chatFields, id: proposal.id, draft: true, state, rev: state === 'ready' ? 3 : 4, ops }))
  mount(<View plan={next('ready')} access="available" send={send} />)
  await vi.waitFor(() => expect(buttonText('Back to discussion', discussion()).disabled).toBe(false))
  buttonText('Back to discussion', discussion()).click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
  expect(JSON.parse(send.mock.calls[2][0])).toEqual({ tcPlan: 1, op: 'dismiss', id: proposal.id })
  mount(<View plan={next('dismissed')} access="available" send={send} />)
  await vi.waitFor(() => expect(buttonText('Add this to the plan', discussion()).disabled).toBe(false))
  expect(discussion().textContent).toContain(chatFields.text)
})

test('selects nested dependencies and sends only the checked operation IDs once until a Bot update', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const draft = { ...chatFields, id: 'draft', draft: true, ops }
  mount(<View plan={planOf(modernIndex(['turn', 'draft']), event(chatFields), event(draft))} access="available" send={send} />)
  findButton('Start a discussion').click()
  const choices = () => [...discussion().querySelectorAll<HTMLInputElement>('.plan-proposal-choice input')]
  await vi.waitFor(() => expect(choices()).toHaveLength(4))
  expect(choices().map((node) => node.closest('label')?.textContent)).toEqual([
    expect.stringContaining('Faster playback'), expect.stringContaining('Playback rollout'),
    expect.stringContaining('Investigate playback'), expect.stringContaining(kr.text),
  ])
  choices()[0].click()
  await vi.waitFor(() => expect(choices().every((node) => !node.checked)).toBe(true))
  expect(buttonText('Create 0 selected items', discussion()).disabled).toBe(true)
  choices()[2].click()
  await vi.waitFor(() => expect(choices().map((node) => node.checked)).toEqual([true, true, true, false]))
  const apply = buttonText('Create 3 selected items', discussion())
  apply.click()
  apply.click()
  await vi.waitFor(() => expect(apply.disabled).toBe(true))
  expect(send).toHaveBeenCalledTimes(1)
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'apply', id: 'draft', only: ['task', 'epic', 'objective'] })
  expect(discussion().querySelector('.talk-review')).toBeTruthy()
  mount(<View plan={planOf(modernIndex(['turn', 'draft'], ['task'], 3), event(chatFields), latestTask(),
    event({ ...draft, rev: 3, state: 'applied', ops: ops.filter((op) => op.op !== 'addKr') }))} access="available" send={send} />)
  await vi.waitFor(() => expect(discussion().querySelector('.talk-review')).toBeNull())
  expect(discussion().querySelectorAll('.plan-proposal li')).toHaveLength(3)
})

test('starts and retries tasks in one click and waits for Bot receipts', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const plan = (task = latestTask()) => planOf(modernIndex([], ['task']), task)
  mount(<View plan={plan()} access="available" send={send} />)
  const card = () => document.querySelector<HTMLElement>('.plan-task')!
  expect(card().textContent).toContain(taskFields.repo)
  expect(card().textContent).toContain(taskFields.goal)
  expect(card().textContent).toContain(taskFields.done)
  const start = buttonText('Start task', card())
  start.click()
  expect(send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ tcPlan: 1, op: 'startTask', id: 'task' }))
  start.click()
  await vi.waitFor(() => expect(start.disabled).toBe(true))
  await vi.waitFor(() => expect(document.querySelector('.plan-header-status')?.textContent).toContain('Waiting for the plan to update'))
  start.click()
  expect(send).toHaveBeenCalledTimes(1)
  expect(document.querySelector('dialog[open]')).toBeNull()
  mount(<View plan={plan(latestTask({ rev: 3, state: 'starting' }))} access="available" send={send} />)
  await vi.waitFor(() => expect(card().textContent).toContain('Starting'))
  expect(buttonText('Start task', card()).disabled).toBe(true)
  mount(<View plan={plan(latestTask({ rev: 4, error: 'Discord unavailable' }))} access="available" send={send} />)
  await vi.waitFor(() => expect(buttonText('Retry start', card()).disabled).toBe(false))
  expect(card().textContent).toContain('Discord unavailable')
  buttonText('Retry start', card()).click()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0])
})

test('shows a task start send failure in the task section and allows another attempt', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('Request failed')).mockResolvedValue(undefined)
  mount(<View plan={planOf(modernIndex([], ['task']), latestTask())} access="available" send={send} />)
  const section = document.querySelector('.plan-task-section')!
  const start = buttonText('Start task', section)
  start.click()
  await vi.waitFor(() => expect(section.querySelector('[role="status"]')?.textContent).toContain('Couldn’t send the request'))
  expect(start.disabled).toBe(false)
  start.click()
  expect(send).toHaveBeenCalledTimes(2)
})

test('shows the task start preview in demo without sending a request', async () => {
  const send = vi.fn()
  mount(<View plan={planOf(modernIndex([], ['task']), latestTask())} access="demo" send={send} planPreview />)
  buttonText('Preview task start').click()
  const preview = () => document.querySelector<HTMLDialogElement>('#plan-preview-task')!
  await vi.waitFor(() => expect(preview().open).toBe(true))
  expect(preview().textContent).toContain(taskFields.goal)
  expect(buttonText('Start task', preview())).toBeUndefined()
  buttonText('Close', preview()).click()
  await vi.waitFor(() => expect(preview().open).toBe(false))
  expect(send).not.toHaveBeenCalled()
})

test('hides modern operations on old Bots and renders modern shared and demo data read-only', async () => {
  const send = vi.fn()
  mount(<View plan={planOf(index(1))} access="available" send={send} />)
  expect(findButton('Start a discussion')).toBeNull()
  expect(document.querySelector('.plan-task-section')).toBeNull()
  expect(discussion().querySelector('textarea')).toBeNull()
  expect(document.querySelector('.plan-chat-actions button[aria-controls="plan-discussion"]')).toBeTruthy()
  const plan = planOf(modernIndex(['draft'], ['task']), latestTask(), event({ ...chatFields, id: 'draft', draft: true, ops }))
  for (const access of ['demo', 'shared'] as const) {
    mount(<View plan={plan} access={access} send={send} />)
    findButton('View discussions').click()
    await vi.waitFor(() => expect(discussion().hidden).toBe(false))
    expect(buttonText('Create 4 selected items', discussion()).disabled).toBe(true)
    expect(buttonText('Back to discussion', discussion()).disabled).toBe(true)
    expect(discussion().querySelector('textarea')).toBeNull()
    expect(buttonText('Start task', document.querySelector('.plan-task')!)).toBeUndefined()
    expect(buttonText('Edit task definition')).toBeUndefined()
    findButton('Close consultation').click()
    await vi.waitFor(() => expect(discussion().hidden).toBe(true))
  }
  expect(send).not.toHaveBeenCalled()
})

test('deduplicates started runs shared by an epic link and a task definition', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(at))
  const plan = planOf(event({ kind: 'index', rev: 2, objectives: [], epics: ['epic'], tasks: ['task', 'todo'], chats: [] }),
    event({ kind: 'epic', id: 'epic', rev: 2, title: 'Playback', objective: '', from: '2027Q1', to: '2027Q2',
      status: 'doing', tasks: ['run1', 'run1', 'run2'] }),
    latestTask({ epic: 'epic', state: 'started', run: 'run1' }), latestTask({ epic: 'epic', id: 'todo' }))
  expect(epicTaskCounts(plan.epics[0], plan.tasks)).toEqual({ definitions: 2, started: 2, total: 3 })
  mount(<View plan={plan} access="available" send={vi.fn()} />)
  const bar = document.querySelector<HTMLButtonElement>('.plan-epic-bar')!
  expect(bar.querySelector('small')?.textContent).toBe('3 tasks')
  expect(bar.textContent).not.toContain('defined')
  expect(bar.title).toContain('2 defined · 2 started')
})

test('renders raw HTML as text in discussion answers and confirms before removing a thread', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const answer = '<img src=invalid>\nSecond line'
  const plan = planOf(modernIndex(['turn']), event({ ...chatFields, reply: answer }))
  mount(<View plan={plan} access="available" send={send} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  expect(discussion().querySelector('.plan-answer')?.textContent).toBe(answer.replace('\n', ''))
  expect(discussion().querySelector('.plan-answer br')).not.toBeNull()
  expect(discussion().querySelector('.plan-answer img')).toBeNull()
  findButton('Delete discussion').click()
  const dialog = document.querySelector<HTMLDialogElement>('#plan-remove-thread')!
  await vi.waitFor(() => expect(dialog.open).toBe(true))
  expect(send).not.toHaveBeenCalled()
  buttonText('Delete', dialog).click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'removeThread', id: 'discussion' })
  mount(<View plan={planOf(modernIndex([], [], 3))} access="available" send={send} />)
  await vi.waitFor(() => expect(discussion().textContent).not.toContain(chatFields.text))
})

test('renders Markdown in discussion replies while preserving plain-text questions', async () => {
  const plan = planOf(modernIndex(['turn']), event({ ...chatFields, text: '**question**', reply: '**answer**' }))
  mount(<View plan={plan} access="available" send={vi.fn()} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().querySelector('.plan-answer strong')?.textContent).toBe('answer'))
  expect(discussion().querySelector('.plan-question')?.textContent).toBe('**question**')
  expect(discussion().querySelector('.plan-question strong')).toBeNull()
})

test('copies the raw question and Markdown reply of a discussion message', async () => {
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const plan = planOf(modernIndex(['turn']), event({ ...chatFields, text: 'question\nline', reply: '**answer**' }))
    mount(<View plan={plan} access="available" send={vi.fn()} />)
    findButton('Start a discussion').click()
    const copies = () => [...discussion().querySelectorAll<HTMLButtonElement>('.plan-copy button')]
    await vi.waitFor(() => expect(copies()).toHaveLength(2))
    expect(copies()[0].getAttribute('aria-label')).toBe('Copy message')
    copies()[0].click()
    await vi.waitFor(() => expect(copies()[0].getAttribute('aria-label')).toBe('Copied'))
    expect(discussion().querySelector('.plan-copy [role="status"]')?.textContent).toBe('Copied')
    copies()[1].click()
    expect(writeText.mock.calls).toEqual([['question\nline'], ['**answer**']])
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard')
  }
})

test('stops waiting after ten minutes and lets the user retry the same message', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const expired = new Date(Date.now() - 601_000).toISOString()
  const plan = planOf(modernIndex(['turn']), event({ ...chatFields, at: expired, state: 'pending', reply: '' }))
  mount(<View plan={plan} access="available" send={send} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().textContent).toContain('The response timed out.'))
  expect(discussion().querySelector('[role="timer"]')).toBeNull()
  buttonText('Send again', discussion()).click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(JSON.parse(send.mock.calls[0][0])).toMatchObject({ op: 'ask', text: chatFields.text, thread: chatFields.thread, draft: false })
})

test('opens one chat on desktop without moving focus, and sends an objective-free starter in one click', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => Object.assign(new EventTarget(), { matches: true })))
  const send = vi.fn().mockResolvedValue(undefined)
  mount(<View plan={planOf(modernIndex())} access="available" send={send} />)
  expect(discussion().hidden).toBe(false)
  expect(document.activeElement).toBe(document.body)
  expect(document.querySelectorAll('.roadmap section[role="dialog"]')).toHaveLength(1)
  expect(discussion().querySelector('select, .talk-steps')).toBeNull()
  expect(discussion().querySelector('.talk-starters h3')?.textContent).toBe('What would you like to achieve?')

  const emptyEntry = document.querySelector<HTMLButtonElement>('.plan-empty button')!
  emptyEntry.focus()
  emptyEntry.click()
  await vi.waitFor(() => expect(document.activeElement).toBe(discussion().querySelector('textarea')))
  findButton('Add objective').click()
  await vi.waitFor(() => expect(document.activeElement).toBe(discussion().querySelector('textarea')))
  expect(discussion().querySelector('.plan-add-objective')).toBeNull()
  const starter = discussion().querySelector<HTMLButtonElement>('.talk-examples button')!
  starter.click()
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'ask', id: expect.any(String),
    thread: expect.any(String), draft: false, auto: false, text: starter.textContent })
})

test('keeps one-shot replies and pending task suggestions in one actionable history entry', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const { thread: _thread, draft: _draft, refs: _refs, ...legacy } = chatFields
  const suggestion = { ...legacy, id: 'suggestion', text: 'Task evaluation', reply: 'Follow-up work remains.', ops: [ops[0]] }
  const history = { ...legacy, id: 'history', text: 'Earlier question', reply: 'Earlier reply' }
  const renderPlan = (row = suggestion) => mount(<View plan={planOf(modernIndex(['turn', 'history', 'suggestion']),
    event(chatFields), event(history), event(row))} access="available" send={send} />)
  renderPlan()
  if (discussion().hidden) findButton('Plan chat').click()
  const legacyEntry = discussion().querySelector<HTMLButtonElement>('.talk-legacy')!
  expect(legacyEntry.textContent).toBe('Earlier consultations1')
  legacyEntry.click()
  await vi.waitFor(() => expect(discussion().textContent).toContain('Earlier reply'))
  expect(discussion().textContent).toContain('Investigate playback')
  expect(discussion().querySelector('textarea')).toBeNull()
  expect(findButton('Dismiss suggestion').disabled).toBe(false)
  findButton('Apply suggestion').click()
  await vi.waitFor(() => expect(findButton('Apply suggestion').disabled).toBe(true))
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({ tcPlan: 1, op: 'apply', id: 'suggestion' })
  renderPlan({ ...suggestion, rev: 3, state: 'applied' })
  await vi.waitFor(() => expect(legacyEntry.textContent).toBe('Earlier consultations'))
  expect(discussion().querySelector('.plan-proposal h3')?.textContent).toBe('Added to the plan')
  buttonText('New conversation', discussion()).click()
  await vi.waitFor(() => expect(document.activeElement).toBe(discussion().querySelector('textarea')))
})

test('opens the same chat from the floating button on narrow screens and restores keyboard focus', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => Object.assign(new EventTarget(), { matches: false })))
  mount(<View plan={planOf(modernIndex())} access="available" send={vi.fn()} />)
  expect(discussion().hidden).toBe(true)
  const toggle = findButton('Plan chat')
  toggle.focus()
  toggle.click()
  await vi.waitFor(() => expect(document.activeElement).toBe(discussion().querySelector('h2')))
  expect(toggle.getAttribute('aria-controls')).toBe(discussion().id)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(discussion().querySelector('textarea')?.disabled).toBe(false)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await vi.waitFor(() => expect(discussion().hidden).toBe(true))
  expect(document.activeElement).toBe(toggle)
})

test('the plan chat starts as a panel, can float, and remembers it', async () => {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => Object.assign(new EventTarget(), { matches: query.startsWith('(min-width') })))
  const show = () => mount(<View plan={planOf(modernIndex())} access="available" send={vi.fn()} />)
  const dock = () => discussion().querySelector<HTMLButtonElement>('.talk-dock')!
  show()
  expect(discussion().dataset.pane).toBe('discussion')
  dock().click()
  await vi.waitFor(() => expect(discussion().dataset.pane).toBeUndefined())
  await vi.waitFor(() => expect(localStorage.getItem('tc-livetail.plan.layout')).not.toBeNull())
  render(null, document.body)
  show()
  expect(discussion().dataset.pane).toBeUndefined()
  dock().click()
  await vi.waitFor(() => expect(discussion().dataset.pane).toBe('discussion'))
  await vi.waitFor(() => expect(JSON.parse(localStorage.getItem('tc-livetail.plan.layout')!).docked).toBe(true))
})

test('opens context from Discuss this and sends without the objective after removing the chip', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const modern = event({ kind: 'index', rev: 2, objectives: ['a'], epics: [], chats: [], tasks: [] })
  mount(<View plan={planOf(modern, objective('a', 1, 'Improve search'))} access="available" send={send} />)
  findButton('Objective details').click()
  await vi.waitFor(() => expect(buttonText('Discuss this', document.querySelector('.plan-objective')!)).toBeTruthy())
  buttonText('Discuss this', document.querySelector('.plan-objective')!).click()
  await vi.waitFor(() => expect(discussion().querySelector('.talk-context')?.textContent).toBe('About “Improve search”'))
  expect(document.activeElement).toBe(discussion().querySelector('textarea'))
  findButton('Remove conversation context').click()
  await vi.waitFor(() => expect(discussion().querySelector('.talk-context')).toBeNull())
  const input = editMessage('Make search easier to use.')
  await vi.waitFor(() => expect(discussion().querySelector<HTMLButtonElement>('button[aria-label="Send request"]')!.disabled).toBe(false))
  keyMessage(input, { ctrlKey: true })
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(JSON.parse(send.mock.calls[0][0])).not.toHaveProperty('objective')
  expect(JSON.parse(send.mock.calls[0][0]).text).toBe('Make search easier to use.')
})

test('quotes a threaded reply when sending a follow-up', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  mount(<View plan={planOf(modernIndex(['turn']), event(chatFields))} access="available" send={send} />)
  findButton('Start a discussion').click()
  await vi.waitFor(() => expect(discussion().hidden).toBe(false))
  const replies = discussion().querySelectorAll<HTMLButtonElement>('.wb-reply')
  expect(replies).toHaveLength(2)
  replies[1].click()
  await vi.waitFor(() => expect(discussion().querySelector('.wb-quote-bar')?.textContent).toBe(chatFields.reply))
  expect(document.activeElement).toBe(discussion().querySelector('textarea'))
  const input = editMessage('Over how many days?')
  await vi.waitFor(() => expect(discussion().querySelector<HTMLButtonElement>('button[aria-label="Send request"]')!.disabled).toBe(false))
  keyMessage(input, { ctrlKey: true })
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(JSON.parse(send.mock.calls[0][0])).toMatchObject({ op: 'ask', thread: 'discussion', draft: false,
    text: '> Measure first frame timing.\nOver how many days?' })
  await vi.waitFor(() => expect(discussion().querySelector('.wb-quote-bar')).toBeNull())
})

test('plan chat attaches files only when the Bot advertises support', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const limits = { max_bytes: 10, max_files: 1 }
  const indexed = (files?: true) => planOf(event({ kind: 'index', rev: files ? 3 : 2, objectives: [], epics: [], chats: [], tasks: [], files }))
  mount(<View plan={indexed()} access="available" send={send} attachments={limits} />)
  const attach = () => document.querySelector<HTMLButtonElement>('.plan-attach')!
  expect(attach().disabled).toBe(true)
  expect(attach().title).toContain('requires bot support')
  mount(<View plan={indexed(true)} access="available" send={send} attachments={limits} />)
  await vi.waitFor(() => expect(attach().disabled).toBe(false))
  const picker = document.querySelector<HTMLInputElement>('.talk-compose input[type=file]')!
  const pick = (files: File[]) => {
    Object.defineProperty(picker, 'files', { value: files, configurable: true })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  }
  pick([new File(['far too long a file'], 'big.txt')])
  await vi.waitFor(() => expect(document.querySelector('.talk-compose [role=alert]')).not.toBeNull())
  const file = new File(['ok'], 'note.txt')
  pick([file])
  await vi.waitFor(() => expect(document.querySelector('.talk-compose .request-file')?.textContent).toContain('note.txt'))
  const input = editMessage('Review this file')
  await vi.waitFor(() => expect(discussion().querySelector<HTMLButtonElement>('button[aria-label="Send request"]')!.disabled).toBe(false))
  keyMessage(input, { ctrlKey: true })
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.stringContaining('"op":"ask"'), [file]))
  await vi.waitFor(() => expect(document.querySelector('.talk-compose .request-file')).toBeNull())
})

test('splits long questions within the request limits without losing text', () => {
  const ask = (text: string) => ({ op: 'ask', id: 'a'.repeat(36), thread: 't'.repeat(36), draft: false, text, auto: false }) as const
  const files = Array.from({ length: 10 }, (_, i) => new File([''], `${i}${'字'.repeat(80)}.txt`))
  for (const text of ['字'.repeat(30_000), '🚀 "quoted"\n'.repeat(2_000), ' '.repeat(9_000) + 'x']) {
    const payloads = encodeLongAsk(ask(text), files)
    expect(payloads.length).toBeGreaterThan(1)
    expect(payloads.length).toBeLessThanOrEqual(9)
    const parts = payloads.map((payload) => JSON.parse(payload))
    expect(parts.map((part) => part.text).join('')).toBe(text)
    parts.forEach(({ text: _text, ...part }, i) => expect(part).toEqual(
      { tcPlan: 1, op: 'ask', id: 'a'.repeat(36), thread: 't'.repeat(36), draft: false, auto: false, part: i + 1, parts: parts.length }))
    for (const payload of payloads) {
      expect([...payload].length).toBeLessThanOrEqual(4000)
      expect(requestFits(payload, files)).toBe(true)
    }
  }
  expect(encodeLongAsk(ask('字'.repeat(2_500)))).toEqual([JSON.stringify({ tcPlan: 1, ...ask('字'.repeat(2_500)) })])
  expect(encodeLongAsk(ask('字'.repeat(30_001)))).toEqual([])
  expect(encodeLongAsk(ask('\u0000'.repeat(30_000)))).toEqual([])
})

test('plan chat sends long questions when the Bot advertises support and resumes at the failed part', async () => {
  const send = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  const indexed = (rev: number, long?: true, chats: string[] = []) =>
    event({ kind: 'index', rev, objectives: [], epics: [], chats, tasks: [], long })
  const sendButton = () => discussion().querySelector<HTMLButtonElement>('button[aria-label="Send request"]')!
  const text = '字'.repeat(9_000)
  mount(<View plan={planOf(indexed(2))} access="available" send={send} />)
  editMessage(text)
  await vi.waitFor(() => expect(discussion().textContent).toContain('9,000 / 2,000 characters · Longer messages require bot support'))
  expect(sendButton().disabled).toBe(true)
  mount(<View plan={planOf(indexed(3, true))} access="available" send={send} />)
  await vi.waitFor(() => expect(sendButton().disabled).toBe(false))
  send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Host disconnected'))
  sendButton().click()
  await vi.waitFor(() => expect(discussion().textContent).toContain('Please try again'))
  expect(send).toHaveBeenCalledTimes(2)
  expect(discussion().querySelector('textarea')!.value).toBe(text)
  await vi.waitFor(() => expect(sendButton().disabled).toBe(false))
  sendButton().click()
  await vi.waitFor(() => expect(discussion().querySelector('textarea')!.value).toBe(''))
  const parts = send.mock.calls.map(([payload]) => JSON.parse(payload))
  expect(parts.map(({ part }) => part)).toEqual([1, 2, 2, 3])
  expect(new Set(parts.map(({ id }) => id)).size).toBe(1)
  expect([parts[0], parts[2], parts[3]].map((part) => part.text).join('')).toBe(text)
  const row = { ...chatFields, id: 'long', rev: 4, parts: 10 }
  const plan = planOf(...Array.from({ length: 10 }, (_, i) => event({ ...row, part: i + 1, text: '字'.repeat(3_000), reply: '' })),
    indexed(4, true, ['long']))
  expect(plan.chats[0].text).toBe('字'.repeat(30_000))
})

test('marks objectives and key results changed by an applied AI proposal for a day', () => {
  const chat = (fields: object) => ({ ...chatFields, state: 'applied', at: 1000, ops: [], ...fields }) as unknown as Chat
  const edits = [{ op: 'editKr', objective: 'o', id: 'k', target: 2 }, { op: 'addObjective', id: 'new', title: 'New' }] as Chat['ops']
  const updated = updatedByAi([chat({ ops: edits }), chat({ state: 'ready', ops: [{ op: 'addObjective', id: 'draft', title: 'Draft' }] })], 2000)
  expect([...updated]).toEqual([['o', new Set(['k'])], ['new', new Set()]])
  expect(updatedByAi([chat({ ops: edits })], 1000 + 24 * 60 * 60_000).size).toBe(0)
})

test('plan chats keep the reading position across updates and follow only from the bottom', async () => {
  const other = { ...chatFields, thread: '', id: 'other' }
  const rows = [event({ ...chatFields, thread: '' }), event(other)]
  const show = (...changed: LivetailEvent[]) => mount(<View plan={planOf(modernIndex(['turn', 'other']), ...rows, ...changed)} access="available" send={vi.fn()} />)
  show()
  if (discussion().hidden) findButton('Plan chat').click()
  discussion().querySelector<HTMLButtonElement>('.talk-legacy')!.click()
  await vi.waitFor(() => expect(discussion().querySelector('.talk-legacy')?.getAttribute('aria-current')).toBe('true'))
  const log = discussion().querySelector<HTMLElement>('.plan-chat-log')!
  expect(discussion().hidden).toBe(false)
  Object.defineProperties(log, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } })
  log.scrollTop = 400
  log.dispatchEvent(new Event('scroll'))
  // The update arrives before the scroll event.
  log.scrollTop = 390
  show()
  expect(log.scrollTop).toBe(390)
  show(event({ ...other, rev: 3, reply: 'Changed reply' }))
  expect(log.textContent).toContain('Changed reply')
  expect(log.scrollTop).toBe(390)
  log.scrollTop = 400
  log.dispatchEvent(new Event('scroll'))
  show()
  expect(log.scrollTop).toBe(500)
})
