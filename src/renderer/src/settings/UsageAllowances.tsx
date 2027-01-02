import { useId, useRef, useState } from 'react'
import type { AllowanceReading } from '../../../shared/usage/allowance'
import { Button } from '../components/Button'
import { useNow } from '../epic/clock'
import { UsageFailure } from './UsageFailure'
import type { UsageRead } from './useUsageRead'
import { providerCards, type MeterView, type ProviderCard } from './usageView'

const refreshAllowances = () => window.dm.usage.refreshAllowances()

/** The plan allowance meters, one card per provider, and the Refresh that asks the CLI for its report now. */
export function UsageAllowances({ read }: { read: UsageRead<AllowanceReading[]> }): JSX.Element {
  const id = useId()
  const now = useNow()
  const head = useRef<HTMLDivElement>(null)
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    await read.run(refreshAllowances)
    setRefreshing(false)
  }
  return (
    <section className="usage-allowances" aria-labelledby={id}>
      <div ref={head} className="usage-allowances-head">
        <h3 id={id} className="usage-heading">
          Plan allowances
        </h3>
        <Button size="sm" icon="refresh" busy={refreshing} aria-label="Refresh allowances" onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>
      {read.error === null ? null : (
        <UsageFailure
          what="allowances"
          message={read.error}
          keeps={read.data === null ? null : 'the last readings'}
          reading={read.reading}
          retry={read.retry}
          controls={head}
        />
      )}
      {read.data === null ? (
        read.error === null && <p className="settings-empty">Loading…</p>
      ) : (
        <div className="usage-cards">
          {providerCards(read.data, now).map((card) => (
            <Provider key={card.provider} card={card} />
          ))}
        </div>
      )}
    </section>
  )
}

function Provider({ card }: { card: ProviderCard }): JSX.Element {
  const id = useId()
  return (
    <section className="usage-panel" aria-labelledby={id}>
      <h4 id={id} className="usage-provider">
        {card.name}
      </h4>
      {card.reason === null ? null : <p className="usage-note">{card.reason}</p>}
      {card.accounts.map(({ key, account, plan, meters, reason }) => (
        <div key={key} className="usage-account">
          {account === null && plan === null ? null : (
            <p className="usage-note">{[account, plan === null ? null : `Plan: ${plan}`].filter((part) => part !== null).join(' · ')}</p>
          )}
          {reason === null ? null : <p className="usage-note">{reason}</p>}
          {meters.map((meter) => (
            <Meter key={meter.id} meter={meter} />
          ))}
        </div>
      ))}
    </section>
  )
}

/** One window: its number, bar and warnings in text, with the reset shown while it is hovered or focused. */
function Meter({ meter }: { meter: MeterView }): JSX.Element {
  const id = useId()
  const { label, left, level, levelText, ahead, paceText, resetText, ageText } = meter
  const share = `${left}% left`
  return (
    <div
      className="usage-meter"
      role="meter"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={left}
      aria-valuetext={[share, levelText, paceText, ageText].filter((part) => part !== null).join(', ')}
      aria-describedby={`${id}-reset`}
      data-level={level}
      data-pace={ahead === null ? undefined : ahead ? 'ahead' : 'within'}
      data-stale={ageText === null ? undefined : true}
    >
      <div className="usage-meter-line">
        <span className="usage-name">{label}</span>
        <span className="usage-left">{share}</span>
      </div>
      <div className="usage-track">
        <div className="usage-fill" style={{ width: `${left}%` }} />
      </div>
      <div className="usage-meter-line usage-note">
        <span>{[levelText, paceText].filter((part) => part !== null).join(' · ')}</span>
        {ageText === null ? null : <span className="usage-age">{ageText}</span>}
      </div>
      <p id={`${id}-reset`} className="usage-note usage-reset">
        {resetText}
      </p>
    </div>
  )
}
