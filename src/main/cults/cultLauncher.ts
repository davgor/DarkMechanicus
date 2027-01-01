/**
 * Launching a cult run (`docs/design/cults.md`): its workspace, and its members as Skitarii (OMP) chats made through the
 * ordinary chat records and hosted on GUI chat sessions (`cultMemberHost.ts`), so mailbox binding works unchanged.
 *
 * **Workspace.** A folder cult works in its tracked folder, checked again at each launch. A project-less cult works in
 * its sanctum (`sanctumRegistry.ts`), created and registered here, then set up as a **db-mode** workspace: its records
 * live in `dbProjectDir(sanctum, dmHome)` and nothing is written into the sanctum folder, which is not a Git repository.
 *
 * **Members.** Each member chat records `cultRunId` and `cultRole` (main leaves member chats out of the folder chat
 * lists), is titled with the member's display name and runs on its model (`--model`, checked by `isSafeModelId`; an
 * acolyte defaults to the cheapest signed-in model). The Magos holds an `orchestrator` grant and an acolyte a `worker`
 * grant, both issued with an explicit Allow save **false** (an orchestrator grant defaults to true); the supervisor
 * upgrades the Magos when an `allow_save` petition is approved. Each member's rules (`cultRules.ts`) are written before
 * its start and appended to its instructions; its first prompt is the charter (Magos) or its mission (acolyte).
 *
 * **Ending.** `endMember` asks a member's CLI to exit through its trusted control file (`cultControl.ts`: the Skitarii
 * extension calls `ctx.shutdown()`), ends it gracefully (stdin closed, `CultMemberHost.endGracefully`) after
 * `EXIT_KEYS_AFTER_MS` when it still runs, and kills its tree when it has not exited within `GRACEFUL_EXIT_MS`; its
 * grants are revoked by the host on every way out. Deleting a cult deletes its member chats (records, transcripts,
 * mailboxes, own folders, and grants with their processes), then the cult, then its sanctum and the sanctum's database
 * project.
 * A run's graceful end keeps its Magos running as a conversation; the next launch of the cult ends every such Magos
 * gracefully before its own Magos starts (one that cannot be ended is reported, never in the launch's way), and writes
 * the handoff files of the cult's earlier runs (`cultHandoff.ts`), which every member's rules list.
 * **A launch** gives up when its Magos is not running `LAUNCH_TIMEOUT_MS` after its run was recorded (the run ends
 * `failed`), or at once when its caller's signal aborts (Kill now, Stop or quit while the run is `starting`); a Magos
 * whose start answers after that is ended.
 * The supervisor (`cultSupervisor.ts`) times, pauses and shuts runs down through this module.
 */
import { rm } from 'node:fs/promises'
import { dbProjectDir } from '../../core/repo/storageMode'
import { DomainError, fail } from '../../core/errors'
import type { ChatRecord, ChatRole } from '../../shared/agents/chat'
import { isSafeModelId } from '../../shared/agents/models'
import type { RosterSlot } from '../../shared/cults/archetypes'
import { LIVE_MEMBER_STATES, type CultAgent, type CultMemberView, type CultRunView, type CultView, type MemberRole, type RunStartInput } from '../../shared/cults/cult'
import { cultistName } from '../../shared/cults/names'
import type { ChatRecords } from '../agents/chatRecords'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import type { CultControl } from './cultControl'
import type { CultDocuments } from './cultDocuments'
import { writeHandoffs } from './cultHandoff'
import type { CultMemberHost, CultMemberLaunch } from './cultMemberHost'
import { acolyteMission, acolyteRules, magosRules, type CultRunContext, type MemberWorkerType, type PlanTarget, MAX_PREVIOUS_RUNS, type PreviousRun } from './cultRules'
import type { CultStore } from './cultStore'
import { type SupervisorClock, systemClock } from './runTimer'
import type { SanctumRegistry } from './sanctumRegistry'

/** The agent every cult member runs: Skitarii (OMP), whose chats have mailboxes. */
/** How long the control file's `shutdown` gets before the member is ended gracefully: the extension polls it every second. */
export const EXIT_KEYS_AFTER_MS = 2_000
/** How long a member's CLI gets to exit on its own before its tree is killed. */
export const GRACEFUL_EXIT_MS = 5_000
/** How long a launch may take from recording its run until its Magos runs; past it the run ends `failed`. */
export const LAUNCH_TIMEOUT_MS = 3 * 60_000

interface CultLauncherDeps {
  cults: Pick<CultStore, 'getCult' | 'getRun' | 'runFounding' | 'startRun' | 'transitionRun' | 'addMember' | 'updateMember' | 'listMembers' | 'listWorkerTypes' | 'listRuns' | 'deleteCult' | 'listReports' | 'listJobs'>
  /** Where the handoff files of the cult's earlier runs are written (`cultHandoff.ts`). */
  documents: Pick<CultDocuments, 'storeHandoff' | 'handoffPath'>
  /** The Folders registry: what a folder cult's folder must still be tracked in. */
  folders: { resolve(path: string): string | null }
  sanctums: Pick<SanctumRegistry, 'create' | 'remove' | 'pathOf'>
  /** The chat records, with deleting a chat also ending its process. */
  chats: Pick<ChatRecords, 'createChat' | 'deleteChat'>
  /** Where the members run: GUI chat sessions. */
  host: Pick<CultMemberHost, 'start' | 'endGracefully' | 'kill' | 'isRunning' | 'onExit'>
  /** The members' trusted control files, through which a graceful end asks the CLI to exit. */
  control: Pick<CultControl, 'send'>
  /** The desktop's own workspace of a tracked folder or a registered sanctum (the sanctum-aware `desktopWorkspace`). */
  workspaceFor: (folder: string) => Pick<ProjectWorkspace, 'initializeRepository' | 'getEpic'>
  /** Closes the desktop's workspace of a folder, before its database project is removed. */
  closeWorkspace: (folder: string) => Promise<void>
  /** The id of the cheapest signed-in OMP model (`cheapest` over the model catalog); null when there is none. */
  cheapestModel: (agent: CultAgent) => Promise<string | null>
  userData: string
  /** The Dark Mechanicus home, where db-mode projects live (`dbProjectDir`). */
  dmHome: string
  /** Binds a Plan Forge run to its target's revisions before its Magos starts (`PlanForgeCouncil.bind`). */
  bindTarget?: (run: CultRunView) => Promise<void>
  /** The timeouts of a graceful end; the system's by default. */
  clock?: Pick<SupervisorClock, 'after'>
  /** Told of a control write that failed during a graceful end. */
  onError?: (error: unknown) => void
}

/** An acolyte as the Magos (or the person) summons it; the name is generated when absent. */
export interface AcolyteRequest {
  name?: string
  mission: string
  model?: string | null
  tier?: string | null
  tierReason?: string | null
  slotId?: string | null
  runWorkerTypeId?: string | null
}

/** A member started: its chat, its membership, and how its start on the member host went. */
export interface LaunchedMember {
  chat: ChatRecord
  member: CultMemberView
  start: CultMemberLaunch
}

/** What the caller of a launch is told and can do while the run's Magos is still starting. */
interface LaunchControl {
  /** Told of the run as soon as it is recorded, before its Magos starts. */
  onRun?(run: CultRunView): void
  /**
   * Aborting it gives the launch up at once (`cancelled`): the run is left in `starting` for the caller to end, and a
   * Magos whose start finishes later is ended.
   */
  signal?: AbortSignal
}

/** A launched run, `running`, with its Magos. */
export interface LaunchedRun {
  run: CultRunView
  magos: LaunchedMember
}

export interface CultLauncher {
  /** The cult's tracked folder (still tracked), or its sanctum, created, registered and set up in db mode. */
  prepareWorkspace(cult: CultView): Promise<string>
  /**
   * Prepares the workspace, records the run, and starts its Magos; the run is `running` once the Magos runs. A launch
   * still starting its Magos `LAUNCH_TIMEOUT_MS` after the run was recorded ends the run `failed` (`timeout`).
   */
  launch(cultId: string, options?: Omit<RunStartInput, 'workDir'>, control?: LaunchControl): Promise<LaunchedRun>
  startMagos(run: CultRunView): Promise<LaunchedMember>
  startAcolyte(run: CultRunView, request: AcolyteRequest): Promise<LaunchedMember>
  endMember(chatId: string, options: { graceful: boolean }): Promise<void>
  /** Deletes the cult with its member chats, grants and sanctum; refused (`active_run_exists`) while a run is active. */
  deleteCult(cultId: string): Promise<void>
}

function requireCult(deps: CultLauncherDeps, cultId: string): CultView {
  return deps.cults.getCult(cultId) ?? fail('not_found', `No cult ${cultId}.`)
}

function folderWorkspace(deps: CultLauncherDeps, cult: CultView): string {
  const folder = cult.folderPath ?? fail('invalid_state', `Cult ${cult.name} has no folder.`)
  return deps.folders.resolve(folder) ?? fail('unauthorized', `The folder ${folder} of cult ${cult.name} is not tracked by Dark Mechanicus.`)
}

/** A rerun's sanctum is already set up: initializing it again reports `alreadyInitialized` and reuses its db project. */
async function sanctumWorkspace(deps: CultLauncherDeps, cult: CultView): Promise<string> {
  const sanctum = await deps.sanctums.create(cult.id)
  await deps.workspaceFor(sanctum).initializeRepository({ name: cult.name, mode: 'db' })
  return sanctum
}

/** A model for the command line: refused unless `isSafeModelId` passes it, never silently dropped. */
function checkedModel(model: string | null, who: string): string | null {
  if (model !== null && (model === 'default' || !isSafeModelId(model))) fail('invalid_input', `${JSON.stringify(model)} is not a model id ${who} can run on.`)
  return model
}

async function planTarget(deps: CultLauncherDeps, cult: CultView, workDir: string): Promise<PlanTarget | null> {
  if (cult.archetype !== 'plan_forge' || cult.targetEpicId === null) return null
  const epic = await deps.workspaceFor(workDir).getEpic({ epicId: cult.targetEpicId })
  return { epicId: epic.id, savedRevision: epic.currentRevisionNumber, draftRevision: epic.draftRevision }
}

/**
 * The run's context for its members' rules. `previousRuns` is given at launch, which writes their handoff files; an
 * acolyte summoned later is told of the same runs, whose files are already written.
 */
async function runContext(deps: CultLauncherDeps, cult: CultView, run: CultRunView, previousRuns = previousRunsOf(deps, run)): Promise<CultRunContext> {
  return {
    cultName: cult.name,
    archetype: cult.archetype,
    magosName: cult.magosName,
    cap: run.cap,
    timeLimitMs: run.timeLimitMs,
    acolyteGraceMs: run.acolyteGraceMs,
    magosWindowMs: run.magosWindowMs,
    slots: cult.slots,
    target: await planTarget(deps, cult, run.workDir),
    founding: deps.cults.runFounding(run.id),
    agent: cult.agent,
    previousRuns
  }
}

/** The earlier ended runs of the run's cult that started before it, with their handoff files as launch wrote them. */
function previousRunsOf(deps: CultLauncherDeps, run: CultRunView): PreviousRun[] {
  const earlier = deps.cults.listRuns(run.cultId).filter((other) => other.state === 'ended' && other.id !== run.id && other.startedAt <= run.startedAt)
  return earlier.slice(0, MAX_PREVIOUS_RUNS).map((other) => ({
    startedAt: other.startedAt, endReason: other.endReason, handoffPath: deps.documents.handoffPath(other.cultId, other.id), shrinePath: other.shrinePath
  }))
}

interface MemberLaunch {
  run: CultRunView
  role: MemberRole
  name: string
  agent: CultAgent
  model: string | null
  firstPrompt: string
  rules: (name: string) => string
  membership: Omit<Parameters<CultLauncherDeps['cults']['addMember']>[1], 'chatId' | 'role' | 'displayName'>
}

const GRANT_ROLE: Readonly<Record<MemberRole, ChatRole>> = { magos: 'orchestrator', acolyte: 'worker' }

/** Creates the member's chat and membership, then starts it on the host with its first prompt, role and rules. */
async function startMember(deps: CultLauncherDeps, launch: MemberLaunch): Promise<LaunchedMember> {
  const { run, role, name } = launch
  const chat = await deps.chats.createChat({
    folder: run.workDir, agent: launch.agent, model: launch.model, role: GRANT_ROLE[role], allowSave: false,
    title: name, firstPrompt: launch.firstPrompt, cultRunId: run.id, cultRole: role
  })
  let member: CultMemberView
  let rules: string
  try {
    member = deps.cults.addMember(run.id, { chatId: chat.id, role, displayName: name, model: launch.model, ...launch.membership })
    rules = launch.rules(member.displayName)
  } catch (error) {
    await deps.chats.deleteChat(chat)
    throw error
  }
  const start = await deps.host.start(chat, { kickoff: launch.firstPrompt, cultRole: role, rules })
  return { chat, member, start }
}

function memberWorkerType(deps: CultLauncherDeps, cult: CultView, run: CultRunView, request: AcolyteRequest): MemberWorkerType | null {
  if (request.slotId != null) {
    const slot: RosterSlot = cult.slots.find((candidate) => candidate.id === request.slotId) ?? fail('invalid_input', `The cult has no roster slot ${request.slotId}.`)
    return { kind: 'slot', slot }
  }
  if (request.runWorkerTypeId == null) return null
  const type = deps.cults.listWorkerTypes(run.id).find((candidate) => candidate.id === request.runWorkerTypeId)
  return type === undefined ? fail('invalid_input', `The run has no worker type ${request.runWorkerTypeId}.`) : { kind: 'run', type }
}

async function startAcolyte(deps: CultLauncherDeps, run: CultRunView, request: AcolyteRequest): Promise<LaunchedMember> {
  const cult = requireCult(deps, run.cultId)
  const workerType = memberWorkerType(deps, cult, run, request)
  const model = checkedModel(request.model ?? (await deps.cheapestModel(cult.agent)), 'an acolyte')
  const taken = deps.cults.listMembers(run.id).map((member) => member.displayName)
  const name = request.name?.trim() || cultistName(taken, 'acolyte', `${run.id}:${taken.length}`)
  const context = await runContext(deps, cult, run)
  return startMember(deps, {
    run, role: 'acolyte', name, agent: cult.agent, model,
    firstPrompt: acolyteMission(request.mission, workerType),
    rules: (displayName) => acolyteRules(context, { name: displayName, workerType }),
    membership: {
      mission: request.mission, tier: request.tier ?? null, tierReason: request.tierReason ?? null,
      slotId: request.slotId ?? null, runWorkerTypeId: request.runWorkerTypeId ?? null
    }
  })
}

async function startMagos(deps: CultLauncherDeps, run: CultRunView, previousRuns?: PreviousRun[]): Promise<LaunchedMember> {
  const cult = requireCult(deps, run.cultId)
  const model = checkedModel(cult.magosModelId ?? (await deps.cheapestModel(cult.agent)), 'the Magos')
  const context = await runContext(deps, cult, run, previousRuns)
  return startMember(deps, {
    run, role: 'magos', name: cult.magosName, agent: cult.agent, model, firstPrompt: cult.charter,
    rules: (displayName) => magosRules({ ...context, magosName: displayName }),
    membership: {}
  })
}

/**
 * Every Magos of the cult's ended runs still kept open as a conversation is ended gracefully, one after another. One
 * that cannot be ended is reported and left: an earlier run's conversation never stops the next run from starting.
 */
async function endKeptMagi(deps: CultLauncherDeps, cultId: string): Promise<void> {
  for (const run of deps.cults.listRuns(cultId)) {
    if (run.state !== 'ended') continue
    for (const member of deps.cults.listMembers(run.id)) {
      if (member.role !== 'magos' || !deps.host.isRunning(member.chatId)) continue
      try {
        await gracefulEnd(deps, member.chatId)
      } catch (error) {
        deps.onError?.(error)
      }
    }
  }
}

/** Everything a launch does between recording its run and its Magos's start answering. */
async function startFirstMagos(deps: CultLauncherDeps, cult: CultView, run: CultRunView): Promise<LaunchedMember> {
  await endKeptMagi(deps, cult.id)
  await deps.bindTarget?.(run)
  const previousRuns = writeHandoffs(deps.cults, deps.documents, cult, run.id)
  return startMagos(deps, run, previousRuns)
}

/**
 * When a launch gives up: `reached` rejects with `timeout` after `LAUNCH_TIMEOUT_MS`, or with `cancelled` once `signal`
 * aborts; `given` answers the error it rejected with, and `clear` drops both.
 */
function launchLimit(deps: CultLauncherDeps, signal: AbortSignal | undefined) {
  const cancels: (() => void)[] = []
  let given: DomainError | null = null
  // The repository's ES library predates Promise.withResolvers.
  const reached = new Promise<never>((_, reject) => {
    const giveUp = (error: DomainError): void => {
      given = error
      reject(error)
    }
    const minutes = LAUNCH_TIMEOUT_MS / 60_000
    cancels.push((deps.clock ?? systemClock).after(() => giveUp(new DomainError('timeout', `The Magos did not start within ${minutes} minutes.`)), LAUNCH_TIMEOUT_MS))
    if (signal === undefined) return
    const cancel = (): void => giveUp(new DomainError('cancelled', 'The run was ended while its Magos was starting.'))
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    cancels.push(() => signal.removeEventListener('abort', cancel))
  })
  void reached.catch(() => undefined)
  return {
    reached,
    given: (): DomainError | null => given,
    clear: (): void => {
      for (const cancel of cancels.splice(0)) cancel()
    }
  }
}

/** A Magos whose start answered after its launch gave up: no longer a member, and its process ended. */
async function endLateMagos(deps: CultLauncherDeps, runId: string, magos: LaunchedMember): Promise<void> {
  const member = deps.cults.listMembers(runId).find((candidate) => candidate.chatId === magos.chat.id)
  if (member !== undefined && LIVE_MEMBER_STATES.includes(member.state)) deps.cults.updateMember(runId, member.chatId, { state: 'left' })
  await deps.host.kill(magos.chat.id)
}

async function launch(deps: CultLauncherDeps, launcher: CultLauncher, cultId: string, request: { options: Omit<RunStartInput, 'workDir'>; control: LaunchControl }) {
  const { options, control } = request
  const cult = requireCult(deps, cultId)
  const workDir = await launcher.prepareWorkspace(cult)
  const run = deps.cults.startRun(cultId, { workDir, ...options })
  control.onRun?.(run)
  const starting = startFirstMagos(deps, cult, run)
  const limit = launchLimit(deps, control.signal)
  try {
    const magos = await Promise.race([starting, limit.reached])
    if (magos.start.state !== 'running') fail('internal_error', `The Magos did not start: ${magos.start.message}`)
    return { run: deps.cults.transitionRun(run.id, { type: 'started' }), magos }
  } catch (error) {
    const given = limit.given()
    // A start that fails after the launch gave up has nothing left to end.
    if (given !== null) void starting.then((magos) => endLateMagos(deps, run.id, magos), () => undefined).catch((late: unknown) => deps.onError?.(late))
    // A cancelled launch's run is ended by whoever cancelled it (Kill now, Stop, quit), with its own reason.
    if (given?.code !== 'cancelled' && deps.cults.getRun(run.id)?.state !== 'ended') {
      deps.cults.transitionRun(run.id, { type: 'abort', reason: 'failed' }, error instanceof Error ? error.message.slice(0, 2000) : undefined)
    }
    throw error
  } finally {
    limit.clear()
  }
}

/** Ends the member's process (its grants revoked), then deletes its chat; one already gone is not an error. */
async function deleteMemberChat(deps: CultLauncherDeps, ref: Pick<ChatRecord, 'folder' | 'id'>): Promise<void> {
  await deps.host.kill(ref.id)
  try {
    await deps.chats.deleteChat(ref)
  } catch (error) {
    if (!(error instanceof DomainError && error.code === 'not_found')) throw error
  }
}

async function deleteCult(deps: CultLauncherDeps, cultId: string): Promise<void> {
  const cult = requireCult(deps, cultId)
  const runs = deps.cults.listRuns(cultId)
  if (runs.some((run) => run.state !== 'ended')) fail('active_run_exists', 'End the cult run before deleting the cult.')
  for (const run of runs) {
    for (const member of deps.cults.listMembers(run.id)) await deleteMemberChat(deps, { folder: run.workDir, id: member.chatId })
  }
  deps.cults.deleteCult(cultId)
  if (cult.scope !== 'sanctum') return
  const sanctum = deps.sanctums.pathOf(cultId)
  await deps.closeWorkspace(sanctum)
  await deps.sanctums.remove(cultId)
  await rm(dbProjectDir(sanctum, deps.dmHome), { recursive: true, force: true })
}

/** Resolves `ms` from now on the launcher's clock, or as soon as the member exits; `cancel` drops both. */
function exitOrAfter(deps: CultLauncherDeps, chatId: string, ms: number): { done: Promise<void>; cancel: () => void } {
  const cancels: (() => void)[] = []
  const done = new Promise<void>((resolve) => {
    cancels.push((deps.clock ?? systemClock).after(resolve, ms))
    cancels.push(deps.host.onExit((exited) => {
      if (exited === chatId) resolve()
    }))
  })
  return { done, cancel: () => cancels.forEach((cancel) => cancel()) }
}

/** Waits up to `ms` for the member to exit; true when it still runs. */
async function stillRunningAfter(deps: CultLauncherDeps, chatId: string, ms: number): Promise<boolean> {
  if (!deps.host.isRunning(chatId)) return false
  const wait = exitOrAfter(deps, chatId, ms)
  await wait.done
  wait.cancel()
  return deps.host.isRunning(chatId)
}

/**
 * The control file's `shutdown`, then the host's graceful end (stdin closed) after `EXIT_KEYS_AFTER_MS`, then a kill
 * when the member still runs `GRACEFUL_EXIT_MS` after the request.
 */
async function gracefulEnd(deps: CultLauncherDeps, chatId: string): Promise<void> {
  if (!deps.host.isRunning(chatId)) return deps.host.kill(chatId)
  deps.control.send(chatId, { action: 'shutdown' }).catch((error: unknown) => deps.onError?.(error))
  let ending: Promise<void> = Promise.resolve()
  if (await stillRunningAfter(deps, chatId, EXIT_KEYS_AFTER_MS)) {
    ending = deps.host.endGracefully(chatId)
    // Awaited after the kill below: a failure meanwhile must not surface as an unhandled rejection.
    ending.catch(() => undefined)
  }
  if (await stillRunningAfter(deps, chatId, GRACEFUL_EXIT_MS - EXIT_KEYS_AFTER_MS)) await deps.host.kill(chatId)
  await ending
}

export function createCultLauncher(deps: CultLauncherDeps): CultLauncher {
  const launcher: CultLauncher = {
    prepareWorkspace: async (cult) => (cult.scope === 'folder' ? folderWorkspace(deps, cult) : sanctumWorkspace(deps, cult)),
    launch: (cultId, options = {}, control = {}) => launch(deps, launcher, cultId, { options, control }),
    startMagos: (run) => startMagos(deps, run),
    startAcolyte: (run, request) => startAcolyte(deps, run, request),
    endMember: (chatId, { graceful }) => (graceful ? gracefulEnd(deps, chatId) : deps.host.kill(chatId)),
    deleteCult: (cultId) => deleteCult(deps, cultId)
  }
  return launcher
}
