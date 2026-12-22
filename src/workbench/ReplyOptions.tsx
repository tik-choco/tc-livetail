import { useMemo, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import { Icon } from './Icon'
import type { ReplyOption } from './plan'

type Selection = { status: 'sending' | 'sent' | 'failed'; option: ReplyOption; index: number }
type Send = (text: string) => Promise<void | boolean>
const newSelections = () => new Map<string, Selection>()

export function useReplySelection(session?: number) {
  const selections = useMemo(newSelections, [session])
  const [, update] = useState(0)

  function save(id: string, selection: Selection) {
    selections.set(id, selection)
    update((value) => value + 1)
  }

  async function choose(id: string, option: ReplyOption, index: number, send: Send) {
    const current = selections.get(id)
    if (current && current.status !== 'failed') return
    save(id, { status: 'sending', option, index })
    try {
      const accepted = await send(option.text)
      save(id, { status: accepted === false ? 'failed' : 'sent', option, index })
    } catch {
      save(id, { status: 'failed', option, index })
    }
  }

  return { selections, choose }
}

export function ReplyOptions({ id, options, selection, send, disabled, reportFailure, withIcon }: {
  id: string; options: readonly ReplyOption[]; selection: ReturnType<typeof useReplySelection>
  send: Send; disabled: boolean; reportFailure?: boolean; withIcon?: boolean
}) {
  const t = useT()
  const current = selection.selections.get(id)
  let selected = -1
  if (current?.status === 'sent') {
    const matches = (option?: ReplyOption) => option?.label === current.option.label && option?.text === current.option.text
    selected = matches(options[current.index]) ? current.index : options.findIndex(matches)
  }
  const locked = disabled || current?.status === 'sending' || current?.status === 'sent'

  return <div class="wb-reply-options">
    <div class="wb-message-actions" role="group" aria-label={t('requests.replyOptions')} aria-busy={current?.status === 'sending'}>
      {options.map((option, index) => {
        const label = index === selected ? t('requests.optionSelected', { label: option.label }) : option.label
        return <button key={index} type="button" title={option.text} aria-label={label}
          aria-pressed={index === selected} disabled={locked}
          onClick={() => { if (!locked) void selection.choose(id, option, index, send) }}>
          {withIcon && <Icon name={index === selected ? 'end' : 'discord'} />}{label}
        </button>
      })}
    </div>
    {reportFailure && current?.status === 'failed' && <small role="status">{t('requests.failed')}</small>}
  </div>
}
