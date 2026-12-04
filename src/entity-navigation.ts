export function parseEntityHash(hash: string) {
  if (!hash.startsWith('#entity=')) return
  const [encodedId, ...options] = hash.slice(8).split('&')
  try {
    const id = decodeURIComponent(encodedId)
    if (!id.trim()) return
    const key = options.find((option) => option.startsWith('key='))?.slice(4)
    return { id, key: key ? decodeURIComponent(key) : undefined }
  } catch {
    // An invalid escape has no entity target.
  }
}

export function entityHash(id: string, key?: string) {
  const fragment = '#entity=' + encodeURIComponent(hashId(id))
  return key === undefined ? fragment : fragment + '&key=' + encodeURIComponent(key)
}

export function hashId(id: string) {
  return id.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
}
