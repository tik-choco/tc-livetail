import type { HistoryStatus } from '../hooks/useActivityHistory'
import { useT } from '../lib/i18n'

export function HistoryNotice({ status }: { status?: HistoryStatus }) {
  const t = useT()
  if (status) return <small role="status" class="wb-history-status">{t(status === 'loading' ? 'status.loadingActivity' : 'status.activityFailed')}</small>
}
