import { useMemo, useState } from 'preact/hooks'
import { Dialog } from '../../components/Dialog'
import { useT } from '../../lib/i18n'
import { latestTelemetry } from '../data'
import { Icon } from '../Icon'
import { distinct, label } from '../review/guards'
import { persist, stored, useSubmission } from '../review/submission'
import type { ScreenProps } from '../screens'
import { Configuration, display, fieldName } from './Configuration'
import { sampleOrg } from './demo'
import { groupIssues, historyFor, observed } from './history'
import { Improve } from './Improve'
import { orgCommand, parseOrg, settingsDiff, settingsFields, type Change, type Operation, type OrgRecord, type Value } from './record'
import './org.css'

const hiddenKey = 'tc-livetail.org.dismissed'

export function Org(screen: ScreenProps) {
  const { frame, preview } = screen
  const rows = frame.series.between(-Infinity, Infinity)
  const record = useMemo(() => {
    if (preview) return sampleOrg
    let latest: OrgRecord | undefined
    for (const { event: { data } } of rows) {
      if (data.type !== 'org') continue
      const r = parseOrg(data.org)
      if (r && r.rev > (latest?.rev ?? 0)) latest = r
    }
    return latest
  }, [preview, rows])
  const [improve, setImprove] = useState(false)
  const [hidden, setHidden] = useState<string[]>(() => {
    const saved = !preview && stored(hiddenKey)
    return distinct(saved, 500, k => label(k, 256)) ? saved : []
  })
  function update(keys: string[]) {
    setHidden(keys)
    if (!preview) persist(hiddenKey, keys)
  }
  return <Workspace key={record?.rev ?? 0} screen={screen} record={record} improve={improve} switchTab={setImprove}
    hidden={hidden} dismiss={key => update([...hidden, key].slice(-500))} undo={() => update(hidden.slice(0, -1))} />
}

function Workspace({ screen, record, improve, switchTab, hidden, dismiss, undo }: {
  screen: ScreenProps; record?: OrgRecord; improve: boolean; switchTab: (on: boolean) => void
  hidden: string[]; dismiss: (key: string) => void; undo: () => void
}) {
  const t = useT()
  const request = useSubmission(screen)
  const [edits, setEdits] = useState(new Map<string, Value>())
  const [confirm, setConfirm] = useState<{ action: Operation; diff: Change[] }>()
  const [waiting, setWaiting] = useState(false)
  const { frame, activity } = screen
  const rows = frame.series.between(-Infinity, Infinity)
  const quota = useMemo(() => latestTelemetry(rows).quota, [rows])
  const history = useMemo(() => historyFor(frame), [frame])
  const facts = useMemo(() => observed(history.tasks, history.visible, frame.settings, activity),
    [history, frame.settings, activity])
  const fields = useMemo(() => settingsFields(record?.settings), [record])
  const changes = settingsDiff(fields, edits)
  const save: Operation = { op: 'save', changes }
  const analyses = new Map(record?.issues?.map((issue, index) => [issue.key, { analysis: issue, index }]))
  const groups = useMemo(() => groupIssues(history.tasks, activity, history.start, history.end), [history, activity])
  const problems = groups
    .filter(p => !hidden.includes(p.key))
    .map(p => ({ ...p, analysis: analyses.get(p.key)?.analysis }))
    .sort((a, b) => (analyses.get(a.key)?.index ?? Infinity) - (analyses.get(b.key)?.index ?? Infinity))
  const open = problems.filter(p => p.analysis?.state !== 'watch').length
  const supports = (op: Operation['op']) => !!record?.commands.includes(op)
  const disabled = request.busy || waiting || !!request.reason
  const canSave = !!orgCommand(record, save)
  const canApply = supports('apply') && !!record?.settings
  function edit(path: string, value: Value) {
    setEdits(edits => {
      const next = new Map(edits)
      if (fields.get(path)?.value === value) next.delete(path)
      else next.set(path, value)
      return next
    })
  }
  async function send(action: Operation) {
    const text = orgCommand(record, action)
    if (!disabled && text && await request.submit(text)) {
      setWaiting(true)
      setConfirm(undefined)
    }
  }
  const title = confirm?.action.op === 'apply' ? t('org.apply') : t('org.save')
  const message = request.reason ?? (waiting ? t('review.waiting') : request.status)
  const readOnly = !supports('save') || (disabled && !screen.preview)
  return <div class="org">
    <div class="org-toolbar">
      <div role="group" aria-label={t('workbench.orgView')}>
        <button aria-pressed={!improve} onClick={() => switchTab(false)}><Icon name="orgTree" />{t('org.config')}</button>
        <button aria-pressed={improve} onClick={() => switchTab(true)}><Icon name="perSuccess" />{t('org.improve')}
          {!!open && <b>{open}</b>}</button>
      </div>
      {improve && !!hidden.length && <button onClick={undo}><Icon name="reply" />{t('org.undo')} ({hidden.length})</button>}
      {!waiting && changes.length > 0 && <>
        <strong>{t('org.unsaved', { count: changes.length })}</strong>
        <button disabled={request.busy} onClick={() => setEdits(new Map())}>{t('org.revert')}</button>
        <button class="wb-approve" disabled={disabled || !canSave} aria-haspopup="dialog"
          onClick={() => setConfirm({ action: save, diff: changes })}>{t('org.save')}</button>
        {!canSave && <small role="alert">{t('org.invalid')}</small>}
      </>}
      {message && <small role="status">{message}</small>}
      {!improve && !record?.settings && <small>{t('org.settings')} · {t('org.missing')}</small>}
      {!improve && record?.settings && !supports('save') && <small>{t('org.readOnly')}</small>}
    </div>
    {improve ? <Improve screen={screen} problems={problems} history={history} observed={facts} fields={fields} dismiss={dismiss}
      disabled={(disabled && !screen.preview) || !!edits.size}
      apply={canApply ? proposals => setConfirm({ action: { op: 'apply', ids: proposals.map(p => p.id) }, diff: proposals }) : undefined} />
      : <Configuration settings={record?.settings} observed={facts} quota={quota}
        editor={{ fields, edits, edit, disabled: readOnly, testDisabled: disabled,
          test: supports('testGuru') ? () => void send({ op: 'testGuru' }) : undefined }} />}
    {confirm && record?.settings && <Dialog id="org-confirm" open title={title} close={() => setConfirm(undefined)}>
      <ul>{confirm.diff.map(({ path, value }, i) => <li key={i}>
        <strong>{fieldName(path, record.settings!, t)}</strong>
        <span>{display(fields.get(path)!.value, t)} → {display(value, t)}</span>
      </li>)}</ul>
      {!orgCommand(record, confirm.action) && <p role="alert">{t('org.invalid')}</p>}
      {message && <p role="status">{message}</p>}
      <div class="dialog-actions">
        <button onClick={() => setConfirm(undefined)}>{t('common.cancel')}</button>
        <button class="wb-approve" disabled={disabled || !orgCommand(record, confirm.action)}
          onClick={() => void send(confirm.action)}>{title}</button>
      </div>
    </Dialog>}
  </div>
}
