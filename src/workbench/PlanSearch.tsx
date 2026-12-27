import { useMemo } from 'preact/hooks'
import { useFormats, useT } from '../lib/i18n'
import type { Chat } from './plan'
import { findMatch, matcher, plainText, snippet } from './search'
import { SearchBox } from './SearchBox'

export type FoundMessage = { chat: Chat; part: 'question' | 'answer'; text: string }

/** Finds messages in every conversation of the plan chat, newest first. */
export function PlanSearch({ chats, title, choose }: {
  chats: readonly Chat[]; title: (thread: string) => string; choose: (message: FoundMessage, query: string) => void
}) {
  const t = useT()
  const { dateTime } = useFormats()
  const messages = useMemo(() => chats.toSorted((a, b) => b.at - a.at).flatMap((chat): FoundMessage[] => [
    ...(chat.reply ? [{ chat, part: 'answer' as const, text: plainText(chat.reply) }] : []),
    { chat, part: 'question', text: plainText(chat.text) },
  ]), [chats])
  return <SearchBox label={t('plan.searchChat')} empty={t('plan.noMessages')} choose={choose}
    find={(query) => {
      if (!query) return []
      const matches = matcher(query)
      return messages.filter(({ text }) => matches(text))
    }}
    itemKey={({ chat, part }) => `${chat.id}:${part}`}>
    {({ chat, text }, query) => {
      const { before, match, after } = snippet(text, query)
      return <span class="talk-found">
        <small><span class="wb-ellipsis">{title(chat.thread)}</span><time dateTime={new Date(chat.at).toISOString()}>{dateTime.short(chat.at)}</time></small>
        <span>{before}<mark>{match}</mark>{after}</span>
      </span>
    }}
  </SearchBox>
}

/** Scrolls the log to a message, or to the match when the message is too long to show both. */
export function showMessage(log: HTMLElement, { chat, part }: FoundMessage, query: string) {
  const entry = [...log.querySelectorAll<HTMLElement>('[data-chat]')].find(({ dataset }) => dataset.chat === chat.id)
  const message = entry?.querySelector<HTMLElement>(part === 'question' ? '.plan-message-question' : '.plan-message:not(.plan-message-question)')
  if (!message) return false
  clearFound(log)
  message.dataset.found = ''
  const top = message.getBoundingClientRect().top
  let offset = -12
  const nodes = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
  while (nodes.nextNode()) {
    const match = findMatch(nodes.currentNode.nodeValue ?? '', query)
    if (!match) continue
    const range = document.createRange()
    range.setStart(nodes.currentNode, match[0])
    range.setEnd(nodes.currentNode, match[1])
    const below = range.getBoundingClientRect().bottom - top
    if (below > log.clientHeight - 24) offset = below - log.clientHeight / 2
    break
  }
  log.scrollTop += top - log.getBoundingClientRect().top + offset
  log.focus({ preventScroll: true })
  return true
}

export function clearFound(log: HTMLElement) {
  for (const message of log.querySelectorAll<HTMLElement>('[data-found]')) delete message.dataset.found
}
