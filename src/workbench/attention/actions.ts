import { useEffect, useRef, useState } from 'preact/hooks'
import type { Key } from '../../lib/i18n/types'
import type { PlanTransport } from '../usePlanActions'
import { attentionCommand, type Attention, type AttentionItem, type AttentionOp } from './record'

export function useAttentionActions(attention: Attention, { access, send }: PlanTransport) {
  const reason: Key | undefined = access === 'demo' ? 'workbench.requestDemo' : access === 'shared' ? 'workbench.requestShared'
    : access === 'unavailable' ? 'workbench.requestUnavailable' : undefined
  const lock = useRef(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const pending = useRef<AttentionItem[]>([])
  const [receipts, setReceipts] = useState(pending.current)
  const waiting = receipts.filter(item => attention.items.includes(item))
  useEffect(() => {
    const remaining = pending.current.filter(item => attention.items.includes(item))
    if (remaining.length === pending.current.length) return
    pending.current = remaining
    setReceipts(remaining)
  }, [attention.items, receipts])

  async function submit(op: AttentionOp, item: AttentionItem) {
    if (reason || lock.current || pending.current.includes(item)) return
    const text = attentionCommand(attention, op, item)
    if (!text) return
    lock.current = true
    setSending(true)
    setFailed(false)
    try {
      await send(text)
      pending.current = [...pending.current, item]
      setReceipts(pending.current)
    } catch {
      setFailed(true)
    } finally {
      lock.current = false
      setSending(false)
    }
  }

  return { reason, sending, failed, waiting, submit }
}
