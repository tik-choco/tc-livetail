export function httpLink(value: unknown) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\\?#]/i.test(value)) return
  // URL parsing would silently strip some control characters or normalize backslashes.
  // eslint-disable-next-line no-control-regex
  if (/[\s\\\u0000-\u001f\u007f]/u.test(value)) return
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return
    const segments = url.pathname.split('/').filter(Boolean)
    const tail = segments.slice(-2).map((part) => part.length > 24 ? part.slice(0, 23) + '…' : part)
    const label = [url.host, ...(segments.length > 2 ? ['…'] : []), ...tail].join('/')
    return { href: url.href, label }
  } catch {
    // Keep malformed values as text.
  }
}

export function collectLinks(records: Iterable<unknown>) {
  const links = new Set<string>()
  for (const record of records) {
    const pending = [record]
    while (pending.length) {
      const value = pending.pop()
      if (value && typeof value === 'object') {
        const values = Object.values(value)
        for (let i = values.length - 1; i >= 0; i--) pending.push(values[i])
      } else {
        const link = httpLink(value)
        if (link) links.add(link.href)
      }
    }
  }
  return [...links]
}
