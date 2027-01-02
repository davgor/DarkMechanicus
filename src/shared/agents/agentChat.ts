/** Structured CLI chat transport. Main owns launch details, identity and all pending prompts. */
import { z } from 'zod'
import type { CommandResult } from '../desktop/api'
import { CHAT_IMAGE_MAX_BYTES, chatIdSchema, chatImageIdSchema, chatImageRefSchema, chatItemSchema, chatPermissionModeSchema, thinkingLevelSchema, type ChatImageRef } from './chat'
import { callsignSchema } from './callsign'
import { agentIdSchema } from '../desktop/agentKinds'
import type { ChatModelOption } from './models'
import type { AgentId } from '../desktop/api'

export { CHAT_IMAGE_MAX_BYTES, chatImageIdSchema, chatImageRefSchema }

export const GUI_PROTOCOL_KINDS = ['omp', 'claude', 'codex', 'antigravity'] as const
export const TODO_TOOL_NAMES = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'todo'] as const
export const AGENT_CHAT_CHANNELS = {
  start: 'agentChat:start', send: 'agentChat:send', interrupt: 'agentChat:interrupt',
  answer: 'agentChat:answer', setSurface: 'agentChat:setSurface', snapshot: 'agentChat:snapshot', event: 'agentChat:event',
  attention: 'agentChat:attention', stageImage: 'agentChat:stageImage', attachEvidence: 'agentChat:attachEvidence',
  models: 'agentChat:models', setModel: 'agentChat:setModel', setMode: 'agentChat:setMode', stop: 'agentChat:stop',
  transfer: 'agentChat:transfer', setDesktopControl: 'agentChat:setDesktopControl', desktopElsewhere: 'agentChat:desktopElsewhere'
} as const

/** The most images one message may carry. */
export const CHAT_IMAGES_PER_MESSAGE = 4

const chatRef = { folder: z.string().nullable(), chatId: chatIdSchema }
const surfaceSchema = z.enum(['gui', 'terminal'])
const statusSchema = z.enum(['starting', 'idle', 'busy', 'exited', 'signed_out', 'failed'])
export const agentChatStartSchema = z.strictObject(chatRef)
/**
 * Images cross `send` only as the ids of images main already holds for the chat (`stageImage`); a message may be
 * images alone, but never empty.
 */
export const agentChatSendSchema = z.strictObject({
  ...chatRef, text: z.string().max(20_000), imageIds: z.array(chatImageIdSchema).max(CHAT_IMAGES_PER_MESSAGE).optional()
}).refine(request => request.text.length > 0 || (request.imageIds?.length ?? 0) > 0, { message: 'A message needs text or an image', path: ['text'] })
export const agentChatInterruptSchema = z.strictObject(chatRef)
/** Ends the chat's GUI process (its transcript stays); a stopped chat starts again on its next start. */
export const agentChatStopSchema = z.strictObject(chatRef)
const answerFields = { ...chatRef, promptId: z.string().min(1), text: z.string().max(20_000).optional() }
/** The most questions one form prompt carries, and the most options one of its fields offers. */
const FORM_FIELDS_MAX = 20
const FORM_OPTIONS_MAX = 50
/** One field's answer: its chosen option ids (option order is main's) and, where the field takes it, free text. */
const formFieldAnswerSchema = z.strictObject({
  fieldId: z.string().min(1).max(200), optionIds: z.array(z.string().min(1)).max(FORM_OPTIONS_MAX), text: z.string().max(20_000).optional()
})
/**
 * Exactly one of `optionId` (one option), `optionIds` (a multi question's chosen options, `text` among them for free
 * text) or `fields` (every field of a form prompt at once, one entry per field).
 */
export const agentChatAnswerSchema = z.union([
  z.strictObject({ ...answerFields, optionId: z.string().min(1) }),
  z.strictObject({ ...answerFields, optionIds: z.array(z.string().min(1)).min(1).max(50) }),
  z.strictObject({ ...chatRef, promptId: z.string().min(1), fields: z.array(formFieldAnswerSchema).min(1).max(FORM_FIELDS_MAX) })
])
type AgentChatFormFieldAnswer = z.infer<typeof formFieldAnswerSchema>
/** A prompt answer without its chat reference, as main's sessions and translators take it. */
export type AgentChatAnswer = { promptId: string } & ({ optionId: string; text?: string } | { optionIds: string[]; text?: string } | { fields: AgentChatFormFieldAnswer[] })
export const agentChatSetSurfaceSchema = z.strictObject({ ...chatRef, surface: surfaceSchema })
export const agentChatSnapshotRequestSchema = z.strictObject(chatRef)
export const agentChatAttentionSchema = z.strictObject({ folder: z.string().nullable() })
const modelsRefresh = { refresh: z.boolean().optional() }
/**
 * A Skitarii chat's model catalog: a chat's (its live session's, else its agent's) or, before a chat starts, an
 * agent's. `refresh` skips the cached sessionless catalog.
 */
export const agentChatModelsSchema = z.union([
  z.strictObject({ ...chatRef, ...modelsRefresh }),
  z.strictObject({ folder: z.string().nullable(), agentId: agentIdSchema, ...modelsRefresh })
])
/**
 * Switches a Skitarii chat to one model of its current catalog (`models`) and, with `effort`, one of that model's
 * thinking levels; refused, with nothing sent, for any other chat or a model or effort the catalog does not list.
 */
export const agentChatSetModelSchema = z.strictObject({
  ...chatRef, provider: z.string().min(1).max(200), modelId: z.string().min(1).max(200), effort: thinkingLevelSchema.optional()
})
/**
 * Switches an Antigravity chat's permission mode (agy's modes and Dark Mechanicus's `unattended`); refused for any
 * other chat. To or from `unattended` the process is restarted on the same session, so the chat must be idle.
 */
export const agentChatSetModeSchema = z.strictObject({ ...chatRef, mode: chatPermissionModeSchema })
/** A model switch without its chat reference, as main's sessions take it. */
export type AgentChatModelChoice = Omit<z.infer<typeof agentChatSetModelSchema>, 'folder' | 'chatId'>
/**
 * Moves a GUI chat between Skitarii and Antigravity: main stops its process, keeps that host's session on the record and
 * starts the other host's (resuming the session it kept there). `model` and `thinking` name the target's choice; absent,
 * the target's kept choice stands.
 */
export const agentChatTransferSchema = z.strictObject({
  ...chatRef, agent: agentIdSchema, model: z.string().min(1).max(200).nullable().optional(), thinking: thinkingLevelSchema.nullable().optional()
})
/** A move without its chat reference, as main's sessions take it. */
export type AgentChatTransfer = Omit<z.infer<typeof agentChatTransferSchema>, 'folder' | 'chatId'>
/** The one channel image bytes cross: plain base64, validated as `uploadAttachment` validates it; main measures and keeps it. */
export const agentChatStageImageSchema = z.strictObject({
  ...chatRef,
  data: z.string().min(1).max(Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'data must be plain base64 with no data: prefix')
})
/** Attaches a chat image to a ticket or epic as evidence; only a chat of a tracked folder has a project to attach to. */
export const agentChatAttachEvidenceSchema = z.strictObject({
  folder: z.string(), chatId: chatIdSchema, imageId: chatImageIdSchema, epicId: z.string().min(1), ticketId: z.string().min(1).optional()
})
/**
 * Turns desktop control on or off for one Skitarii GUI chat. The request names the chat and nothing else: main owns
 * the launch, the overlay and the one native confirmation (design D §3.1).
 */
export const agentChatSetDesktopControlSchema = z.strictObject({ ...chatRef, on: z.boolean() })
/** `desktopElsewhere` takes no payload: it names no chat or folder. */
export const agentChatDesktopElsewhereSchema = z.undefined()
/** A chat's desktop control: `off`, or the owner's phase (`starting` until both signatures, `active`, `ending`). */
const desktopControlPhaseSchema = z.enum(['off', 'starting', 'active', 'ending'])
export type DesktopControlPhase = z.infer<typeof desktopControlPhaseSchema>
/**
 * The chat's desktop control after a request, and why it ended when it did. The end record carries the kill's measured
 * times in ms: kill decision → overlay closed, and kill decision → owner process exited (D §6.3).
 */
const desktopControlStateSchema = z.strictObject({
  phase: desktopControlPhaseSchema, reason: z.string().max(200).optional(),
  overlayClosedMs: z.number().nonnegative().optional(), treeExitedMs: z.number().nonnegative().optional()
})
export type DesktopControlState = z.infer<typeof desktopControlStateSchema>

const promptFields = {
  id: z.string().min(1), title: z.string(), detail: z.string(),
  threadId: z.string().nullable(), callsign: callsignSchema.nullable(),
  /** False when a running worker may own the request but no thread correlation is known. */
  attributed: z.boolean(),
  arbitration: z.strictObject({ state: z.enum(['off', 'deciding', 'escalated']), reason: z.string().max(500).nullable() }),
  tool: z.strictObject({ name: z.string().min(1), input: z.record(z.string(), z.json()) }).optional()
}
/**
 * Every question of one multi-question ask, shown and answered together (`fields` answer). `text` says whether a field
 * takes free text: never, beside its options ('other'), or only text. `preselected` options and `defaultText` are the
 * agent's defaults, kept when the person leaves them untouched. `required` says whether the field must be answered:
 * a checkbox group without it may be sent empty; absent, a checkbox group (`multi`) and a text field are optional and a
 * radio group (one choice) is required.
 */
const formSchema = z.strictObject({
  fields: z.array(z.strictObject({
    id: z.string().min(1).max(200), title: z.string().max(2_000), multi: z.boolean(),
    options: z.array(z.strictObject({ id: z.string().min(1), label: z.string(), description: z.string().optional(), preselected: z.boolean().optional() })).max(FORM_OPTIONS_MAX),
    text: z.enum(['none', 'other', 'only']),
    defaultText: z.string().max(20_000).optional(),
    required: z.boolean().optional()
  })).min(1).max(FORM_FIELDS_MAX)
})
/**
 * What an approval is for, whole: `text` is every field of the call, masked, and the person reads it before they allow.
 * `missing` counts the characters a hard limit left out of it. `tool.input` is a shortened copy; the card never relies on it.
 */
const approvalRequestSchema = z.strictObject({
  kind: z.enum(['command', 'file_edit', 'mcp', 'permissions', 'tool', 'other']), outsideSandbox: z.boolean(),
  text: z.string(), missing: z.number().int().nonnegative()
})
export const pendingPromptSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...promptFields, kind: z.literal('approval'), request: approvalRequestSchema, options: z.array(z.strictObject({ id: z.enum(['allow_once', 'allow_chat', 'deny']), label: z.string() })) }),
  z.strictObject({ ...promptFields, kind: z.literal('question'),
    options: z.array(z.strictObject({ id: z.string().min(1), label: z.string(), description: z.string().optional() })),
    /** Several options may be chosen and sent together as `optionIds`; absent means one choice. */
    multi: z.boolean().optional(),
    /** This question's 1-based place among the questions of one ask. */
    progress: z.strictObject({ index: z.number().int().min(1), total: z.number().int().min(1) }).optional(),
    /** Present for a form prompt: its `options` are empty and only a `fields` answer settles it. */
    form: formSchema.optional() })
])
export type PendingPrompt = z.infer<typeof pendingPromptSchema>

export const agentTodoTaskSchema = z.strictObject({
  id: z.string().max(64).nullable(), content: z.string().min(1).max(500), activeForm: z.string().max(500).optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'blocked', 'abandoned']), blocker: z.string().max(500).optional()
})
export const agentTodoPhaseSchema = z.strictObject({ name: z.string().max(200), tasks: z.array(agentTodoTaskSchema).max(100) })
export type AgentTodoTask = z.infer<typeof agentTodoTaskSchema>
export type AgentTodoPhase = z.infer<typeof agentTodoPhaseSchema>
const threadTodos = { threadId: z.string().nullable(), phases: z.array(agentTodoPhaseSchema).max(20) }
/**
 * One prompt of a live GUI chat that waits on the person or the Magos: never tool input. `shown` marks the head of the
 * chat's queue (the prompt its card shows); prompts behind it keep the translator's `off` until they reach the head.
 * A `site` item is the chat's pending browser origin prompt (any chat, live GUI or not): always shown, never arbitrated
 * (`off`), on the chat's own row (`threadId` and `callsign` null), its title the masked origin. A `desktop_control` item
 * is the chat's desktop control having ended without the person (design D §5.4), shown and placed like a `site` item and
 * titled "Desktop control ended: <reason>"; it stays until the chat's desktop control next starts.
 */
export const attentionItemSchema = z.strictObject({
  chatId: chatIdSchema, promptId: z.string().min(1), kind: z.enum(['approval', 'question', 'site', 'desktop_control']),
  threadId: z.string().nullable(), callsign: callsignSchema.nullable(), arbitration: z.enum(['off', 'deciding', 'escalated']),
  title: z.string().max(200), shown: z.boolean()
})
export type AttentionItem = z.infer<typeof attentionItemSchema>

const transferStateSchema = z.strictObject({ allowed: z.boolean(), reason: z.string().nullable() })

/** Item pushes upsert by item.id; deltas and per-thread to-dos are ephemeral. */
export const agentChatEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...chatRef, type: z.literal('item'), item: chatItemSchema }),
  z.strictObject({ ...chatRef, type: z.literal('delta'), itemId: z.string().min(1), kind: z.enum(['text', 'thinking']), text: z.string() }),
  z.strictObject({ ...chatRef, type: z.literal('stream_end'), itemId: z.string().min(1) }),
  z.strictObject({ ...chatRef, type: z.literal('status'), status: statusSchema, detail: z.string().optional() }),
  z.strictObject({ ...chatRef, type: z.literal('pending'), prompt: pendingPromptSchema.nullable() }),
  z.strictObject({ ...chatRef, type: z.literal('queued'), count: z.number().int().nonnegative() }),
  z.strictObject({ ...chatRef, type: z.literal('todos'), ...threadTodos }),
  /** Whether the chat may move to the other host now (the snapshot's `transfer`) changed, as its turn, queue, prompt or start did. */
  z.strictObject({ ...chatRef, type: z.literal('transfer'), ...transferStateSchema.shape }),
  /** The chat's whole attention list, on every queue or arbitration change; `[]` once it empties or the chat exits. */
  z.strictObject({ ...chatRef, type: z.literal('attention'), items: z.array(attentionItemSchema) }),
  /** The chat's desktop control changed: each phase, and `off` with the reason once control ended. */
  z.strictObject({ ...chatRef, type: z.literal('desktop_control'), ...desktopControlStateSchema.shape }),
  /**
   * Another Dark Mechanicus instance on this desktop holds desktop control (fail closed while the lock check is not
   * reporting) and this instance has no owner: every window locks its human-only controls naming another window.
   */
  z.strictObject({ type: z.literal('desktop_control_elsewhere'), held: z.boolean() })
])
export type AgentChatEvent = z.infer<typeof agentChatEventSchema>
/** The events of one chat (every kind but the window-wide `desktop_control_elsewhere`). */
export type ChatEvent = Extract<AgentChatEvent, { chatId: string }>
export const agentChatSnapshotSchema = z.strictObject({
  items: z.array(chatItemSchema), status: statusSchema, pending: pendingPromptSchema.nullable(),
  queued: z.number().int().nonnegative(), surface: surfaceSchema, todos: z.array(z.strictObject(threadTodos)),
  /**
   * A Skitarii chat's model (`provider/id`) and thinking level: as its live session last reported them (`get_state`, at
   * start and after each switch), else as its record stores them; null when neither names one.
   */
  model: z.string().min(1).nullable().optional(), thinking: thinkingLevelSchema.nullable().optional(),
  /**
   * An Antigravity chat's permission mode in effect: its live session's mode (an unattended chat stays `unattended`),
   * else the mode its record asks for (`auto` when none); null when the live session reports a mode Dark Mechanicus
   * does not know. Absent for every other kind.
   */
  mode: chatPermissionModeSchema.nullable().optional(),
  /** The modes a live Antigravity session offers that Dark Mechanicus knows (agy's own; `unattended` is the app's). */
  modes: z.array(chatPermissionModeSchema).optional(),
  /**
   * Whether the chat can move to another host now (`transfer`), and why not. The target's sign-in, its model and a run
   * Magos's run state are checked when the move is asked for.
   */
  transfer: transferStateSchema.optional(),
  /** The chat's desktop control phase (main's memory only, never stored); `off` when it holds none. */
  desktopControl: desktopControlPhaseSchema.optional()
})
export type AgentChatSnapshot = z.infer<typeof agentChatSnapshotSchema>

/**
 * What `agentChat:models` answers: the models of the chat's own host (an agent's, before a chat starts) and, for a chat
 * that may move, the other one of Skitarii and Antigravity when it is connected and signed in. `kept` says that host
 * already holds a session of this chat, which a move back resumes.
 */
export interface ChatModelsView {
  current: ChatModelOption[]
  other?: { agentId: AgentId; displayName: string; options: ChatModelOption[]; kept: boolean }
}

/** One invoke per request; subscriptions validate pushes before delivering them to the renderer. */
export interface AgentChatApi {
  start(request: z.infer<typeof agentChatStartSchema>): Promise<CommandResult<AgentChatSnapshot>>
  send(request: z.infer<typeof agentChatSendSchema>): Promise<CommandResult<null>>
  interrupt(request: z.infer<typeof agentChatInterruptSchema>): Promise<CommandResult<null>>
  /** Stops the chat's GUI process and waits for it to close; nothing when none runs. */
  stop(request: z.infer<typeof agentChatStopSchema>): Promise<CommandResult<null>>
  answer(request: z.infer<typeof agentChatAnswerSchema>): Promise<CommandResult<null>>
  setSurface(request: z.infer<typeof agentChatSetSurfaceSchema>): Promise<CommandResult<AgentChatSnapshot>>
  snapshot(request: z.infer<typeof agentChatSnapshotRequestSchema>): Promise<CommandResult<AgentChatSnapshot>>
  onEvent(listener: (event: AgentChatEvent) => void): () => void
  /** Every waiting or deciding prompt of the folder's live GUI chats (null: project-less chats). */
  attention(request: z.infer<typeof agentChatAttentionSchema>): Promise<CommandResult<AttentionItem[]>>
  /** Hands main one image's bytes for the chat; main validates them and answers with the ref `send` may name. */
  stageImage(request: z.infer<typeof agentChatStageImageSchema>): Promise<CommandResult<{ image: ChatImageRef }>>
  attachEvidence(request: z.infer<typeof agentChatAttachEvidenceSchema>): Promise<CommandResult<{ commentId: string; attachmentId: string }>>
  /** The models a Skitarii chat (or, before it starts, agent) can use, normalized; `featuredModels` groups them. */
  models(request: z.infer<typeof agentChatModelsSchema>): Promise<CommandResult<ChatModelsView>>
  /** Switches a Skitarii chat's model and effort; a busy chat takes it from its next model request. */
  setModel(request: z.infer<typeof agentChatSetModelSchema>): Promise<CommandResult<AgentChatSnapshot>>
  /** Switches an Antigravity chat's permission mode; to or from unattended needs an idle chat, whose process restarts on its session. */
  setMode(request: z.infer<typeof agentChatSetModeSchema>): Promise<CommandResult<AgentChatSnapshot>>
  /** Moves a GUI chat between Skitarii and Antigravity; refused, with its reason, unless the chat is idle and may move. */
  transfer(request: z.infer<typeof agentChatTransferSchema>): Promise<CommandResult<AgentChatSnapshot>>
  /** Turns the chat's desktop control on (after main's one native confirmation) or off; answers its state then. */
  setDesktopControl(request: z.infer<typeof agentChatSetDesktopControlSchema>): Promise<CommandResult<DesktopControlState>>
  /** Whether another instance holds desktop control now (the `desktop_control_elsewhere` pushes' current value). */
  desktopElsewhere(): Promise<CommandResult<boolean>>
}
