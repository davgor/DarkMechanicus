/**
 * App-wide store of agent chats (`userData/agents/chats`), one directory per folder:
 *
 *   <root>/<folder key>/index.jsonl     one line per chat-record change; the last line per id wins
 *   <root>/<folder key>/<chat id>.jsonl one `ChatItem` per line; first-written order, last line per id wins
 *
 * The folder key is a hash of the folder's canonical real path (the same canonical form the folder
 * registry uses), so every spelling of a folder finds the same chats, and untracking a folder never
 * touches them. The index is only ever appended to, with one exception: deleting a chat removes its
 * transcript file and rewrites the folder index without any line of that chat (an atomic replace),
 * so nothing of a deleted chat, not even an earlier title, stays on disk. Reads skip any line that
 * is not a valid record or item (a truncated last line, or a kind a newer version wrote) instead of
 * failing the chat.
 *
 * Project-less chats (`folder` null, summoned from the AGENTS section) live in a directory of their own,
 * `<root>/projectless/`, laid out the same way; no folder key can name it (keys are hex digests).
 *
 * A record is masked for claim tokens before it is written.
 * Appended transcript items are masked for both claim and grant tokens before they are written.
 */
import { forgeProjectFor } from '../desktop/forgeManifest'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { z } from 'zod'
import { DomainError } from '../../core/errors'
import { chatItemSchema, chatRecordSchema, type ChatItem, type ChatRecord } from '../../shared/agents/chat'
import { canonicalPath } from '../desktop/folderRegistry'
import { maskClaimTokensDeep } from './claimTokenMask'
import { maskAgentChatSecretsDeep } from '../../shared/agents/secretMask'
import type { ChatImages } from '../agentChat/chatImages'
import type { BrowserHost } from '../browser/browserHost'

/** The filesystem surface the store uses; tests inject fakes through it. */
export interface ChatStoreFs {
  /** Whole file as text; throws when it does not exist. */
  readFile(path: string): string
  appendFile(path: string, data: string): void
  /** Deletes a file; one that is already gone is not an error. */
  removeFile(path: string): void
  /** Replaces a file's whole content so that a reader (or a crash) sees the old text or the new, never a mix. */
  replaceFile(path: string, data: string): void
  mkdirp(path: string): void
  /** Canonical real path; throws when the path does not exist. */
  realpath(path: string): string
}

/** What a caller supplies to start a chat; the store assigns the id, timestamps and session id. */
export type NewChat = Pick<ChatRecord, 'folder' | 'agent' | 'model' | 'role' | 'allowSave'> &
  Partial<Pick<ChatRecord, 'thinking' | 'epicId' | 'surface' | 'title' | 'runId' | 'transferEpicId' | 'cardId' | 'cultRunId' | 'cultRole' | 'repairIncidentId' | 'forgeSetup' | 'conversation' | 'firstPrompt' | 'firstPromptDelivery' | 'titleStatus' | 'parentChatId'>>

/** Identifies a chat: its folder (any spelling; null for a project-less chat) and id. Every `ChatRecord` is one. */
export type ChatRef = Pick<ChatRecord, 'folder' | 'id'>

type ChatPatch = Partial<Pick<ChatRecord, 'agent' | 'epicId' | 'surface' | 'archived' | 'forgeResolver' | 'title' | 'firstPromptDelivery' | 'titleStatus' | 'titleError' | 'model' | 'thinking' | 'role' | 'allowSave' | 'sessionId' | 'hostSessions' | 'cutShortMessageId' | 'grantIds' | 'endpointId' | 'sessionStarted' | 'kickoffSent' | 'permissionMode'>>

interface ChatTranscript {
  chat: ChatRecord
  /** Items in the order first written; a later line with the same id replaced the earlier content. */
  items: ChatItem[]
  /** Lines that were not valid items (truncated, or of an unknown kind) and were left out. */
  skipped: number
}

export interface ChatStore {
  createChat(input: NewChat): ChatRecord
  /** A folder's chats (null: the project-less chats), most recently updated first; empty for a folder with none. */
  listChats(folder: string | null): ChatRecord[]
  getChat(ref: ChatRef): ChatRecord | null
  /** Changes chat fields and stamps `updatedAt`; throws `not_found` for an unknown chat. */
  updateChat(ref: ChatRef, patch: ChatPatch): ChatRecord
  /**
   * Stores the id of the chat's agent mailbox (`chatMailboxes.ts`) without moving `updatedAt`: provisioning a mailbox is
   * bookkeeping, not activity, so it never reorders the list. Throws `not_found` for an unknown chat.
   */
  recordEndpoint(ref: ChatRef, endpointId: string): ChatRecord
  /** The chat and its transcript; null for an unknown chat. */
  readTranscript(ref: ChatRef): ChatTranscript | null
  /** Appends masked transcript items; throws `not_found` for an unknown chat. */
  appendItems(ref: ChatRef, items: ChatItem[]): void
  /** Removes the chat, its transcript, its images and every stored version of its record; throws `not_found` for an unknown chat. */
  deleteChat(ref: ChatRef): void
}

const DEFAULT_TITLE = 'New chat'

const INDEX_FILE = 'index.jsonl'

/** The real filesystem; the activity bindings next to the chats use it too. */
export const nodeChatStoreFs: ChatStoreFs = {
  readFile: (path) => readFileSync(path, 'utf8'),
  appendFile: (path, data) => {
    appendFileSync(path, data, 'utf8')
  },
  removeFile: (path) => {
    rmSync(path, { force: true })
  },
  replaceFile: (path, data) => {
    const temporary = `${path}.tmp`
    writeFileSync(temporary, data, 'utf8')
    renameSync(temporary, path)
  },
  mkdirp: (path) => {
    mkdirSync(path, { recursive: true })
  },
  realpath: (path) => realpathSync.native(path)
}

interface StoreContext {
  root: string
  fs: ChatStoreFs
  now: () => string
  newId: () => string
  images: Pick<ChatImages, 'deleteChat'> | null
  browser: Pick<BrowserHost, 'disposeChat'> | null
  /** Folder key -> the folder's chats by id, loaded from its index on first use. */
  indexes: Map<string, Map<string, ChatRecord>>
  /** Files whose tail was already checked for a truncated last line by this process. */
  checked: Set<string>
}

interface FolderLocation {
  /** Canonical folder path; null for the project-less chats. */
  folder: string | null
  key: string
  dir: string
}

/** The directory (and index key) of the project-less chats: not a hex digest, so no folder's key can be it. */
const PROJECTLESS_KEY = 'projectless'

function validated<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new DomainError('invalid_input', `Invalid ${what}: ${result.error.issues[0]?.message ?? 'unknown problem'}`)
  }
  return result.data
}

/** The canonical folder path (as the folder registry computes it) and its on-disk key; the project-less chats' own for null. */
function locate(context: StoreContext, folder: string | null): FolderLocation {
  if (folder === null) {
    return { folder: null, key: PROJECTLESS_KEY, dir: join(context.root, PROJECTLESS_KEY) }
  }
  if (!isAbsolute(folder)) {
    throw new DomainError('invalid_input', `Folder path must be absolute: ${folder}`)
  }
  // A folder that is gone still has chats; without a real path, the normalized spelling is all we have.
  const canonical = canonicalPath(context.fs, folder) ?? resolve(folder)
  const key = createHash('sha256').update(canonical).digest('hex').slice(0, 24)
  return { folder: canonical, key, dir: join(context.root, key) }
}

/** The file's lines; a missing or unreadable file has none. */
function readLines(fs: ChatStoreFs, path: string): string[] {
  try {
    return fs.readFile(path).split('\n')
  } catch {
    return []
  }
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** True when the file exists and its last line was cut short, so appending needs a fresh line. */
function endsMidLine(fs: ChatStoreFs, path: string): boolean {
  try {
    const text = fs.readFile(path)
    return text !== '' && !text.endsWith('\n')
  } catch {
    return false
  }
}

/** Appends one JSON line; the first append to a file per process first repairs a truncated tail. */
function appendLine(context: StoreContext, path: string, value: unknown): void {
  const { fs } = context
  let prefix = ''
  if (!context.checked.has(path)) {
    fs.mkdirp(dirname(path))
    prefix = endsMidLine(fs, path) ? '\n' : ''
  }
  fs.appendFile(path, `${prefix}${JSON.stringify(value)}\n`)
  context.checked.add(path)
}

function loadIndex(context: StoreContext, location: FolderLocation): Map<string, ChatRecord> {
  const cached = context.indexes.get(location.key)
  if (cached !== undefined) {
    return cached
  }
  const chats = new Map<string, ChatRecord>()
  for (const line of readLines(context.fs, join(location.dir, INDEX_FILE))) {
    const record = chatRecordSchema.safeParse(parseLine(line))
    if (record.success) {
      chats.set(record.data.id, record.data)
    }
  }
  context.indexes.set(location.key, chats)
  return chats
}

/** Writes a record to the index and the cache; a failed write leaves both unchanged. */
function saveRecord(context: StoreContext, location: FolderLocation, record: ChatRecord): ChatRecord {
  const stored = validated(chatRecordSchema, maskClaimTokensDeep(record), 'chat')
  const chats = loadIndex(context, location)
  appendLine(context, join(location.dir, INDEX_FILE), stored)
  chats.set(stored.id, stored)
  return stored
}

function requireChat(context: StoreContext, ref: ChatRef): { location: FolderLocation; chat: ChatRecord } {
  const location = locate(context, ref.folder)
  const chat = loadIndex(context, location).get(ref.id)
  if (chat === undefined) {
    throw new DomainError('not_found', `Chat not found: ${ref.id}`)
  }
  return { location, chat }
}

function chatTarget(input: NewChat) {
  if (!input.folder || !(input.runId || input.cardId)) return {}
  const project = forgeProjectFor(input.folder)
  return { targetRepository: project ? new URL(project.repository).pathname.slice(1, -4) : input.folder.split(/[\\/]/).filter(Boolean).at(-1) }
}

function chatMetadata(input: NewChat): Partial<Pick<ChatRecord, 'repairIncidentId' | 'forgeSetup' | 'epicId' | 'surface' | 'cultRunId' | 'cultRole' | 'parentChatId'>> {
  return {
    ...(input.epicId === undefined ? {} : { epicId: input.epicId }),
    ...(input.surface === undefined ? {} : { surface: input.surface }),
    ...(input.repairIncidentId === undefined ? {} : { repairIncidentId: input.repairIncidentId }),
    ...(input.forgeSetup === undefined ? {} : { forgeSetup: input.forgeSetup }),
    ...(input.cultRunId === undefined ? {} : { cultRunId: input.cultRunId, ...(input.cultRole === undefined ? {} : { cultRole: input.cultRole }) }),
    ...(input.parentChatId === undefined ? {} : { parentChatId: input.parentChatId })
  }
}

function createChat(context: StoreContext, input: NewChat): ChatRecord {
  const location = locate(context, input.folder)
  const now = context.now()
  return saveRecord(context, location, {
    id: context.newId(),
    folder: location.folder,
    agent: input.agent,
    model: input.model,
    ...(input.thinking == null ? {} : { thinking: input.thinking }),
    role: input.role,
    allowSave: input.allowSave,
    title: input.title ?? DEFAULT_TITLE,
    ...(input.firstPrompt === undefined ? {} : { firstPrompt: input.firstPrompt }),
    ...(input.firstPromptDelivery === undefined ? {} : { firstPromptDelivery: input.firstPromptDelivery }),
    ...(input.titleStatus === undefined ? {} : { titleStatus: input.titleStatus }),
    createdAt: now,
    updatedAt: now,
    sessionId: null,
    ...chatTarget(input),
    ...(input.runId === undefined ? {} : { runId: input.runId }),
    ...(input.transferEpicId === undefined ? {} : { transferEpicId: input.transferEpicId }),
    ...(input.cardId === undefined ? {} : { cardId: input.cardId }),
    ...chatMetadata(input),
    ...(input.conversation === undefined ? {} : { conversation: input.conversation })
  })
}

/** Most recently updated first, then most recently created: the order every chat list is in. */
export function byRecency(a: ChatRecord, b: ChatRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt)
}

function updateChat(context: StoreContext, ref: ChatRef, patch: ChatPatch): ChatRecord {
  const { location, chat } = requireChat(context, ref)
  if (chat.epicId !== undefined && patch.epicId !== undefined && patch.epicId !== chat.epicId) return chat
  const changes = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))
  return saveRecord(context, location, { ...chat, ...changes, updatedAt: context.now() })
}

function readItems(fs: ChatStoreFs, path: string): { items: ChatItem[]; skipped: number } {
  const byId = new Map<string, ChatItem>()
  let skipped = 0
  for (const line of readLines(fs, path)) {
    if (line.trim() === '') {
      continue
    }
    const item = chatItemSchema.safeParse(parseLine(line))
    if (item.success) {
      byId.set(item.data.id, item.data)
    } else {
      skipped += 1
    }
  }
  return { items: [...byId.values()], skipped }
}

function readTranscript(context: StoreContext, ref: ChatRef): ChatTranscript | null {
  const location = locate(context, ref.folder)
  const chat = loadIndex(context, location).get(ref.id)
  if (chat === undefined) {
    return null
  }
  return { chat, ...readItems(context.fs, join(location.dir, `${chat.id}.jsonl`)) }
}

function appendItems(context: StoreContext, ref: ChatRef, items: ChatItem[]): void {
  const { location, chat } = requireChat(context, ref)
  const path = join(location.dir, `${chat.id}.jsonl`)
  for (const item of items) {
    appendLine(context, path, maskAgentChatSecretsDeep(item))
  }
}

/** The index text without any line of chat `id`; every line ends in a newline, so a cut-off tail cannot swallow the next append. */
function indexWithout(text: string, id: string): string {
  const kept = text.split('\n').filter((line) => line.trim() !== '' && (parseLine(line) as { id?: unknown } | null)?.id !== id)
  return kept.map((line) => `${line}\n`).join('')
}

/**
 * Deletes the transcript and the chat's images first and the index lines last: a failure in between leaves a chat
 * with an empty transcript that can be deleted again, never a transcript or images that no chat points to.
 */
function deleteChat(context: StoreContext, ref: ChatRef): void {
  const { location, chat } = requireChat(context, ref)
  const transcript = join(location.dir, `${chat.id}.jsonl`)
  const index = join(location.dir, INDEX_FILE)
  context.fs.removeFile(transcript)
  context.images?.deleteChat({ folder: location.folder, chatId: chat.id })
  context.browser?.disposeChat({ folder: location.folder, chatId: chat.id })
  context.fs.replaceFile(index, indexWithout(readLines(context.fs, index).join('\n'), chat.id))
  loadIndex(context, location).delete(chat.id)
}

export function createChatStore(options: {
  /** Absolute path of the chats directory (`userData/agents/chats`). */
  root: string
  fs?: ChatStoreFs
  /** ISO timestamp source for `createdAt` and `updatedAt`. */
  now?: () => string
  /** Chat id source; ids must be filesystem-safe (letters, digits, `_`, `-`). */
  newId?: () => string
  /** The chats' image store (`agentChat/chatImages`); deleting a chat removes its images with its transcript. */
  images?: Pick<ChatImages, 'deleteChat'>
  /** The agent browser (`browser/browserHost`); deleting a chat closes its browser views. */
  browser?: Pick<BrowserHost, 'disposeChat'>
}): ChatStore {
  const context: StoreContext = {
    root: options.root,
    fs: options.fs ?? nodeChatStoreFs,
    now: options.now ?? (() => new Date().toISOString()),
    newId: options.newId ?? (() => `chat_${randomUUID()}`),
    images: options.images ?? null,
    browser: options.browser ?? null,
    indexes: new Map(),
    checked: new Set()
  }
  return {
    createChat: (input) => createChat(context, input),
    listChats: (folder) => [...loadIndex(context, locate(context, folder)).values()].sort(byRecency),
    getChat: (ref) => loadIndex(context, locate(context, ref.folder)).get(ref.id) ?? null,
    updateChat: (ref, patch) => updateChat(context, ref, patch),
    recordEndpoint: (ref, endpointId) => {
      const { location, chat } = requireChat(context, ref)
      return saveRecord(context, location, { ...chat, endpointId })
    },
    readTranscript: (ref) => readTranscript(context, ref),
    appendItems: (ref, items) => appendItems(context, ref, items),
    deleteChat: (ref) => {
      deleteChat(context, ref)
    }
  }
}
