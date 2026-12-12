import { useEffect, useState } from 'react'
import { rootCallsignOf } from '../../../shared/agents/callsign'
import type { ChatRecord } from '../../../shared/agents/chat'
import { KANBAN_LANE_LABELS, KANBAN_OPEN_ATTEMPT_STATES } from '../../../shared/domain/kanban'
import type { KanbanAttemptView, KanbanCardView, KanbanDoneSummary } from '../../../shared/domain/kanban'
import type { AttemptView } from '../../../shared/domain/views'
import { errorMessage, runCommand } from '../api/dm'
import { DesktopLockNote } from '../agentChat/DesktopLockNote'
import { useDesktopLock } from '../agentChat/useDesktopControlOwners'
import { TechmarineArt } from '../agentRoles/TechmarineArt'
import { AttachmentGallery } from '../attachments/AttachmentGallery'
import { unwrapChat } from '../agents/chatCalls'
import { Button } from '../components/Button'
import { ConversationPanel } from '../conversation/ConversationPanel'
import type { OrchestrationHost } from '../epic/orchestration'
import { Markdown } from '../markdown/Markdown'
import { formatShortDate } from '../sidebar/epicStatusLine'
import { CriteriaItems } from '../ticket/AcceptanceSections'
import { AttemptList } from '../ticket/AttemptList'
import { ReferenceList } from '../ticket/ReferenceList'
import { EvidenceSections } from '../ticket/panelTabs'
import { criteriaChecklist, evidenceView } from '../ticket/ticketView'
import { DeleteCardControl } from './DeleteCardControl'
import { LearningCardDetails, type StagedDrafts, useStagedDrafts } from './LearningCardDetails'
import { StartCardDialog } from './StartCardDialog'
import '../epic/tones.css'
import '../ticket/ticket.css'

interface KanbanCardPanelProps {
  folderPath: string
  /** The folder's attachment key, which addresses the card's evidence images. */
  folderKey: string
  cardId: string
  /** The folder's event token: the open card is read again whenever it moves. */
  refreshToken: number
  host: OrchestrationHost
  /** The card changed here (Play, Approve, Kick back): the board is read again. */
  onChanged(): void
  onClose(): void
}

/** Who decided a card attempt; card attempts do not record the person, so the Done summary names them when it can. */
const REVIEWER = 'the reviewer'

/**
 * A card attempt in the shape the ticket attempt list reads. Card attempts have no run, fencing or worker
 * record: the machine stands for the host, the last progress note for the rationale, and a kick-back is a
 * rejected decision whose comment the kick-back history shows.
 */
function asAttemptView(attempt: KanbanAttemptView, summary: KanbanDoneSummary | null): AttemptView {
  const decision =
    attempt.state === 'accepted'
      ? { outcome: 'accepted' as const, notes: '', reasons: [], decidedBy: summary?.approvedBy ?? REVIEWER }
      : attempt.state === 'rejected'
        ? { outcome: 'rejected' as const, notes: '', reasons: [], decidedBy: REVIEWER }
        : null
  return {
    id: attempt.id,
    runId: '',
    ticketId: attempt.cardId,
    number: attempt.number,
    kind: 'work',
    state: attempt.state,
    fencingToken: 0,
    worker: { sessionId: null, label: 'Agent', modelId: null, hostId: attempt.machineId, catalogRevision: null, rationale: attempt.progressNote },
    revisionId: '',
    ticketContentHash: '',
    leaseExpiresAt: attempt.leaseExpiresAt,
    heartbeatAt: attempt.heartbeatAt,
    renewalWarning: attempt.renewalWarning,
    outputs: attempt.outputs,
    evidence: attempt.evidence,
    failure: null,
    decision,
    createdAt: attempt.createdAt,
    updatedAt: attempt.decidedAt ?? attempt.submittedAt ?? attempt.createdAt,
    submittedAt: attempt.submittedAt,
    decidedAt: attempt.decidedAt,
    reconciledAt: null,
    superseded: false
  }
}

/** Play is offered in Backlog, and In progress while no attempt occupies the card. */
function canPlay(card: KanbanCardView): boolean {
  if (card.lane === 'backlog') return true
  if (card.lane !== 'in_progress') return false
  return card.openAttempt === null || !KANBAN_OPEN_ATTEMPT_STATES.includes(card.openAttempt.state)
}

/** A stopped attempt keeps its history; restarting it is still the authorized Play operation. */
function canRetry(card: KanbanCardView): boolean {
  if (card.lane !== 'in_progress' || !canPlay(card)) return false
  const latest = card.attempts[card.attempts.length - 1]
  return latest?.state === 'failed' || latest?.state === 'lease_expired'
}

/** The open card, read with `getKanbanCard` when it is opened, when the folder's events move and on `reload()`. */
function useCard(folderPath: string, cardId: string, refreshToken: number) {
  const [state, setState] = useState<{ cardId: string; card: KanbanCardView | null; error: string | null }>({ cardId, card: null, error: null })
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let live = true
    runCommand(folderPath, 'getKanbanCard', { cardId }).then(
      (card) => {
        if (live) setState({ cardId, card, error: null })
      },
      (error: unknown) => {
        if (live) setState((previous) => ({ cardId, card: previous.cardId === cardId ? previous.card : null, error: errorMessage(error) }))
      }
    )
    return () => {
      live = false
    }
  }, [folderPath, cardId, refreshToken, version])
  const current = state.cardId === cardId ? state : { card: null, error: null }
  return {
    card: current.card,
    error: current.error,
    setCard: (card: KanbanCardView) => setState({ cardId: card.id, card, error: null }),
    reload: () => setVersion((previous) => previous + 1)
  }
}

function DoneSummary({ summary }: { summary: KanbanDoneSummary }): JSX.Element {
  return (
    <section className="tp-section kanban-summary" aria-label="Summary">
      <h3 className="ew-eyebrow">DONE</h3>
      <p>{summary.outcome}</p>
      {summary.commits.length === 0 ? null : (
        <p className="tp-attempt-line">
          Commits: <span className="ew-mono">{summary.commits.map((commit) => commit.slice(0, 7)).join(' · ')}</span>
        </p>
      )}
      <p className="ew-muted">{`Approved by ${summary.approvedBy} on ${formatShortDate(summary.completedAt)}`}</p>
    </section>
  )
}

function KickBackHistory({ attempts }: { attempts: KanbanAttemptView[] }): JSX.Element | null {
  const kicked = attempts.filter((attempt) => attempt.reviewComment !== null)
  if (kicked.length === 0) return null
  return (
    <section className="tp-section" aria-label="Kick-backs">
      <h3 className="ew-eyebrow">KICK-BACKS</h3>
      <ol className="tp-history">
        {kicked.map((attempt) => (
          <li key={attempt.id}>
            <span className="tp-history-title">{`Attempt #${attempt.number}`}</span>
            <Markdown source={attempt.reviewComment ?? ''} />
          </li>
        ))}
      </ol>
    </section>
  )
}

function CardConversation(props: {
  folderPath: string
  folderKey: string
  card: KanbanCardView
  refreshToken: number
  onOpenChat(chatId: string): void
}): JSX.Element {
  const { folderPath, folderKey, card, refreshToken, onOpenChat } = props
  return (
    <section className="tp-section" aria-label="Conversation">
      <h3 className="ew-eyebrow">CONVERSATION</h3>
      <ConversationPanel
        folderPath={folderPath}
        target={{ cardId: card.id }}
        messages={() => runCommand(folderPath, 'listKanbanMessages', { cardId: card.id })}
        reloadKey={refreshToken}
        canSend={card.lane !== 'done'}
        folderKey={folderKey}
        onOpenChat={onOpenChat}
      />
    </section>
  )
}

interface CardDetailsProps {
  folderPath: string
  folderKey: string
  card: KanbanCardView
  refreshToken: number
  onOpenChat(chatId: string): void
}

function CardDetails(props: CardDetailsProps): JSX.Element {
  const { folderPath, folderKey, card, refreshToken, onOpenChat } = props
  const attempts = card.attempts.map((attempt) => asAttemptView(attempt, card.summary))
  const checklist = criteriaChecklist(card, attempts)
  const evidence = evidenceView(card, attempts)
  return (
    <>
      {card.body.trim() === '' ? <p className="ew-muted">No description.</p> : <Markdown source={card.body} />}
      <section className="tp-section" aria-label="Acceptance criteria">
        <h3 className="ew-eyebrow">{checklist.heading}</h3>
        <CriteriaItems items={checklist.items} />
      </section>
      {card.expectedArtifacts.length === 0 ? null : (
        <section className="tp-section" aria-label="Expected artifacts">
          <h3 className="ew-eyebrow">EXPECTED ARTIFACTS</h3>
          <ul className="tp-files">
            {card.expectedArtifacts.map((artifact) => (
              <li key={artifact} className="ew-mono">
                {artifact}
              </li>
            ))}
          </ul>
        </section>
      )}
      <ReferenceList references={card.references} />
      {card.attachments === undefined ? null : (
        <section className="tp-section" aria-label="Attachments">
          <h3 className="ew-eyebrow">ATTACHMENTS</h3>
          <AttachmentGallery folderKey={folderKey} attachments={card.attachments} />
        </section>
      )}
      {evidence === null ? null : <EvidenceSections evidence={evidence} folderKey={folderKey} />}
      <KickBackHistory attempts={card.attempts} />
      <section className="tp-section" aria-label="Attempts">
        <h3 className="ew-eyebrow">ATTEMPTS</h3>
        <AttemptList attempts={attempts} now={Date.now()} />
      </section>
      <CardConversation
        folderPath={folderPath}
        folderKey={folderKey}
        card={card}
        refreshToken={refreshToken}
        onOpenChat={onOpenChat}
      />
    </>
  )
}

interface ReviewProps {
  folderPath: string
  card: KanbanCardView
  /** The review went through: the card as it left it, and what kept a kick-back from reaching the agent. */
  onReviewed(card: KanbanCardView, problem: string | null): void
  /** Learning cards only: the staged drafts the person reviewed, whose hash the approval names. */
  drafts: StagedDrafts | null
  /** An approval failed after it may have changed the card (a conflict): read the card again. */
  onFailed(): void
}

/** What Approve does: the ordinary approval, or the desktop learning approval of exactly the reviewed drafts. */
function approval(folderPath: string, card: KanbanCardView, drafts: StagedDrafts | null): (() => Promise<{ card: KanbanCardView; problem: string | null }>) | null {
  if (drafts === null) return async () => ({ card: await runCommand(folderPath, 'approveKanbanCard', { cardId: card.id }), problem: null })
  const submitted = card.attempts.at(-1)
  if (drafts.status !== 'ready' || submitted?.state !== 'submitted' || drafts.staged.attemptId !== submitted.id) return null
  const request = { cardId: card.id, attemptId: submitted.id, draftsHash: drafts.staged.draftsHash }
  return async () => ({ card: await unwrapChat(window.dm.approveLearningCard(folderPath, request)), problem: null })
}

/** The kick-back form: the comment is required, so Send stays disabled until one is typed. */
function KickBackForm(props: { busy: boolean; locked: boolean; learning: boolean; onSend(comment: string): void; onCancel(): void }): JSX.Element {
  const [comment, setComment] = useState('')
  const text = comment.trim()
  return (
    <div className="tp-reject">
      <label className="tp-field">
        <span>Kick-back comment</span>
        <textarea value={comment} rows={3} onChange={(event) => setComment(event.target.value)} />
      </label>
      {props.learning ? <p className="ew-muted">Kicking back publishes nothing: no learning record becomes active and no target branch changes.</p> : null}
      <div className="tp-row-actions">
        <Button variant="primary" disabled={text === '' || props.busy || props.locked} busy={props.busy} onClick={() => {
            if (text !== '') props.onSend(text)
          }}>
          Send kick back
        </Button>
        <Button variant="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

/** Approve, or Kick back with a required comment that goes to the card's agent; both locked while desktop control is on. */
function ReviewControls({ folderPath, card, onReviewed, drafts, onFailed }: ReviewProps): JSX.Element {
  const [kicking, setKicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lock = useDesktopLock()
  const approve = approval(folderPath, card, drafts)
  const perform = async (action: () => Promise<{ card: KanbanCardView; problem: string | null }>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      onReviewed(result.card, result.problem)
    } catch (failure) {
      setError(errorMessage(failure))
      // A learning approval may have recorded a conflict before refusing; an ordinary refusal changed nothing.
      if (drafts !== null) onFailed()
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="tp-section tp-review" aria-label="Review">
      {kicking ? (
        <KickBackForm
          busy={busy}
          locked={lock !== null}
          learning={drafts !== null}
          onSend={(comment) => void perform(() => unwrapChat(window.dm.chats.kickBackKanbanCard({ folder: folderPath, cardId: card.id, comment })))}
          onCancel={() => setKicking(false)}
        />
      ) : (
        <div className="tp-row-actions">
          <Button variant="primary" busy={busy} disabled={busy || approve === null || lock !== null} onClick={() => {
              if (approve !== null) void perform(approve)
            }}>
            {drafts === null ? 'Approve' : 'Approve and publish'}
          </Button>
          <Button disabled={busy || lock !== null} onClick={() => setKicking(true)}>
            Kick back
          </Button>
        </div>
      )}
      <DesktopLockNote note={lock} />
      {busy && drafts !== null && !kicking ? <p role="status" className="ew-muted">Integrating each repository, then publishing…</p> : null}
      {error === null ? null : <p role="alert" className="tp-error">{error}</p>}
    </section>
  )
}

/** The chat button's label: a tooling repair card's chat is the Techmarine, shown with its icon and role chip. */
function chatLabel(chat: ChatRecord): JSX.Element | string {
  if (rootCallsignOf(chat)?.role !== 'Techmarine') return 'Open chat'
  return (
    <>
      <TechmarineArt size={16} />
      <span>
        Open <span className="kanban-role-chip" data-role="Techmarine">Techmarine</span> chat
      </span>
    </>
  )
}

interface CardBodyProps {
  folderPath: string
  folderKey: string
  card: KanbanCardView
  refreshToken: number
  host: OrchestrationHost
  onPlay(): void
  onReviewed(card: KanbanCardView, problem: string | null): void
  onDeleted(): void
  onReload(): void
}

/** The loaded card: title, Play or Retry and the chat link, review controls, the Done summary, then the details. */
function CardBody({ folderPath, folderKey, card, refreshToken, host, onPlay, onReviewed, onDeleted, onReload }: CardBodyProps): JSX.Element {
  // The card's newest chat: the one the last Play started, which a kick-back is pasted into.
  const chat = host.chats
    .filter((item) => item.cardId === card.id)
    .reduce<ChatRecord | null>((newest, item) => (newest === null || item.createdAt > newest.createdAt ? item : newest), null)
  const drafts = useStagedDrafts(folderPath, card, refreshToken)
  const review = card.learning
  return (
    <>
      <h2 className="kanban-panel-title">{card.title}</h2>
      <div className="tp-row-actions">
        {canPlay(card) ? (
          <Button variant="primary" onClick={onPlay}>
            {canRetry(card) ? 'Retry' : 'Play'}
          </Button>
        ) : null}
        {chat === null ? null : <Button onClick={() => host.onOpenChat(chat.id)}>{chatLabel(chat)}</Button>}
        <DeleteCardControl folderPath={folderPath} card={card} onDeleted={onDeleted} />
      </div>
      {card.lane === 'ready_for_review' ? (
        <ReviewControls folderPath={folderPath} card={card} onReviewed={onReviewed} drafts={review === undefined ? null : drafts} onFailed={onReload} />
      ) : null}
      {card.summary === null ? null : <DoneSummary summary={card.summary} />}
      {review === undefined ? null : <LearningCardDetails card={card} review={review} drafts={drafts} />}
      <CardDetails
        folderPath={folderPath}
        folderKey={folderKey}
        card={card}
        refreshToken={refreshToken}
        onOpenChat={host.onOpenChat}
      />
    </>
  )
}

function PanelHead({ card, onClose }: { card: KanbanCardView | null; onClose(): void }): JSX.Element {
  return (
    <header className="kanban-panel-head">
      {card === null ? null : (
        <>
          <span className="kanban-key mono">{card.key}</span>
          <span className="kanban-panel-lane">{KANBAN_LANE_LABELS[card.lane]}</span>
        </>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>
        Close
      </Button>
    </header>
  )
}

/**
 * The card opened from the board: its content, evidence, attempts and kick-backs, read only when it is
 * opened. Play starts an agent on it; a card in Ready for review is approved or kicked back here. A Done
 * card leads with its compact summary.
 */
export function KanbanCardPanel({ folderPath, folderKey, cardId, refreshToken, host, onChanged, onClose }: KanbanCardPanelProps): JSX.Element {
  const { card, error, setCard, reload } = useCard(folderPath, cardId, refreshToken)
  const [playing, setPlaying] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const changed = (next: KanbanCardView, problem: string | null): void => {
    setCard(next)
    setNotice(problem)
    onChanged()
  }
  return (
    <aside className="kanban-panel" aria-label={card === null ? 'Card' : `${card.key} ${card.title}`}>
      <PanelHead card={card} onClose={onClose} />
      {error === null ? null : <p role="alert" className="tp-error">{`Could not read the card: ${error}`}</p>}
      {notice === null ? null : <p role="status" className="kanban-note">{notice}</p>}
      {card !== null ? (
        <CardBody
          folderPath={folderPath}
          folderKey={folderKey}
          card={card}
          host={host}
          refreshToken={refreshToken}
          onPlay={() => setPlaying(true)}
          onReviewed={changed}
          onDeleted={() => { onChanged(); onClose() }}
          onReload={() => { reload(); onChanged() }}
        />
      ) : error === null ? (
        <p className="kanban-note">Loading the card…</p>
      ) : null}
      {playing && card !== null ? (
        <StartCardDialog
          folderPath={folderPath}
          card={card}
          host={host}
          onStarted={(result) => {
            setPlaying(false)
            changed(result.card, result.problem)
            const { chat, problem } = result
            if (chat === null) return
            // As Start run opens its chat: once the folder's chats list it, and only when its terminal started.
            void host.onChatsChanged().then(() => {
              if (problem === null) host.onOpenChat(chat.id)
            })
          }}
          onClose={() => setPlaying(false)}
        />
      ) : null}
    </aside>
  )
}
