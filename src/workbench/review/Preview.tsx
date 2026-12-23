import { useEffect, useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import { Icon } from '../Icon'
import { sampleMessages, sampleReview } from './demo'
import { pagesUrl, previewCommand, previewUrl, reachable, sandboxFor, type ReviewRecord } from './record'
import { persist, stored, type useSubmission } from './submission'

const devices = {
  pc: 'M1.5 2.5 H14.5 V11 H1.5 Z M8 11 V14 M5 14 H11',
  tablet: 'M3 1 H13 V15 H3 Z M7.5 13 H8.5',
  phone: 'M4.5 1 H11.5 V15 H4.5 Z M7.5 13 H8.5',
}
type Device = keyof typeof devices
type Branch = 'develop' | 'main'

export function Preview({ repo, record, request, demo, unpublished }: {
  repo: string; record?: ReviewRecord; request: ReturnType<typeof useSubmission>; demo: boolean
  unpublished: number
}) {
  const t = useT()
  const [device, setDevice] = useState<Device>('pc')
  const [opened, setOpened] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [checked, setChecked] = useState<{ id: string; ok: boolean }>()
  const [edited, setEdited] = useState<string>()
  const [waiting, setWaiting] = useState<number>()
  const [saved, setSaved] = useState(() => ({
    main: demo ? undefined : previewUrl(stored('tc-livetail.review.url.' + repo + '.main')),
    develop: demo ? undefined : previewUrl(stored('tc-livetail.review.url.' + repo + '.develop')),
  }))
  const pages = pagesUrl(repo)
  const running = record?.preview?.running
  // Until develop can be shown, start from the published page.
  const [picked, setBranch] = useState<Branch>()
  const branch = picked ?? (demo || running || saved.develop || !pages ? 'develop' : 'main')
  const key = `tc-livetail.review.url.${repo}.${branch}`
  const suggestion = branch === 'main' ? pages : record?.preview?.url
  // A running server's current address replaces a remembered local one, whose port may have changed.
  const remembered = branch === 'develop' && running && suggestion && saved.develop?.startsWith('http:') ? undefined : saved[branch]
  const input = edited ?? remembered ?? suggestion ?? ''
  const url = previewUrl(input.trim())
  const command = record && previewCommand(record)
  const { busy, reason, submit } = request
  const reload = t('review.reload')
  const startReason = command ? reason : reason ?? t('review.startMissing')
  const pending = waiting !== undefined && waiting === record?.rev
  const link = t('review.external')
  // Known addresses load by themselves. A typed one waits for the Open button.
  const shown = opened ?? (demo ? undefined : remembered ?? (branch === 'main' || running ? suggestion : undefined))
  const probed = !!shown && !demo && (shown === pages || shown.startsWith('http:'))
  const id = `${shown} ${attempt} ${shown?.startsWith('http:') && running}`
  const ok = !probed || (checked?.id === id ? checked.ok : undefined)
  useEffect(() => {
    if (!shown || !probed) return
    const abort = new AbortController()
    void reachable(shown, abort.signal).then(ok => { if (!abort.signal.aborted) setChecked({ id, ok }) })
    return () => abort.abort()
  }, [id, shown, probed])
  function choose(next: Branch) {
    setBranch(next)
    setEdited(undefined)
    setOpened(undefined)
  }
  async function toggle() {
    if (!command) return
    if (branch !== 'develop') choose('develop')
    else setBranch(branch) // Stopping must not switch to main.
    if (await submit(command)) setWaiting(record?.rev)
  }
  const missing = demo ? t(url ? 'review.hintOpen' : 'review.hint')
    : ok === undefined ? t('review.loading')
    : pending ? t('review.waiting')
    : shown === pages && shown ? t('review.noPage')
    : branch === 'develop' && command && !running ? t('review.stopped')
    : shown ? t('review.unreachable')
    : branch === 'develop' && !command ? t('review.startMissing') : t('review.hint')
  const sample = demo && !opened && branch === 'develop' && repo === sampleReview.repo
  return <>
    <form class="rv-toolbar" onSubmit={e => {
      e.preventDefault()
      if (!url) return
      if (!demo) persist(key, url)
      setSaved({ ...saved, [branch]: url })
      setEdited(url)
      setBranch(branch)
      setOpened(url)
      setAttempt(attempt + 1)
    }}>
      {branch === 'develop' && <button type="button" title={startReason} disabled={!!startReason || busy || pending}
        onClick={toggle}>
        <Icon name={running ? 'halted' : 'run'} />{pending ? t('review.waiting') : t(running ? 'review.stop' : 'review.start')}
      </button>}
      <button type="button" title={reload} aria-label={reload} disabled={!shown}
        onClick={() => setAttempt(attempt + 1)}><Icon name="history" /></button>
      <input type="url" class="wb-mono" placeholder={sample ? 'https://screen-share.example.invalid/' : 'https://'} autoComplete="off" value={input} maxLength={2048}
        spellcheck={false} aria-label={t('review.address')} aria-invalid={!!input && !url} onInput={e => { setEdited(e.currentTarget.value); setBranch(branch) }} />
      <button type="submit" disabled={!url}>{t('review.open')}</button>
      {url && <a href={url} target="_blank" rel="noopener noreferrer" aria-label={link} title={link}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M8 3H2v11h11V8M6 10l8-8M9 2h5v5" stroke="currentColor" stroke-width="1.6" fill="none" /></svg>
      </a>}
      <div class="rv-switch wb-mono" role="group" aria-label={t('review.branch')}>
        {(['develop', 'main'] as const).map(b => <button type="button" key={b} aria-pressed={b === branch}
          onClick={() => { if (b !== branch) choose(b) }}>{b}</button>)}
      </div>
      <div class="rv-switch" role="group" aria-label={t('review.width')}>
        {(Object.keys(devices) as Device[]).map(d => <button type="button" key={d} title={t(`review.${d}`)}
          aria-label={t(`review.${d}`)} aria-pressed={device === d} onClick={() => setDevice(d)}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16">
            <path d={devices[d]} fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" />
          </svg>
        </button>)}
      </div>
      {!demo && branch === 'main' && unpublished > 0 && <small>{t('review.mainPending', { count: unpublished })}</small>}
      {input && !url && <small role="alert">{t('review.invalid')}</small>}
    </form>
    <div class="rv-viewport" data-device={device}>
      {shown && ok ? <iframe key={id} title={repo + ' · ' + branch}
        sandbox={sandboxFor(shown, location.href, pages)} referrerPolicy="no-referrer" src={shown} />
        : sample ? <div class="rv-sample">
          <strong># general · {repo}</strong>{sampleMessages.map(text => <span key={text}>{text}</span>)}
        </div> : <div class="rv-hint" role="status">
          <span>{missing}</span>
          {!demo && ok !== undefined && !pending && <div>
            {command && !running && <button type="button" title={reason} disabled={!!reason || busy} onClick={toggle}>
              <Icon name="run" />{t('review.startDevelop')}</button>}
            {branch === 'develop' && pages && <button type="button" onClick={() => choose('main')}>{t('review.showMain')}</button>}
          </div>}
        </div>}
    </div>
  </>
}
