/**
 * What Dark Mechanicus tells an agent it starts as a run's orchestrator (`docs/design/chat-shells.md`, "The
 * orchestrator chat Start run opens"): the title of its chat, the kickoff, and the guidance.
 *
 * - **The kickoff** is the chat's first input, sent with its first start only: fixed text and the run lines (the
 *   epic, its branch and, in a folder of repositories, each repository's epic branch, the run, the first step), then
 *   any additional instructions the person typed in Start run (`kickoffInstructions.ts`). Without those it is short
 *   enough for any command line, since Claude Code takes it as its positional prompt; with them it is also recorded
 *   as the chat's first input (`firstPrompt`), so a start that ends before it went delivers it once, later.
 * - **The guidance** is for the whole session, so it goes in the chat's instructions (`terminalFiles.ts`), after
 *   the `dm` instructions: the steps, the worker handoff, and the orchestrator and worker guides read from the same
 *   skill sources the MCP server serves as prompts, since a chat has no way to open an MCP prompt.
 *
 * Both are built from ids, the epic's title and its branch only, never from anything that grants access (a claim
 * token is issued to the orchestrator by the server when it claims a ticket, and the orchestrator hands it to the
 * worker's subagent), and the title and branch go through the claim token mask in case one carries a token.
 */
import { LIMITS } from '../../core/schemas'
import { skillBody } from '../../mcp/skills'
import { maskClaimTokens } from './claimTokenMask'
import { instructionsSection } from './kickoffInstructions'

export interface KickoffInput {
  epicId: string
  epicTitle: string
  /** The epic's integration branch; null while none is recorded. */
  branch: string | null
  /**
   * A folder of repositories only: the epic branch as bound in each repository. Absent (or empty) for a single
   * repository and before any repository was bound, and then the kickoff names the epic branch alone.
   */
  repositoryBranches?: readonly KickoffRepositoryBranch[]
  /** The run the desktop queued for this agent to pick up. */
  runId: string
  /** What the person typed in the Start run dialog: non-blank, appended as a section of its own. */
  instructions?: string
}

/** One repository's epic branch, as the epic records it. */
interface KickoffRepositoryBranch {
  repository: string | null
  name: string
}

const TITLE_PREFIX = 'Orchestrator · '

/** One line: titles come from people (and from other agents' plans), so they cannot start a paragraph of their own. */
function oneLine(text: string): string {
  return maskClaimTokens(text.replace(/\s+/g, ' ').trim())
}

/** "Orchestrator · <epic title>", cut to the title limit. */
export function orchestratorTitle(epicTitle: string): string {
  return `${TITLE_PREFIX}${oneLine(epicTitle)}`.slice(0, LIMITS.title)
}

function branchLine(branch: string | null): string {
  return branch === null ? 'Branch: no branch is recorded for this epic yet' : `Branch: ${oneLine(branch)}`
}

/** The epic branch line, followed in a folder of repositories by one `repository → branch` line per bound repository. */
function branchLines(input: KickoffInput): string[] {
  const bound = input.repositoryBranches ?? []
  if (bound.length === 0) return [branchLine(input.branch)]
  return [
    branchLine(input.branch),
    'Repository branches (a folder of repositories: work in a worktree of each repository, never switch its own checkout):',
    ...bound.map((entry) => `- ${oneLine(entry.repository ?? '(unnamed repository)')} → ${oneLine(entry.name)}`)
  ]
}

/** The chat's first input: fixed text and the run lines. */
export function orchestratorKickoff(input: KickoffInput): string {
  return [
    'Run this Dark Mechanicus epic as its orchestrator, following the orchestrator guidance in your instructions.',
    '',
    `Epic: ${oneLine(input.epicTitle)} (${input.epicId})`,
    ...branchLines(input),
    `Run: ${input.runId}, queued from the desktop app`,
    '',
    `First step: run get_capabilities with your dm command line, exactly as your instructions give it (ending \`call get_capabilities '{}'\`), and confirm your role is orchestrator, then run start_run for this epic. It picks up the queued run ${input.runId}; if it says a run is already active, carry on with that run.`,
    ...(input.instructions === undefined
      ? []
      : [
          '',
          instructionsSection(input.instructions, 'this epic and its saved plan', 'your role, your grants, Allow save, the tickets’ acceptance criteria or the saved plan')
        ])
  ].join('\n')
}

/** Each worker's subagent runs in the orchestrator's own session, so it can report for itself. */
const HANDOFF =
  '4. Start each worker subagent with two things written into the message you give it: its whole execution packet (the attempt id and claim token that claim_ticket returned, with the ticket) and the worker guidance below. ' +
  'A worker subagent runs in your session and can call the same Dark Mechanicus tools you can, so it reports for itself: it heartbeats with a progress note every heartbeatIntervalSeconds and submits its own attempt (or fails it). ' +
  'Do not submit an attempt on its behalf; review what it submits and accept or reject it. ' +
  'The claim token is a secret: give it only to the worker doing that ticket, and never put it in a ticket, commit, comment, report or note. ' +
  'If a subagent ever cannot call them, give it the ticket content without the claim token and report for it, as the guidance says. ' +
  'A worker that is a separate chat (one you start with summon_agent) is not in your session: give it the same packet and worker guidance in its message, wait for it with wait_agent, and heartbeat for it while you wait.'

const GUIDES_NOTE =
  'The two guides below are the same text as the darkmechanicus-orchestrator and darkmechanicus-worker MCP prompts. ' +
  'This chat has no way to open MCP prompts or skills, so where the guidance names one, use the text below. ' +
  'For the reviewer and the sprint reporter, work from the guidance and the tool descriptions.'

/** One guide, set off by a marker line so the person can see where it starts. */
function guide(heading: string, name: string): string[] {
  return [`=== ${heading} ===`, '', skillBody(name).trimEnd(), '']
}

/** What the instructions of the chat Start run opened add to the `dm` instructions. */
export function orchestratorGuidance(): string {
  return [
    '## Orchestrating a Dark Mechanicus run',
    '',
    'The desktop app started this chat as the orchestrator of a run it queued; your first message names the epic, its branch (in a folder of repositories, the branch in each repository) and the run.',
    '',
    '1. Call get_capabilities first and confirm your role is orchestrator.',
    '2. Read get_project for the saved project deliveryStandards. Call start_run for the epic. It picks up the queued run; if it says a run is already active, carry on with that run.',
    '3. Run the epic yourself, in this chat, following the orchestrator guidance below. Never do a ticket yourself: start a subagent as the worker for each one.',
    HANDOFF,
    '5. Keep going until the sprint checkpoint, where a person approves in the desktop app.',
    '',
    GUIDES_NOTE,
    '',
    ...guide('Orchestrator guidance (for you)', 'orchestrator'),
    ...guide('Worker guidance (give all of it to each worker subagent, with its packet)', 'worker'),
    '=== End of guidance ==='
  ].join('\n')
}
