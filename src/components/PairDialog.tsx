import { useEffect, useRef, useState } from 'preact/hooks'
import type { useLivetail } from '../hooks/useLivetail'
import { useT } from '../lib/i18n'
import type { Pair } from '../store'
import { Dialog } from './Dialog'

export function PairDialog({ open, close, live, status, onConnect, onPair, onRemove }: {
  open: boolean
  close: () => void
  live: ReturnType<typeof useLivetail>
  status: string
  onConnect: (pair: Pair) => void
  onPair: (code: string) => boolean
  onRemove: (pair: Pair) => void
}) {
  const t = useT()
  const [code, setCode] = useState('')
  const [decided, setDecided] = useState(false)
  const { pairing, pairs, removing } = live
  const verify = pairing?.phase === 'verify' ? pairing : undefined
  const verificationTitle = useRef<HTMLHeadingElement>(null)
  const findingTitle = useRef<HTMLHeadingElement>(null)
  const codeInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    if (verify) verificationTitle.current?.focus()
    else if (pairing?.phase === 'finding') findingTitle.current?.focus()
    else codeInput.current?.focus()
  }, [verify, pairing, open])

  function choose(allow: boolean) {
    setDecided(true)
    verify?.decide(allow)
  }

  return <Dialog id="pair-dialog" title={t('pair.connectHost')} open={open} close={close}>
    <div class="phase-stack">
      <form id="pair-form" class={pairing ? 'phase' : 'phase current'} inert={!!pairing} aria-hidden={pairing ? true : undefined}
        noValidate onSubmit={(event) => {
          event.preventDefault()
          if (onPair(code)) {
            setDecided(false)
            setCode('')
          }
        }}>
        <label for="code">{t('pair.codeLabel', { command: 'livetail pair' })}</label>
        <input id="code" ref={codeInput} value={code} placeholder="XXXX-XXXX-XXXX-XXXX" autoComplete="off"
          autoCapitalize="characters" spellcheck={false} required onInput={(event) => setCode(event.currentTarget.value)} />
        <button type="submit" class="primary">{t('pair.findHost')}</button>
      </form>
      <section id="finding" class={pairing?.phase === 'finding' ? 'phase current' : 'phase'}
        inert={pairing?.phase !== 'finding'} aria-hidden={pairing?.phase === 'finding' ? undefined : true}>
        <h3 ref={findingTitle} tabIndex={-1}>{t('status.findingHost')}</h3>
      </section>
      <section id="verification" class={verify ? 'phase current' : 'phase'} inert={!verify}
        aria-hidden={verify ? undefined : true} aria-labelledby="verification-title">
        <h3 id="verification-title" ref={verificationTitle} tabIndex={-1}>{t('pair.verifyHost')}</h3>
        <p>{t('pair.compareDetails')}</p>
        <dl>
          <dt>{t('pair.hostFingerprint')}</dt><dd id="fingerprint">{verify?.peer.fingerprint}</dd>
          <dt>{t('pair.confirmationCode')}</dt><dd id="sas" class="sas">{verify?.peer.sas}</dd>
          <dt>{t('pair.hostDid')}</dt><dd id="host-did">{verify?.peer.did}</dd>
          <dt>{t('pair.browserFingerprint')}</dt><dd id="browser-fingerprint">{verify?.peer.browserFingerprint}</dd>
        </dl>
        <div class="dialog-actions">
          <button id="decline" type="button" disabled={decided} onClick={() => choose(false)}>{t('pair.decline')}</button>
          <button id="approve" type="button" class="primary" disabled={decided} onClick={() => choose(true)}>{t('pair.approve')}</button>
        </div>
      </section>
    </div>
    <p id="connection-note" role="status">{pairing?.phase === 'finding' ? '' : status}</p>
    <section>
      <h3>{t('pair.pairedHosts')}</h3>
      <ul id="pairs">
        {pairs.length === 0 && <li class="muted">{t('pair.noPairedHosts')}</li>}
        {pairs.map((pair) => {
          const expired = pair.expires <= Date.now() / 1000
          const busy = removing.includes(pair.did)
          return <li class="pair-row" key={pair.did}>
            <span class="ellipsis" title={pair.did}>{pair.did}</span>
            <button type="button" disabled={expired || busy} onClick={() => onConnect(pair)}>
              {t(expired ? 'pair.expired' : 'app.connect')}
            </button>
            <button type="button" disabled={busy} onClick={() => onRemove(pair)}>{t('pair.remove')}</button>
          </li>
        })}
      </ul>
    </section>
  </Dialog>
}
