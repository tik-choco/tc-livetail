import { memo } from 'preact/compat'
import type { Entity, EntityModel, TimedEvent } from '../entities'
import type { Event } from '../protocol'
import type { EventSeries } from '../event-series'
import type { Settings } from '../view'
import { Active } from '../panels/active'
import { Stages } from '../panels/stages'
import { Timeline } from '../panels/timeline'
import { Rate } from '../panels/rate'
import { Breakdown } from '../panels/breakdown'
import { Outcomes } from '../panels/outcomes'
import { Versions } from '../panels/versions'
import Latest from '../panels/latest'

export interface PanelFrame {
  settings: Settings
  model: EntityModel
  open: readonly Entity[]
  start: number
  end: number
  visible: readonly TimedEvent[]
  series: EventSeries<TimedEvent>
  incoming: ReadonlySet<Event>
}

export const Dashboard = memo(function Dashboard(frame: PanelFrame) {
  return <div id="panels" class="panels">
    {frame.settings.panels.map((spec, index) => {
      const key = `${spec.kind}-${index}`
      switch (spec.kind) {
        case 'active': return <Active key={key} frame={frame} spec={spec} />
        case 'stages': return <Stages key={key} frame={frame} spec={spec} />
        case 'timeline': return <Timeline key={key} frame={frame} spec={spec} />
        case 'rate': return <Rate key={key} frame={frame} spec={spec} />
        case 'breakdown': return <Breakdown key={key} frame={frame} spec={spec} />
        case 'outcomes': return <Outcomes key={key} frame={frame} spec={spec} />
        case 'versions': return <Versions key={key} frame={frame} spec={spec} />
        case 'latest': return <Latest key={key} frame={frame} spec={spec} />
      }
    })}
  </div>
})
