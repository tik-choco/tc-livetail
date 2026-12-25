import { useId, useRef, useState } from 'preact/hooks'
import { useT } from '../lib/i18n'
import { Icon } from './Icon'

/** Projects whose name contains every word of the query, in the order given. */
export function matchProjects(projects: readonly string[], query: string) {
  const words = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
  return projects.filter((name) => words.every((word) => name.toLowerCase().includes(word)))
}

/** Finds a project by name. `projects` starts with '', which stands for all of them. */
export function ProjectSearch({ projects, repo, unread, select }: {
  projects: readonly string[]; repo?: string; unread: ReadonlySet<string>; select: (repo?: string) => void
}) {
  const t = useT()
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string>()
  const label = t('requests.searchProjects')
  const searching = !!query.trim()
  const matches = searching ? matchProjects(projects.filter(Boolean), query) : projects
  // New activity reorders the projects, so the highlight follows the name and not the position.
  const active = picked !== undefined && matches.includes(picked) ? picked : searching ? matches[0] : undefined
  const optionId = (name: string) => `${id}-${projects.indexOf(name)}`
  function reset() {
    setOpen(false)
    setQuery('')
    setPicked(undefined)
  }
  function choose(name: string) {
    reset()
    select(name || undefined)
  }
  function move(step: number) {
    const index = active === undefined ? (step > 0 ? -1 : 0) : matches.indexOf(active)
    const next = matches[(index + step + matches.length) % matches.length]
    setPicked(next)
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
  }
  return <div class="wb-project-search" onFocusOut={(event) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) reset()
  }}>
    <Icon name="research" size={14} />
    <input type="text" role="combobox" autoComplete="off" spellcheck={false} value={query} placeholder={label} aria-label={label}
      aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
      aria-activedescendant={open && active !== undefined ? optionId(active) : undefined}
      onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
      onInput={(event) => {
        setQuery(event.currentTarget.value)
        setPicked(undefined)
        setOpen(true)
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
          if (!open) setOpen(true)
          else if (matches.length) move(event.key === 'ArrowDown' ? 1 : -1)
        } else if (event.key === 'Enter' && open && active !== undefined) {
          event.preventDefault()
          choose(active)
        }
      }} />
    <div class="wb-project-list" hidden={!open}>
      <div id={`${id}-list`} ref={list} role="listbox" aria-label={label}>{matches.map((name) =>
        <button key={name} id={optionId(name)} type="button" role="option" tabIndex={-1} title={name || undefined}
          aria-selected={name === (repo ?? '')} data-active={name === active || undefined}
          onPointerDown={(event) => event.preventDefault()} onClick={() => choose(name)}>
          <span class={name ? 'wb-mono wb-ellipsis' : 'wb-ellipsis'}>{name || t('requests.all')}</span>
          {unread.has(name) && <span class="wb-unread" role="img" aria-label={t('requests.unread', { name: name || t('requests.all') })} />}
        </button>)}</div>
      {!matches.length && <p class="wb-empty" role="status">{t('requests.noProjects')}</p>}
    </div>
  </div>
}
