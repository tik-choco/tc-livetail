import { useState } from 'preact/hooks'
import { Dialog } from '../../components/Dialog'
import { useT } from '../../lib/i18n'
import { repoPrefix } from '../activity'
import { useWorkbenchFormats } from '../presentation'
import { useSubmission } from '../review/submission'
import type { ScreenProps } from '../screens'
import { issueTitle, type Item } from './Improve'

const maxItems = 10
// The bot treats each message as its own request, so this one must not be split.
const maxLength = 3800
const unique = (values: (string | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))]
const line = (value: string) => value.replace(/\s+/g, ' ').slice(0, 80)

export function bulkText(problems: readonly Item[], intro: string, note: string, describe: (item: Item) => string) {
  let text = ''
  // Prefer several examples for each problem, but never drop a problem.
  for (let runs = 3; runs >= 0; runs--) {
    text = [intro, ...problems.map(p => {
      const repos = unique(p.events.map(e => e.task.repo))
      const examples = unique(p.events.map(e => e.task.runId)).slice(0, runs)
      return '- ' + [line(describe(p)), line(p.key), line(repos.slice(0, 3).join(', ') + (repos.length > 3 ? ' …' : '')),
        examples.join(', ')].filter(Boolean).join(' · ')
    }), note.trim()].filter(Boolean).join('\n')
    if (text.length <= maxLength) break
  }
  return text
}

export function BulkRequest({ screen, problems, markRequested }: {
  screen: ScreenProps; problems: Item[]; markRequested: (keys: string[]) => void
}) {
  const t = useT()
  const format = useWorkbenchFormats()
  const { submit, busy, reason, status } = useSubmission(screen)
  const [picks, setPicks] = useState(new Map<string, boolean>())
  const [open, setOpen] = useState(false)
  const [repo, setRepo] = useState('')
  const [note, setNote] = useState('')
  const settled = (p: Item) => !!p.requested || p.analysis?.state === 'watch'
  const shown = [...problems.filter(p => !settled(p)), ...problems.filter(settled)].slice(0, maxItems)
  const chosen = shown.filter(p => picks.get(p.key) ?? !settled(p))
  const count = (p: Item) => t('org.runs', { count: format.count(p.events.length) })
  const repos = unique([...screen.tasks.values(), ...problems.flatMap(p => p.events.map(e => e.task))].map(task => task.repo)).sort()
  const label = t('org.bulkSend', { count: chosen.length })
  async function send() {
    const text = bulkText(chosen, t('org.bulkAsk'), note, p => issueTitle(p, t) + ' · ' + count(p))
    if (!chosen.length || !await submit((repo ? repoPrefix(repo) : '') + text)) return
    markRequested(chosen.map(p => p.key))
    setPicks(new Map())
    setNote('')
    setOpen(false)
    screen.openChat({ repo: repo || undefined })
  }
  return <><div class="org-ranked org-bulk">
    <div class="org-row"><small>{t('org.bulk')}</small>
      <button class="wb-approve" disabled={!chosen.length} aria-haspopup="dialog" onClick={() => setOpen(true)}>{label}</button>
    </div>
    {shown.map(p => <label key={p.key} class="org-pick">
      <input type="checkbox" checked={chosen.includes(p)}
        onChange={e => setPicks(new Map(picks).set(p.key, e.currentTarget.checked))} />
      <span>{issueTitle(p, t)}</span>
      <small>{p.requested && t('org.requested') + ' · '}{count(p)}</small>
    </label>)}
  </div>
  {open && <Dialog id="org-request" open title={t('org.bulk')} close={() => setOpen(false)}>
    <form onSubmit={e => { e.preventDefault(); void send() }}>
      <p>{t('org.bulkInfo')}</p>
      <ul>{chosen.map(p => <li key={p.key}><span>{issueTitle(p, t)}</span><small>{count(p)}</small></li>)}</ul>
      <label>{t('org.bulkRepo')}
        <select value={repo} disabled={busy} onChange={e => setRepo(e.currentTarget.value)}>
          <option value="">{t('org.bulkAuto')}</option>
          {repos.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label>{t('org.bulkNote')}
        <textarea rows={3} maxLength={1000} value={note} disabled={busy} onInput={e => setNote(e.currentTarget.value)} />
      </label>
      {(reason ?? status) && <p role="status">{reason ?? status}</p>}
      <div class="dialog-actions">
        <button type="button" onClick={() => setOpen(false)}>{t('common.cancel')}</button>
        <button class="wb-approve" disabled={!!reason || busy || !chosen.length}>{label}</button>
      </div>
    </form>
  </Dialog>}
  </>
}
