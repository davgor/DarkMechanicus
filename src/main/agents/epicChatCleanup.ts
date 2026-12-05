/**
 * When an epic completes, the person is asked once whether to archive or delete the agent chats that worked on it
 * (`chats:epicCleanups`, `chats:cleanUpEpic`). Main decides which chats belong to the epic and which epics are due:
 *
 * - A chat belongs to an epic when its `epicId`, `transferEpicId` or board `conversation.epicId` names it, or its
 *   `runId` is one of the epic's runs. Archived chats, tooling-repair chats (`repairIncidentId`) and cult members
 *   (`cultRunId`, which only the cult views show) are never listed; a chat bound only to a Kanban card never matches.
 * - The "already asked" markers live in the desktop-local app database (`app_meta` in Electron userData), never in a
 *   project's or Forge World's records: they are this installation's prompts, not shared state.
 * - Baseline: the first time this store is read it records `since` (now). Only epics completed at or after `since`
 *   are ever asked about, so the first launch after the upgrade does not ask about every historical completed epic,
 *   while an epic that completed later with the app closed is asked about on the next launch, once.
 *
 * Archive stops the chat's GUI process and terminal, suspends its mailbox and marks it `archived` (as the Forge World
 * resolver is archived); delete runs the ordinary chat deletion (`finishDeletion`). Each chat is handled on its own:
 * one that fails is reported with its error and the rest are still handled.
 */
import { z } from 'zod'
import type { IpcMain } from 'electron'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import { parseInput, stableId } from '../../core/schemas'
import { chatIdSchema, type ChatRecord } from '../../shared/agents/chat'
import type { ChatPushEvent, EpicCleanupChatResult, EpicCleanupPrompt } from '../../shared/agents/chatApi'
import type { CommandResult, TrackedFolderView } from '../../shared/desktop/api'
import type { EpicSummaryView } from '../../shared/domain/views'
import { answer, chatFolder, folderSchema } from './chatHandlers'
import type { ChatRecords } from './chatRecords'
import type { ChatRef, ChatStore } from './chatStore'

const SINCE_KEY = 'epicChatCleanup.since'
const PROMPTED_PREFIX = 'epicChatCleanup.prompted:'

const epicIdSchema = stableId.regex(/^ep_/)
const cleanUpSchema = z.strictObject({
  folder: folderSchema,
  epicId: epicIdSchema,
  action: z.enum(['archive', 'delete', 'keep']),
  chatIds: z.array(chatIdSchema).max(500)
})

/** The desktop-local record of which completed epics were already asked about, and since when asking applies. */
export interface EpicPromptMarkers {
  /** When this store was first read: epics completed before it are never asked about. */
  since(): string
  prompted(epicId: string): boolean
  markPrompted(epicId: string): void
}

export function createEpicPromptMarkers(db: Pick<Db, 'get' | 'run'>, now: () => string = () => new Date().toISOString()): EpicPromptMarkers {
  let since: string | undefined
  return {
    since: () => {
      since ??= db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', SINCE_KEY)?.value
      if (since === undefined) {
        since = now()
        db.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', SINCE_KEY, since)
      }
      return since
    },
    prompted: epicId => db.get('SELECT 1 FROM app_meta WHERE key = ?', PROMPTED_PREFIX + epicId) !== undefined,
    markPrompted: epicId => {
      db.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', PROMPTED_PREFIX + epicId, now())
    }
  }
}

/** Never listed: archived chats, tooling repairs, cult members and summoned child chats (shown in their parent's agent tree). */
function unlisted(chat: ChatRecord): boolean {
  return chat.archived === true || chat.repairIncidentId !== undefined || chat.cultRunId !== undefined || chat.parentChatId !== undefined
}

/**
 * The chats of `chats` associated with the epic (see the module comment). `runEpic` answers the epic a run belongs
 * to (null when there is no such run); it is asked once per run id, and only for chats no epic field already decides.
 * A lookup that fails rejects the whole answer: it never counts as "not this epic", so an epic is not marked asked
 * on a transient read failure.
 */
export async function epicChats(
  chats: readonly ChatRecord[],
  epicId: string,
  runEpic: (runId: string) => Promise<string | null>
): Promise<ChatRecord[]> {
  const runs = new Map<string, Promise<string | null>>()
  const epicOfRun = (runId: string): Promise<string | null> => {
    let found = runs.get(runId)
    if (found === undefined) {
      found = runEpic(runId)
      runs.set(runId, found)
    }
    return found
  }
  const matches = await Promise.all(chats.map(async chat => {
    if (unlisted(chat)) return false
    const conversationEpic = chat.conversation !== undefined && 'epicId' in chat.conversation ? chat.conversation.epicId : undefined
    if (chat.epicId === epicId || chat.transferEpicId === epicId || conversationEpic === epicId) return true
    return chat.runId !== undefined && await epicOfRun(chat.runId) === epicId
  }))
  return chats.filter((_, index) => matches[index])
}

interface EpicChatCleanupDeps {
  folders: { list(): TrackedFolderView[]; resolve(path: string): string | null }
  store: Pick<ChatStore, 'listChats' | 'getChat' | 'updateChat'>
  /** Ordinary chat deletion: ends the chat's GUI process and terminal, then `finishDeletion`. */
  chats: Pick<ChatRecords, 'deleteChat'>
  /** Stops the chat's GUI process and terminal (fenced against a new start), then runs `then` before letting starts through. */
  stop(ref: ChatRef, then: () => Promise<void>): Promise<void>
  /** Suspends an archived chat's mailbox. */
  suspendMail(chat: ChatRecord): Promise<void>
  /** The folder's epics, as the board lists them. */
  epics(folder: string): Promise<EpicSummaryView[]>
  /** The epic a run of the folder belongs to; null when there is no such run. */
  runEpic(folder: string, runId: string): Promise<string | null>
  markers: EpicPromptMarkers
  push?: (event: ChatPushEvent) => void
  onUnexpectedError?: (error: unknown) => void
}

interface EpicChatCleanup {
  /** Every completed epic still to be asked about that has at least one associated chat, oldest completion first. */
  pending(): Promise<EpicCleanupPrompt[]>
  /** Applies the person's choice to the named chats of the epic and marks the epic asked; one result per named chat. */
  cleanUp(request: unknown): Promise<EpicCleanupChatResult[]>
}

type Deps = EpicChatCleanupDeps

function associated(deps: Deps, folder: string, epicId: string): Promise<ChatRecord[]> {
  return epicChats(deps.store.listChats(folder), epicId, runId => deps.runEpic(folder, runId))
}

/** The folder's epics due a prompt, with when each completed; an epic with nothing to tidy is marked and never asked. */
async function pendingIn(deps: Deps, folder: string, since: string): Promise<{ at: string; prompt: EpicCleanupPrompt }[]> {
  const { markers } = deps
  const prompts: { at: string; prompt: EpicCleanupPrompt }[] = []
  for (const epic of await deps.epics(folder)) {
    if (epic.status !== 'completed' || epic.completedAt === null || epic.completedAt < since || markers.prompted(epic.id)) continue
    const chats = await associated(deps, folder, epic.id)
    if (chats.length === 0) markers.markPrompted(epic.id)
    else prompts.push({ at: epic.completedAt, prompt: { folder, epicId: epic.id, epicTitle: epic.title, chats: chats.map(chat => ({ id: chat.id, title: chat.title, role: chat.role })) } })
  }
  return prompts
}

async function pending(deps: Deps): Promise<EpicCleanupPrompt[]> {
  const since = deps.markers.since()
  const folders = deps.folders.list().filter(folder => folder.initialized && folder.available && !folder.forgeWorld)
  const found = await Promise.all(folders.map(folder => pendingIn(deps, folder.path, since).catch((error: unknown) => {
    // One unreadable project never hides another's prompts; it is asked again next time.
    deps.onUnexpectedError?.(error)
    return []
  })))
  return found.flat().sort((a, b) => a.at.localeCompare(b.at)).map(entry => entry.prompt)
}

/** Archive (stop, suspend the mailbox, mark archived) or delete one chat; its failure is its own result. */
async function handleChat(deps: Deps, chat: ChatRecord, action: 'archive' | 'delete'): Promise<EpicCleanupChatResult> {
  const ref = { folder: chat.folder, id: chat.id }
  try {
    if (action === 'delete') await deps.chats.deleteChat(ref)
    else await deps.stop(ref, async () => {
      await deps.suspendMail(chat)
      deps.store.updateChat(ref, { archived: true })
    })
    return { chatId: chat.id, ok: true }
  } catch (error) {
    if (!(error instanceof DomainError)) deps.onUnexpectedError?.(error)
    return { chatId: chat.id, ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    deps.push?.({ type: 'chats_changed', folder: chat.folder, chatId: chat.id })
  }
}

async function cleanUp(deps: Deps, input: unknown): Promise<EpicCleanupChatResult[]> {
  const request = parseInput(cleanUpSchema, input, 'epic chat cleanup')
  // The same gate as every other chat channel: tracked, and not a path swapped for a symlink to another directory.
  const folder = chatFolder({ registry: deps.folders }, request.folder)
  deps.markers.markPrompted(request.epicId)
  if (request.action === 'keep') return []
  const chats = new Map((await associated(deps, folder, request.epicId)).map(chat => [chat.id, chat]))
  const results: EpicCleanupChatResult[] = []
  for (const chatId of request.chatIds) {
    const chat = chats.get(chatId)
    results.push(chat === undefined ? { chatId, ok: false, error: 'This chat no longer belongs to the epic.' } : await handleChat(deps, chat, request.action))
  }
  return results
}

export function createEpicChatCleanup(deps: EpicChatCleanupDeps): EpicChatCleanup {
  return { pending: () => pending(deps), cleanUp: input => cleanUp(deps, input) }
}

/** Arguments are `unknown` because they come straight from IPC. */
export interface EpicCleanupHandlers {
  pending(): Promise<CommandResult<EpicCleanupPrompt[]>>
  cleanUp(request: unknown): Promise<CommandResult<EpicCleanupChatResult[]>>
}

export function createEpicCleanupHandlers(cleanup: EpicChatCleanup, deps: Pick<EpicChatCleanupDeps, 'onUnexpectedError'>): EpicCleanupHandlers {
  return {
    pending: () => answer(deps, () => cleanup.pending()),
    cleanUp: request => answer(deps, () => cleanup.cleanUp(request))
  }
}

export function registerEpicCleanupIpc(ipcMain: Pick<IpcMain, 'handle'>, handlers: EpicCleanupHandlers): void {
  ipcMain.handle('chats:epicCleanups', () => handlers.pending())
  ipcMain.handle('chats:cleanUpEpic', (_event, request: unknown) => handlers.cleanUp(request))
}
