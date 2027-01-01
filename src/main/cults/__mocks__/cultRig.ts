/**
 * Cult runs over the real pieces, for the launcher's and the supervisor's tests: desktop workspaces (a sanctum's in db
 * mode, on a folder that is not a Git repository, through the real Git adapter), real chat grants with mailbox binding,
 * the cult store on a real app database, the sanctum registry and the members' control files on disk, and the members
 * on the fake GUI member host (`fakeMemberHost.ts`); the chat store and its non-cult chats are the terminal rig's
 * (`terminalSessionsRig`). Not shipped.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../../../core/db/database'
import { DomainError } from '../../../core/errors'
import { openWorkspace } from '../../../core/workspace'
import type { CultInput } from '../../../shared/cults/cult'
import type { TrackedFolderView } from '../../../shared/desktop/api'
import { removeScratch } from '../../../test/removeScratch'
import { createSequentialIds, createTestClock } from '../../../test/testContext'
import { TEST_STORAGE } from '../../../test/workspaceHarness'
import { builtInAgent, connectedAgents } from '../../agents/__mocks__/chatFixtures'
import { createChatGrants, type ChatGrants } from '../../agents/chatGrants'
import { createChatHandlers, type ChatHandlers } from '../../agents/chatHandlers'
import { createChatRecords, type ChatRecords } from '../../agents/chatRecords'
import { createTestWorkspacePool, type TestWorkspacePool } from '../../desktop/__mocks__/projectWorkspaceFixture'
import { openAppDatabase } from '../../desktop/appDatabase'
import { cliFor, terminalRig, type TerminalRig } from '../../terminals/__mocks__/terminalSessionsRig'
import { removeOmpFolder } from '../../terminals/ompSession'
import { endingTerminals } from '../../terminals/terminalSessions'
import { createCultControl, type CultControl } from '../cultControl'
import { createCultDocuments, type CultDocuments } from '../cultDocuments'
import { createCultLauncher, type CultLauncher } from '../cultLauncher'
import { createCultStore, type CultStore } from '../cultStore'
import { cheapest, parseOmpModels } from '../ompModels'
import { createSanctumRegistry, withSanctums, type SanctumRegistry } from '../sanctumRegistry'
import { createPlanForgeCouncil, type PlanForgeCouncil } from '../planForgeCouncil'
import type { CultMemberHost } from '../cultMemberHost'
import { FakeMemberHost, type FakeMember } from './fakeMemberHost'

const MODELS = readFileSync(new URL('../__fixtures__/omp-models.json', import.meta.url), 'utf8')
export const CHEAPEST = cheapest(parseOmpModels(MODELS, ['anthropic']) ?? [])!.id
export const MAGOS_MODEL = 'anthropic/claude-opus-4-5'
export const CHARTER = 'Polish the brass reliquary until it reflects the Omnissiah.'

export interface CultHarness {
  rig: TerminalRig
  /** The cult members' host: every member's fake launch, and what was done to it. */
  host: FakeMemberHost
  pool: TestWorkspacePool
  cults: CultStore
  sanctums: SanctumRegistry
  gates: { resolve(path: string): string | null; list(): TrackedFolderView[] }
  records: ChatRecords
  grants: ChatGrants
  control: CultControl
  launcher: CultLauncher
  handlers: ChatHandlers
  dmHome: string
  /** The Plan Forge council over the rig's store and workspaces; every launch binds a Plan Forge run through it. */
  council: PlanForgeCouncil
  /** The cult store's app database (`app-*` under the scratch folder); the harness closes it before removing the folder. */
  appDb: Db
  /** Founding documents under the rig's user data, through a scripted native dialog (`picks`). */
  documents: CultDocuments
  /** What the documents' native dialog answers next. */
  picks: { next: { canceled: boolean; filePaths: string[] } }
}

interface CultHarnessOptions {
  /** The cult store's clock; the store's own by default. */
  now?: () => string
}

function workspacePool(root: string, dmHome: string): TestWorkspacePool {
  const clock = createTestClock('2026-11-26T09:00:00.000Z')
  const ids = createSequentialIds()
  // No fake Git: the sanctum is a plain folder, and the real adapter must cope with that.
  return createTestWorkspacePool((repoRoot) =>
    openWorkspace({ repoRoot, role: 'desktop', label: 'Desktop', transport: 'desktop', homeDir: dmHome, clock, ids, ...TEST_STORAGE })
  , root)
}

/** The same gates main has: tracked folders (the rig's), then registered sanctums. */
function gatesOf(rig: TerminalRig, sanctums: SanctumRegistry): CultHarness['gates'] {
  const folders = {
    resolve: (path: string) => (rig.tracked.has(path) ? path : null),
    list: () => [...rig.tracked].map((path) => ({ path }) as TrackedFolderView)
  }
  return withSanctums(folders, sanctums)
}

function grantsOver(gates: CultHarness['gates'], pool: TestWorkspacePool): ChatGrants {
  return createChatGrants({
    workspaceFor: (folder) => {
      if (gates.resolve(folder) !== folder) throw new DomainError('unauthorized', 'That folder is not tracked by Dark Mechanicus.')
      return pool.get(folder)
    },
    cliFor,
    minutes: 12 * 60,
    log: () => {}
  })
}

function handlersOver(gates: CultHarness['gates'], records: ChatRecords): ChatHandlers {
  const unused = {} as never
  // Cults run with desktop control off: no chat's voice is locked.
  return createChatHandlers({ registry: gates, agents: { get: () => builtInAgent('omp') }, chats: records, terminals: unused, agentChats: unused, plannerAgents: unused, runs: unused, transfers: unused, kanban: unused, voiceLock: { locked: () => false, owner: () => null } })
}

function rigOver(late: { gates: CultHarness['gates'] | null; grants: ChatGrants | null }): TerminalRig {
  const rig = terminalRig({
    agents: [builtInAgent('omp')],
    killSettlesAtOnce: true,
    deps: () => ({
      folders: { trackedFolder: (path) => late.gates!.resolve(path) },
      issueChatCli: (folder, grant, chat) => late.grants!.issueChatCli(folder, grant, chat),
      // As main's terminals do: each launch binds its grant to the chat and its generation, for the control pipe.
      bindChatGrant: (grantId, identity) => late.grants!.bindChatGrant(grantId, identity),
      revokeChatGrant: async (grantId) => {
        rig.revoked.push(grantId)
        await late.grants!.revokeChatGrant(grantId)
      },
      renewChatGrant: async (grantId) => {
        rig.renewed.push(grantId)
        await late.grants!.renewChatGrant(grantId)
      }
    })
  })
  return rig
}

export async function cultHarness(options: CultHarnessOptions = {}): Promise<CultHarness> {
  const late: { gates: CultHarness['gates'] | null; grants: ChatGrants | null } = { gates: null, grants: null }
  const rig = rigOver(late)
  const dmHome = join(rig.root, 'dm-home')
  const pool = workspacePool(rig.root, dmHome)
  await pool.get(rig.repo).initializeRepository({ name: 'repo', mode: 'db' })
  const sanctums = createSanctumRegistry({ userData: rig.userData })
  const gates = (late.gates = gatesOf(rig, sanctums))
  const grants = (late.grants = grantsOver(gates, pool))
  const host = new FakeMemberHost({ userData: rig.userData, store: rig.store, grants, clock: rig.clock, revoked: rig.revoked, renewed: rig.renewed })
  const records = endingTerminals(
    createChatRecords({ store: rig.store, agentFor: connectedAgents([builtInAgent('omp'), builtInAgent('antigravity')]), removeOmpFolder: (id) => removeOmpFolder(rig.userData, id) }),
    rig.sessions
  )
  // Thrown away with the scratch folder, like the workspaces' TEST_STORAGE: no WAL sync per commit.
  const appDb = openAppDatabase(mkdtempSync(join(rig.root, 'app-')), { synchronous: 'off' })
  // Picked files: what the native dialog answers next, set by a test (cancelled by default).
  const picks: CultHarness['picks'] = { next: { canceled: true, filePaths: [] } }
  const documents = createCultDocuments({ userData: rig.userData, dialog: async () => picks.next })
  const cults = createCultStore({ db: appDb, documents, ...(options.now === undefined ? {} : { now: options.now }) })
  const control = createCultControl({ userData: rig.userData, epochOf: (chatId) => host.generationOf(chatId), host })
  const workspaceFor = (folder: string) => {
    if (gates.resolve(folder) !== folder) throw new DomainError('unauthorized', 'That folder is not tracked by Dark Mechanicus.')
    return pool.get(folder)
  }
  const council = createPlanForgeCouncil({ cults, workspaceFor, grantIdsOf: (run, chatId) => rig.store.getChat({ folder: run.workDir, id: chatId })?.grantIds ?? [] })
  const launcher = createCultLauncher({
    cults, documents, folders: { resolve: (path) => (rig.tracked.has(path) ? path : null) }, sanctums, chats: records, host, control,
    workspaceFor: (folder) => {
      const workspace = workspaceFor(folder)
      // The chat store keeps chats only in folders it can find; a sanctum is one from now on.
      rig.chatFs.folders.add(folder)
      return workspace
    },
    closeWorkspace: (folder) => pool.close(folder),
    cheapestModel: async () => CHEAPEST,
    userData: rig.userData,
    dmHome,
    bindTarget: (run) => council.bind(run),
    clock: rig.clock
  })
  return { rig, host, pool, cults, sanctums, gates, records, grants, control, launcher, handlers: handlersOver(gates, records), dmHome, council, appDb, documents, picks }
}

/**
 * Quits the terminals (every fake PTY told to exit), closes the workspaces and the app database, then removes the scratch
 * folder. Windows cannot delete a database file that is still open, and the removal's retries would outlast the hook.
 */
export async function disposeCultHarness(h: CultHarness): Promise<void> {
  h.host.dispose()
  const disposing = h.rig.sessions.dispose()
  for (const pty of h.rig.host.spawns) if (!pty.exited) pty.exit({ exitCode: 0, signal: null })
  await disposing
  await h.pool.closeAll()
  h.appDb.close()
  removeScratch(h.rig.root)
}

export function folderCultInput(h: CultHarness, overrides: Partial<CultInput> = {}): CultInput {
  return {
    name: 'Order of the Cog', charter: CHARTER, scope: 'folder', folderPath: h.rig.repo, archetype: 'general',
    magosName: 'Magos Ferrum', magosModelId: MAGOS_MODEL, defaultTimeLimitMs: 60 * 60_000, ...overrides
  }
}

/** The member's latest launch on the fake host (a chat record's, or a member's). */
export function ptyOf(h: CultHarness, chat: { id: string } | { chatId: string }): FakeMember {
  return h.host.memberOf('chatId' in chat ? chat.chatId : chat.id)
}

/** The harness's host for a supervisor, hearing members' exits only while `hearing()` holds (a crashed app hears none). */
export function hearingHost(h: CultHarness, hearing: () => boolean): CultMemberHost {
  const { host } = h
  return {
    start: (chat, input) => host.start(chat, input),
    endGracefully: (chatId) => host.endGracefully(chatId),
    kill: (chatId) => host.kill(chatId),
    resume: (chatId) => host.resume(chatId),
    onExit: (listener) => host.onExit((chatId) => {
      if (hearing()) listener(chatId)
    }),
    onLaunch: (listener) => host.onLaunch(listener),
    isRunning: (chatId) => host.isRunning(chatId),
    generationOf: (chatId) => host.generationOf(chatId),
    pidOf: (chatId) => host.pidOf(chatId),
    attachGrant: (chatId, grantId) => host.attachGrant(chatId, grantId),
    detachGrant: (chatId, grantId) => host.detachGrant(chatId, grantId),
    applyControl: (chatId, request) => host.applyControl(chatId, request),
    agentOf: (chatId) => host.agentOf(chatId),
    isBusy: () => host.isBusy()
  }
}
