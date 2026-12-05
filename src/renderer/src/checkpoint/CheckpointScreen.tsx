import '../epic/tones.css'
import './checkpoint.css'
import { useState } from 'react'
import type { PlanBundle } from '../../../shared/domain/bundle'
import type { CheckpointView, FollowUpProposal, PlanView, RunView, SprintReportView } from '../../../shared/domain/views'
import { DesktopLockNote } from '../agentChat/DesktopLockNote'
import { useDesktopLock } from '../agentChat/useDesktopControlOwners'
import { Markdown } from '../markdown/Markdown'
import {
  deliveryNotes,
  gateView,
  reportView,
  type CriterionLine,
  type DeliveryNotes,
  type GateRow,
  type GateView,
  type IncrementSection,
  type NextSprintItem,
  type ReportCheck,
  type ReportRow,
  type ReportSections
} from './gateView'
import { RedraftSection, RefusalAlert } from './RedraftSection'
import { redraftPanel, type RedraftRefusal } from './redraftView'
import { ReportScorecard, type ReportScoreSource } from './ReportScorecard'
import type { ScorecardTarget } from './reportScorecardView'
import { ReportImprovement, type ImprovementProps } from './ReportImprovement'
import { ReportTabs } from './ReportTabs'
import { Retro, type NextSprintActions } from './RetroSections'
import type { CorrectionHost } from './CorrectivePlanner'
import { TicketKey } from './TicketKey'

export interface CheckpointScreenProps {
  checkpoint: CheckpointView
  run: RunView
  /** The plan the run executes (for keys, titles, goals and criteria text). */
  bundle: PlanBundle | null
  /** The epic's draft; when it holds changes they are the redraft this checkpoint approves with the retro. */
  draft: PlanView | null
  now: number
  busy: boolean
  onApprove(reportId: string): void
  /** Approves the report together with the redraft; resolves with what refused it, or null when it went through. */
  onApproveWithRedraft(reportId: string, expectedDraftRevision: number): Promise<RedraftRefusal | null>
  onRetry(ticketId: string): void
  onAutoContinue(enabled: boolean): void
  /** Puts a follow-up, a retro discovery or a retro leftover into the draft's next sprint. */
  onAddFollowUp(item: NextSprintItem): Promise<boolean>
  onEditDraft(): void
  /** Where the report's Scorecard tab reads (the folder, timers and the workspace's reload version). */
  scores: ReportScoreSource
  /** Previews and creates the retro's corrective work as draft work; absent, the Improvement tab is read-only. */
  corrections?: CorrectionHost
  onSelectTicket(ticketId: string): void
}

function Rows(props: { title: string; rows: ReportRow[]; failed: boolean; onSelect(ticketId: string): void }): JSX.Element | null {
  if (props.rows.length === 0) {
    return null
  }
  return (
    <section className="cp-section" aria-label={props.title}>
      <h3 className="ew-eyebrow">
        {props.title} · {props.rows.length}
      </h3>
      <ul className="cp-rows">
        {props.rows.map((row, index) => (
          // Entries can share a ticket key or have none, so the position identifies the row.
          <li key={`${index}:${row.key}`} className={props.failed ? 'cp-row is-failed' : 'cp-row'}>
            <TicketKey ticket={row} onSelect={props.onSelect} />
            <span className={row.key === '' ? 'cp-row-title is-keyless' : 'cp-row-title'}>{row.title}</span>
            {row.detail === '' ? null : <span className="ew-mono cp-row-detail">{row.detail}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

function CriteriaList({ lines }: { lines: CriterionLine[] }): JSX.Element | null {
  if (lines.length === 0) {
    return null
  }
  return (
    <ul className="cp-checks">
      {lines.map((line) => (
        <li key={line.text} className={line.met ? 'is-passed' : 'is-failed'}>
          <span className="cp-icon" aria-label={line.met ? 'met' : 'not met'}>
            {line.met ? '✓' : '✗'}
          </span>
          <span className="cp-check-name">{line.text}</span>
          <span className="ew-muted">{line.note}</span>
        </li>
      ))}
    </ul>
  )
}

function Criteria(props: { title: string; lines: CriterionLine[] }): JSX.Element | null {
  if (props.lines.length === 0) {
    return null
  }
  return (
    <section className="cp-section" aria-label={props.title}>
      <h3 className="ew-eyebrow">{props.title}</h3>
      <CriteriaList lines={props.lines} />
    </section>
  )
}

/** The epic outcome a final-sprint report proposes: its summary above the success criteria it reached. */
function EpicOutcome({ outcome }: { outcome: ReportSections['outcome'] }): JSX.Element | null {
  if (outcome === null || (outcome.summary.trim() === '' && outcome.criteria.length === 0)) {
    return null
  }
  return (
    <section className="cp-section" aria-label="EPIC OUTCOME">
      <h3 className="ew-eyebrow">EPIC OUTCOME</h3>
      {outcome.summary.trim() === '' ? null : <Markdown source={outcome.summary} className="cp-summary" />}
      <CriteriaList lines={outcome.criteria} />
    </section>
  )
}

function CheckList(props: { label?: string; checks: ReportCheck[] }): JSX.Element {
  return (
    <ul className="cp-checks" aria-label={props.label}>
      {props.checks.map((check, index) => (
        // Two checks can share a name, so the position identifies the entry.
        <li key={`${index}:${check.name}`} className={`is-${check.status}`}>
          <span className="cp-icon" aria-label={check.status}>
            {check.icon}
          </span>
          <span className="cp-check-name">{check.name}</span>
          <span className="ew-mono ew-muted">{check.detail}</span>
        </li>
      ))}
    </ul>
  )
}

function Checks({ report }: { report: ReportSections }): JSX.Element | null {
  if (report.checks.length === 0) {
    return null
  }
  return (
    <section className="cp-section" aria-label="Checks">
      <h3 className="ew-eyebrow">CHECKS</h3>
      <CheckList checks={report.checks} />
    </section>
  )
}

/** The previous sprint's delivery: its latest named checks and any person-owned waiver; nothing without either. */
function PreviousDelivery({ notes }: { notes: DeliveryNotes }): JSX.Element | null {
  if (notes.previous === null && notes.waiver === null) {
    return null
  }
  return (
    <section className="cp-section" aria-label="Previous sprint delivery">
      <h3 className="ew-eyebrow">PREVIOUS SPRINT DELIVERY</h3>
      {notes.waiver === null ? null : (
        <p className="cp-delivery-waiver">
          Waived by the person{notes.waiver === '' ? '.' : `: ${notes.waiver}`}
        </p>
      )}
      {notes.previous === null ? null : <CheckList label="Delivery checks" checks={notes.previous} />}
    </section>
  )
}

/** Why an increment did not pass, one failed line per reason. */
function IncrementReasons({ reasons }: { reasons: string[] }): JSX.Element | null {
  if (reasons.length === 0) {
    return null
  }
  return (
    <ul className="cp-checks" aria-label="Increment problems">
      {reasons.map((reason, index) => (
        <li key={`${index}:${reason}`} className="is-failed">
          <span className="cp-icon" aria-label="not met">
            ✗
          </span>
          <span className="cp-check-name">{reason}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The commit that landed the sprint on the epic branch and what the server checked about it: the same rows as the
 * changes below, then the checks and, if it did not pass, the reasons.
 */
function Increment({ increment }: { increment: IncrementSection }): JSX.Element {
  return (
    <section className="cp-section" aria-label={increment.repo === null ? 'INCREMENT' : `INCREMENT ${increment.repo}`}>
      <h3 className="ew-eyebrow">{increment.heading}</h3>
      <ul className="cp-rows">
        <li className={increment.passed ? 'cp-row' : 'cp-row is-failed'}>
          <span className="ew-mono cp-key">commit</span>
          <span className="ew-mono cp-row-title" title={increment.fullCommit}>
            {increment.commit}
          </span>
          <span className="ew-mono cp-row-detail">
            {increment.passed ? '✓' : '✗'} {increment.verdict}
          </span>
        </li>
        <li className="cp-row">
          <span className="ew-mono cp-key">branch</span>
          <span className="ew-mono cp-row-title">{increment.branch}</span>
        </li>
        <li className="cp-row">
          <span className="ew-mono cp-key">after</span>
          <span className="ew-mono cp-row-title">{increment.base}</span>
        </li>
      </ul>
      <IncrementReasons reasons={increment.reasons} />
      {increment.checks.length === 0 ? null : <CheckList label="Increment checks" checks={increment.checks} />}
    </section>
  )
}

function FollowUpAction(props: { added: boolean; busy: boolean; onAdd(): void }): JSX.Element {
  return props.added ? (
    <span className="ew-chip">Added to draft</span>
  ) : (
    <button type="button" className="btn" disabled={props.busy} onClick={props.onAdd}>
      + Add to draft
    </button>
  )
}

/** "+ Add to draft" on proposed follow-ups; a report without actions lists them read-only. */
function FollowUps(props: { proposals: FollowUpProposal[]; adder: NextSprintActions | undefined }): JSX.Element | null {
  const [added, setAdded] = useState<string[]>([])
  const adder = props.adder
  if (props.proposals.length === 0) {
    return null
  }
  const add = async (target: NextSprintActions, proposal: FollowUpProposal): Promise<void> => {
    const ok = await target.onAdd(proposal)
    setAdded((current) => (ok ? [...current, proposal.title] : current))
  }
  return (
    <section className="cp-section" aria-label="Proposed follow-ups">
      <h3 className="ew-eyebrow">PROPOSED FOLLOW-UPS</h3>
      {props.proposals.map((proposal) => (
        <div key={proposal.title} className="cp-followup">
          <span className="cp-followup-text">
            <span>{proposal.title}</span>
            <span className="ew-muted">{proposal.body}</span>
          </span>
          {adder === undefined ? null : (
            <FollowUpAction added={added.includes(proposal.title)} busy={adder.busy} onAdd={() => void add(adder, proposal)} />
          )}
        </div>
      ))}
    </section>
  )
}

function Risks({ risks }: { risks: string[] }): JSX.Element | null {
  if (risks.length === 0) {
    return null
  }
  return (
    <section className="cp-section" aria-label="Risks">
      <h3 className="ew-eyebrow">RISKS</h3>
      <ul className="cp-risks">
        {risks.map((risk) => (
          <li key={risk}>{risk}</li>
        ))}
      </ul>
    </section>
  )
}

interface SprintReportProps {
  label: string
  report: ReportSections
  /**
   * Offers "+ Add to draft" on proposed follow-ups, "+ Add to next sprint" on the retro's discoveries and
   * "Move to next sprint" on its leftovers; without it the report is read-only.
   */
  followUps?: NextSprintActions
  onSelectTicket(ticketId: string): void
  /** What the report's Scorecard tab reads: the report revision it is pinned to, in its run and plan. */
  scorecard: { source: ReportScoreSource; target: ScorecardTarget; run: RunView; bundle: PlanBundle | null }
  /** The report's Improvement tab (a measured report, or one with a retro): the report it chains and who may plan its corrective work. */
  improvement?: Pick<ImprovementProps, 'report' | 'epicTitle' | 'epicCompleted' | 'corrections'>
  /** The checkpoint's view of the previous sprint's delivery; the completed epic's overview has none. */
  delivery?: DeliveryNotes
}

/** A report has an Improvement tab when it was measured (its findings) or carries a retro (its experiments). */
export function hasImprovement(report: SprintReportView): boolean {
  return report.scorecard !== undefined || report.report.retro !== null
}

/** The files and commits the sprint changed, one row each in the same layout as the ticket rows. */
function Changes(props: { changes: ReportSections['changes'] }): JSX.Element | null {
  const rows = [
    ...props.changes.files.map((text) => ({ kind: 'file', text })),
    ...props.changes.commits.map((text) => ({ kind: 'commit', text }))
  ]
  if (rows.length === 0) {
    return null
  }
  return (
    <section className="cp-section" aria-label="Changes">
      <h3 className="ew-eyebrow">CHANGES</h3>
      <ul className="cp-rows">
        {rows.map((row, index) => (
          <li key={`${index}:${row.kind}`} className="cp-row">
            <span className="ew-mono cp-key">{row.kind}</span>
            <span className="ew-mono cp-row-title">{row.text}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One sprint report, shared by the checkpoint review and the completed epic's overview: the report and its Scorecard. */
export function SprintReport(props: SprintReportProps): JSX.Element {
  const { report, scorecard } = props
  return (
    <article className="cp-report" aria-label={props.label}>
      <span className="ew-eyebrow">{report.header}</span>
      <ReportTabs
        label={props.label}
        report={
          <>
            <Markdown source={report.summary} className="cp-summary" />
            <Retro retro={report.retro} actions={props.followUps} onSelectTicket={props.onSelectTicket} />
            <Rows title="ACCEPTED" rows={report.accepted} failed={false} onSelect={props.onSelectTicket} />
            <Rows title="FAILED" rows={report.failed} failed onSelect={props.onSelectTicket} />
            <Rows title="BLOCKED" rows={report.blocked} failed={false} onSelect={props.onSelectTicket} />
            {report.increments.map((increment) => (
              <Increment key={increment.repo ?? ''} increment={increment} />
            ))}
            <Changes changes={report.changes} />
            <Checks report={report} />
            {props.delivery === undefined ? null : <PreviousDelivery notes={props.delivery} />}
            <Criteria title="EXIT CRITERIA" lines={report.exitCriteria} />
            <EpicOutcome outcome={report.outcome} />
            <FollowUps proposals={report.followUps} adder={props.followUps} />
            <Risks risks={report.risks} />
          </>
        }
        scorecard={<ReportScorecard {...scorecard} onSelectTicket={props.onSelectTicket} />}
        improvement={
          props.improvement === undefined ? undefined : (
            <ReportImprovement {...props.improvement} run={scorecard.run} bundle={scorecard.bundle} source={scorecard.source} onSelectTicket={props.onSelectTicket} />
          )
        }
      />
    </article>
  )
}

function Report(props: CheckpointScreenProps): JSX.Element {
  const source = props.checkpoint.report
  const scorecard = { source: props.scores, run: props.run, bundle: props.bundle }
  const delivery = deliveryNotes({ checkpoint: props.checkpoint, run: props.run, bundle: props.bundle })
  if (source === null) {
    // Nothing is frozen before the report: its Scorecard is the sprint's live, provisional grade.
    const target: ScorecardTarget = { runId: props.checkpoint.runId, sprintId: props.checkpoint.sprintId, report: null }
    return (
      <article className="cp-report" aria-label="Sprint report">
        <ReportTabs
          label="Sprint report"
          report={
            <>
              <p className="ew-muted">No sprint report yet. The orchestrator writes it when the sprint&apos;s required work is done.</p>
              <PreviousDelivery notes={delivery} />
            </>
          }
          scorecard={<ReportScorecard {...scorecard} target={target} onSelectTicket={props.onSelectTicket} />}
        />
      </article>
    )
  }
  const standing = props.checkpoint.approval?.valid === true ? 'approved' : 'awaiting_approval'
  const target: ScorecardTarget = { runId: source.runId, sprintId: source.sprintId, report: { reportId: source.id, reportRevision: source.reportRevision, standing } }
  return (
    <SprintReport
      label="Sprint report"
      report={reportView(source, { run: props.run, bundle: props.bundle, now: props.now })}
      followUps={{
        busy: props.busy,
        draft: props.draft?.bundle ?? null,
        checkpointOrdinal: props.checkpoint.sprintOrdinal,
        onAdd: props.onAddFollowUp
      }}
      scorecard={{ ...scorecard, target }}
      improvement={hasImprovement(source) ? { report: source, epicTitle: props.bundle?.epic.title ?? '', epicCompleted: false, corrections: props.corrections } : undefined}
      onSelectTicket={props.onSelectTicket}
      delivery={delivery}
    />
  )
}

/** Approve and each retry grant are the person's decisions: locked with the note while desktop control is on. */
function GateActions(props: { gate: GateView; screen: CheckpointScreenProps; onApprove(): void }): JSX.Element {
  const { gate, screen } = props
  const lock = useDesktopLock()
  return (
    <div className="cp-gate-actions">
      <button type="button" className="btn btn-primary" disabled={!gate.approveEnabled || screen.busy || lock !== null} onClick={props.onApprove}>
        {gate.approveLabel}
      </button>
      {gate.blockedNote === null ? null : <p className="ew-muted">{gate.blockedNote}</p>}
      {gate.retries.map((retry) => (
        <button key={retry.ticketId} type="button" className="btn" disabled={screen.busy || lock !== null} onClick={() => screen.onRetry(retry.ticketId)}>
          {retry.label}
        </button>
      ))}
      <DesktopLockNote note={lock} />
      <button type="button" className="btn btn-ghost" onClick={screen.onEditDraft}>
        Edit draft to change the gate
      </button>
    </div>
  )
}

/** How a gate row looks: the plan gate shows as met by the approval while a redraft waits for it. */
function conditionLook(condition: GateRow): { className: string; icon: string; label: string } {
  if (condition.resolvedByApproval === true) {
    return { className: 'is-pending', icon: '→', label: 'met by approving' }
  }
  return condition.met
    ? { className: 'is-passed', icon: '✓', label: 'met' }
    : { className: 'is-failed', icon: '✗', label: 'not met' }
}

function Conditions({ conditions }: { conditions: GateRow[] }): JSX.Element {
  return (
    <ul className="cp-conditions">
      {conditions.map((condition) => {
        const look = conditionLook(condition)
        return (
          <li key={condition.id} className={look.className}>
            <span className="cp-icon" aria-label={look.label}>
              {look.icon}
            </span>
            <span className="cp-condition-text">
              <span>{condition.label}</span>
              <span className="ew-muted">{condition.detail}</span>
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function Gate(props: CheckpointScreenProps): JSX.Element {
  const panel = redraftPanel(props.draft, props.run, props.checkpoint.sprintId)
  const gate = gateView({ checkpoint: props.checkpoint, run: props.run, bundle: props.bundle, redraft: panel })
  const approvalNote = deliveryNotes({ checkpoint: props.checkpoint, run: props.run, bundle: props.bundle }).approval
  const [refusal, setRefusal] = useState<RedraftRefusal | null>(null)
  const reportId = props.checkpoint.report?.id ?? ''
  const approve = (): void => {
    if (panel === null) {
      props.onApprove(reportId)
      return
    }
    setRefusal(null)
    void props.onApproveWithRedraft(reportId, panel.draftRevision).then(setRefusal)
  }
  // Authorising automatic continuation is the person's too (D §5.6); GateActions shows the note.
  const locked = useDesktopLock() !== null
  return (
    <aside className="cp-gate" aria-label="Checkpoint gate">
      <span className="ew-eyebrow">CHECKPOINT GATE</span>
      <h2 className="cp-gate-title">{gate.title}</h2>
      <Conditions conditions={gate.conditions} />
      {approvalNote === null ? null : (
        <p className="cp-delivery-note" aria-label="Delivery on approval">
          {approvalNote}
        </p>
      )}
      {panel === null ? null : <RedraftSection panel={panel} />}
      {refusal === null ? null : <RefusalAlert refusal={refusal} onDismiss={() => setRefusal(null)} />}
      <GateActions gate={gate} screen={props} onApprove={approve} />
      <label className="cp-auto">
        <input
          type="checkbox"
          checked={gate.autoContinue.checked}
          disabled={!gate.autoContinue.available || props.busy || locked}
          onChange={(event) => props.onAutoContinue(event.target.checked)}
        />
        <span>
          <span>Allow automatic continuation for this run</span>
          <span className="ew-muted">{gate.autoContinue.note}</span>
        </span>
      </label>
    </aside>
  )
}

/** Sprint report and checkpoint gate, shown instead of the graph while a checkpoint is reviewed. */
export function CheckpointScreen(props: CheckpointScreenProps): JSX.Element {
  return (
    <div className="cp" aria-label="Sprint checkpoint">
      <Report {...props} />
      <Gate {...props} />
    </div>
  )
}
