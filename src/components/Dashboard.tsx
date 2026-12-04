import type { ComponentType } from 'preact'
import type { PanelFrame } from '../view'

const panels = Object.entries(import.meta.glob<ComponentType<PanelFrame>>('../panels/*.tsx', { eager: true, import: 'default' }))

// Keep the existing dashboard order. New panel files appear after the built-in panels.
const order = ['activity', 'by-type', 'in-progress', 'duration', 'failures', 'latest']
function position(path: string) {
  const index = order.findIndex((name) => path.endsWith(`/${name}.tsx`))
  return index === -1 ? order.length : index
}
panels.sort(([a], [b]) => position(a) - position(b))

export function Dashboard(frame: PanelFrame) {
  return <div id="panels" class="panels">
    {panels.map(([path, Panel]) => <Panel key={path} {...frame} />)}
  </div>
}
