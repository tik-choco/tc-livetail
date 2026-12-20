import { memo } from 'preact/compat'
import { useMemo, useState } from 'preact/hooks'
import type { PanelFrame } from './Dashboard'
import type { Entity, IndexedEvent } from '../entities'
import { useFormats, useLocale, useT } from '../lib/i18n'
import { collectLinks } from '../links'
import { eventValue, valueLabel, type Settings } from '../view'
import { ActorChip, EntityFlags, outcomeName, Pagination, stageName, usePagination } from '../panels/shared'
import { Dialog } from './Dialog'
import { JsonText, Value } from './Value'

const EventItem = memo(function EventItem({ item, settings, fields }: {
  item: IndexedEvent
  settings: Settings
  fields: readonly string[]
}) {
  const t = useT()
  const { dateTime } = useFormats()
  const [raw, showRaw] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'detail.copied' | 'detail.copyFailed'>()
  const { event, at } = item
  const type = valueLabel(eventValue(event, 'type', settings)) ?? t('panels.unspecified')
  const file = valueLabel(event.data._file) ?? valueLabel(event.data.file)
  return <li class="detail-event">
    <div class="detail-event-heading">
      <Value className="type" value={type} />
      <time dateTime={new Date(at).toISOString()}>{dateTime.format(at)}</time>
      {file && <span>{t('detail.file')} <Value value={file} /></span>}
    </div>
    <dl class="detail-event-fields">{fields.map((field) => {
      const value = valueLabel(eventValue(event, field, settings))
      return value === undefined ? null : <div key={field}><dt>{field}</dt><dd><Value value={value} /></dd></div>
    })}</dl>
    <details onToggle={(event) => {
      showRaw(event.currentTarget.open)
      setCopyStatus(undefined)
    }}>
      <summary>{t('detail.rawJson')}</summary>
      {raw && <>
        <button type="button" class="entity-trigger" onClick={async () => {
          try {
            await navigator.clipboard.writeText(JSON.stringify(event.data, null, 2))
            setCopyStatus('detail.copied')
          } catch {
            setCopyStatus('detail.copyFailed')
          }
        }}>{t('detail.copyJson')}</button>
        <span class="muted" role="status">{copyStatus && t(copyStatus)}</span>
        <pre><JsonText text={JSON.stringify(event.data, null, 2)} /></pre>
      </>}
    </details>
  </li>
})

function DetailContent({ entity, frame }: { entity: Entity; frame: PanelFrame }) {
  const { model, settings, end } = frame
  const t = useT()
  const { locale } = useLocale()
  const { compact, dateTime, duration, number } = useFormats()
  const config = settings.entity
  const fields = config.detailFields ?? config.fields
  const eventFields = useMemo(() => [...new Set([
    ...config.id, config.label, ...config.fields, ...fields, ...config.actor, ...config.measures.values(),
    ...[...config.flags.values()].flatMap(({ filter }) => [...filter.keys()]),
  ])].filter((field) => !['type', 'file', '_file', settings.time].includes(field)), [config, fields, settings.time])
  const events = model.entityEvents(entity)
  const eventCount = events.length
  // The index appends in place between merges and replays.
  const links = useMemo(() => collectLinks(events.slice(0, eventCount).map(({ event }) => event.data)), [events, eventCount])
  const pagination = usePagination(eventCount)
  const status = entity.closed ? outcomeName(entity.closed.outcome, t)
    : entity.current ? stageName(config, entity.current.stage, t, locale) : t('panels.unspecified')
  return <div class="detail-content">
    <div class="detail-meta">
      <Value className="type" value={status} />
      <ActorChip entity={entity} settings={config} />
      <EntityFlags entity={entity} settings={config} />
    </div>
    <section>
      <h3>{t('detail.summary')}</h3>
      <dl class="detail-fields">
        {fields.map((field) => <div key={field}><dt>{field}</dt><dd><Value value={entity.fields.get(field)} /></dd></div>)}
        {[...config.measures.keys()].map((measure) => <div key={`measure-${measure}`}><dt>{measure}</dt>
          <dd>{compact.format(entity.measures.get(measure) ?? 0)}</dd></div>)}
      </dl>
      <h4>{t('detail.aliases')}</h4>
      <dl class="detail-fields">{[...model.entityAliases(entity)].map(({ field, id }) => <div key={JSON.stringify([field, id])}>
        <dt>{field}</dt><dd><Value value={String(id)} /></dd>
      </div>)}</dl>
    </section>
    {entity.visits.length > 0 && <section>
      <h3>{t('detail.visits')}</h3>
      <ol class="detail-visits">{entity.visits.map(({ stage, start, end: finished }, index) =>
        <li key={index}><strong><Value value={stageName(config, stage, t, locale)} /></strong>
          <time dateTime={new Date(start).toISOString()}>{dateTime.format(start)}</time><span aria-hidden="true"> → </span>
          {finished === undefined ? t('panels.now') : <time dateTime={new Date(finished).toISOString()}>{dateTime.format(finished)}</time>}
          <span class="detail-duration">{duration((finished ?? end) - start)}</span>
        </li>,
      )}</ol>
    </section>}
    <section>
      <h3>{t('detail.links')}</h3>
      {links.length ? <ul class="detail-links">{links.map((link) => <li key={link}><Value value={link} /></li>)}</ul>
        : <p>{t('detail.noLinks')}</p>}
    </section>
    <section>
      <h3>{t('detail.events', { count: number.format(eventCount) })}</h3>
      <ol class="detail-events" start={pagination.offset + 1}>
        {events.slice(pagination.offset, pagination.until).map((item) => <EventItem key={item.order} item={item} settings={settings} fields={eventFields} />)}
      </ol>
      <Pagination {...pagination} />
    </section>
  </div>
}

export function EntityDetail({ entity, frame, close, restoreFocus }: {
  entity?: Entity
  frame: PanelFrame
  close: () => void
  restoreFocus: () => void
}) {
  const t = useT()
  return <Dialog id="entity-detail" className="entity-drawer" open={!!entity} title={t('detail.summary')}
    heading={entity && <Value value={entity.label ?? entity.id} />} close={close} restoreFocus={restoreFocus}>
    {entity && <DetailContent key={entity.key} entity={entity} frame={frame} />}
  </Dialog>
}
