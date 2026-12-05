import { useState } from 'react'
import { epicBranchName } from '../../../shared/domain/branchName'
import type { AgentAuthStatus, AgentId, AgentView } from '../../../shared/desktop/api'
import { DesktopLockNote } from '../agentChat/DesktopLockNote'
import { useDesktopLock } from '../agentChat/useDesktopControlOwners'
import { AgentChoice, ModelChoice } from '../agents/NewChatFields'
import type { AgentStatuses } from '../agents/useAgents'
import { startModel, useAgentModelChoice } from '../agents/useAgentModelChoice'
import type { AgentModelChoice } from '../agents/useAgentModelChoice'
import { useFolderDefaultAgent } from '../agents/useFolderDefaultAgent'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import type { StartRunChoice } from './orchestration'

interface StartRunDialogProps {
  epicTitle: string
  /** The epic's folder; its default agent is chosen first when it can chat. */
  folderPath: string
  /** The connected agents and their sign-in states. */
  agents: readonly AgentView[]
  statuses: AgentStatuses
  /** True in a folder of repositories, where a run needs the epic branch name first. */
  multiRepo: boolean
  /** The epic branch name, or null when none is set. */
  branchName: string | null
  /** Records the epic branch name typed here; resolves false when it was refused (the shell says why). */
  onSetBranch(name: string): Promise<boolean>
  /** Starting the run is in progress; both choices wait. */
  busy: boolean
  /** Queues the run, as the Start run button always did, for an orchestrator started elsewhere to pick up. */
  onLeavePending(): void
  /** Queues the run and starts the chosen agent as its orchestrator. */
  onRunWithAgent(choice: StartRunChoice): void
  /** Opens the add-agent pane (the dialog closes). */
  onAddAgent(): void
  /** A sign-in prompt in the dialog asked an agent's state itself: the shell shows what it found, and the agent can be chosen once it is signed in. */
  onAgentStatus(id: AgentId, status: AgentAuthStatus): void
  onClose(): void
}

const DESCRIPTION =
  'Choose who runs this epic. An agent started here runs it in a chat you can follow, or you leave the run pending for an orchestrator you start yourself.'

type DialogProps = StartRunDialogProps

/** A lowercase hyphenated slug of the epic title, the Epic branch field's first value. */
function branchSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Why a branch name is refused, by the shared epic branch name rule; null when it is valid. */
function branchProblem(name: string): string | null {
  const parsed = epicBranchName.safeParse(name)
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Not a valid branch name')
}

/** A folder of repositories only: the epic branch, asked for when none is set, shown read-only otherwise. */
function EpicBranchSection(props: {
  branchName: string | null
  value: string
  problem: string | null
  onChange(value: string): void
}): JSX.Element {
  if (props.branchName !== null) {
    return (
      <section className="chat-field start-run-section" aria-label="Epic branch">
        <h3 className="field-label">Epic branch</h3>
        <p className="field-hint">
          <code>{props.branchName}</code>
        </p>
      </section>
    )
  }
  return (
    <section className="chat-field start-run-section" aria-label="Epic branch">
      <label className="field-label" htmlFor="start-run-epic-branch">
        Epic branch
      </label>
      <p className="field-hint">The branch the run works on in every repository its tickets name.</p>
      <input
        id="start-run-epic-branch"
        required
        value={props.value}
        aria-invalid={props.problem !== null}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.problem === null ? null : (
        <p className="form-error" role="alert">
          {props.problem}
        </p>
      )}
    </section>
  )
}

interface RunWithAgentSectionProps {
  /** What starting the agent here does, under the section heading. */
  hint: string
  /** The tracked folder the agent starts in; the Skitarii model catalog is asked with it. */
  folderPath: string
  agents: readonly AgentView[]
  statuses: AgentStatuses
  choice: AgentModelChoice
  onAddAgent(): void
  onAgentStatus(id: AgentId, status: AgentAuthStatus): void
  /** The Additional instructions field: optional, sent with the start when not blank. */
  instructions: string
  onInstructionsChange(value: string): void
}

/** As long as a first prompt: what main accepts for the person's instructions. */
const INSTRUCTIONS_MAX = 32_000

/** The `instructions` of a start: the field's text trimmed, or nothing when it is blank. */
export function instructionsOf(text: string): { instructions?: string } {
  const trimmed = text.trim()
  return trimmed === '' ? {} : { instructions: trimmed }
}

/** The agent choice (only connected, signed-in ones; a signed-out one has Sign in in the list, the rest say where to fix that) and its model. */
export function RunWithAgentSection(props: RunWithAgentSectionProps): JSX.Element {
  const { choice } = props
  const { agent } = choice
  return (
    <section className="chat-field start-run-section" aria-label="Run with an agent">
      <h3 className="field-label">Run with an agent</h3>
      <p className="field-hint">{props.hint}</p>
      <AgentChoice
        agents={props.agents}
        statuses={props.statuses}
        value={agent}
        onChange={choice.chooseAgent}
        onAddAgent={props.onAddAgent}
        onAgentStatus={props.onAgentStatus}
        emptyText="No agent is connected and signed in."
      />
      {agent === null ? null : <ModelChoice choice={choice} folder={props.folderPath} />}
      <Field
        label="Additional instructions"
        value={props.instructions}
        onChange={props.onInstructionsChange}
        rows={4}
        maxLength={INSTRUCTIONS_MAX}
        hint="Optional. Sent once with the agent’s first message, as guidance within this scope; they do not change its role or the acceptance criteria."
      />
    </section>
  )
}

/** The Epic branch field's state, and a start that records the typed branch first when one is asked for. */
function useBranchStart(props: DialogProps): {
  branch: string
  setBranch(value: string): void
  problem: string | null
  start(then: () => void): Promise<void>
} {
  const askBranch = props.multiRepo && props.branchName === null
  const [branch, setBranch] = useState(() => branchSlug(props.epicTitle))
  const problem = askBranch ? branchProblem(branch) : null
  const start = async (then: () => void): Promise<void> => {
    if (problem !== null) return
    if (askBranch && !(await props.onSetBranch(branch))) return
    then()
  }
  return { branch, setBranch, problem, start }
}

/** What Leave pending does. */
function LeavePendingSection(): JSX.Element {
  return (
    <section className="chat-field start-run-section" aria-label="Leave pending">
      <h3 className="field-label">Leave pending</h3>
      <p className="field-hint">
        Queues the run and waits. It starts when an external orchestrator, such as Claude Code connected to this folder, picks it up.
      </p>
    </section>
  )
}

/**
 * Start run, two ways. Run with an agent: pick a connected, signed-in agent and its model; Dark
 * Mechanicus queues the run and starts that agent as the orchestrator in a chat of this folder.
 * Leave pending: queue the run and wait for an external orchestrator. A signed-out agent has Sign in
 * in the list and can be chosen once it is signed in, without leaving the dialog; without a usable
 * agent the first choice links to where one is added, and Leave pending still works. Additional instructions typed
 * here go to the agent Run with agent starts, after its run lines; Leave pending queues the run without them. Run with
 * agent spends the person's budget, so it is locked with the note while desktop control is on (D §5.6).
 */
export function StartRunDialog(props: StartRunDialogProps): JSX.Element {
  const preferred = useFolderDefaultAgent(props.folderPath)
  const choice = useAgentModelChoice(props.agents, props.statuses, preferred.agentId)
  const { agent } = choice
  const { branch, setBranch, problem, start } = useBranchStart(props)
  const [instructions, setInstructions] = useState('')
  const blocked = props.busy || problem !== null
  const lock = useDesktopLock()
  const canRun = agent !== null && preferred.loaded && choice.valid && !blocked && lock === null
  return (
    <Dialog
      title="Start run"
      description={DESCRIPTION}
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button variant={canRun ? 'default' : 'primary'} disabled={blocked} onClick={() => void start(props.onLeavePending)}>
            Leave pending
          </Button>
          <Button
            variant="primary"
            disabled={!canRun}
            busy={props.busy}
            onClick={() => {
              if (agent !== null) void start(() => props.onRunWithAgent({ agent, ...startModel(choice), ...instructionsOf(instructions) }))
            }}
          >
            Run with agent
          </Button>
        </>
      }
    >
      <div className="form">
        {props.multiRepo ? (
          <EpicBranchSection branchName={props.branchName} value={branch} problem={problem} onChange={setBranch} />
        ) : null}
        <RunWithAgentSection
          {...props}
          hint={`Dark Mechanicus starts the agent as the orchestrator of “${props.epicTitle}” and sends it the run. It cannot save plans.`}
          choice={choice}
          instructions={instructions}
          onInstructionsChange={setInstructions}
        />
        <DesktopLockNote note={lock} />
        <LeavePendingSection />
      </div>
    </Dialog>
  )
}
