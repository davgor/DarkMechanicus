/**
 * Start run with an agent (`docs/design/chat-shells.md`, "The orchestrator chat Start run opens"): the run is
 * queued, the `orchestrator` chat is created for it, and its terminal is started with the kickoff before Start run
 * answers. A start that fails leaves no chat and the run queued, with the reason. On the terminal session manager's
 * fakes (fake PTY host, fake clock), with the real chat records over the same store.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { DomainError } from '../../core/errors'
import { antigravityHostCatalog } from '../../core/hostCatalogs/antigravity'
import { ompHostCatalog, ompHostModels } from '../../core/hostCatalogs/omp'
import { hostCatalog } from '../../core/schemas'
import type { ChatRecord } from '../../shared/agents/chat'
import { antigravityModelOptions, chatModelOptions, type ChatModelOption } from '../../shared/agents/models'
import type { EpicDetailView, HostCatalog, RunView } from '../../shared/domain/views'
import { builtInAgent, connectedAgents } from './__mocks__/chatFixtures'
import { onTerminalSurface, recordingAgentChats, type RecordingAgentChats } from './__mocks__/agentChatDoubles'
import { createChatRecords, type ChatRecords } from './chatRecords'
import { CLAIM_TOKEN_MASK, maskClaimTokens } from './claimTokenMask'
import { orchestratorGuidance, orchestratorKickoff } from './orchestratorKickoff'
import { startOrchestratorRun, type OrchestratorRuns } from './orchestratorStart'
import { createWorkerCatalog, workerCatalogLine } from './workerCatalog'
import { settle, startTerminal, terminalRig, type TerminalRig } from '../terminals/__mocks__/terminalSessionsRig'
import { OMP_WORKER_MODELS_ROLE } from '../terminals/ompSession'
import { endingTerminals } from '../terminals/terminalSessions'

const EPIC = {
  id: 'ep_1',
  title: 'Agent chats',
  branch: { repository: null, name: 'epic/agent-chats', startCommit: null }
} as EpicDetailView

const RUN = { id: 'rn_2', number: 2, epicId: 'ep_1', state: 'queued' } as RunView

interface Rig {
  terminals: TerminalRig
  records: ChatRecords
  runs: OrchestratorRuns
  /** What the runs side was asked for, as "<call> <epic id>". */
  calls: string[]
  errors: unknown[]
}

let terminals: TerminalRig
let agentChats: RecordingAgentChats

beforeEach(() => {
  terminals = terminalRig()
  agentChats = recordingAgentChats()
})

afterEach(() => {
  terminals.cleanup()
})

/** The chat records over the terminals' store, with deleting a chat ending its terminal first, as main wires them; `gui` keeps the surface the agent gets, otherwise every chat is a terminal chat. */
function rig(runs: Partial<OrchestratorRuns> = {}, gui = false): Rig {
  const errors: unknown[] = []
  const calls: string[] = []
  const records = createChatRecords({ store: terminals.store, agentFor: connectedAgents([builtInAgent('claude'), builtInAgent('autonomous')]) })
  const wired: OrchestratorRuns = {
    getEpic: (_folder, epicId) => (calls.push(`getEpic ${epicId}`), Promise.resolve(EPIC)),
    queueRun: (_folder, epicId) => (calls.push(`queueRun ${epicId}`), Promise.resolve(RUN)),
    ...runs
  }
  const ending = endingTerminals(records, terminals.sessions)
  return { terminals, records: gui ? ending : onTerminalSurface(ending, terminals.store), calls, errors, runs: wired }
}

function request(agent = 'claude', model: string | null = 'haiku'): { folder: string; epicId: string; agent: string; model?: string } {
  return { folder: terminals.repo, epicId: 'ep_1', agent, ...(model === null ? {} : { model }) }
}

function chats(): ChatRecord[] {
  return terminals.store.listChats(terminals.repo)
}

function argsOf(index = 0): string[] {
  return (terminals.host.spawns[index]?.spec.args ?? []) as string[]
}

describe('Start run with an agent', () => {
  it('queues the run, creates the orchestrator chat with its run id, and starts its terminal before answering', async () => {
    const { records, runs, calls } = rig()

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    expect(calls).toEqual(['getEpic ep_1', 'queueRun ep_1'])
    expect(result.run).toBe(RUN)
    expect(result.problem).toBeNull()
    expect(result.chat).toMatchObject({
      folder: terminals.repo,
      agent: 'claude',
      model: 'haiku',
      role: 'orchestrator',
      allowSave: true,
      title: 'Orchestrator · Agent chats',
      runId: 'rn_2',
      epicId: 'ep_1',
      surface: 'terminal'
    })
    expect(chats().map((chat) => chat.id)).toEqual([result.chat?.id])
    expect(terminals.host.spawns).toHaveLength(1)
    expect(terminals.steps).toEqual(['auth', 'grant:gr_1', 'spawn'])
    expect(terminals.store.readTranscript(result.chat as ChatRecord)?.items ?? []).toEqual([])
    expect(agentChats.calls).toEqual([])
  })
})

describe('Start run with an agent on the GUI surface', () => {
  it('stores the epic id and starts a GUI chat through the agent-chat sessions, with the kickoff as its first message', async () => {
    const { records, runs } = rig({}, true)

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    const kickoff = orchestratorKickoff({ epicId: 'ep_1', epicTitle: 'Agent chats', branch: 'epic/agent-chats', repositoryBranches: undefined, runId: 'rn_2' })
    expect(result.problem).toBeNull()
    expect(result.chat).toMatchObject({ role: 'orchestrator', runId: 'rn_2', epicId: 'ep_1', surface: 'gui' })
    expect(terminals.store.getChat(result.chat as ChatRecord)).toMatchObject({ epicId: 'ep_1', surface: 'gui' })
    expect(agentChats.calls).toHaveLength(1)
    const [method, chat, options] = agentChats.calls[0] as [string, ChatRecord, { firstMessage: string }]
    expect([method, chat.id]).toEqual(['start', result.chat?.id])
    expect(options.firstMessage.startsWith(kickoff)).toBe(true)
    expect(terminals.host.spawns).toEqual([])
  })

  it('removes a GUI chat whose agent is signed out, leaving the run queued with the reason', async () => {
    agentChats = recordingAgentChats('signed_out')
    const { records, runs } = rig({}, true)

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    expect([result.run, result.chat]).toEqual([RUN, null])
    expect(result.problem).toContain('signed out')
    expect(chats()).toEqual([])
    expect(terminals.host.spawns).toEqual([])
  })
})

const OMP_HOST = JSON.parse(readFileSync(new URL('../agentChat/__fixtures__/omp/models.json', import.meta.url), 'utf8')) as unknown
const WITH_OMP = connectedAgents([builtInAgent('claude'), builtInAgent('omp')])

/** Start run's deps for a GUI Magos, with the real worker catalog writing under `userData` and OMP's catalog listed by `catalogModels`. */
function magosRig(userData: string, catalogModels: () => Promise<ChatModelOption[]> = async () => chatModelOptions(OMP_HOST)) {
  const records = endingTerminals(createChatRecords({ store: terminals.store, agentFor: WITH_OMP }), terminals.sessions)
  const listed: string[] = []
  const workerCatalog = createWorkerCatalog({ userData, agentFor: WITH_OMP, models: { catalogModels: (agent) => (listed.push(agent), catalogModels()) } })
  const errors: unknown[] = []
  const runs: OrchestratorRuns = { getEpic: async () => EPIC, queueRun: async () => RUN }
  return { listed, errors, deps: { runs, chats: records, terminals: terminals.sessions, agentChats, workerCatalog, onError: (error: unknown) => errors.push(error) } }
}

function firstMessage(): string {
  return (agentChats.calls[0] as [string, ChatRecord, { firstMessage: string }])[2].firstMessage
}

describe('Start run with a Skitarii (OMP) Magos', () => {
  let userData: string
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'worker-catalog-'))
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
  })

  it("writes the register_host input to the chat's private folder and names it in one fixed kickoff line", async () => {
    const { deps, listed } = magosRig(userData)

    const result = await startOrchestratorRun(deps, request('omp', 'anthropic/claude-opus-4-8'))

    expect(result.problem).toBeNull()
    const file = join(userData, 'agents', 'omp', (result.chat as ChatRecord).id, 'host-catalog.json')
    const kickoff = orchestratorKickoff({ epicId: 'ep_1', epicTitle: 'Agent chats', branch: 'epic/agent-chats', repositoryBranches: undefined, runId: 'rn_2' })
    expect(firstMessage()).toBe(`${kickoff}\n\n${workerCatalogLine(file)}`)
    expect(workerCatalogLine(file)).toBe(`Worker models: this app wrote this host's register_host input to ${JSON.stringify(file)}. Register it with register_host as written, with canSelectWorkerModel true, before start_run; then start each worker with your task tool's model set to the claimed modelId and the claimed effort as its thinking level (get_context topic host-catalog).`)
    expect(listed).toEqual(['omp'])
    // The file is the register_host input as it is: the latest of each line plus the model the Magos runs on.
    const written = JSON.parse(readFileSync(file, 'utf8')) as unknown
    expect(hostCatalog.parse(written)).toEqual(written)
    expect(written).toEqual(ompHostCatalog(chatModelOptions(OMP_HOST), 'anthropic/claude-opus-4-8'))
    expect((written as HostCatalog).models.map((model) => model.id)).toContain('anthropic/claude-opus-4-8')
  })

  it('adds no line and writes no file for a Magos of another agent', async () => {
    const { deps, listed } = magosRig(userData)

    await startOrchestratorRun(deps, request('claude', null))

    expect(firstMessage()).not.toContain('Worker models:')
    expect(listed).toEqual([])
    expect(existsSync(join(userData, 'agents'))).toBe(false)
  })

  it('still starts the Magos, without the line, when OMP cannot list its catalog', async () => {
    const failure = new Error('spawn failed')
    const { deps, errors } = magosRig(userData, async () => { throw failure })

    const result = await startOrchestratorRun(deps, request('omp', null))

    expect(result.problem).toBeNull()
    expect(firstMessage()).not.toContain('Worker models:')
    expect(errors).toEqual([failure])
  })
})

const AGY_MODELS = antigravityModelOptions((JSON.parse(readFileSync(new URL('../agentChat/__fixtures__/antigravity/models.out.jsonl', import.meta.url), 'utf8').split('\n')[1]!) as { result: unknown }).result)
const WITH_BOTH = connectedAgents([builtInAgent('claude'), builtInAgent('omp'), builtInAgent('antigravity')])

/** Start run's deps for a GUI Antigravity Magos; Skitarii is connected and signed in unless `skitariiSignedIn` says otherwise. */
function agyMagosRig(userData: string, skitariiSignedIn = true) {
  const records = endingTerminals(createChatRecords({ store: terminals.store, agentFor: WITH_BOTH }), terminals.sessions)
  const workerCatalog = createWorkerCatalog({
    userData, agentFor: WITH_BOTH, models: { catalogModels: async () => chatModelOptions(OMP_HOST) },
    antigravity: { agent: () => builtInAgent('antigravity'), signedIn: async () => true, models: { catalogModels: async () => AGY_MODELS } },
    skitarii: { agent: () => builtInAgent('omp'), signedIn: async () => skitariiSignedIn, models: { catalogModels: async () => chatModelOptions(OMP_HOST) } }
  })
  const runs: OrchestratorRuns = { getEpic: async () => EPIC, queueRun: async () => RUN }
  return { runs, chats: records, terminals: terminals.sessions, agentChats, workerCatalog }
}

describe('Start run with an Antigravity Magos', () => {
  let userData: string
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'worker-catalog-'))
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
  })

  it('queues the run, creates an orchestrator GUI chat, and names a valid antigravity catalog holding both hosts\' models in its kickoff', async () => {
    const result = await startOrchestratorRun(agyMagosRig(userData), request('antigravity', 'gemini-4-neon'))

    expect(result.problem).toBeNull()
    expect(result.run).toEqual(RUN)
    expect(result.chat).toMatchObject({ agent: 'antigravity', role: 'orchestrator', runId: 'rn_2', epicId: 'ep_1', surface: 'gui', model: 'gemini-4-neon' })
    const file = join(userData, 'agents', 'antigravity', (result.chat as ChatRecord).id, 'host-catalog.json')
    const kickoff = orchestratorKickoff({ epicId: 'ep_1', epicTitle: 'Agent chats', branch: 'epic/agent-chats', repositoryBranches: undefined, runId: 'rn_2' })
    expect(firstMessage()).toBe(`${kickoff}\n\n${workerCatalogLine(file, null, 'antigravity')}`)
    expect(firstMessage()).not.toContain('task tool')
    const written = JSON.parse(readFileSync(file, 'utf8')) as HostCatalog
    expect(hostCatalog.parse(written)).toEqual(written)
    expect(written).toMatchObject({ hostType: 'antigravity', canSelectWorkerModel: true })
    expect(written).toEqual(antigravityHostCatalog(AGY_MODELS, ompHostModels(chatModelOptions(OMP_HOST), null)))
    const ids = written.models.map((model) => model.id)
    expect(ids.filter((id) => id.startsWith('agy/'))).toHaveLength(AGY_MODELS.length)
    expect(ids.filter((id) => !id.startsWith('agy/')).length).toBeGreaterThan(0)
    expect(terminals.host.spawns).toEqual([])
  })

  it('lists only agy/ models when Skitarii is signed out', async () => {
    const result = await startOrchestratorRun(agyMagosRig(userData, false), request('antigravity', null))

    const written = JSON.parse(readFileSync(join(userData, 'agents', 'antigravity', (result.chat as ChatRecord).id, 'host-catalog.json'), 'utf8')) as HostCatalog
    expect(written.models.every((model) => model.id.startsWith('agy/'))).toBe(true)
  })
})

/**
 * OMP 19.2's task tool approves a per-call model only when a chat role outside project settings names it, so the
 * models the Magos registers must be the models its OMP process was granted, on its first start and on a resume.
 */
describe('Start run with a Skitarii (OMP) Magos in a terminal: worker-model grants', () => {
  beforeEach(() => {
    terminals.cleanup()
    terminals = terminalRig({ agents: [builtInAgent('claude'), builtInAgent('omp')] })
  })

  /** The `--config` overlay the spawn at `index` was given, parsed. */
  function overlayOf(index: number): Record<string, unknown> {
    const args = argsOf(index)
    return parse(readFileSync(args[args.indexOf('--config') + 1] ?? '', 'utf8')) as Record<string, unknown>
  }

  it('grants every model of its host catalog, and only those, in the overlay its OMP process starts and resumes with', async () => {
    const records = onTerminalSurface(endingTerminals(createChatRecords({ store: terminals.store, agentFor: WITH_OMP }), terminals.sessions), terminals.store)
    const workerCatalog = createWorkerCatalog({ userData: terminals.userData, agentFor: WITH_OMP, models: { catalogModels: async () => chatModelOptions(OMP_HOST) } })
    const runs: OrchestratorRuns = { getEpic: async () => EPIC, queueRun: async () => RUN }

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats, workerCatalog }, request('omp', 'anthropic/claude-opus-4-8'))

    expect(result.problem).toBeNull()
    const chat = result.chat as ChatRecord
    const catalog = JSON.parse(readFileSync(join(terminals.userData, 'agents', 'omp', chat.id, 'host-catalog.json'), 'utf8')) as HostCatalog
    const ids = catalog.models.map((model) => model.id)
    expect(ids).toEqual(ompHostCatalog(chatModelOptions(OMP_HOST), 'anthropic/claude-opus-4-8').models.map((model) => model.id))
    expect(catalog.canSelectWorkerModel).toBe(true)
    expect(overlayOf(0)).toMatchObject({ task: { perCallModel: 'on' }, modelRoles: { [OMP_WORKER_MODELS_ROLE]: ids } })
    expect(Object.keys(overlayOf(0).modelRoles as object)).toEqual([OMP_WORKER_MODELS_ROLE])

    // The app restarts the chat later (a resume): the overlay it writes again grants the same models.
    terminals.host.spawns[0]?.exit({ exitCode: 0, signal: null })
    await settle()
    await startTerminal(terminals, chat)
    expect(terminals.host.spawns).toHaveLength(2)
    expect(overlayOf(1)).toMatchObject({ modelRoles: { [OMP_WORKER_MODELS_ROLE]: ids } })
  })
})

describe('Start run with an agent: a CLI that exits', () => {
  it('keeps the chat of a CLI that starts and then exits: the person can read it and start it again', async () => {
    const { records, runs } = rig()
    terminals.host.onSpawn = (pty) => {
      queueMicrotask(() => {
        pty.exit({ exitCode: 1, signal: null })
      })
    }

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())
    await settle()

    expect(result.problem).toBeNull()
    expect(result.chat).not.toBeNull()
    expect(chats()).toHaveLength(1)
    expect(terminals.revoked).toEqual(['gr_1'])
  })
})

describe('Start run with an agent: a folder of repositories', () => {
  it("lists each repository's epic branch in the kickoff: Claude Code's prompt, or every other CLI's paste", async () => {
    const folderEpic = {
      ...EPIC,
      repositoryBranches: [
        { repository: 'api', name: 'epic/agent-chats', startCommit: 'a'.repeat(40) },
        { repository: 'web', name: 'epic/agent-chats', startCommit: 'b'.repeat(40) }
      ]
    } as EpicDetailView
    const { records, runs } = rig({ getEpic: () => Promise.resolve(folderEpic) })
    const lines = '- api → epic/agent-chats\n- web → epic/agent-chats\n'

    await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())
    expect(argsOf(0).at(-1)).toContain(lines)

    await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request('autonomous', null))
    const pty = terminals.host.last()
    pty.emitData('\x1b[?2004hAutonomous')
    await settle()
    terminals.clock.advance(1_500)
    // A paste carries newlines as CR, as xterm.js pastes.
    expect(pty.written[0]).toContain(lines.replaceAll('\n', '\r'))
  })
})

describe('Start run with an agent: the guidance and the kickoff', () => {
  it('gives Claude Code the kickoff as its prompt: fixed text and the run lines, no guidance and no claim token', async () => {
    const { records, runs } = rig()

    await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    const kickoff = argsOf().at(-1) ?? ''
    for (const wanted of ['Epic: Agent chats (ep_1)', 'Branch: epic/agent-chats', 'Run: rn_2', 'First step: ']) {
      expect(kickoff).toContain(wanted)
    }
    expect(kickoff).not.toContain('=== ')
    expect(maskClaimTokens(kickoff)).toBe(kickoff)
    expect(kickoff).not.toContain(CLAIM_TOKEN_MASK)
    expect(chats()[0]?.kickoffSent).toBe(true)
  })

  it('gives Claude Code the run lines with the person’s instructions appended once, recorded as the chat’s first input', async () => {
    const { records, runs } = rig()

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, { ...request(), instructions: 'Run the UI tickets first.' })

    const kickoff = argsOf().at(-1) ?? ''
    expect(kickoff).toContain('Run: rn_2')
    expect(kickoff).toContain('Additional instructions from the person')
    expect(kickoff.split('Run the UI tickets first.')).toHaveLength(2)
    expect(result.chat).toMatchObject({ role: 'orchestrator', allowSave: true, runId: 'rn_2', title: 'Orchestrator · Agent chats' })
    expect(chats()[0]).toMatchObject({ firstPrompt: kickoff, firstPromptDelivery: 'submitted', kickoffSent: true })
  })

  it('puts the orchestrator and worker guidance in the chat\'s instructions file, with an orchestrator grant that may save', async () => {
    const { records, runs } = rig()

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    const file = argsOf()[argsOf().indexOf('--append-system-prompt-file') + 1] ?? ''
    expect(file).toBe(join(terminals.userData, 'agents', 'instructions', `${result.chat?.id ?? ''}.md`))
    const instructions = readFileSync(file, 'utf8')
    expect(instructions.endsWith(orchestratorGuidance())).toBe(true)
    expect(instructions).toContain('**orchestrator** grant')
    expect(instructions).toContain('This chat may save plans')
  })

  it('pastes the kickoff into Autonomous once its first screen has settled', async () => {
    const { records, runs } = rig()

    await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request('autonomous', null))
    const pty = terminals.host.last()
    pty.emitData('\x1b[?2004hAutonomous')
    await settle()
    // The screen settles for a second, then the paste goes, and its Enter half a second later.
    terminals.clock.advance(1_500)

    const [paste = '', enter] = pty.written
    expect(paste.startsWith('\x1b[200~Run this Dark Mechanicus epic')).toBe(true)
    expect(paste.endsWith('\x1b[201~')).toBe(true)
    expect(paste).toContain('Run: rn_2')
    expect(enter).toBe('\r')
    expect(chats()[0]).toMatchObject({ model: null, kickoffSent: true })
  })
})

describe('Start run with an agent: failures before the chat', () => {
  it('creates nothing when the run cannot be queued', async () => {
    const refusal = new DomainError('conflict', 'Epic ep_1 already has an active run.')
    const { records, runs } = rig({ queueRun: () => Promise.reject(refusal) })

    await expect(startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())).rejects.toBe(refusal)

    expect(chats()).toEqual([])
    expect(terminals.host.spawns).toEqual([])
  })

  it('queues nothing when the epic cannot be read', async () => {
    const refusal = new DomainError('not_found', 'Epic ep_1 was not found.')
    const { calls, records, runs } = rig({ getEpic: () => Promise.reject(refusal) })

    await expect(startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())).rejects.toBe(refusal)

    expect(calls).toEqual([])
  })

  it('keeps the queued run and says so when the chat cannot be created', async () => {
    const { records, runs } = rig()
    const failing: ChatRecords = {
      ...records,
      createChat: () => {
        throw new DomainError('invalid_input', 'The chat store is full.')
      }
    }

    const result = await startOrchestratorRun({ runs, chats: failing, terminals: terminals.sessions, agentChats }, request())

    expect([result.run, result.chat]).toEqual([RUN, null])
    expect(result.problem).toContain('Run #2 is queued')
    expect(result.problem).toContain('The chat store is full.')
    expect(result.problem).toContain('waiting for an orchestrator')
    expect(terminals.host.spawns).toEqual([])
  })
})

describe('Start run with an agent: a terminal that cannot start', () => {
  const NOT_STARTED = [
    ['a spawn that fails', (): void => terminals.host.failNextSpawn(new Error('posix_spawnp failed.')), 'posix_spawnp failed'],
    ['a signed-out agent', (): void => void (terminals.auth.status = { state: 'signed_out', reason: 'Claude Code is signed out.' }), 'Claude Code is signed out'],
    ['a folder no longer tracked', (): void => void terminals.tracked.delete(terminals.repo), 'no longer tracked']
  ] as const

  it.each(NOT_STARTED)('removes the chat again and leaves the run queued with the reason, for %s', async (_name, arrange, reason) => {
    const { records, runs } = rig()
    arrange()

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    expect([result.run, result.chat]).toEqual([RUN, null])
    expect(result.problem).toContain('Run #2 is queued, but Claude Code could not be started')
    expect(result.problem).toContain(reason)
    expect(result.problem).toContain('waiting for an orchestrator')
    expect(chats()).toEqual([])
    expect(terminals.revoked).toEqual(terminals.steps.filter((step) => step.startsWith('grant:')).map((step) => step.slice('grant:'.length)))
  })

  it('names an agent that is not connected, and leaves no chat behind', async () => {
    terminals.cleanup()
    terminals = terminalRig({ agents: [builtInAgent('autonomous')] })
    const { records, runs } = rig()

    const result = await startOrchestratorRun({ runs, chats: records, terminals: terminals.sessions, agentChats }, request())

    expect(result.chat).toBeNull()
    expect(result.problem).toContain('No connected agent has the id claude')
    expect(chats()).toEqual([])
  })

  it('keeps the chat, and says why, when the terminal cannot start and the chat cannot be removed either', async () => {
    const { records, runs, errors } = rig()
    terminals.host.failNextSpawn(new Error('posix_spawnp failed.'))
    const stuck: ChatRecords = { ...records, deleteChat: () => Promise.reject(new Error('disk is read-only')) }

    const result = await startOrchestratorRun({ runs, chats: stuck, terminals: terminals.sessions, agentChats, onError: (error) => errors.push(error) }, request())

    expect(result.chat).toMatchObject({ runId: 'rn_2' })
    expect(result.problem).toContain('posix_spawnp failed')
    expect(chats()).toHaveLength(1)
    expect(errors.map((error) => (error as Error).message)).toEqual(['disk is read-only'])
  })
})
