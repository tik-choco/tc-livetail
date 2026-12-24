import { useState } from 'preact/hooks'
import { useT } from '../../lib/i18n'
import { Icon } from '../Icon'
import { kindIcon, type ScheduleFormats } from './format'
import { anchorOf, Popover, type Anchor } from './Popover'
import type { Operation, Proposal } from './record'

export function Proposals({ proposals, format, can, busy, act }: {
  proposals: readonly Proposal[]; format: ScheduleFormats; can: (op: Operation['op']) => boolean; busy: boolean
  act: (action: Operation) => void
}) {
  const t = useT()
  const [evidence, setEvidence] = useState<{ id: string; anchor: Anchor }>()
  const shown = proposals.find(({ id }) => id === evidence?.id)
  if (!proposals.length) return <p class="sc-empty"><Icon name="end" />{t('schedule.noProposals')}</p>
  return <>
    <ul class="sc-list">{proposals.map((proposal) => {
      const { id, kind, name, reason, total, series, events } = proposal
      const stop = 'stop' in proposal
      const button = (op: 'accept' | 'dismiss') => ({
        type: 'button' as const, disabled: !can(op), 'aria-disabled': busy || undefined,
        onClick: () => { if (!busy) act({ op, id } as Operation) },
      })
      return <li key={id} class="sc-proposal" data-kind={kind}>
        <span class="sc-icon"><Icon name={kindIcon[kind]} size={20} /></span>
        <div class="sc-proposal-text">
          <h3>{name}</h3>
          <p><i class="wb-dot" />{reason}</p>
          <small>{stop ? t('schedule.saves')
            : `${format.frequency(proposal.frequency)} · ${t('schedule.until', { stage: format.stage(proposal.goal, kind) })}`}</small>
        </div>
        <button type="button" class="sc-evidence" title={t('schedule.evidence')} aria-label={`${t('schedule.evidence')} · ${total}`}
          aria-haspopup="dialog" aria-expanded={shown?.id === id} disabled={!events?.length}
          onClick={({ currentTarget }) => setEvidence({ id, anchor: anchorOf(currentTarget) })}>
          <span class="sc-bars" data-muted={stop || undefined}>{series.map((count, index) =>
            <i key={index} data-zero={!count || undefined} style={{ height: `${count ? 8 + Math.min(count, 2) * 10 : 3}px` }} />)}</span>
          {total}
        </button>
        <div class="sc-actions">
          <button {...button('accept')} class="wb-approve">{t(stop ? 'schedule.stop' : 'schedule.add')}</button>
          <button {...button('dismiss')} class="sc-square" title={t('schedule.dismiss')} aria-label={`${t('schedule.dismiss')} · ${name}`}><Icon name="close" /></button>
        </div>
      </li>
    })}</ul>
    {evidence && shown && <Popover anchor={evidence.anchor} label={t('schedule.evidence')} close={() => setEvidence(undefined)}>
      <ul class="sc-events">{shown.events?.map(({ at, text }, index) =>
        <li key={index}><time dateTime={at}>{format.at(Date.parse(at))}</time><span>{text}</span></li>)}</ul>
    </Popover>}
  </>
}
