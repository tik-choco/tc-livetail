import type { ComponentChildren } from 'preact'
import { useId, useRef, useState } from 'preact/hooks'
import { Icon } from './Icon'

/** A search field with a list of matches to choose from. `find` may also return items for an empty query. */
export function SearchBox<T>({ label, empty, find, itemKey, itemTitle, selected, choose, children }: {
  label: string
  empty: string
  find: (query: string) => readonly T[]
  itemKey: (item: T) => string
  itemTitle?: (item: T) => string | undefined
  selected?: string
  choose: (item: T, query: string) => void
  children: (item: T, query: string) => ComponentChildren
}) {
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string>()
  const searching = !!query.trim()
  const items = focused ? find(query.trim()) : []
  const open = focused && (searching || items.length > 0)
  const keys = items.map(itemKey)
  // New activity reorders the items, so the highlight follows the key and not the position.
  const active = picked !== undefined && keys.includes(picked) ? picked : searching ? keys[0] : undefined
  const optionId = (key: string) => `${id}-${keys.indexOf(key)}`
  function reset() {
    setFocused(false)
    setQuery('')
    setPicked(undefined)
  }
  function pick(item: T) {
    reset()
    choose(item, query.trim())
  }
  function move(step: number) {
    const index = active === undefined ? (step > 0 ? -1 : 0) : keys.indexOf(active)
    const next = keys[(index + step + keys.length) % keys.length]
    setPicked(next)
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
  }
  return <div class="wb-search" onFocusOut={(event) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) reset()
  }}>
    <Icon name="research" size={14} />
    <input type="text" role="combobox" autoComplete="off" spellcheck={false} value={query} placeholder={label} aria-label={label}
      aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
      aria-activedescendant={open && active !== undefined ? optionId(active) : undefined}
      onFocus={() => setFocused(true)} onClick={() => setFocused(true)}
      onInput={(event) => {
        setQuery(event.currentTarget.value)
        setPicked(undefined)
        setFocused(true)
        if (list.current) list.current.scrollTop = 0
      }}
      onKeyDown={(event) => {
        if (event.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape' && open) {
          // Close the list only, not the chat around it.
          event.preventDefault()
          reset()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!focused) setFocused(true)
          else if (items.length) move(event.key === 'ArrowDown' ? 1 : -1)
        } else if (event.key === 'Enter' && open && active !== undefined) {
          event.preventDefault()
          pick(items[keys.indexOf(active)])
        }
      }} />
    <div class="wb-search-list" hidden={!open}>
      <div id={`${id}-list`} ref={list} role="listbox" aria-label={label}>{items.map((item, i) =>
        <button key={keys[i]} id={`${id}-${i}`} type="button" role="option" tabIndex={-1} title={itemTitle?.(item)}
          aria-selected={keys[i] === (selected ?? active)} data-active={keys[i] === active || undefined}
          onPointerDown={(event) => event.preventDefault()} onClick={() => pick(item)}>
          {children(item, query.trim())}
        </button>)}</div>
      {open && !items.length && <p class="wb-empty" role="status">{empty}</p>}
    </div>
  </div>
}
