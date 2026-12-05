import { errorKey, type Key } from './lib/i18n/errors'
import { consumeShareLink, shareAccess, type ShareAccess } from './share-protocol'
import { loadShare, removeShare, saveShare } from './store'

const selectionKey = 'tc-livetail:shared-room'
export type SharedView = { access: ShareAccess } | { error: Key } | undefined

function selectedRoom() {
  try { return sessionStorage.getItem(selectionKey) } catch { return null }
}

export function rememberSharedView(room: string) {
  try { sessionStorage.setItem(selectionKey, room) } catch { /* The view can still connect. */ }
}

export function leaveSharedView() {
  try { sessionStorage.removeItem(selectionKey) } catch { /* The view can still disconnect. */ }
}

export function forgetSharedView() {
  const room = selectedRoom()
  leaveSharedView()
  if (room) void removeShare(room).catch(() => {})
}

export async function openSharedView(): Promise<SharedView> {
  const link = consumeShareLink(location, history)
  if (link === 'invalid') {
    leaveSharedView()
    return { error: 'status.shareInvalid' }
  }
  try {
    if (link) {
      leaveSharedView()
      const access = await shareAccess(link)
      try {
        await saveShare(access)
      } catch { /* The imported keys can still be used in this tab. */ }
      return { access }
    }
    if (new URLSearchParams(location.search).has('demo')) return
    const room = selectedRoom()
    if (!room) return
    const access = await loadShare(room)
    if (access) return { access }
    leaveSharedView()
  } catch (error) {
    return { error: errorKey(error, 'status.storageFailed') }
  }
}
