import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { LiveClient, type PeerCheck } from '../live'
import { errorKey, type Key } from '../lib/i18n/errors'
import type { Event } from '../protocol'
import { listPairs, removePair, type Pair } from '../store'
import { forgetSharedView, leaveSharedView, rememberSharedView, type SharedView } from '../share-invite'

interface Status { key: Key; reason?: Key }
type Pairing = { phase: 'finding' } | { phase: 'verify'; peer: PeerCheck; decide: (allow: boolean) => void }

interface Options {
  append: (batch: Event[], replayDone: boolean) => void
  updateView: (settings: unknown, gap: boolean, replaying?: boolean) => void
  finishReplay: () => void
  onPaired: () => void
}

export function useLivetail({ append, updateView, finishReplay, onPaired }: Options) {
  const [status, setStatus] = useState<Status>({ key: 'status.disconnected' })
  const [shared, setShared] = useState(false)
  const [pairing, setPairing] = useState<Pairing>()
  const [pairs, setPairs] = useState<Pair[]>([])
  const [removing, setRemoving] = useState<string[]>([])
  const pairingActive = useRef(false)
  const selected = useRef<string>()
  const refreshGeneration = useRef(0)

  const endPairing = useCallback(() => {
    pairingActive.current = false
    setPairing(undefined)
  }, [])

  const showError = useCallback((error: unknown) => {
    setStatus({ key: errorKey(error, 'status.operationFailed') })
  }, [])

  const refreshPairs = useCallback(async () => {
    const generation = ++refreshGeneration.current
    try {
      const rows = await listPairs()
      if (generation === refreshGeneration.current) setPairs(rows)
    } catch (error) {
      if (generation === refreshGeneration.current) showError(error)
    }
  }, [showError])

  const [live] = useState(() => new LiveClient({
    status(key, reason) {
      if (key !== 'status.connected' && key !== 'status.shareConnected') finishReplay()
      if (key === 'status.shareClosed' || key === 'status.shareInvalid') forgetSharedView()
      setStatus({ key, reason })
      if (pairingActive.current && key !== 'status.findingHost' && key !== 'status.waitingApprovals') endPairing()
    },
    check(peer, decide) {
      if (!pairingActive.current) return
      setPairing({ phase: 'verify', peer, decide })
      setStatus({ key: 'status.approvalRequired' })
    },
    paired(pair) {
      selected.current = pair.did
      endPairing()
      void refreshPairs()
      onPaired()
    },
    view(settings, _, gap, replaying) {
      updateView(settings, gap, replaying)
    },
    events(batch, _, replayDone) {
      append(batch, replayDone)
    },
    removed(did) {
      void removePair(did).then(refreshPairs).catch(showError)
    },
  }))

  useEffect(() => () => {
    live.stop()
    refreshGeneration.current++
  }, [live])

  const connectShared = useCallback((view: SharedView) => {
    if (!view) return
    endPairing()
    selected.current = undefined
    setShared(true)
    if ('access' in view) {
      rememberSharedView(view.access.room)
      live.share(view.access)
    } else {
      live.stop()
      setStatus({ key: view.error })
    }
  }, [endPairing, live])

  function exitShared() {
    setShared(false)
    leaveSharedView()
  }

  function startPairing(code: string, prepare: () => void) {
    try {
      prepare()
      exitShared()
      selected.current = undefined
      pairingActive.current = true
      setPairing({ phase: 'finding' })
      live.pair(code)
      return true
    } catch (error) {
      showError(error)
      return false
    }
  }

  function cancelPairing() {
    if (!pairingActive.current) return
    live.stop()
    endPairing()
    setStatus({ key: 'status.pairingCancelled' })
  }

  function connect(pair: Pair) {
    exitShared()
    endPairing()
    selected.current = pair.did
    live.connect(pair)
  }

  async function remove(pair: Pair, resetView: () => void) {
    setRemoving((current) => [...current, pair.did])
    try {
      await removePair(pair.did)
      if (selected.current === pair.did) {
        if (!live.revoke(pair.did)) {
          live.stop()
          setStatus({ key: 'status.pairRemovedLocally' })
        }
        selected.current = undefined
        resetView()
      }
      await refreshPairs()
    } catch (error) {
      showError(error)
    } finally {
      setRemoving((current) => current.filter((did) => did !== pair.did))
    }
  }

  function stop() {
    exitShared()
    live.stop()
    endPairing()
    selected.current = undefined
    setStatus({ key: 'status.disconnected' })
  }

  return { status, pairing, pairs, removing, shared, refreshPairs, startPairing, cancelPairing, connect, connectShared, remove, stop }
}
