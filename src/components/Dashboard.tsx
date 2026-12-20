import type { ActivityStore } from '../workbench/activity'
import { memo } from 'preact/compat'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { Entity, EntityModel, TimedEvent } from '../entities'
import type { Event } from '../protocol'
import type { EventSeries } from '../event-series'
import type { Settings } from '../view'
import { EntityDetail } from './EntityDetail'
import { entityHash, hashId, parseEntityHash } from '../entity-navigation'
import { useT } from '../lib/i18n'
import { Active } from '../panels/active'
import { Graph } from '../panels/graph'
import { Stages } from '../panels/stages'
import { Timeline } from '../panels/timeline'
import { Rate } from '../panels/rate'
import { Breakdown } from '../panels/breakdown'
import { Outcomes } from '../panels/outcomes'
import { Versions } from '../panels/versions'
import { Kpi } from '../panels/kpi'
import type { InspectEntity } from '../panels/shared'
import Latest from '../panels/latest'

export interface PanelFrame {
  activity?: ActivityStore
  settings: Settings
  model: EntityModel
  open: readonly Entity[]
  start: number
  end: number
  visible: readonly TimedEvent[]
  series: EventSeries<TimedEvent>
  incoming: ReadonlySet<Event>
}

export const Dashboard = memo(function Dashboard({ demoEntity, ...frame }: PanelFrame & { demoEntity?: string }) {
  const t = useT()
  const [target, setTarget] = useState(() => parseEntityHash(location.hash))
  const trigger = useRef<HTMLElement>()
  useEffect(() => {
    const update = () => setTarget(parseEntityHash(location.hash))
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const model = frame.model
  const inspect = useCallback<InspectEntity>((entity, element) => {
    trigger.current = element
    element.focus({ preventScroll: true })
    const id = hashId(entity.id)
    const key = model.findEntity(id) === entity ? undefined : entity.key
    history.pushState(history.state, '', entityHash(id, key))
    setTarget({ id, key })
  }, [model])
  const restoreFocus = useCallback(() => {
    if (trigger.current?.isConnected && !trigger.current.closest('[inert]')) {
      trigger.current.focus({ preventScroll: true })
    } else if (document.activeElement === document.body || document.activeElement?.closest('#entity-detail')) {
      document.querySelector<HTMLElement>('#dashboard h1')?.focus({ preventScroll: true })
    }
    trigger.current = undefined
  }, [])
  const close = useCallback(() => {
    history.replaceState(history.state, '', location.pathname + location.search)
    setTarget(undefined)
  }, [])
  const entity = target && model.findEntity(target.id, target.key)
  return <>
    {demoEntity && <p class="demo-detail"><a href={entityHash(demoEntity)}>{t('demo.inspectSample')}</a></p>}
    <div id="panels" class="panels">
      {frame.settings.panels.map((spec, index) => {
        const key = `${spec.kind}-${index}`
        switch (spec.kind) {
          case 'active': return <Active key={key} frame={frame} spec={spec} inspect={inspect} />
          case 'graph': return <Graph key={key} frame={frame} spec={spec} inspect={inspect} />
          case 'stages': return <Stages key={key} frame={frame} spec={spec} />
          case 'timeline': return <Timeline key={key} frame={frame} spec={spec} inspect={inspect} />
          case 'rate': return <Rate key={key} frame={frame} spec={spec} />
          case 'breakdown': return <Breakdown key={key} frame={frame} spec={spec} />
          case 'outcomes': return <Outcomes key={key} frame={frame} spec={spec} inspect={inspect} />
          case 'versions': return <Versions key={key} frame={frame} spec={spec} inspect={inspect} />
          case 'latest': return <Latest key={key} frame={frame} spec={spec} inspect={inspect} />
          case 'kpi': return <Kpi key={key} frame={frame} spec={spec} />
        }
      })}
    </div>
    <EntityDetail entity={entity} frame={frame} close={close} restoreFocus={restoreFocus} />
  </>
})
