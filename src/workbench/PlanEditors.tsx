import { useRef, useState } from 'preact/hooks'
import type { ComponentChildren, JSX } from 'preact'
import { useFormats, useT } from '../lib/i18n'
import { Icon, type IconName } from './Icon'
import { epicStatuses, krProgress, objectiveProgress, planLimits, quarterKey, type Epic, type EpicFields, type Kr, type KrFields, type Objective, type PlanCommand } from './plan'
import type { usePlanActions } from './usePlanActions'

export type PlanActions = ReturnType<typeof usePlanActions>

export function PlanButton({ icon, label, caption, ...props }: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; caption?: string }) {
  return <button type="button" title={label} aria-label={label} {...props}><Icon name={icon} />{caption}</button>
}

export function ObjectiveSelect({ objectives, ...props }: JSX.SelectHTMLAttributes<HTMLSelectElement> & { objectives: readonly Objective[] }) {
  const t = useT()
  return <select {...props} aria-label={t('plan.objective')}>
    <option value="">{t('plan.noObjective')}</option>
    {objectives.map(({ id, title }, index) => <option key={id} value={id}>O{index + 1} {title}</option>)}
  </select>
}

export function planId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function changedFields<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries((Object.keys(after) as (keyof T)[])
    .filter((key) => before[key] !== after[key]).map((key) => [key, after[key]])) as Partial<T>
}

export function PlanForm({ children, className, disabled, save, label }: {
  children: ComponentChildren; className?: string; disabled?: boolean
  save: (data: FormData) => void; label?: string
}) {
  const composing = useRef(false)
  return <form class={className} aria-label={label} onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }} onSubmit={(event) => {
      event.preventDefault()
      if (!composing.current && !disabled) save(new FormData(event.currentTarget))
    }}>{children}</form>
}

const input = (data: FormData, name: string) => String(data.get(name) ?? '').trim()
const decimal = (data: FormData, name: string) => input(data, name) ? Number(input(data, name)) : NaN

export function EpicEditor({ epic, objectives, start, full, actions, close }: {
  epic?: Epic; objectives: readonly Objective[]; start: number; full: boolean; actions: PlanActions; close?: () => void
}) {
  const t = useT()
  const [id, setId] = useState(() => epic?.id ?? planId())
  const [version, setVersion] = useState(0)
  const [error, setError] = useState(false)
  const disabled = !!actions.reason || actions.sending || (!epic && full)
  return <PlanForm key={version} className="plan-epic-form" disabled={disabled} label={t(epic ? 'plan.editEpic' : 'plan.addEpic')}
    save={(data) => {
      const values: EpicFields = { title: input(data, 'title'), objective: input(data, 'objective'),
        from: input(data, 'from').toUpperCase(), to: input(data, 'to').toUpperCase(),
        status: input(data, 'status') as Epic['status'] }
      setError(values.from > values.to)
      if (values.from > values.to) return
      if (epic) {
        const changes = changedFields<EpicFields>(epic, values)
        if (!Object.keys(changes).length) { close?.(); return }
        void actions.submit({ op: 'editEpic', id, ...changes }).then((ok) => { if (ok) close?.() })
      } else {
        // The form version rotates its DOM fields only after transport acceptance.
        void actions.submit({ op: 'addEpic', id, ...values }).then((ok) => {
          if (ok) {
            setId(planId())
            setVersion((current) => current + 1)
          }
        })
      }
    }}>
    <fieldset disabled={disabled}>
      <input name="title" class="plan-epic-title" required maxLength={planLimits.title * 2}
        aria-label={t('plan.epic')} placeholder={t('plan.epic')} defaultValue={epic?.title} />
      <ObjectiveSelect name="objective" objectives={objectives} defaultValue={epic?.objective ?? objectives[0]?.id ?? ''} />
      <input name="from" aria-label={t('plan.from')} title={t('plan.from')} placeholder={t('plan.from')}
        size={8} required pattern="[0-9]{4}[Qq][1-4]" defaultValue={epic?.from ?? quarterKey(start)} />
      <input name="to" aria-label={t('plan.to')} title={t('plan.to')} placeholder={t('plan.to')}
        size={8} required pattern="[0-9]{4}[Qq][1-4]" defaultValue={epic?.to ?? quarterKey(start)} />
      <select name="status" aria-label={t('plan.status')} defaultValue={epic?.status ?? 'todo'}>
        {epicStatuses.map((status) => <option key={status} value={status}>{t(`plan.${status}`)}</option>)}
      </select>
      <PlanButton class="plan-primary" type="submit" icon={epic ? 'end' : 'plus'} label={t(epic ? 'plan.save' : 'plan.addEpic')}
        caption={epic ? undefined : t('plan.addLabel')} aria-describedby={actions.reason ? 'plan-action-reason' : undefined}
        title={actions.reason ? t(actions.reason) : t(epic ? 'plan.save' : 'plan.addEpic')} />
    </fieldset>
    {!epic && actions.reason && <span class="wb-sr" id="plan-action-reason">{t(actions.reason)}</span>}
    {close && <PlanButton icon="close" label={t('common.close')} onClick={close} />}
    {error && <p class="plan-error" role="alert">{t('plan.quarterOrder')}</p>}
    {full && !epic && <p class="plan-muted">{t('plan.limit', { count: planLimits.epics })}</p>}
  </PlanForm>
}

export function ObjectiveEditor({ objective, actions, close }: { objective?: Objective; actions: PlanActions; close: () => void }) {
  const t = useT()
  const [id] = useState(() => objective?.id ?? planId())
  return <PlanForm className="plan-title-form" disabled={actions.sending || !!actions.reason} save={(data) => {
    const title = input(data, 'title')
    if (objective?.title === title) { close(); return }
    void actions.submit({ op: objective ? 'editObjective' : 'addObjective', id, title }).then((ok) => { if (ok) close() })
  }}>
    <input name="title" required maxLength={planLimits.title * 2} autoFocus aria-label={t('plan.objective')}
      placeholder={t('plan.objective')} defaultValue={objective?.title} readOnly={actions.sending || !!actions.reason} />
    <PlanButton class="plan-primary" type="submit" icon="end" label={t('plan.save')} disabled={actions.sending || !!actions.reason} />
    <PlanButton icon="close" label={t('common.close')} onClick={close} />
  </PlanForm>
}

function KrEditor({ objective, kr, currentOnly, actions, close }: {
  objective: string; kr?: Kr; currentOnly: boolean; actions: PlanActions; close: () => void
}) {
  const t = useT()
  const [id] = useState(() => kr?.id ?? planId())
  const disabled = actions.sending || !!actions.reason
  return <PlanForm className="plan-kr-form" disabled={disabled} label={t(currentOnly ? 'plan.updateCurrent' : kr ? 'plan.editKr' : 'plan.addKr')}
    save={(data) => {
      const current = input(data, 'cur')
      const cur = current === '' ? null : Number(current)
      const values: KrFields = currentOnly && kr ? {
        text: kr.text, base: kr.base, cur, target: kr.target, unit: kr.unit, source: kr.source,
      } : {
        text: input(data, 'text'), base: decimal(data, 'base'), cur,
        target: decimal(data, 'target'), unit: input(data, 'unit'), source: input(data, 'source'),
      }
      const changes = kr && changedFields<KrFields>({ ...kr, cur: kr.cur ?? null }, values)
      if (changes && !Object.keys(changes).length) { close(); return }
      const command: PlanCommand = changes ? { op: 'editKr', objective, id, ...changes } : { op: 'addKr', objective, id, ...values }
      void actions.submit(command).then((ok) => { if (ok) close() })
    }}>
    <fieldset disabled={disabled}>
      {!currentOnly && <label>{t('plan.kr')}<input name="text" required autoFocus defaultValue={kr?.text}
        maxLength={planLimits.text * 2} /></label>}
      <div class="plan-kr-values">
        {(currentOnly ? ['cur'] as const : ['base', 'cur', 'target'] as const).map((field) =>
          <label key={field}>{t(`plan.${field}`)}<input name={field} type="number" step="any" required={field !== 'cur'}
            autoFocus={currentOnly} defaultValue={kr?.[field] ?? (field === 'base' ? 0 : undefined)} /></label>)}
        {!currentOnly && <label>{t('plan.unit')}<input name="unit" defaultValue={kr?.unit} maxLength={planLimits.unit * 2} /></label>}
      </div>
      {!currentOnly && <label>{t('plan.source')}<input name="source" defaultValue={kr?.source} maxLength={planLimits.source * 2} /></label>}
      <PlanButton class="plan-primary" type="submit" icon="end" label={t('plan.save')} />
    </fieldset>
    <PlanButton icon="close" label={t('common.close')} onClick={close} />
  </PlanForm>
}

export function ObjectiveCard({ objective, color, order, actions, remove, taskCount, discuss, updated }: {
  objective: Objective; color: number; order: number; actions: PlanActions; taskCount: number
  remove: (command: PlanCommand, label: string) => void
  discuss?: () => void
  updated?: ReadonlySet<string>
}) {
  const t = useT()
  const { percent, number } = useFormats()
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [krEdit, setKrEdit] = useState<{ key: string; currentOnly: boolean }>()
  const ratio = objectiveProgress(objective)
  const disabled = !!actions.reason || actions.sending
  const waiting = actions.waiting.some((item) => item.key === `objectives:${objective.id}`)
  return <article class="wb-card plan-objective" data-color={color} data-expanded={expanded || undefined} data-updated={!!updated || undefined}>
    <header>
      {ratio !== undefined && <div class="plan-ring wb-mono" role="img" aria-label={t('plan.progress', { percent: percent.format(ratio) })}
        style={{ '--progress': `${ratio * 100}%` }}>
        <span aria-hidden="true">{number.format(Math.round(ratio * 100))}</span>
      </div>}
      <div><small class="plan-objective-order wb-mono">O{order}{updated && <span class="plan-updated">{t('plan.aiUpdated')}</span>}</small><h3 title={objective.title}>{objective.title}</h3>
        {ratio === undefined && <small class="plan-unmeasured">{t('plan.unmeasured')}</small>}
      </div>
    </header>
    {editing && <ObjectiveEditor objective={objective} actions={actions} close={() => setEditing(false)} />}
    <ul>{objective.krs.map((kr) => {
      const value = krProgress(kr)
      return <li key={kr.id} data-updated={updated?.has(kr.id) || undefined}>
        <div class="plan-kr">
          <span class={expanded ? undefined : 'wb-ellipsis'} title={kr.text}>{kr.text}</span>
          {value === undefined ? <span class="plan-unmeasured">{t('plan.unmeasured')}</span> : <>
            <span class="wb-meter" aria-hidden="true"><span style={{ width: `${value * 100}%` }} /></span>
            <span class="wb-mono">{percent.format(Math.round(value * 100) / 100)}</span>
          </>}
        </div>
        {expanded && <>
          <div class="plan-kr-detail">
            <span>{kr.cur == null ? t('plan.unmeasured') : number.format(kr.cur)} / {number.format(kr.target)} {kr.unit} · {t('plan.base')} {number.format(kr.base)}</span>
            {kr.source && <span>{t('plan.source')} · {kr.source}</span>}
            {!actions.reason && <div class="plan-row-actions">
              <button type="button" disabled={disabled || waiting} onClick={() => setKrEdit({ key: kr.id, currentOnly: true })}>{t('plan.updateCurrent')}</button>
              <PlanButton icon="edit" label={t('plan.editKr')} disabled={disabled || waiting}
                onClick={() => setKrEdit({ key: kr.id, currentOnly: false })} />
              <PlanButton icon="trash" label={t('plan.removeKr')} disabled={disabled || waiting}
                onClick={() => remove({ op: 'removeKr', objective: objective.id, id: kr.id }, kr.text)} />
            </div>}
          </div>
          {krEdit?.key === kr.id && <KrEditor key={String(krEdit.currentOnly)} objective={objective.id} kr={kr}
            currentOnly={krEdit.currentOnly} actions={actions} close={() => setKrEdit(undefined)} />}
        </>}
      </li>
    })}</ul>
    {krEdit?.key === '' && <KrEditor objective={objective.id} actions={actions} currentOnly={false} close={() => setKrEdit(undefined)} />}
    <footer class="plan-row-actions">
      <small class="wb-mono" title={t('workbench.taskCount', { count: number.format(taskCount) })}><Icon name="checklist" size={12} /> {number.format(taskCount)}</small>
      {expanded && !actions.reason && <>
        <PlanButton icon="edit" label={t('plan.editObjective')} disabled={disabled || waiting} onClick={() => setEditing(!editing)} />
        <PlanButton icon="trash" label={t('plan.removeObjective')} disabled={disabled || waiting}
          onClick={() => remove({ op: 'removeObjective', id: objective.id }, objective.title)} />
      </>}
      <span class="plan-spacer" />
      {discuss && expanded && <button type="button" onClick={discuss}>{t('plan.discussThis')}</button>}
      <PlanButton icon="plus" label={objective.krs.length >= planLimits.krs ? t('plan.limit', { count: planLimits.krs }) : t('plan.addKr')}
        disabled={disabled || waiting || objective.krs.length >= planLimits.krs} onClick={() => setKrEdit({ key: '', currentOnly: false })} />
      <PlanButton class="plan-expand" icon="chevron" label={t(expanded ? 'common.close' : 'plan.details')}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)} />
    </footer>
  </article>
}
