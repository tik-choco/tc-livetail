import type { ActivityHistory } from '../hooks/useActivityHistory'
import type { AttachmentLimits, SendRequest } from '../attachments'
import type { Theme } from '../hooks/useTheme'
import type { ActivityStore } from './activity'
import type { Task, WorkbenchFrame } from './data'
import type { RequestAccess } from './Requests'

export type ScreenProps = {
  frame: WorkbenchFrame
  history?: ActivityHistory
  activity: ActivityStore
  tasks: ReadonlyMap<string, Task>
  now: number
  theme: Theme
  access: RequestAccess
  send: SendRequest
  attachments?: AttachmentLimits
  openChat: (target?: { task?: string; repo?: string }) => void
  showTask: (runId: string) => void
  preview: boolean
  repo?: string
  /** Place for the screen's own menu in the header. */
  toolbar?: HTMLElement | null
}
