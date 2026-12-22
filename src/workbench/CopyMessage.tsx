import { useEffect, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import { Icon } from './Icon'

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    // The Clipboard API is missing outside secure contexts, so fall back to a hidden selection.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  document.body.append(area)
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error('copy failed')
  } finally {
    area.remove()
  }
}

export function CopyMessage({ text, showLabel }: { text: string; showLabel?: boolean }) {
  const t = useT()
  const [status, setStatus] = useState<'plan.messageCopied' | 'plan.messageCopyFailed'>()
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [status])
  const label = t(status ?? 'plan.copyMessage')
  return <span class={showLabel ? 'wb-copy' : 'plan-copy'}>
    <button type="button" aria-label={label} title={label} onClick={() => {
      writeClipboard(text).then(() => setStatus('plan.messageCopied'), () => setStatus('plan.messageCopyFailed'))
    }}><Icon name={status === 'plan.messageCopied' ? 'end' : 'copy'} />{showLabel && t('requests.copy')}</button>
    <span class="wb-sr" role="status">{status && t(status)}</span>
  </span>
}
