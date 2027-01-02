/**
 * The desktop-control lock on DM's own IPC channels (design D §5.6 rule 1). While control is active in any Dark
 * Mechanicus instance on the desktop (`DesktopControl.locked()`), the sender guard (`guardIpc`'s `locked` option)
 * refuses a `locked` channel, and a `locked-when` channel whose arguments make the call a decision of the person's,
 * with `desktop_control_active` before its handler runs.
 *
 * Every channel registered through `guardIpc` is classified here; `lockClassification.test.ts` scans `src/main` for
 * the registrations and fails for a channel that is missing. `voice` channels carry words in the person's voice and are
 * checked further in (`dc-voice-lock`, GO-time choice 3: refuse), so the guard lets them through: `agentChat:send`,
 * `agentChat:answer` and `chats:sendConversationMessage` in their handlers against the owner chat (`voiceRefused`),
 * and the terminal and sign-in `input` frames on the port `terminals:attach` and `agents:signIn` hand out, which are
 * dropped while locked. `open` channels read, stop, tighten or are gated further in: `dm:command` refuses human-only
 * commands (rule 2) and the board writes in the person's voice (`VOICE_COMMANDS`) in `runCommand`, and the native
 * confirmations behind `settings:setNotifications`, `dm:yolo` and `agents:*` refuse while locked (rule 3).
 */
import { DomainError } from '../../core/errors'
import type { ChatRef } from '../agents/chatStore'
import type { DesktopControl } from './desktopControl'

type LockRule =
  | { kind: 'locked' }
  /** Refused only when `when` says the call approves or loosens; it reads the raw, unvalidated IPC arguments. */
  | { kind: 'locked-when'; when: (args: readonly unknown[]) => boolean }
  | { kind: 'voice' }
  | { kind: 'open' }

/** The message every desktop-control refusal carries. */
export const DESKTOP_CONTROL_ACTIVE_MESSAGE = 'Locked while desktop control is on: press Esc or Stop first.'

const LOCKED: LockRule = { kind: 'locked' }
const VOICE: LockRule = { kind: 'voice' }
const OPEN: LockRule = { kind: 'open' }
const lockedWhen = (when: (args: readonly unknown[]) => boolean): LockRule => ({ kind: 'locked-when', when })

/** The named field of the first IPC argument, when it is an object; undefined otherwise (the handler rejects it). */
function field(args: readonly unknown[], name: string): unknown {
  const request = args[0]
  return typeof request === 'object' && request !== null ? (request as Record<string, unknown>)[name] : undefined
}

/** The approval prompt's approving options (`pendingPromptSchema`); Deny is refused only by the voice rule, so it still reaches the owner chat. */
const APPROVING_OPTIONS: readonly unknown[] = ['allow_once', 'allow_chat']

/** The Antigravity permission modes that approve more than Ask does (`chatPermissionModeSchema`). */
const LOOSER_MODES: readonly unknown[] = ['accept-edits', 'auto', 'unattended']

/** GO-time choice 2: an answer that approves, in any chat including the owner's own. */
function approvingAnswer(args: readonly unknown[]): boolean {
  const ids = field(args, 'optionIds')
  return APPROVING_OPTIONS.includes(field(args, 'optionId')) || (Array.isArray(ids) && ids.some(id => APPROVING_OPTIONS.includes(id)))
}

/**
 * A new chat that may save plans: a project-less chat (main makes it a saving orchestrator), or an orchestrator or
 * planner whose Allow save is not turned off (`CreateChatRequest.allowSave`, on unless false).
 */
function savingChat(args: readonly unknown[]): boolean {
  if (field(args, 'folder') === null) return true
  const role = field(args, 'role')
  return (role === 'orchestrator' || role === 'planner') && field(args, 'allowSave') !== false
}

/** Every guarded channel's lock rule (D §5.6 rule 1). */
export const LOCK_CLASSIFICATION: Readonly<Record<string, LockRule>> = {
  'app:getVersion': OPEN,

  'autoUpdate:getState': OPEN,
  'autoUpdate:checkForUpdates': OPEN,
  // Restart now is reserved for the person (epic intent, Sprints).
  'autoUpdate:quitAndInstall': LOCKED,

  'agentChat:start': OPEN,
  'agentChat:send': VOICE,
  'agentChat:interrupt': OPEN,
  'agentChat:stop': OPEN,
  // An approving answer is refused in every chat (GO-time choice 2); any other answer is a voice write, refused in the
  // handler unless it answers the owner chat.
  'agentChat:answer': lockedWhen(approvingAnswer),
  'agentChat:setSurface': OPEN,
  'agentChat:snapshot': OPEN,
  'agentChat:attention': OPEN,
  'agentChat:stageImage': OPEN,
  'agentChat:attachEvidence': OPEN,
  'agentChat:models': OPEN,
  'agentChat:setModel': OPEN,
  // An Antigravity mode that lets agy act without asking (Accept edits, Auto, Unattended) is refused; Ask and Plan tighten.
  'agentChat:setMode': lockedWhen(args => LOOSER_MODES.includes(field(args, 'mode'))),
  // Moves the chat with the grant it already holds: like a stop and a start, nothing is approved or loosened.
  'agentChat:transfer': OPEN,
  // Stop desktop control is never locked; an enable is refused by the single owner before its dialog (D §4).
  'agentChat:setDesktopControl': OPEN,
  // Read-only: whether another instance holds control, so a window opened late shows the lock (`dc-lock-ui`).
  'agentChat:desktopElsewhere': OPEN,

  'chats:list': OPEN,
  'chats:listAll': OPEN,
  // A first prompt is the person's words to a new chat, which is never the owner (`dc-voice-lock`).
  'chats:create': lockedWhen(args => savingChat(args) || field(args, 'firstPrompt') !== undefined),
  // Queues a run and issues an `allowSave: true` orchestrator grant without `runCommand`.
  'chats:startOrchestrator': LOCKED,
  // Starts an `allowSave: true` orchestrator for the transfer.
  'chats:startTransferChat': LOCKED,
  // Issues an `allowSave: true` planner grant.
  'chats:startPlanner': LOCKED,
  'chats:startKanbanCard': LOCKED,
  'chats:kickBackKanbanCard': LOCKED,
  'chats:sendConversationMessage': VOICE,
  'chats:conversationState': OPEN,
  'chats:findTransferChat': OPEN,
  'chats:transferPrompt': OPEN,
  'chats:read': OPEN,
  'chats:boundThreads': OPEN,
  'chats:boundTerminal': OPEN,
  'chats:rename': OPEN,
  'chats:delete': OPEN,
  'chats:epicCleanups': OPEN,
  // Left open on purpose: it cleans up a finished epic's chats and grants or approves nothing.
  'chats:cleanUpEpic': OPEN,

  'chatMail:snapshot': OPEN,
  'chatMail:state': OPEN,
  'chatMail:read': OPEN,
  'chatMail:conversation': OPEN,
  'chatMail:markSeen': OPEN,

  'recovery:openRepairs': OPEN,

  'browser:state': OPEN,
  'browser:setView': OPEN,
  'browser:navigate': OPEN,
  'browser:back': OPEN,
  'browser:forward': OPEN,
  'browser:reload': OPEN,
  'browser:stopAgent': OPEN,
  'browser:takeControl': OPEN,
  'browser:handBack': OPEN,
  // Site Allow (once or always) is refused; Deny stays available.
  'browser:decideOrigin': lockedWhen(args => field(args, 'decision') !== 'deny'),
  // Left open on purpose: it only opens a sign-in page; the credentials are typed by the person, never granted here.
  'browser:openSignIn': OPEN,
  'browser:capture': OPEN,
  'browser:closeSignIn': OPEN,
  'browser:sites': OPEN,
  'browser:removeSite': OPEN,
  // Turning the browser on is refused; turning it off stays available.
  'browser:setEnabled': lockedWhen(args => field(args, 'enabled') !== false),

  'cults:list': OPEN,
  'cults:get': OPEN,
  // A charter reaches agents only once the cult starts, and `cults:start` is refused while locked: editing stays open.
  'cults:create': OPEN,
  'cults:update': OPEN,
  // Removing is the person's call, like the human-only epic, ticket and card deletes.
  'cults:delete': LOCKED,
  'cults:models': OPEN,
  'cults:archetypes': OPEN,
  // Starting and resuming a run spend the person's budget, like `chats:startOrchestrator`.
  'cults:start': LOCKED,
  'cults:pause': OPEN,
  'cults:resume': LOCKED,
  'cults:stop': OPEN,
  'cults:killNow': OPEN,
  'cults:raiseCap': LOCKED,
  // `decidePetition(petitionId, approve, granted)`: approving is refused, declining stays available.
  'cults:decidePetition': lockedWhen(args => args[1] !== false),
  'cults:dismissAcolyte': OPEN,
  'cults:runs': OPEN,
  'cults:pipeline': OPEN,
  'cults:jobs': OPEN,
  'cults:pickDocuments': OPEN,
  'cults:pickPortfolioFolder': OPEN,
  'cults:exportJobs': OPEN,
  'cults:exports': OPEN,

  'attachments:openExternal': OPEN,

  'corrections:previewCrossRepo': OPEN,
  // Writing into another project's records is human-only (`correction.cross_repo`) and runs here without `runCommand`.
  'corrections:createCrossRepo': LOCKED,
  'corrections:retryCrossRepo': LOCKED,
  'corrections:withdrawCrossRepo': OPEN,
  'corrections:listCrossRepo': OPEN,
  'corrections:collectCrossRepo': OPEN,

  'forgeSetup:provision': OPEN,
  'forgeSetup:provisioning': OPEN,
  'forgeSetup:resumeProvision': OPEN,
  'forgeSetup:recipebook': OPEN,
  'forgeSetup:saveRecipebook': OPEN,
  'forgeSetup:project': OPEN,
  'forgeSetup:saveWorkflow': OPEN,
  'forgeSetup:refresh': OPEN,
  'forgeSetup:prepare': OPEN,
  'forgeSetup:run': OPEN,
  'forge:create': OPEN,
  'forge:connect': OPEN,
  // Converting a project into the world, and restoring it out, switch its storage mode with `confirmed: true`
  // (`repo.switch_storage`, human-only) through `retireSource`/`archiveStore`, without `runCommand`.
  'forge:convert': LOCKED,
  'forge:restore': LOCKED,
  'forge:pickConvert': LOCKED,
  'forge:add': OPEN,
  'forge:interval': OPEN,
  'forge:sync': OPEN,
  'forge:memberStatus': OPEN,
  'forge:status': OPEN,

  'dm:listFolders': OPEN,
  'dm:pickFolder': OPEN,
  'dm:untrackFolder': OPEN,
  'dm:openTrackedFolder': OPEN,
  // Human-only commands (rule 2) and the board writes in the person's voice (`VOICE_COMMANDS`) are refused in `runCommand`.
  'dm:command': OPEN,
  'dm:getGamedevPackVersion': OPEN,
  'dm:getMcpConfig': OPEN,
  'dm:installSkills': OPEN,
  // Writes an MCP server entry with a role and Allow save: granting an agent a role is the person's act.
  'dm:connectClaudeCode': LOCKED,
  'dm:previewBoardRemoval': OPEN,
  // Left open on purpose: it deletes only the board files `dm:previewBoardRemoval` listed, and grants, approves and
  // switches nothing D §5.6 reserves for the person.
  'dm:removeBoardFiles': OPEN,
  'dm:copyText': OPEN,
  'dm:openExternal': OPEN,
  // Enabling needs `confirmYolo`, which refuses while locked (rule 3).
  'dm:yolo': OPEN,
  'dm:approveLearningCard': LOCKED,

  'agents:list': OPEN,
  'agents:find': OPEN,
  'agents:remove': OPEN,
  // Adding, changing and downloading need `confirmCustomAgent` or `confirmInstall`, which refuse while locked (rule 3).
  'agents:addCustom': OPEN,
  'agents:updateCustom': OPEN,
  'agents:download': OPEN,
  'agents:status': OPEN,
  'agents:folderDefault': OPEN,
  'agents:ompTerminalTheme': OPEN,
  'agents:setFolderDefault': OPEN,
  // The sign-in terminal's input frames arrive on its port and are checked there (`dc-voice-lock`).
  'agents:signIn': VOICE,
  // Register adds the chat bridge to agy's own MCP configuration behind a native confirmation; status and remove stay open.
  'agents:mcp': lockedWhen(args => args[1] === 'register'),

  'knowledge:status': OPEN,
  'knowledge:choose-repository': OPEN,
  'knowledge:clear-repository': OPEN,

  'settings:getNotifications': OPEN,
  // A loosening change needs `confirmNotificationSettings`, which refuses while locked (rule 3); tightening still saves.
  'settings:setNotifications': OPEN,
  'settings:getAppearance': OPEN,
  'settings:setAppearance': OPEN,

  'usage:summary': OPEN,
  'usage:allowances': OPEN,
  'usage:refreshAllowances': OPEN,

  'sourceCheckout:get': OPEN,
  'sourceCheckout:pick': OPEN,
  'sourceCheckout:associate': OPEN,
  'sourceCheckout:clear': OPEN,

  'git:getTarget': OPEN,
  'git:getState': OPEN,
  'git:getWorkingDiff': OPEN,
  'git:initRepository': OPEN,
  'git:commit': OPEN,
  'git:undoLastCommit': OPEN,
  'git:getHistory': OPEN,
  'git:getCommitFiles': OPEN,
  'git:getCommitDiff': OPEN,
  'git:discardChanges': OPEN,
  'git:fetch': OPEN,
  'git:pull': OPEN,
  'git:push': OPEN,
  'git:cancelOperation': OPEN,
  'git:getCloneParent': OPEN,
  'git:chooseCloneParent': OPEN,
  'git:clone': OPEN,
  'git:listBranches': OPEN,
  'git:checkBranchName': OPEN,
  'git:createBranch': OPEN,
  'git:switchBranch': OPEN,
  'git:renameBranch': OPEN,
  'git:deleteBranch': OPEN,
  'git:mergeIntoCurrent': OPEN,
  'git:listStashes': OPEN,
  'git:restoreStash': OPEN,
  'git:discardStash': OPEN,
  'git:getConflicts': OPEN,
  'git:resolveWith': OPEN,
  'git:markResolved': OPEN,
  'git:abortMerge': OPEN,
  'git:commitMerge': OPEN,
  'git:abortOperation': OPEN,
  'git:openInEditor': OPEN,
  'git:getPullRequests': OPEN,
  'git:checkoutPullRequest': OPEN,
  'git:getCompareUrl': OPEN,
  'git:getCommitUrl': OPEN,

  'github:getAccount': OPEN,
  // Left open on purpose: it adopts the token the `gh` CLI already holds for the person and grants an agent no role.
  'github:signIn': OPEN,
  'github:signOut': OPEN,
  'github:listRepositories': OPEN,

  'notifications:raise': OPEN,

  'telegram:status': OPEN,
  // A paired phone answers the person's questions: pairing, and turning it on, are refused.
  'telegram:pair': LOCKED,
  'telegram:setEnabled': lockedWhen(args => args[0] !== false),
  // Always carries the full options, so its arguments cannot show whether it loosens disclosure or silences an event.
  'telegram:setOptions': LOCKED,

  // The terminal's input frames arrive on its port and are checked there (`dc-voice-lock`).
  'terminals:attach': VOICE
}

/**
 * True when the call is refused while desktop control is active: a `locked` channel, a `locked-when` channel whose
 * arguments approve or loosen, and (fail closed) a channel this table does not classify.
 */
export function refusedWhileLocked(channel: string, args: readonly unknown[]): boolean {
  const rule = Object.hasOwn(LOCK_CLASSIFICATION, channel) ? LOCK_CLASSIFICATION[channel] : undefined
  if (rule === undefined) return true
  if (rule.kind === 'locked') return true
  return rule.kind === 'locked-when' && rule.when(args)
}

/** The desktop lock as the IPC guard reads it: its verdict now, and when that verdict first rests on a check. */
export interface GuardLock {
  locked(): boolean
  settled(): Promise<void>
}

/**
 * The IPC guard's `locked` verdict: a call that `refusedWhileLocked` names is refused while the lock holds, and at once
 * before the lock exists. While the lock reads held it waits for the first check (`settled`) and asks again, so a call
 * in the moment after startup, before the mutex probe has reported, is not refused only because nothing was checked.
 */
export function guardLockVerdict(lock: GuardLock | undefined, channel: string, args: readonly unknown[]): boolean | Promise<boolean> {
  if (!refusedWhileLocked(channel, args)) return false
  if (lock === undefined) return true
  if (!lock.locked()) return false
  return lock.settled().then(() => lock.locked())
}

/** A native confirmation that answers "not confirmed" without its dialog while desktop control is active (rule 3). */
export function confirmUnlessLocked<A extends unknown[]>(locked: () => boolean, confirm: (...args: A) => Promise<boolean>): (...args: A) => Promise<boolean> {
  return (...args) => locked() ? Promise.resolve(false) : confirm(...args)
}

/**
 * The `dm:command` writes that put words on the board as the person's own (`dc-voice-lock`), or that agents later read
 * as the person's (standards, Definition of Done, epics, corrections, a rejection's reason, a save decision), or that
 * save a plan without `savePlan` (`standardizeProjectWork`): refused while locked, as no owner chat is their target.
 */
export const VOICE_COMMANDS: readonly string[] = [
  'addComment', 'createKanbanCard', 'updateKanbanCard', 'updatePlanDraft', 'savePlan',
  'setDeliveryStandards', 'standardizeProjectWork', 'createEpic', 'createCorrections', 'rejectAttempt', 'decideSavePermission', 'setDefinitionOfDone'
]

/** What the voice rule reads of desktop control: the lock, and this instance's owner chat. */
export type VoiceLock = Pick<DesktopControl<unknown>, 'locked' | 'owner'>

/**
 * `dc-voice-lock` (GO-time choice 3: refuse): true when words in the person's voice to `chat` are refused, because
 * desktop control is on in any instance and `chat` is not this instance's owner chat. A null `chat` (one not made yet)
 * is never the owner.
 */
export function voiceRefused(lock: VoiceLock, chat: ChatRef | null): boolean {
  if (!lock.locked()) return false
  const owner = lock.owner()
  return owner === null || chat === null || owner.chatId !== chat.id || owner.folder !== chat.folder
}

/** The refusal of a write `voiceRefused` or `VOICE_COMMANDS` stops. */
export function desktopControlActive(): DomainError {
  return new DomainError('desktop_control_active', DESKTOP_CONTROL_ACTIVE_MESSAGE)
}
