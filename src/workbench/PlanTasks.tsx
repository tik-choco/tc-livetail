import { useState } from 'preact/hooks'
import { useFormats, useT } from '../lib/i18n'
import { Dialog } from '../components/Dialog'
import { changedFields, PlanForm, planId, type PlanActions } from './PlanEditors'
import { isWaitingTitle, planLimits, taskKinds, type Epic, type PlanCommand, type TaskDefinition, type TaskFields } from './plan'
import type { Task } from './data'

export function TaskFacts({ repo, goal, done, taskKind }: Pick<TaskDefinition, 'repo' | 'goal' | 'done' | 'taskKind'>) {
  const t = useT()
  return <dl class="plan-task-facts">
    <div><dt>{t('plan.taskRepo')}</dt><dd><code>{repo}</code></dd></div>
    <div><dt>{t('plan.taskKind')}</dt><dd>{t(`plan.task_${taskKind}`)}</dd></div>
    <div><dt>{t('plan.taskGoal')}</dt><dd>{goal}</dd></div>
    <div><dt>{t('plan.taskDone')}</dt><dd>{done}</dd></div>
  </dl>
}

function TaskEditor({ task, epics, epic, actions, close }: {
  task?: TaskDefinition; epics: readonly Epic[]; epic: string; actions: PlanActions; close: () => void
}) {
  const t = useT()
  const [id] = useState(() => task?.id ?? planId())
  const disabled = !!actions.reason || actions.sending || task?.state === 'starting'
    || actions.waiting.some(({ key }) => key === `tasks:${id}`)
  return <PlanForm disabled={disabled} className="plan-task-editor" save={(data) => {
    const get = (name: string) => String(data.get(name) ?? '').trim()
    const fields: TaskFields = {
      epic: get('epic'), repo: get('repo'), title: get('title'), goal: get('goal'), done: get('done'), kind: get('kind') as TaskFields['kind'],
    }
    const changes = task && changedFields<TaskFields>({ ...task, kind: task.taskKind }, fields)
    if (changes && !Object.keys(changes).length) { close(); return }
    void actions.submit(changes ? { op: 'editTask', id, ...changes } : { op: 'addTask', id, ...fields }).then((ok) => {
      if (ok) close()
    })
  }}>
    <fieldset disabled={disabled}>
      <label>{t('plan.taskName')}<input name="title" autoFocus required maxLength={planLimits.title * 2} defaultValue={task?.title} /></label>
      <label>{t('plan.taskRepo')}<input name="repo" placeholder="owner/name" required maxLength={140} defaultValue={task?.repo} /></label>
      <label>{t('plan.epic')}<select name="epic" defaultValue={task?.epic ?? epic}>
        <option value="">{t('plan.unassignedTasks')}</option>
        {epics.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
      </select></label>
      <label>{t('plan.taskKind')}<select name="kind" defaultValue={task?.taskKind ?? 'investigate'}>
        {taskKinds.map((kind) => <option key={kind} value={kind}>{t(`plan.task_${kind}`)}</option>)}
      </select></label>
      <label>{t('plan.taskGoal')}<textarea name="goal" rows={3} required maxLength={planLimits.goal * 2} defaultValue={task?.goal} /></label>
      <label>{t('plan.taskDone')}<textarea name="done" rows={3} required maxLength={planLimits.done * 2} defaultValue={task?.done} /></label>
    </fieldset>
    <div class="plan-row-actions">
      <button type="button" onClick={close}>{t('common.close')}</button>
      <button type="submit" class="plan-primary" disabled={disabled}>{t('plan.save')}</button>
    </div>
  </PlanForm>
}

export function PlanTasks({ tasks, epics, epic, actions, active, demo, feedback, discuss, remove, runFor, showRun }: {
  tasks: readonly TaskDefinition[]; epics: readonly Epic[]; epic?: Epic; actions: PlanActions; active: boolean; demo: boolean
  feedback?: string; discuss: (task: TaskDefinition) => void; remove: (command: PlanCommand, label: string) => void
  runFor: (id: string) => Task | undefined; showRun: (id: string) => void
}) {
  const t = useT()
  const { number } = useFormats()
  const [editing, setEditing] = useState<string>()
  const [previewing, setPreviewing] = useState<string>()
  const taskToPreview = tasks.find(({ id }) => id === previewing)
  const taskToEdit = tasks.find(({ id }) => id === editing)
  const writable = !actions.reason
  const waiting = (id: string) => actions.waiting.some(({ key }) => key === `tasks:${id}`)
  const canStart = (task: TaskDefinition) => writable && !actions.sending && !waiting(task.id) && task.state === 'todo'
  const done = tasks.filter(({ state }) => state === 'done')
  function card(task: TaskDefinition) {
    const run = task.run ? runFor(task.run) : undefined
    const runState = run ? run.failed ? 'failed' : run.status === 'end' ? 'done' : run.status === 'wait' ? 'wait' : 'run' : 'missing'
    const disabled = actions.sending || waiting(task.id) || task.state === 'starting'
    const checking = task.state === 'todo' && !task.ask && isWaitingTitle(task.title)
    return <article class="plan-task" key={task.id} aria-label={task.title}>
      <div class="plan-task-heading">
        <h4>{task.title}</h4>
        <span class="plan-task-state" data-state={task.error && task.state === 'todo' ? 'error' : task.state}>
          {t(checking ? 'plan.task_checking' : `plan.task_${task.state}`)}</span>
      </div>
      <TaskFacts {...task} />
      {task.error && <p class="plan-error">{task.error}</p>}
      {task.evaluation?.evidence && <details class="plan-evidence">
        <summary>{t('plan.evidence')}</summary>
        <p>{task.evaluation.evidence}</p>
      </details>}
      {task.state === 'started' && <p class="plan-run-state">{t('plan.runState')} · {t(`plan.run_${runState}`)}</p>}
      <div class="plan-row-actions">
        {(writable || demo) && <button type="button" onClick={() => discuss(task)}>{t('plan.discussThis')}</button>}
        {writable && <>
          <button type="button" disabled={disabled} onClick={() => setEditing(task.id)}>{t('plan.editTask')}</button>
          <button type="button" disabled={disabled} onClick={() => remove({ op: 'removeTask', id: task.id }, task.title)}>{t('plan.remove')}</button>
        </>}
        {task.state !== 'todo' && task.state !== 'starting' && task.run &&
          <button type="button" onClick={() => showRun(task.run)}>{t('plan.openRun')}</button>}
        {demo && task.state === 'todo' &&
          <button type="button" onClick={() => setPreviewing(task.id)}>{t('plan.previewStart')}</button>}
        {!demo && writable && !task.ask && (task.state === 'todo' || task.state === 'starting') &&
          <button type="button" disabled={!canStart(task)} onClick={() => {
            if (canStart(task)) void actions.submit({ op: 'startTask', id: task.id })
          }}>{t(task.error ? 'plan.retryStart' : 'plan.startTask')}</button>}
      </div>
    </article>
  }
  return <section class={`plan-task-section ${epic ? 'plan-task-in-epic' : 'wb-card'}`} aria-label={t(epic ? 'plan.taskDefinitions' : 'plan.unassignedTasks')}>
    <header>
      {epic && <h3>{t('plan.taskDefinitions')}</h3>}
      {writable && <button type="button" disabled={actions.sending || editing !== undefined}
        onClick={() => setEditing('')}>{t('plan.addTask')}</button>}
    </header>
    {!tasks.length && <p class="plan-muted">{t('plan.noTasks')}</p>}
    {!!tasks.length && actions.error && <p class="plan-error" role="status">{t(actions.error)}</p>}
    <div class="plan-task-list">{tasks.filter(({ state }) => state !== 'done').map(card)}</div>
    {!!done.length && <details class="plan-task-done">
      <summary>{t('plan.task_done')} · {number.format(done.length)}</summary>
      <div class="plan-task-list">{done.map(card)}</div>
    </details>}
    <Dialog id={epic ? 'plan-edit-epic-task' : 'plan-edit-unassigned-task'} className="plan-confirm" open={active && writable && editing !== undefined}
      title={t(editing ? 'plan.editTask' : 'plan.addTask')} close={() => setEditing(undefined)}>
      {(editing === '' || taskToEdit) && <TaskEditor key={editing} task={taskToEdit} epics={epics} epic={epic?.id ?? ''}
        actions={actions} close={() => setEditing(undefined)} />}
      {feedback && <p role="status">{feedback}</p>}
    </Dialog>
    {demo && <Dialog id={epic ? 'plan-preview-epic-task' : 'plan-preview-task'} className="plan-confirm plan-task-preview"
      open={active && !!taskToPreview} title={t('plan.previewStart')} close={() => setPreviewing(undefined)}>
      {taskToPreview && <>
        <strong>{taskToPreview.title}</strong>
        <TaskFacts {...taskToPreview} />
        <p>{t('plan.previewStartHint')}</p>
        <div class="plan-row-actions">
          <button type="button" autoFocus onClick={() => setPreviewing(undefined)}>{t('common.close')}</button>
        </div>
      </>}
    </Dialog>}
  </section>
}
