import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { demoView, jsonl } from '../demo'
import { defaultLayout } from '../default-layout'
import { workbenchDemoEvents, workbenchDemoView } from '../workbench/demo'
import { EntityModel, type Entity, type TimedEvent } from '../entities'
import { EventSeries } from '../event-series'
import type { Event } from '../protocol'
import { eventTime, settingsFrom, timeWindows, type Settings } from '../view'
import { planDemoEvents } from '../workbench/planDemo'
import { emptyPlan, PlanStore } from '../workbench/plan'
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
    for (const item of timed) this.series.add(item)
    this.model.append(timed)
  }
}

export function useEvents(demo: boolean, workbenchDemo = false) {
  const [initialLog] = useState(() => new EventLog(settingsFrom({ layout: defaultLayout })))
  const log = useRef(initialLog)
  const [initialActivity] = useState(() => new ActivityStore())
  const activity = useRef(initialActivity)
  const [initialPlan] = useState(() => new PlanStore())
  const plan = useRef(initialPlan)
  const [planSnapshot, setPlanSnapshot] = useState(emptyPlan)
  const [planSession, setPlanSession] = useState(0)
  const [open, setOpen] = useState<readonly Entity[]>([])
  const [notice, setNotice] = useState<Notice>()
  const [end, setEnd] = useState(Date.now)
  const [preferredWindow, setPreferredWindow] = useState(storedWindow)
  const [replayCount, setReplayCount] = useState<number>()
  const buffer = useRef<Event[]>([])
  const incoming = useRef<ReadonlySet<Event>>(new Set())
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const progressTimer = useRef<ReturnType<typeof setTimeout>>()
  const replayReceived = useRef<number>()
  const inputGeneration = useRef(0)

  const clearBuffer = useCallback(() => {
    clearTimeout(timer.current)
    clearTimeout(progressTimer.current)
    timer.current = undefined
    progressTimer.current = undefined
    replayReceived.current = undefined
    buffer.current = []
  }, [])

  const flush = useCallback((history: boolean) => {
    const buffered = log.current.settings.layout === 'workbench'
      ? buffer.current.filter(({ data }) => !activityType(data.type)) : buffer.current
    const recent = buffered.slice(-maxEvents)
    clearBuffer()
    setPlanSnapshot(plan.current.snapshot)
    const current = log.current
    if (current.rows.length + recent.length > maxEvents) {
      // Trim a block at the cap so steady streams do not rebuild on each eviction.
      const retain = Math.max(0, maxEvents - Math.max(1_000, recent.length))
      log.current = new EventLog(current.settings, [...current.rows.slice(Math.max(0, current.rows.length - retain)), ...recent])
    } else {
      current.add(recent)
    }
    incoming.current = new Set(history ? [] : recent)
    const now = Date.now()
    log.current.model.expire(now)
    setOpen([...log.current.model.open])
    setEnd(now)
    if (history) setReplayCount(undefined)
  }, [clearBuffer])

  const finishReplay = useCallback(() => {
    if (replayReceived.current === undefined || timer.current !== undefined) return
    clearTimeout(progressTimer.current)
    progressTimer.current = undefined
    // Accept the final cursor before projecting the accumulated events.
    timer.current = setTimeout(() => flush(true), 0)
  }, [flush])

  const append = useCallback((batch: Event[], replayDone = false) => {
    plan.current.append(batch)
    activity.current.append(batch)
    for (const event of batch) {
      if (log.current.settings.layout !== 'workbench' || !activityType(event.data.type)) buffer.current.push(event)
    }
    if (buffer.current.length > maxEvents + 1_000) buffer.current = buffer.current.slice(-maxEvents)
    if (replayReceived.current !== undefined) {
      replayReceived.current += batch.length
      if (replayDone) finishReplay()
      else if (batch.length && timer.current === undefined && progressTimer.current === undefined) {
        progressTimer.current = setTimeout(() => {
          progressTimer.current = undefined
          setReplayCount(replayReceived.current)
        }, 500)
      }
    } else if (batch.length && timer.current === undefined) {
      timer.current = setTimeout(() => flush(false), 250)
    }
  }, [finishReplay, flush])

  const reset = useCallback(() => {
    inputGeneration.current++
    clearBuffer()
    log.current = new EventLog(settingsFrom({ layout: defaultLayout }))
    plan.current = new PlanStore()
    activity.current = new ActivityStore()
    setPlanSnapshot(emptyPlan)
    setPlanSession((session) => session + 1)
    incoming.current = new Set()
    setOpen([...log.current.model.open])
    setNotice(undefined)
    setReplayCount(undefined)
    setEnd(Date.now())
  }, [clearBuffer])

  const updateView = useCallback((value: unknown, gap: boolean, replaying?: boolean) => {
    const settings = settingsFrom(value)
    if (gap) {
      activity.current = new ActivityStore()
      clearBuffer()
      incoming.current = new Set()
      setPlanSnapshot(plan.current.snapshot)
      setNotice({ key: 'status.historyGap' })
    }
    if (replaying) {
      clearTimeout(timer.current)
      clearTimeout(progressTimer.current)
      timer.current = undefined
      progressTimer.current = undefined
      replayReceived.current = 0
      setReplayCount(0)
    } else if (gap) {
      setReplayCount(undefined)
    } else if (replaying === false) {
      finishReplay()
    }
    log.current = new EventLog(settings, gap ? [] : log.current.rows.filter(({ data }) =>
      settings.layout !== 'workbench' || !activityType(data.type)))
    const now = Date.now()
    log.current.model.expire(now)
    setOpen([...log.current.model.open])
    setEnd(now)
  }, [clearBuffer, finishReplay])

  const displayDemo = useCallback((text: string, source: string, sample = false) => {
    const now = Date.now()
    const settings = settingsFrom(workbenchDemo ? (sample ? workbenchDemoView : { layout: 'workbench' }) : sample ? demoView : {})
    const parsed = sample && workbenchDemo ? { events: [...workbenchDemoEvents(now), ...planDemoEvents(now)], skipped: 0 } : jsonl(text)
    // A blank or wholly invalid file must not replace the current log.
    if (!parsed.events.length) throw new UiError('demo.fileOpenFailed')
    plan.current = new PlanStore()
    activity.current = new ActivityStore()
    plan.current.append(parsed.events)
    setPlanSnapshot(plan.current.snapshot)
    setPlanSession((session) => session + 1)
    activity.current.append(parsed.events)
    const rows = parsed.events.filter(({ data }) => settings.layout !== 'workbench' || !activityType(data.type)).slice(-maxEvents)
    let end = rows.reduce((latest, event) => Math.max(latest, eventTime(event, settings)), 0) || now
    if (sample && !workbenchDemo) {
      // Keep the bundled example relative to the time it was opened.
      for (const row of rows) {
        row.at += now - end
        row.data.timestamp = new Date(row.at).toISOString()
      }
    }
    if (sample) end = now
    log.current = new EventLog(settings, rows)
    log.current.model.expire(end)
    incoming.current = new Set(rows)
    setOpen([...log.current.model.open])
    setEnd(end)
    setNotice({ source, skipped: parsed.skipped, sample })
  }, [workbenchDemo])

  const cancelInput = useCallback(() => { inputGeneration.current++ }, [])

  useEffect(() => {
    if (!demo) return
    const generation = ++inputGeneration.current
    if (workbenchDemo) {
      displayDemo('', '', true)
      return cancelInput
    }
    void Promise.all([import('../sample.jsonl?raw'), import('../changes.jsonl?raw')]).then(([sample, changes]) => {
      if (generation === inputGeneration.current) displayDemo(`${sample.default}\n${changes.default}`, '', true)
    }).catch((error: unknown) => {
      if (generation === inputGeneration.current) setNotice({ key: errorKey(error, 'demo.fileOpenFailed') })
    })
    return cancelInput
  }, [demo, workbenchDemo, displayDemo, cancelInput])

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
      if (generation === inputGeneration.current) displayDemo(content, file.name)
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
    frame: { activity: activity.current, start, end, visible: series.between(start, end), series, model, settings, incoming: incoming.current, open },
    plan: planSnapshot, planSession, windowMs, setWindowMs, hasEvents, notice, replayCount, loadFile, reset, append, updateView, finishReplay,
  }
}
