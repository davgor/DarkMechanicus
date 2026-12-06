import { useId } from 'react'
import { classNames } from '../components/classNames'
import type { AgentRoleInfo } from './agentRoles'
import { ArtisArt } from './ArtisArt'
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
const ART = { orchestrator: MagosArt, planner: LexmechanicArt, artist: ArtisArt }

export function AgentRoleCard({ info, checked, focusable, disabledReason, motion, radioRef, onClick }: AgentRoleCardProps): JSX.Element {
  const { role, name, roleLine, facts } = info
  const Illustration = ART[role]
  const id = useId()
  const disabled = disabledReason !== undefined
  const described = [`${id}-role`, `${id}-facts`, disabled && `${id}-reason`].filter(Boolean).join(' ')
  return (
    <div
      className={classNames('arc glass', checked && 'arc-checked', disabled && 'arc-disabled', motion && 'arc-motion')}
      data-role={role}
      onClick={disabled ? undefined : onClick}
    >
      <div className="arc-art"><Illustration /></div>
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
