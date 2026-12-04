import { useEffect, useState } from 'preact/hooks'
import { useFormats, useT } from '../lib/i18n'
import { errorKey, type Key } from '../lib/i18n/errors'
import {
  clearDelegation, formatPairingCode, loadDelegation, loadDelegationFor, normalizePairingCode, pairingError,
  pairWithMistl, subscribeDelegation, type DelegationV1,
} from '../profile/didDelegation'
import { identity } from '../store'

export function MistlPairing({ active }: { active: boolean }) {
  const t = useT()
  const { dateTime } = useFormats()
  const [leaf, setLeaf] = useState('')
  const [delegation, setDelegation] = useState<DelegationV1>()
  const [error, setError] = useState<Key>()
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')

  useEffect(() => {
    if (!active) return
    let current = true
    void identity().then(({ did }) => {
      if (current) setLeaf(did)
    }).catch((error: unknown) => {
      if (current) setError(errorKey(error, 'status.identityFailed'))
    })
    return () => { current = false }
  }, [active])

  useEffect(() => {
    if (!active || !leaf) return
    let refresh = 0
    function reload() {
      const version = ++refresh
      void loadDelegationFor(leaf).then((value) => {
        if (version === refresh) setDelegation(value)
      })
    }
    reload()
    const unsubscribe = subscribeDelegation(reload)
    return () => { refresh++; unsubscribe() }
  }, [leaf, active])

  async function submit() {
    if (!leaf || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const received = await pairWithMistl(code, leaf)
      const stored = await loadDelegationFor(leaf)
      if (stored?.sig !== received.sig) {
        setError('status.storageFailed')
        return
      }
      setDelegation(stored)
      setCode('')
    } catch (error) {
      setError(errorKey(error, `mistl.${pairingError(error)}`))
    } finally {
      setBusy(false)
    }
  }

  function unlink() {
    setError(undefined)
    if (loadDelegation()?.sig === delegation?.sig) clearDelegation()
    if (loadDelegation()?.sig === delegation?.sig) setError('status.storageFailed')
    else setDelegation(undefined)
  }

  return <section class="mistl-pairing" aria-labelledby="mistl-title" aria-busy={busy}>
    <h3 id="mistl-title">{t('mistl.title')}</h3>
    <p>{t('mistl.hint', { command: 'mistl key pair' })}</p>
    <dl>
      {leaf && <><dt>{t('mistl.leaf')}</dt><dd>{leaf}</dd></>}
      {delegation && <>
        <dt>{t('mistl.root')}</dt><dd>{delegation.root}</dd>
        <dt>{t('mistl.expires')}</dt><dd><time dateTime={delegation.exp}>{dateTime.format(Date.parse(delegation.exp))}</time></dd>
      </>}
    </dl>
    {delegation && <button type="button" disabled={busy} onClick={unlink}>{t('mistl.unlink')}</button>}
    <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label for="mistl-code">{t('mistl.codeLabel')}</label>
      <input id="mistl-code" value={code} autoComplete="off" spellcheck={false} required disabled={!leaf || busy}
        placeholder="XXXX-XXXX-XXXX-XXXX" onInput={(event) => setCode(event.currentTarget.value)} onBlur={() => {
          const normalized = normalizePairingCode(code)
          if (normalized) setCode(formatPairingCode(normalized))
        }} />
      <button class="primary" type="submit" disabled={!leaf || busy}>{t('mistl.pair')}</button>
    </form>
    {busy && <p role="status">{t('mistl.busy')}</p>}
    {error && <p role="alert">{t(error)}</p>}
  </section>
}
