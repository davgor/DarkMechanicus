/**
 * The "Usage" section: a period's tokens or estimated dollars by day, folder, epic and model, and the plan allowance
 * meters. It reads on open, when the period changes and when main says something changed, never on a timer; switching
 * the unit only shows the same summary differently. What the figures mean is worked out in `usageView.ts`.
 */
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { UsageAmount, UsageEpic, UsageFolder, UsageSummary, UsageSummaryRequest } from '../../../shared/desktop/usage'
import { CommandError } from '../api/dm'
import { useToasts } from '../app/toasts'
import { Button } from '../components/Button'
import { useAppearance } from './appearance'
import { UsageAllowances } from './UsageAllowances'
import { useUsageRead } from './useUsageRead'
import { UsageFailure } from './UsageFailure'
import {
  amountText,
  categoryRows,
  coverageText,
  dayRows,
  largestFirst,
  modelName,
  openableFolder,
  rangeText,
  totalNote,
  unavailableHostsText,
  type UsageUnit
} from './usageView'

export interface UsageSettingsProps {
  /** Opens an epic's workspace in its tracked folder. */
  onOpenEpic(folder: string, epicId: string): void
}

type Period = UsageSummaryRequest['period']

const PERIODS: readonly { value: Period; label: string }[] = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' }
]

const UNITS: readonly { value: UsageUnit; label: string }[] = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'usd', label: 'Estimated $' }
]

const readAllowances = () => window.dm.usage.allowances()

export function UsageSettings({ onOpenEpic }: UsageSettingsProps): JSX.Element {
  const [period, setPeriod] = useState<Period>('7d')
  const { unit, chooseUnit } = useUsageUnit()
  const readSummary = useCallback(() => window.dm.usage.summary({ period }), [period])
  const summary = useUsageRead(readSummary)
  const allowances = useUsageRead(readAllowances)
  const controls = useRef<HTMLDivElement>(null)
  const { run: runSummary } = summary
  const { run: runAllowances } = allowances
  useEffect(
    () =>
      window.dm.usage.onChanged(() => {
        void runSummary(readSummary)
        void runAllowances(readAllowances)
      }),
    [readSummary, runSummary, runAllowances]
  )
  return (
    <div className="usage-settings">
      <Controls controls={controls} period={period} setPeriod={setPeriod} unit={unit} chooseUnit={chooseUnit} />
      {summary.error === null ? null : (
        <UsageFailure
          what="usage"
          message={summary.error}
          keeps={summary.data === null ? null : rangeText(summary.data)}
          reading={summary.reading}
          retry={summary.retry}
          controls={controls}
        />
      )}
      {summary.data === null ? (
        summary.error === null && <p className="settings-empty">Loading…</p>
      ) : (
        <div className="usage-summary" aria-busy={summary.reading}>
          <Summary summary={summary.data} unit={unit} onOpenEpic={onOpenEpic} />
        </div>
      )}
      <UsageAllowances read={allowances} />
    </div>
  )
}

/** The saved unit, and its save through the Appearance settings; the unit cannot be chosen until those are read. */
function useUsageUnit(): { unit: UsageUnit; chooseUnit: ((unit: UsageUnit) => void) | null } {
  const { load, save } = useAppearance()
  const toasts = useToasts()
  if (load.kind !== 'loaded') return { unit: 'usd', chooseUnit: null }
  const { settings } = load
  const choose = async (usageUnit: UsageUnit): Promise<void> => {
    try {
      const result = await save({ ...settings, usageUnit })
      if (!result.ok) toasts.reportError(new CommandError(result.error))
    } catch (error) {
      toasts.reportError(error)
    }
  }
  return { unit: settings.usageUnit, chooseUnit: (unit) => void choose(unit) }
}

interface ControlsProps {
  controls: RefObject<HTMLDivElement>
  period: Period
  setPeriod(period: Period): void
  unit: UsageUnit
  chooseUnit: ((unit: UsageUnit) => void) | null
}

function Controls({ controls, period, setPeriod, unit, chooseUnit }: ControlsProps): JSX.Element {
  const id = useId()
  return (
    <div ref={controls} className="usage-controls">
      <label className="usage-period">
        Period
        <select value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
          {PERIODS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="usage-units" role="radiogroup" aria-label="Show usage in">
        {UNITS.map(({ value, label }) => (
          <label key={value} className="usage-unit">
            <input
              type="radio"
              className="sr-only"
              name={`${id}-unit`}
              checked={unit === value}
              disabled={chooseUnit === null}
              onChange={() => chooseUnit?.(value)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </div>
  )
}

interface SummaryProps extends UsageSettingsProps {
  summary: UsageSummary
  unit: UsageUnit
}

function Summary({ summary, unit, onOpenEpic }: SummaryProps): JSX.Element {
  const unavailable = unavailableHostsText(summary.unavailableHosts)
  return (
    <>
      {summary.total.records === 0 ? (
        <p className="settings-empty">No usage recorded for {rangeText(summary)}. Turns in Claude, Codex and Skitarii (OMP) chats appear here.</p>
      ) : (
        <>
          <Total summary={summary} unit={unit} />
          <Days summary={summary} unit={unit} />
          <Folders folders={summary.byFolder} unit={unit} onOpenEpic={onOpenEpic} />
          <Models models={summary.byModel} unit={unit} />
        </>
      )}
      {unavailable === null ? null : <p className="usage-note">{unavailable}</p>}
    </>
  )
}

function Total({ summary, unit }: Omit<SummaryProps, 'onOpenEpic'>): JSX.Element {
  const id = useId()
  return (
    <section className="usage-panel" aria-labelledby={id}>
      <h3 id={id} className="usage-heading">
        Total, {rangeText(summary)}
      </h3>
      <p className="usage-total">{amountText(summary.total, unit)}</p>
      <p className="usage-note">{totalNote(summary.total, unit)}</p>
      <div role="group" aria-label="Tokens by category">
        <dl className="usage-categories">
          {categoryRows(summary.total).map(({ label, value, note }) => (
            <div key={label}>
              <dt>{label} tokens</dt>
              <dd>
                {value}
                {note === null ? null : <span className="usage-note"> {note}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="usage-note">Agents count these differently (cached input can be part of input), so they are not added up.</p>
    </section>
  )
}

function Days({ summary, unit }: Omit<SummaryProps, 'onOpenEpic'>): JSX.Element {
  const id = useId()
  const rows = dayRows(summary, unit)
  return (
    <section className="usage-panel" aria-labelledby={id}>
      <h3 id={id} className="usage-heading">
        By day
      </h3>
      <div className="usage-bars" aria-hidden="true">
        {rows.map(({ day, label, value, percent }) => (
          <div key={day} className="usage-day" title={`${label}: ${value}`}>
            <div className="usage-bar" style={{ height: `${percent}%` }} />
          </div>
        ))}
      </div>
      <div className="usage-axis" aria-hidden="true">
        <span>{rows[0]?.label}</span>
        <span>{rows.at(-1)?.label}</span>
      </div>
      <details className="usage-details">
        <summary>Daily values</summary>
        <table className="usage-table" aria-label="Daily values">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">{unit === 'usd' ? 'Estimated $' : 'Tokens'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ day, label, value, note }) => (
              <tr key={day}>
                <th scope="row">{label}</th>
                <td>
                  {value}
                  {note === null ? null : <span className="usage-note"> {note}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  )
}

/** An amount at the end of a row, with what it leaves out. */
function Amount({ amount, unit }: { amount: UsageAmount; unit: UsageUnit }): JSX.Element {
  const coverage = coverageText(amount, unit)
  return (
    <span className="usage-amount">
      {amountText(amount, unit)}
      {coverage === null ? null : <span className="usage-note"> {coverage}</span>}
    </span>
  )
}

interface FoldersProps extends UsageSettingsProps {
  folders: readonly UsageFolder[]
  unit: UsageUnit
}

function Folders({ folders, unit, onOpenEpic }: FoldersProps): JSX.Element {
  const id = useId()
  return (
    <section className="usage-panel" aria-labelledby={id}>
      <h3 id={id} className="usage-heading">
        Where it went
      </h3>
      <ul className="usage-list">
        {largestFirst(folders, unit).map((folder) => (
          <li key={folder.folder ?? ''}>
            <details className="usage-details usage-folder">
              <summary title={folder.folder ?? undefined}>
                <span className="usage-name">{folder.name}</span> <Amount amount={folder.amount} unit={unit} />
              </summary>
              <ul className="usage-list usage-epics" aria-label={`Epics in ${folder.name}`}>
                {largestFirst(folder.byEpic, unit).map((epic) => (
                  <li key={epic.epicId ?? ''} className="usage-row">
                    <EpicName epic={epic} folder={openableFolder(folder)} onOpenEpic={onOpenEpic} />
                    <Amount amount={epic.amount} unit={unit} />
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The epic's title, a link where there is a workspace to open. */
function EpicName({ epic, folder, onOpenEpic }: UsageSettingsProps & { epic: UsageEpic; folder: string | null }): JSX.Element {
  const { epicId, title } = epic
  if (epicId === null || folder === null) return <span className="usage-name">{title}</span>
  return (
    <Button variant="ghost" size="sm" className="usage-link" title="Open the epic" onClick={() => onOpenEpic(folder, epicId)}>
      {title}
    </Button>
  )
}

function Models({ models, unit }: { models: UsageSummary['byModel']; unit: UsageUnit }): JSX.Element {
  const id = useId()
  return (
    <section className="usage-panel" aria-labelledby={id}>
      <h3 id={id} className="usage-heading">
        By model
      </h3>
      <ul className="usage-list">
        {largestFirst(models, unit).map((entry) => {
          const { agent, model } = modelName(entry)
          return (
            <li key={JSON.stringify([entry.host, entry.model])} className="usage-row">
              <span className="usage-name">
                {model} <span className="usage-note">{agent}</span>
              </span>
              <Amount amount={entry.amount} unit={unit} />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
