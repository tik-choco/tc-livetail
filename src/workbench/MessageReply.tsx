import { useT } from '../lib/i18n'
import { Icon } from './Icon'
import { quoteLine } from './activity'

export function excerpt(text: string, limit = 160) {
  const chars = Array.from(text.replace(quoteLine, '').replace(/\s+/g, ' ').trim())
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('')
}

export function quotedText(text: string, quote?: string) {
  return quote && text ? `> ${quote}\n${text}` : text
}

export function QuotedMessage({ text }: { text: string }) {
  const match = quoteLine.exec(text)
  return match ? <><span class="wb-quote">{match[1]}</span>{text.slice(match[0].length)}</> : <>{text}</>
}

export function ReplyButton({ reply, disabled, compact }: { reply: () => void; disabled?: boolean; compact?: boolean }) {
  const t = useT()
  return <button type="button" class="wb-reply" title={t('requests.reply')} aria-label={t('requests.reply')}
    disabled={disabled} onClick={reply}><Icon name="reply" />{!compact && t('requests.reply')}</button>
}

export function QuoteBar({ quote, cancel, disabled }: { quote: string; cancel: () => void; disabled?: boolean }) {
  const t = useT()
  return <div class="wb-quote wb-quote-bar">
    <Icon name="reply" /><span role="status" class="wb-ellipsis" title={quote}>{quote}</span>
    <button type="button" title={t('requests.cancelReply')} aria-label={t('requests.cancelReply')}
      disabled={disabled} onClick={cancel}><Icon name="close" /></button>
  </div>
}
