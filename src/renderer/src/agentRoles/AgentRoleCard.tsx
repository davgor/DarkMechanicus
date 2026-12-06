import { useId, type ReactNode } from 'react'
import { classNames } from '../components/classNames'
import type { AgentRoleInfo } from './agentRoles'
import { LexmechanicArt } from './LexmechanicArt'
import { MagosArt } from './MagosArt'

interface AgentRoleCardProps {
  info: AgentRoleInfo
  checked: boolean
  /** In the tab order: the checked card, or the first one while none is. */
  focusable: boolean
  /** Why this role cannot start now; the card shows it and never chooses. */
  disabledReason?: string
  /** The hover lift; off when the person prefers reduced motion. */
  motion: boolean
  radioRef(element: HTMLDivElement | null): void
  onClick(): void
}
interface AgentRoleCardViewProps {
  illustration: ReactNode
  dataRole?: string
  name: string
  roleLine: string
  facts: readonly string[]
  checked: boolean
  /** In the tab order: the checked card, or the first one while none is. */
  focusable: boolean
  /** Why this card is not selectable; the card shows it and disables interaction. */
  disabledReason?: string
  /** The hover lift; off when the person prefers reduced motion. */
  motion: boolean
  radioRef(element: HTMLDivElement | null): void
  onClick(): void
}

/** The role-independent card presentation shared by production role cards and labelled component previews. */
export function AgentRoleCardView(props: AgentRoleCardViewProps): JSX.Element {
  const { illustration, dataRole, name, roleLine, facts, checked, focusable, disabledReason, motion, radioRef, onClick } = props
  const id = useId()
  const disabled = disabledReason !== undefined
  const described = [`${id}-role`, `${id}-facts`, disabled && `${id}-reason`].filter(Boolean).join(' ')
  return (
    <div
      className={classNames('arc glass', checked && 'arc-checked', disabled && 'arc-disabled', motion && 'arc-motion')}
      data-role={dataRole}
      onClick={disabled ? undefined : onClick}
    >
      <div className="arc-art">{illustration}</div>
      <div
        ref={radioRef}
        role="radio"
        className="arc-radio"
        aria-checked={checked}
        aria-disabled={disabled || undefined}
        aria-labelledby={`${id}-name`}
        aria-describedby={described}
        tabIndex={focusable ? 0 : -1}
      >
        <span className="arc-name" id={`${id}-name`}>{name}</span>
        <span className="arc-role" id={`${id}-role`}>{roleLine}</span>
      </div>
      <ul className="arc-facts" id={`${id}-facts`}>
        {facts.map((fact) => <li key={fact}>{fact}</li>)}
      </ul>
      {disabled ? <p className="arc-reason" id={`${id}-reason`}>{disabledReason}</p> : null}
    </div>
  )
}

/** Production picker adapter: grants remain limited to AgentRoleInfo while its visuals use the generic card view. */
export function AgentRoleCard(props: AgentRoleCardProps): JSX.Element {
  const { info, ...card } = props
  return (
    <AgentRoleCardView
      {...card}
      dataRole={info.role}
      name={info.name}
      roleLine={info.roleLine}
      facts={info.facts}
      illustration={info.role === 'orchestrator' ? <MagosArt /> : <LexmechanicArt />}
    />
  )
}
