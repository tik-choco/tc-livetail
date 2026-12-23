import { configureNode } from '@tik-choco/mistseed/node'
import { mistSignalingConfig } from './mistSignaling'

export const APP = 'tc-livetail'

export function shareTransportOptions(search: string) {
  const params = new URLSearchParams(search)
  const read = (name: string, min: number) => {
    const raw = params.get(name)
    if (raw === null || !/^\d+$/.test(raw)) return
    const value = Number(raw)
    if (value >= min && value <= 0xffff_ffff) return value
  }
  const maxConnectionCount = read('share-max-connections', 1)
  const hopCount = read('share-hops', 0)
  return {
    ...(maxConnectionCount === undefined ? {} : { maxConnectionCount }),
    ...(hopCount === undefined ? {} : { hopCount }),
  }
}

const nodeIdKey = 'tc-livetail:node-id'
// A host keeps counting its messages to a known node ID. A reloaded page that reuses the ID waits
// eight seconds for the earlier messages (mistlib before 0.8.0-beta.7), so start each page with a new one.
try { sessionStorage.removeItem(nodeIdKey) } catch { /* Storage may be unavailable. */ }

configureNode({
  app: APP,
  nodeIdKey,
  // Transport overrides are a development aid for the smoke check; production builds ignore them.
  config: {
    ...mistSignalingConfig(),
    ...(import.meta.env.DEV ? shareTransportOptions(globalThis.location?.search ?? '') : {}),
  },
})

export { currentNodeId, acquireRoom, subscribeRoom, ensureNode as ensureMistNode } from '@tik-choco/mistseed/node'
