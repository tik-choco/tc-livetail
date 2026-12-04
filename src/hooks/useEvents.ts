import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { jsonl } from '../demo'
import type { Event } from '../protocol'
import { inWindow, jobs, settingsFrom } from '../view'
import { errorKey, UiError, type Key } from '../lib/i18n/errors'

const maxEvents = 10_000
const emptyEvents = { rows: [] as Event[], incoming: new Set<Event>() }
type Notice = { key: Key } | { source: string; skipped: number; sample: boolean }

export function useEvents(demo: boolean) {
  const [events, setEvents] = useState(emptyEvents)
  const [settings, setSettings] = useState(() => settingsFrom({}))
  const [notice, setNotice] = useState<Notice>()
  const [end, setEnd] = useState(Date.now)
  const [windowMs, setWindowMs] = useState(1_800_000)
  const buffer = useRef<Event[]>([])
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const inputGeneration = useRef(0)

  const clearBuffer = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    buffer.current = []
  }, [])

  const append = useCallback((batch: Event[]) => {
    if (!batch.length) return
    buffer.current.push(...batch)
    if (timer.current !== undefined) return
    timer.current = setTimeout(() => {
      const recent = buffer.current.slice(-maxEvents)
      clearBuffer()
      setEvents(({ rows }) => ({ rows: [...rows, ...recent].slice(-maxEvents), incoming: new Set(recent) }))
      setEnd(Date.now())
    }, 50)
  }, [clearBuffer])

  const reset = useCallback(() => {
    inputGeneration.current++
    clearBuffer()
    setEvents(emptyEvents)
    setSettings(settingsFrom({}))
    setNotice(undefined)
    setEnd(Date.now())
  }, [clearBuffer])

  const updateView = useCallback((value: unknown, gap: boolean) => {
    setSettings(settingsFrom(value))
    if (gap) {
      clearBuffer()
      setEvents(emptyEvents)
      setNotice({ key: 'status.historyGap' })
    }
  }, [clearBuffer])

  const displayDemo = useCallback((text: string, source: string, sample = false) => {
    const parsed = jsonl(text)
    const rows = parsed.events.slice(-maxEvents)
    setEvents({ rows, incoming: new Set(rows) })
    setEnd(rows.reduce((latest, event) => Math.max(latest, event.at), 0) || Date.now())
    setNotice({ source, skipped: parsed.skipped, sample })
  }, [])

  const cancelInput = useCallback(() => { inputGeneration.current++ }, [])

  useEffect(() => {
    if (!demo) return
    const generation = ++inputGeneration.current
    void import('../sample.jsonl?raw').then((sample) => {
      if (generation === inputGeneration.current) displayDemo(sample.default, '', true)
    }).catch((error: unknown) => {
      if (generation === inputGeneration.current) setNotice({ key: errorKey(error, 'demo.fileOpenFailed') })
    })
    return cancelInput
  }, [demo, displayDemo, cancelInput])

  const hasEvents = events.rows.length > 0
  useEffect(() => {
    if (demo || !hasEvents) return
    const interval = setInterval(() => setEnd(Date.now()), 5_000)
    return () => clearInterval(interval)
  }, [demo, hasEvents])

  useEffect(() => clearBuffer, [clearBuffer])

  async function loadFile(file: File) {
    const generation = ++inputGeneration.current
    try {
      if (file.size > 32 * 1024 * 1024) throw new UiError('demo.fileTooLarge')
      const content = await file.text()
      if (generation === inputGeneration.current) displayDemo(content, file.name)
    } catch (error) {
      if (generation === inputGeneration.current) setNotice({ key: errorKey(error, 'demo.fileOpenFailed') })
    }
  }

  const work = useMemo(() => jobs(events.rows, settings), [events.rows, settings])
  const view = useMemo(() => ({ settings, start: end - windowMs, end }), [settings, end, windowMs])
  const visible = useMemo(() => inWindow(events.rows, view), [events.rows, view])
  return {
    frame: { ...view, visible, work, incoming: events.incoming }, windowMs, setWindowMs, hasEvents,
    notice, loadFile, reset, append, updateView,
  }
}
