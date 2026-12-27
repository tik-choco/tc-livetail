import { useT } from '../lib/i18n'
import { matcher } from './search'
import { SearchBox } from './SearchBox'

/** Finds a project by name. `projects` starts with '', which stands for all of them. */
export function ProjectSearch({ projects, repo, unread, select }: {
  projects: readonly string[]; repo?: string; unread: ReadonlySet<string>; select: (repo?: string) => void
}) {
  const t = useT()
  return <SearchBox label={t('requests.searchProjects')} empty={t('requests.noProjects')} selected={repo ?? ''}
    find={(query) => query ? projects.filter(Boolean).filter(matcher(query)) : projects}
    itemKey={(name) => name} itemTitle={(name) => name || undefined} choose={(name) => select(name || undefined)}>
    {(name) => <>
      <span class={name ? 'wb-mono wb-ellipsis' : 'wb-ellipsis'}>{name || t('requests.all')}</span>
      {unread.has(name) && <span class="wb-unread" role="img" aria-label={t('requests.unread', { name: name || t('requests.all') })} />}
    </>}
  </SearchBox>
}
