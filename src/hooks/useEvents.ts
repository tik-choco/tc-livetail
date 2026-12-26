import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { jsonl } from '../lib/jsonl'
import { workbenchDemoEvents, workbenchDemoView } from '../workbench/demo'
import { EntityModel, type Entity, type TimedEvent } from '../entities'
import { EventSeries } from '../event-series'
import type { Event } from '../protocol'
import { eventTime, settingsFrom, timeWindows, type Settings } from '../view'
import { planDemoEvents } from '../workbench/planDemo'
import { emptyPlan, PlanStore } from '../workbench/plan'
import { AttentionStore, emptyAttention } from '../workbench/attention/record'
import { attentionDemoEvents } from '../workbench/attention/demo'
import { ActivityStore, activityType } from '../workbench/activity'
import { errorKey, UiError, type Key } from '../lib/i18n/errors'

const maxEvents = 100_000
const windowKey = 'tc-livetail:window'
const windowChoices = new Set<number>(Object.values(timeWindows))
type Notice = { key: Key } | { source: string; skipped: number; sample: boolean }

function storedWindow() {
  try {
    const value = Number(localStorage.getItem(windowKey))
    if (windowChoices.has(value)) return value
  } catch { /* Storage may be unavailable. */ }
}

class EventLog {
  readonly series = new EventSeries<TimedEvent>(({ at }) => at)
  readonly model: EntityModel
  readonly rows: Event[] = []
  readonly settings: Settings
  latest?: number

  constructor(settings: Settings, rows: readonly Event[] = []) {
    this.settings = settings
    this.model = new EntityModel(settings)
    this.add(rows)
  }

  add(rows: readonly Event[]) {
    for (const row of rows) this.rows.push(row)
    const timed = rows.map((event) => ({ event, at: eventTime(event, this.settings) }))
    // Replay batches can contain out-of-order timestamps.
    timed.sort((a, b) => a.at - b.at)
    const last = timed.at(-1)?.at
    if (last !== undefined) this.latest = Math.max(this.latest ?? last, last)
    for (const item of timed) this.series.add(item)
    this.model.append(timed)
  }

  clock(replaying: boolean) {
    const now = Date.now()
    if (replaying) return Math.min(now, this.latest ?? now)
    this.model.expire(now)
    return now
  }
}

export function useEvents(demo: boolean) {
  const [initialLog] = useState(() => new EventLog(settingsFrom({})))
  const log = useRef(initialLog)
  const [initialActivity] = useState(() => new ActivityStore())
  const activity = useRef(initialActivity)
  const [initialPlan] = useState(() => new PlanStore())
  const plan = useRef(initialPlan)
  const [planSnapshot, setPlanSnapshot] = useState(emptyPlan)
  const [initialAttention] = useState(() => new AttentionStore())
  const attention = useRef(initialAttention)
  const [attentionSnapshot, setAttentionSnapshot] = useState(emptyAttention)
  const [planSession, setPlanSession] = useState(0)
  const [open, setOpen] = useState<readonly Entity[]>([])
  const [notice, setNotice] = useState<Notice>()
  const [end, setEnd] = useState(Date.now)
  const [preferredWindow, setPreferredWindow] = useState(storedWindow)
  const [replayCount, setReplayCount] = useState<number>()
  const buffer = useRef<Event[]>([])
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const progressive = useRef(false)
  const firstBatch = useRef(false)
  const replayReceived = useRef<number>()
  const inputGeneration = useRef(0)

  const clearBuffer = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    replayReceived.current = undefined
    buffer.current = []
  }, [])

  const flush = useCallback((history: boolean) => {
    const recent = buffer.current.slice(-maxEvents)
    buffer.current = []
    timer.current = undefined
    setPlanSnapshot(plan.current.snapshot)
    setAttentionSnapshot(attention.current.snapshot)
    const current = log.current
    if (current.rows.length + recent.length > maxEvents) {
      // Trim a block at the cap so steady streams do not rebuild on each eviction.
      const retain = Math.max(0, maxEvents - Math.max(1_000, recent.length))
      log.current = new EventLog(current.settings, [...current.rows.slice(Math.max(0, current.rows.length - retain)), ...recent])
    } else {
      current.add(recent)
    }
    const now = log.current.clock(!history && progressive.current && replayReceived.current !== undefined)
    setOpen([...log.current.model.open])
    setEnd(now)
    if (history) replayReceived.current = undefined
    setReplayCount(replayReceived.current)
  }, [])

  const finishReplay = useCallback(() => {
    if (replayReceived.current === undefined) return
    clearTimeout(timer.current)
    // Accept the final cursor before projecting the accumulated events.
    timer.current = setTimeout(() => flush(true), 0)
  }, [flush])

  const append = useCallback((batch: Event[], replayDone = false) => {
    plan.current.append(batch)
    attention.current.append(batch)
    activity.current.append(batch)
    for (const event of batch) {
      if (!activityType(event.data.type)) buffer.current.push(event)
    }
    if (buffer.current.length > maxEvents + 1_000) buffer.current = buffer.current.slice(-maxEvents)
    if (replayReceived.current !== undefined) {
      replayReceived.current += batch.length
      if (replayDone) {
        finishReplay()
      } else if (batch.length && timer.current === undefined) {
        const delay = firstBatch.current ? 0 : 100
        firstBatch.current = false
        timer.current = setTimeout(() => {
          if (progressive.current) flush(false)
          else {
            timer.current = undefined
            setReplayCount(replayReceived.current)
          }
        }, progressive.current ? delay : 500)
      }
    } else if (batch.length && timer.current === undefined) {
      timer.current = setTimeout(() => flush(false), 250)
    }
  }, [finishReplay, flush])

  const appendHistory = useCallback((batch: Event[]) => {
    if (!batch.length) return
    activity.current.append(batch)
    if (timer.current === undefined) timer.current = setTimeout(() => flush(false), 100)
  }, [flush])

  const reset = useCallback(() => {
    inputGeneration.current++
    clearBuffer()
    log.current = new EventLog(settingsFrom({}))
    plan.current = new PlanStore()
    attention.current = new AttentionStore()
    activity.current = new ActivityStore()
    setPlanSnapshot(emptyPlan)
    setAttentionSnapshot(emptyAttention)
    setPlanSession((session) => session + 1)
    setOpen([...log.current.model.open])
    setNotice(undefined)
    setReplayCount(undefined)
    setEnd(Date.now())
  }, [clearBuffer])

  const updateView = useCallback((value: unknown, gap: boolean, replaying?: boolean, privateView?: boolean) => {
    const settings = settingsFrom(value)
    if (gap) {
      activity.current = new ActivityStore()
      clearBuffer()
      setPlanSnapshot(plan.current.snapshot)
      setAttentionSnapshot(attention.current.snapshot)
      setNotice({ key: 'status.historyGap' })
    }
    if (replaying) {
      clearTimeout(timer.current)
      timer.current = undefined
      progressive.current = privateView === true
      firstBatch.current = true
      replayReceived.current = 0
      setReplayCount(0)
    } else if (gap) {
      setReplayCount(undefined)
    } else if (replaying === false) {
      finishReplay()
    }
    log.current = new EventLog(settings, gap ? [] : log.current.rows)
    const now = log.current.clock(progressive.current && replayReceived.current !== undefined)
    setOpen([...log.current.model.open])
    setEnd(now)
  }, [clearBuffer, finishReplay])

  const displayDemo = useCallback((parsed: ReturnType<typeof jsonl>, source: string, sample = false, now = Date.now()) => {
    const settings = settingsFrom(sample ? workbenchDemoView : {})
    // A blank or wholly invalid file must not replace the current log.
    if (!parsed.events.length) throw new UiError('demo.fileOpenFailed')
    plan.current = new PlanStore()
    attention.current = new AttentionStore()
    activity.current = new ActivityStore()
    plan.current.append(parsed.events)
    setPlanSnapshot(plan.current.snapshot)
    attention.current.append(parsed.events)
    setAttentionSnapshot(attention.current.snapshot)
    setPlanSession((session) => session + 1)
    activity.current.append(parsed.events)
    const rows = parsed.events.filter(({ data }) => !activityType(data.type)).slice(-maxEvents)
    const end = sample ? now : rows.reduce((latest, event) => Math.max(latest, eventTime(event, settings)), 0) || now
    log.current = new EventLog(settings, rows)
    log.current.model.expire(end)
    setOpen([...log.current.model.open])
    setEnd(end)
    setNotice({ source, skipped: parsed.skipped, sample })
  }, [])

  const cancelInput = useCallback(() => { inputGeneration.current++ }, [])

  useEffect(() => {
    if (!demo) return
    const now = Date.now()
    displayDemo({ events: [...workbenchDemoEvents(now), ...planDemoEvents(now), ...attentionDemoEvents(now)], skipped: 0 }, '', true, now)
    return cancelInput
  }, [demo, displayDemo, cancelInput])

  const hasEvents = log.current.rows.length > 0
  const ticking = replayCount === undefined && hasEvents && (!demo || (notice !== undefined && 'sample' in notice && notice.sample))
  useEffect(() => {
    if (!ticking) return
    const interval = setInterval(() => {
      const now = Date.now()
      if (log.current.model.expire(now)) setOpen([...log.current.model.open])
      setEnd(now)
    }, 1_000)
    return () => clearInterval(interval)
  }, [ticking])

  useEffect(() => clearBuffer, [clearBuffer])

  async function loadFile(file: File) {
    const generation = ++inputGeneration.current
    try {
      if (file.size > 32 * 1024 * 1024) throw new UiError('demo.fileTooLarge')
      const content = await file.text()
      if (generation === inputGeneration.current) displayDemo(jsonl(content), file.name)
    } catch (error) {
      if (generation === inputGeneration.current) setNotice({ key: errorKey(error, 'demo.fileOpenFailed') })
    }
  }

  const { series, model, settings } = log.current
  const windowMs = preferredWindow ?? settings.windowMs ?? timeWindows['30m']
  const start = end - windowMs
  function setWindowMs(value: number) {
    if (!windowChoices.has(value)) return
    setPreferredWindow(value)
    try { localStorage.setItem(windowKey, String(value)) } catch { /* Keep the in-memory choice. */ }
  }
  return {
    frame: { activity: activity.current, start, end, visible: series.between(start, end), series, model, settings, open },
    plan: planSnapshot, attention: attentionSnapshot, planSession, windowMs, setWindowMs, hasEvents, notice, replayCount, loadFile, reset, append, appendHistory, updateView, finishReplay,
  }
}
