import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { preview } from '../../attachments'
import { AttachmentChips } from '../../components/RequestForm'
import { useT } from '../../lib/i18n'
import { repoPrefix } from '../activity'
import { ReleaseStrip } from '../ChatTabs'
import { modelLabel, type RepositoryRecord, type Task } from '../data'
import { Icon } from '../Icon'
import type { ScreenProps } from '../screens'
import { distinct, label, object } from './guards'
import type { ReviewRecord } from './record'
import { persist, stored, type useSubmission } from './submission'

type Check = { text: string; checked: boolean }
function initialChecks(key: string, run: string, seed?: string[]): Check[] {
  const saved = stored(key)
  if (!object(saved, 'run items checked seed') || !distinct(saved.items, 32, v => label(v))
    || !distinct(saved.checked, 32, v => label(v)) || !distinct(saved.seed, 32, v => label(v))) {
    return (seed ?? []).map(text => ({ text, checked: false }))
  }
  const checked = new Set(saved.run === run ? saved.checked : [])
  const oldSeed = new Set(saved.seed)
  const kept = saved.items.filter(item => !seed || !oldSeed.has(item) || saved.run === run)
  const added = seed?.filter(item => saved.run !== run || !oldSeed.has(item)) ?? []
  return [...new Set([...kept, ...added])].slice(0, 32).map(text => ({ text, checked: checked.has(text) }))
}

export function Feedback({ task, repo, record, delivery, screen, request }: {
  task: Task; repo: string; record?: ReviewRecord; delivery?: RepositoryRecord
  screen: ScreenProps; request: ReturnType<typeof useSubmission>
}) {
  const t = useT()
  const { attachments, send } = screen
  const { reason, busy, submit, status } = request
  const key = 'tc-livetail.review.checks.' + repo
  const seed = record?.checklist
  const source = JSON.stringify([task.runId, seed])
  const initial = () => ({ source, items: screen.preview
    ? (seed ?? []).map(text => ({ text, checked: false })) : initialChecks(key, task.runId, seed) })
  const [checks, setChecks] = useState(initial)
  // A late checklist snapshot must not clear notes or selected files.
  if (source !== checks.source) setChecks(initial())
  const { items } = checks
  const setItems = (items: Check[]) => setChecks({ source, items })
  const [draft, setDraft] = useState('')
  const [notes, setNotes] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (!screen.preview) persist(key, { run: task.runId, items: items.map(i => i.text),
      checked: items.filter(i => i.checked).map(i => i.text), seed: seed ?? [] })
  }, [key, task.runId, screen.preview, items, seed])
  const unchecked = items.filter(item => !item.checked)
  const add = draft.trim()
  const canAdd = label(add) && !items.some(i => i.text === add) && items.length < 32
  const attach = t('requests.attach')
  const attachReason = reason ?? (attachments ? undefined : t('requests.noAttachments'))
  const invalidFiles = files.length > 0 && (!attachments || files.length > attachments.max_files
    || files.some(f => f.size > attachments.max_bytes))
  const canSend = !busy && !reason && !invalidFiles && (notes.trim() || unchecked.length || files.length)
  async function fix() {
    if (!canSend) return
    const body = [t('review.fixRequest'), ...unchecked.map(i => '- ' + i.text), notes.trim()].filter(Boolean).join('\n')
    if (await submit(repoPrefix(repo) + body, files)) {
      setNotes('')
      setFiles([])
      setError('')
    }
  }
  return <>
    <div class="rv-summary">
      <strong>{task.title}</strong>
      <small class="wb-mono">{repo}{task.model && ' · ' + modelLabel(task.model)}</small>
    </div>
    {record?.commits?.length ? <ul>{record.commits.map(c =>
      <li key={c.sha}><small class="wb-mono" title={c.sha}>{c.sha.slice(0, 7)}</small>{c.title}</li>)}</ul>
      : !record?.commits && <small>{t('review.commits')} · {t('review.missing')}</small>}
    <div class="rv-checklist">
      <span>{t('review.checklist')} {items.length - unchecked.length} / {items.length}</span>
      {items.map((item, index) => {
        const remove = t('requests.remove', { name: item.text })
        return <div class="rv-item" key={item.text}>
          <label><input type="checkbox" checked={item.checked} disabled={busy}
            onChange={() => setItems(items.map(i => i === item ? { ...i, checked: !i.checked } : i))} />{item.text}</label>
          <button aria-label={remove} title={remove} disabled={busy} onClick={() => setItems(items.filter((_, i) => i !== index))}>
            <Icon name="close" /></button>
        </div>
      })}
      <form onSubmit={e => {
        e.preventDefault()
        if (!canAdd || busy) return
        setItems([...items, { text: add, checked: false }])
        setDraft('')
      }}>
        <input value={draft} maxLength={160} aria-label={t('review.add')} placeholder={t('review.add')}
          disabled={busy || items.length >= 32} onInput={e => setDraft(e.currentTarget.value)} />
        <button disabled={busy || !canAdd} title={t('review.add')} aria-label={t('review.add')}><Icon name="plus" /></button>
      </form>
    </div>
    <div class="rv-notes">
      {error && <small role="alert">{error}</small>}
      {!!files.length && <div class="request-form"><AttachmentChips files={files.map(preview)} disabled={busy}
        remove={index => { setFiles(files.filter((_, i) => i !== index)); setError('') }} /></div>}
      <textarea placeholder={t('review.notes')} aria-label={t('review.notes')} rows={3} maxLength={20000}
        value={notes} onInput={e => setNotes(e.currentTarget.value)} disabled={busy} />
      <input ref={picker} type="file" multiple hidden disabled={!attachments || busy || !!reason} onChange={e => {
        if (!attachments) return
        const next = [...files, ...Array.from(e.currentTarget.files ?? [])]
        e.currentTarget.value = ''
        if (next.length > attachments.max_files) setError(t('requests.fileCount', { limit: attachments.max_files }))
        else if (next.some(f => f.size > attachments.max_bytes)) setError(t('requests.fileSize', { limit: attachments.max_bytes + ' B' }))
        else { setFiles(next); setError('') }
      }} />
      <small role="status">{(reason ?? status) || attachReason}</small>
      <div class="rv-actions">
        <button disabled={busy || !!attachReason} title={attachReason ?? attach} aria-label={attach} onClick={() => picker.current?.click()}>
          <Icon name="attach" size={17} /></button>
        <button disabled={!canSend} onClick={() => void fix()}><Icon name="reply" />{t('review.fix')}</button>
        <ReleaseStrip repo={repo} record={delivery} send={send} available={!reason && !busy} />
      </div>
    </div>
  </>
}
