import { useMemo } from 'preact/hooks'
import { useLocale, useT } from '../../lib/i18n'
import { LOCALE_TAGS } from '../../lib/i18n/types'
import type { IconName } from '../Icon'
import type { Frequency, Kind, Stage } from './record'
import { clock, weekdays } from './time'

export const kindIcon: Record<Kind, IconName> = {
  pr: 'pullRequest', bug: 'bug', deps: 'build', docs: 'report', test: 'test', refactor: 'refactor', other: 'schedule',
}

export function useScheduleFormats(now: number, timeZone: string) {
  const t = useT()
  const { locale } = useLocale()
  return useMemo(() => {
    const tag = LOCALE_TAGS[locale]
    const names = weekdays(tag)
    const words = { today: t('schedule.today'), tomorrow: t('schedule.tomorrow'), yesterday: t('schedule.yesterday') }
    return {
      weekdays: names, weekdaysLong: weekdays(tag, 'long'),
      frequency({ every: n, unit, time = '', days = [] }: Frequency) {
        if (unit === 'hour') return n === 1 ? t('schedule.hourly') : t('schedule.hours', { n })
        if (unit === 'day') return n === 1 ? t('schedule.daily', { time }) : t('schedule.days', { n, time })
        const list = [...days].sort().map(day => names[day - 1]).join(t('schedule.daySeparator'))
        return n === 1 ? t('schedule.weekly', { days: list, time }) : t('schedule.weeks', { n, days: list, time })
      },
      at(value: number, hourly = false) {
        const { name, time, days } = clock(value, now, timeZone, tag, words)
        return hourly && days === 0 ? time : `${name} ${time}`
      },
      stage(stage: Stage, kind: Kind) {
        return t(stage === 'review' && kind !== 'pr' ? 'schedule.research' : `schedule.stage_${stage}`)
      },
    }
  }, [now, timeZone, locale, t])
}
export type ScheduleFormats = ReturnType<typeof useScheduleFormats>
