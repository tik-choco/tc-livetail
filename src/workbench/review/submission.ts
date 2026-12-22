import { useRef, useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import type { ScreenProps } from '../screens'

export function useSubmission({ preview, access, send }: Pick<ScreenProps, 'preview' | 'access' | 'send'>) {
  const t = useT()
  const sending = useRef(false)
  const [status, setStatus] = useState<'sending' | 'accepted' | 'failed'>()
  const reason = preview || access === 'demo' ? t('workbench.requestDemo')
    : access === 'shared' ? t('workbench.requestShared')
    : access !== 'available' ? t('workbench.requestUnavailable') : undefined
  async function submit(text: string, files?: readonly File[]) {
    if (reason || sending.current) return false
    sending.current = true
    setStatus('sending')
    try {
      if (files?.length) await send(text, files)
      else await send(text)
      setStatus('accepted')
      return true
    } catch {
      setStatus('failed')
      return false
    } finally {
      sending.current = false
    }
  }
  return { submit, reason, busy: status === 'sending', status: status && t(`requests.${status}`) }
}

export function stored(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return }
}
export function persist(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Keep the in-memory state. */ }
}
