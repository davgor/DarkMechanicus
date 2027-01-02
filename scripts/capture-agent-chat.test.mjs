import { describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ANTICS_CAPTURES,
  ANTIGRAVITY_CAPTURES,
  ANTICS_SCENE_STATES,
  ANTICS_STATES,
  BUILD_LIMIT_MS,
  CODEX_CHAT_CAPTURES,
  SUMMONED_AGENT_CAPTURES,
  CODEX_MODEL_CAPTURES,
  COMPOSER_DEFAULT_LINES,
  COMPOSER_HANDLES,
  DESKTOP_CONTROL_CAPTURES,
  DESKTOP_LOCK_CAPTURES,
  DEFAULT_VIEWPORT,
  FLOOR_ANCHOR_CAPTURES,
  HOST_MOVE_CAPTURES,
  MIN_COLORS,
  MIN_PNG_BYTES,
  OVERALL_LIMIT_MS,
  S3_STATES,
  STATES,
  VISIBLE_SHARE,
  STATE_DEADLINE_MS,
  APPROVAL_TRANSCRIPT_MIN_PX,
  TRANSCRIPT_MIN_PX,
  anticsBuildConfig,
  anticsFailures,
  electronEnv,
  mediaOf,
  parseArgs,
  previewBuildConfig,
  runFailures,
  validateCapture,
  validateObservations,
  viewportOf
} from './capture-agent-chat.mjs'

const HEADER = {
  crumb: 'darkmechanicus / In progress', crumbTitle: 'darkmechanicus / In progress', crumbTruncated: false, crumbOneLine: true,
  title: 'Planning vertical slice', titleTitle: 'Planning vertical slice', titleTruncated: false, besideView: true, sameRow: true,
  contained: true
}
const BASE = {
  viewButtons: ['Agent', 'Graph', 'List', 'Scorecard'], agentFontWeight: '700', header: HEADER,
  planGraph: false, planList: false, scorecard: false, agentChatRegion: true, railWidth: 280, railRightOfStage: true,
  treeRows: [], finishedExpandedAtStart: null, todosHeader: null, todoRows: 0, todoListScrolls: null,
  activeRowVisible: null, activityLine: null, changesHeader: null, cardHeading: null, cardArbitration: null, approvalRecord: null,
  needsYouHeader: null, badgedRows: 0, ticketPanel: false, settingsControls: [], agentsPressed: null, sprintDeliveryRegion: false,
  deliveryLine: null, deliveryApproval: null, previousDelivery: false, firstFailedCheck: null,
  imageChips: 0, thumbnails: 0, composerHeights: { idle: null, busy: null }, copyButtons: 0, workedForRows: [], roleNames: [], checkedCount: null,
  browserPanel: null, errors: []
}
const row = (name, selected = false, level = 1) => ({ name, level, expanded: null, selected })
const ready = (state, patch = {}) => ({
  state, ready: true, empty: false, bytes: MIN_PNG_BYTES, colors: MIN_COLORS, viewport: { ...viewportOf(state) },
  observations: { ...BASE, state, ...patch }
})
/** The shipped agent-tree rows in document order, with the Finished group expanded by the state's click. */
const TREE = [['Magos', 1], ['Acolyte:DM-2', 2], ['Inquisitor:DM-2', 3], ['Servitor-1', 2], ['Finished 1', 2], ['Acolyte:DM-1', 3]]
  .map(([name, level]) => row(name, false, level))
const STALE_INSTALL = 'Installed app version: 0.49.0 is older than 0.50.0'
const HELD = 'Sprint 1 delivery to main: the latest check failed'
const PLAN = { agentChatRegion: false, railWidth: null, railRightOfStage: null }
const FROSTED = { background: 'rgba(33, 27, 24, 0.7)', alpha: 0.7, backdropFilter: 'blur(16px) saturate(1.2)' }
/**
 * The glass states' computed glass, as Chromium reports the shipped tokens: the Antics stage's scene backdrop behind
 * --glass-bg panes and the --glass-bg-pane transcript.
 */
const GLASS = {
  backdrop: 'url("http://127.0.0.1:5173/assets/backdrop-Dk3x9QzA.png")',
  reducedTransparency: false,
  header: FROSTED,
  rail: FROSTED,
  card: FROSTED,
  transcript: { background: 'rgba(21, 18, 17, 0.5)', alpha: 0.5, backdropFilter: 'blur(16px) saturate(1.2)' }
}
/** The folder chat's glass states, outside the epic workspace, with the Chat agents rail open. */
const CHAT_GLASS = {
  viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, railWidth: 280, railRightOfStage: true, glass: { ...GLASS, card: null }
}
const PANEL = { background: 'rgb(40, 33, 29)', alpha: 1, backdropFilter: 'none' }
/** agent-glass-solid under emulated reduced transparency: every pane the fallback's --panel-2. */
const SOLID_GLASS = { ...CHAT_GLASS, glass: { ...GLASS, reducedTransparency: true, header: PANEL, rail: PANEL, card: null, transcript: PANEL } }
const ROLE_CARD = { background: 'rgba(33, 27, 24, 0.7)', backdropFilter: 'blur(16px) saturate(1.2)', artWidth: 160, artHeight: 160, clipped: false }
/** The selection colour (`--ring`) and the glass edge, as Chromium computes a card's border colour. */
const RING = 'rgb(234, 65, 52)'
const GLASS_EDGE = 'rgba(242, 215, 174, 0.12)'
/** The agent-role-picker state's two cards, Magos checked and ringed, as the preview measures them. */
const ROLE_CARDS = [
  { ...ROLE_CARD, name: 'Magos', checked: true, reason: null, borderColor: RING, art: 'Magos: a hooded tech-priest with a cog halo' },
  {
    ...ROLE_CARD, name: 'Lexmechanic', checked: false, reason: null, borderColor: GLASS_EDGE,
    art: 'Lexmechanic: a scribe-priest with a data-slate, scrolls and a quill-servo arm'
  }
]
/** The agent-empty state's cards: its run is active, so Magos shows why it cannot start and Lexmechanic is checked. */
const ACTIVE_RUN_CARDS = [
  { ...ROLE_CARDS[0], checked: false, reason: 'A run is active; its Magos is in the list', borderColor: GLASS_EDGE },
  { ...ROLE_CARDS[1], checked: true, borderColor: RING }
]
/** Start run's agent rows once Claude Code is picked: Skitarii, then the checked Claude Code bordered in the selection colour. */
const AGENT_ROWS = [
  { name: 'Skitarii', checked: false, borderColor: 'rgba(0, 0, 0, 0)' },
  { name: 'Claude Code', checked: true, borderColor: RING }
]
/** The role card names a picker state reports beside its cards. */
const ROLE_NAMES = ['Magos', 'Lexmechanic']
/** A role picker's observations: its cards and the names read off their radios. */
const picked = (cards) => ({ rolePicker: { cards }, roleNames: cards.map((card) => card.name) })
/** The new-chat-picker state's dialog: its name, the picker above the First prompt field, and no scrolling. */
const NEW_CHAT = { title: 'Start a new chat', pickerAbovePrompt: true, scrolls: false }
const STANDALONE = { viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, railWidth: null, railRightOfStage: null }
/** The agent-composer state's idle and busy composers, as Chromium reports the shipped styles. */
const COMPOSER = {
  radius: '18px', background: 'rgba(33, 27, 24, 0.7)', backdropFilter: 'blur(16px) saturate(1.2)', width: 480,
  placeholder: 'Reply to Magos…', chips: ['Magos · Skitarii', 'dark-mechanicus', '2 queued'], send: null, stop: null,
  lines: COMPOSER_DEFAULT_LINES, resizeHandles: COMPOSER_HANDLES
}
const COMPOSERS = [
  { ...COMPOSER, send: { radius: '50%', width: 32, height: 32 } },
  { ...COMPOSER, stop: { radius: '8px', width: 32, height: 32 } }
]
/** The idle and busy composers' heights in px as the Windows host measured them: the same fixed three-line card. */
const COMPOSER_HEIGHTS = { idle: 133, busy: 133 }
/** An agent-composer record at either width: a standalone chat page, so no epic header, View group or rail. */
const composerRecord = (composers, state = 'agent-composer-1440', heights = COMPOSER_HEIGHTS) => ready(state, {
  viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, railWidth: null, railRightOfStage: null, composers,
  composerHeights: heights
})
/** A chat-images record: the standalone chat's one composer with four loaded chips, an enabled Send and the fifth refused. */
const IMAGES_COMPOSER = {
  ...COMPOSER, chips: ['Magos · Skitarii', 'dark-mechanicus'], lines: 1, send: { radius: '50%', width: 32, height: 32 }, sendEnabled: true,
  attach: { radius: '50%', width: 28, height: 28 },
  images: { chips: 4, loaded: 4, removable: 4, aboveText: true, alert: 'At most 4 images can go with one message.' }
}
const imagesRecord = (patch = {}, counts = { imageChips: 4, thumbnails: 0 }) => ready('chat-images', {
  viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, composers: [{ ...IMAGES_COMPOSER, ...patch }], ...counts
})

/** The agent-transcript state's layout, as Chromium reports the shipped styles at 1280×800. */
const TRANSCRIPT = {
  columnWidth: 760, columnOffset: 0,
  bubble: { radius: '18px', background: 'rgb(48, 40, 35)', rightGap: 0, leftGap: 280 },
  bubbleCopy: 'Copy', bubbleCopyFocused: true,
  reply: { background: 'rgba(0, 0, 0, 0)', border: '0px', width: 760 },
  replyActions: ['Copy'], codeCopy: 'Copy', codeCopyCorner: { top: 6, right: 6 }
}
const transcriptRecord = (patch = {}, copyButtons = 3) => ready('agent-transcript', { ...STANDALONE, transcript: { ...TRANSCRIPT, ...patch }, copyButtons })

/** The mail-card state: the Magos chat with a received card and its sent answer between the ask and the reply. */
const MAIL = {
  rows: ['item', 'mail', 'mail', 'item'],
  cards: [
    { direction: 'received', head: '✉ Lexmechanic → Magos Received', reply: null, markup: false,
      body: 'Plan revision 14 is saved. DM-1050 now depends on DM-1049; start it only after DM-1049 is accepted.\n<b>Not markup</b>: shown as typed.' },
    { direction: 'sent', head: '✉ Magos → Lexmechanic Sent', reply: 'Reply to mm_plan14', markup: false,
      body: 'Understood. DM-1049 is in review; DM-1050 stays queued until it is accepted.' }
  ],
  seen: [[{ folder: '/home/u/code/darkmechanicus', chatId: 'fixture-magos', throughSeq: 1 }]]
}
const mailRecord = (patch = {}) => ready('mail-card', { ...STANDALONE, mail: { ...MAIL, ...patch } })
/** The agent-worked-for state's two turns: the first folded, the second opened on its three tool cards. */
const WORKED_FOR = {
  toggles: [['Worked for 28m 51s', false], ['Worked for 4m 05s', true]], afterFolded: 'Assistant',
  openedTools: ['Tool call: Read', 'Tool call: Edit', 'Tool call: Bash'], toolsOutside: 0
}
const WORKED_FOR_ROWS = ['Worked for 28m 51s', 'Worked for 4m 05s']
const workedForRecord = (patch = {}, workedForRows = WORKED_FOR_ROWS) => ready('agent-worked-for', {
  ...STANDALONE, workedFor: { ...WORKED_FOR, ...patch }, workedForRows
})
/** The image-result transcript's three thumbnails: the person's two (the second's file gone), then the tool's one. */
const THUMBS = [
  { under: 'you', name: 'Image from you, 1280x800', scheme: 'dm-chat-image:', lazy: true, loaded: true, width: 160 },
  { under: 'you', name: 'Image from you, 1024x768 (image missing)', scheme: null, lazy: false, loaded: false, width: 160 },
  { under: 'tool', name: 'Image from agent, 1440x900', scheme: 'dm-chat-image:', lazy: true, loaded: true, width: 160 }
]
const VIEWER = { name: 'Image from agent, 1440x900', scheme: 'dm-chat-image:', loaded: true, closeFocused: true }
const imageRecord = (state, thumbs = THUMBS, viewer = state === 'agent-image-viewer' ? VIEWER : null, imageChips = 0) =>
  ready(state, { ...STANDALONE, chatImages: { thumbs, evidence: [], viewer }, thumbnails: thumbs.length, imageChips })
/** The agent-image-evidence state: the epic's chat with the person's image and the DM-1 thread's capture, attached to DM-1. */
const EVIDENCE_BUTTONS = ['Attach Image from you, 1440x900 as evidence to the epic', 'Attach Image from agent, 1280x800 as evidence to DM-1']
const EVIDENCE_REQUEST = { folder: '/home/u/code/darkmechanicus', chatId: 'fixture-magos', imageId: 'ci_01m8e000000000000000000032', epicId: 'ep_1', ticketId: 'tk_1' }
const evidenceRecord = (patch = {}) => ready('agent-image-evidence', {
  chatImages: { thumbs: [], evidence: EVIDENCE_BUTTONS, viewer: null },
  evidence: { toast: 'Attached the image to DM-1 as evidence.', requests: [[EVIDENCE_REQUEST]] }, ...patch
})

/** Passing records for the delivery states: the acceptance node's editor, the held run bar and the checkpoint. */
function passingDeliveryStates() {
  return {
    'delivery-editor': ready('delivery-editor', {
      ...PLAN, planGraph: true, ticketPanel: true, sprintDeliveryRegion: true, deliveryLine: 'Sprint 1 delivery to main: waiting for the Magos to record it'
    }),
    'delivery-pending': ready('delivery-pending', { ...PLAN, planGraph: true, deliveryLine: HELD, firstFailedCheck: STALE_INSTALL }),
    'delivery-checkpoint': ready('delivery-checkpoint', {
      ...PLAN, deliveryLine: HELD, previousDelivery: true, firstFailedCheck: STALE_INSTALL,
      deliveryApproval: 'After approval, Sprint 3 claims wait for recorded delivery verification or a person-owned waiver. Under current Sprint standards …'
    })
  }
}

/**
 * Passing records for the rail states: the tree, the collapsed rail, the landings that expand it on their own, and
 * the frosted glass of the folder chat and the epic Agent tab, and the solid panes under reduced transparency.
 */
function passingRailStates() {
  const epicGlass = (state) => ready(state, {
    cardHeading: 'Acolyte:DM-442 wants to run a command', cardRequest: 'command: "npm test"', agentTabs: AGENT_TABS, glass: GLASS, dockedCard: DOCKED_APPROVAL
  })
  return {
    'agent-tree': ready('agent-tree', { treeRows: TREE, finishedExpandedAtStart: false }),
    'rail-collapsed': ready('rail-collapsed', { railWidth: 40 }),
    'landing-notification': ready('landing-notification', { treeRows: [row('Magos'), row('Acolyte:DM-2', true)] }),
    'landing-activity': ready('landing-activity', {
      treeRows: TREE.map((entry) => entry.name === 'Acolyte:DM-1' ? { ...entry, selected: true } : entry)
    }),
    'agent-glass-1024': ready('agent-glass-1024', CHAT_GLASS),
    'agent-glass-1440': ready('agent-glass-1440', CHAT_GLASS),
    'agent-glass-solid': ready('agent-glass-solid', SOLID_GLASS),
    'epic-agent-glass': epicGlass('epic-agent-glass'),
    'epic-agent-glass-1024': epicGlass('epic-agent-glass-1024'),
    'epic-agent-glass-1440': epicGlass('epic-agent-glass-1440'),
    ...summonedRecords()
  }
}

const SUMMONED_TREE = [row('Magos'), row('Acolyte:DM-9', false, 2)]
const SUMMONED_OBSERVED = { hostLabels: ['Antigravity'], openChat: false, childComposer: null, relayView: false,
  cardHeadings: ['Acolyte:DM-9 wants to run a command'] }
const SUMMONED_OPEN = { ...SUMMONED_OBSERVED, openChat: true, childComposer: 'Message Acolyte:DM-9', cardHeadings: ['The agent wants to run a command'] }

/** Passing records for DM-1235's summoned-agent states, each at both sizes. */
function summonedRecords() {
  return Object.fromEntries(['1024', '1440'].flatMap((size) => [
    [`summoned-agent-tree-${size}`, ready(`summoned-agent-tree-${size}`, {
      treeRows: SUMMONED_TREE, summoned: SUMMONED_OBSERVED, needsYouHeader: '1 needs you', badgedRows: 1 })],
    [`summoned-agent-open-${size}`, ready(`summoned-agent-open-${size}`, {
      treeRows: [row('Magos'), row('Acolyte:DM-9', true, 2)], summoned: SUMMONED_OPEN })]
  ]))
}

/** Passing records for the standalone chat pages: the chat's own Agents rail and the shared composers. */
function passingChatStates() {
  return {
    'chat-rail': ready('chat-rail', {
      viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, treeRows: [row('Inquisitor:DM-2', true)]
    }),
    'chat-watch-only': ready('chat-watch-only', { ...STANDALONE, cardHeading: 'The agent wants your approval' }),
    'chat-rail-collapsed': ready('chat-rail-collapsed', {
      viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, railWidth: null, railRightOfStage: null,
      agentsPressed: 'false'
    }),
    'chat-rail-legacy': ready('chat-rail-legacy', {
      viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false,
      treeRows: [row('Magos'), row('Servitor-2', true), row('Servitor-3', false, 3), row('Servitor-1')]
    }),
    'agent-composer-1024': composerRecord(COMPOSERS, 'agent-composer-1024'),
    'agent-composer-1440': composerRecord(COMPOSERS, 'agent-composer-1440'),
    'chat-images': imagesRecord(),
    'agent-transcript': transcriptRecord(),
    'agent-worked-for': workedForRecord(),
    'image-result': imageRecord('image-result'),
    'agent-image-viewer': imageRecord('agent-image-viewer'),
    'agent-image-evidence': evidenceRecord(),
    'mail-card': mailRecord(),
    'model-picker': modelPickerRecord(),
    ...codexModelRecords(),
    ...codexChatRecords(),
    ...desktopControlRecords()
  }
}

/** A checkbox or radio group drawn as a list of `rows` lines: stacked, no row border or background, every input visible. */
const checklist = (rows) => ({ layout: 'checklist', rows, stacked: true, rowBorder: 0, rowBackgrounds: ['rgba(0, 0, 0, 0)'], boxesVisible: true })

/**
 * The question-multi state's docked card: one question (no step counter), two options checked and both in view, Submit
 * enabled and in view, the options a checklist with Other last, and the transcript at its 128 px minimum or more.
 */
const QUESTION = {
  legend: 'Which checks should the worker run before it submits?', progress: null, checkboxes: 4,
  checked: ['Lint', 'Unit tests'], checkedInView: ['Lint', 'Unit tests'], count: '2 selected', submitEnabled: true,
  checklists: [checklist(4)], choicesScroll: true, otherLast: true, submitInView: true, transcriptHeight: 128, transcriptMin: 128
}
/**
 * A docked card's layout (DM-1064) as a 1280x800 capture reports it: its kind, height and answer buttons, all in view,
 * and the transcript at its `TRANSCRIPT_MIN_PX` minimum or more.
 */
const docked = (kind, answers, patch = {}) => ({
  kind, cardHeight: 195, answers, submitInView: true, transcriptHeight: TRANSCRIPT_MIN_PX, transcriptMin: TRANSCRIPT_MIN_PX,
  viewport: { width: 1280, height: 800 }, ...patch
})
const DOCKED_MULTI = docked('multi', ['Submit'])
const DOCKED_APPROVAL = docked('approval', ['Allow once', 'Deny'], { cardHeight: 172, transcriptHeight: 155, transcriptMin: APPROVAL_TRANSCRIPT_MIN_PX })
/** The question-checklist-long state's card: nine unchecked checklist lines and Other scrolling under the question, Submit in view. */
const LONG_QUESTION = {
  ...QUESTION, legend: 'Which checks should run before the sprint lands?', checkboxes: 9, checked: [], checkedInView: [],
  count: '0 selected', submitEnabled: false, checklists: [checklist(9)]
}

/**
 * The question-form state's docked card: one glass-strong card holding every question, the defaults checked, one
 * enabled Submit in view, the checkbox and radio groups lists, and the transcript at its 128 px minimum or more. At
 * 1440 everything shows without scrolling; at 1024 the fields scroll inside the card, the first question and its
 * defaults in view.
 */
const FORM_LEGENDS = ['Which databases? (optional)', 'Which region?', 'Anything else? (optional)']
const FORM = {
  cards: 1, glassStrong: true, heading: 'Answer 3 questions', legends: FORM_LEGENDS,
  kinds: ['checkbox', 'radio', 'text'], checked: [['SQLite', 'Postgres'], ['US'], []], count: '3 of 3 answered', submits: 1,
  submitEnabled: true, legendsInView: FORM_LEGENDS, fieldsScroll: false,
  checkedInView: ['SQLite', 'Postgres', 'US'], submitInView: true, transcriptHeight: 140, transcriptMin: 128,
  checklists: [checklist(4)], radioLists: [checklist(4)],
  lastTextAfterScroll: { scrolled: false, top: 300, bottom: 4, inside: true, enabled: true, takesFocus: true }
}
const FORM_1024 = {
  ...FORM, legendsInView: [FORM_LEGENDS[0]], fieldsScroll: true, checkedInView: ['SQLite', 'Postgres'],
  lastTextAfterScroll: { scrolled: true, top: 110, bottom: 4, inside: true, enabled: true, takesFocus: true }
}

/**
 * The question-radio-list state's card: two radio lists (long labels wrapped in full, the second with Other answered
 * and its box last, indented to the labels) and a checklist, every question answered.
 */
const RADIO_LIST = {
  ...FORM, legends: ['How should the worker roll the change out?', 'Which evidence should the review lead with?', 'Which checks ran? (optional)'],
  kinds: ['radio', 'radio', 'checkbox'], checked: [['Land it behind the existing feature flag first'], ['Other'], ['Vitest', 'Typecheck']],
  checklists: [checklist(3)], radioLists: [checklist(3), checklist(3)],
  radioLabels: [
    { labels: [{ length: 183, lines: 2, clipped: false }, { length: 189, lines: 2, clipped: false }, { length: 27, lines: 1, clipped: false }], otherIndent: null, otherLast: null },
    { labels: [{ length: 181, lines: 2, clipped: false }, { length: 73, lines: 1, clipped: false }, { length: 5, lines: 1, clipped: false }], otherIndent: 0, otherLast: true }
  ]
}
/** The question-single state's card: its step counter, a radio list of three (one long label wrapped) with Other last, the first chosen. */
const SINGLE = {
  heading: 'Which branch should the worker start from?', progress: 'Question 1 of 2', buttons: ['Submit'], list: checklist(3),
  labels: [{ length: 239, lines: 2, clipped: false }, { length: 23, lines: 1, clipped: false }, { length: 5, lines: 1, clipped: false }],
  otherIndent: 0, otherLast: true, checked: ['The sprint integration branch at its current origin tip'], submitEnabled: true
}
/** The question-html-form state's card: OMP 19.4's recorded planning form, six numbered questions with the agent's defaults checked. */
const HTML_FORM = {
  ...FORM, heading: 'Answer 6 questions', count: '6 of 6 answered',
  legends: ['1. Session transfer?', '2. Cross-host subagents?', '3. Also in this sprint (optional)', '4. Name?', '5. Live turns?', '6. Defaults (optional)'],
  kinds: ['radio', 'radio', 'checkbox', 'radio', 'radio', 'checkbox'],
  checked: [['App-built handoff'], ['App-owned worker'], ['Catalog', 'dm_call', 'Usage'], ['Antigravity'], ['Allowed'], ['1', '2', '3', '4', '5', '6']]
}
/** The question-form-decline state's card: a form main cannot show, its one option Decline chosen. */
const DECLINE = {
  ...SINGLE, heading: "The agent's form cannot be shown here", progress: null, list: checklist(1),
  labels: [{ length: 7, lines: 1, clipped: false }], otherIndent: null, otherLast: null, checked: ['Decline']
}

/** The model-picker state: the chip on Opus 5.5 · High before Send, its menu open upward over the host's catalog. */
const MODEL_PICKER = {
  chip: 'Opus 5.5 · High', beforeSend: true, upward: true, inWindow: true, unclipped: true,
  groups: [
    { label: 'Claude', models: ['Fable 5.2', 'Haiku 5.5', 'Mythos 5.2', 'Opus 5.5', 'Sonnet 5.5'] },
    { label: 'Codex', models: ['GPT-6 Astra', 'GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6.1 Terra'] }
  ],
  checked: ['Opus 5.5'], more: { name: 'More models', expanded: 'false' },
  efforts: ['Low', 'Medium', 'High', 'XHigh', 'Max'].map((label) => ({ label, checked: label === 'High' })),
  surface: { background: 'rgba(21, 18, 17, 0.9)', backdropFilter: 'blur(16px) saturate(1.2)' }
}
function modelPickerRecord(patch = {}) {
  return ready('model-picker', { ...STANDALONE, modelPicker: { ...MODEL_PICKER, ...patch } })
}
/** The DM-1100 Codex chip states at both sizes: the flat `model/list` menu, the default marked, Low to Max, no `codex/` prefix. */
const CODEX_MODELS = ['GPT-6.2-Sol', 'GPT-6.2-Astra', 'GPT-6.1 Terra', 'GPT-6.1-Sol', 'GPT-6-Astra', 'GPT-6-Sol', 'GPT-6-Luna', 'GPT-5.6-Luna']
function codexModelRecord(state, model, effort, patch = {}) {
  return ready(state, { ...STANDALONE, modelPicker: { ...MODEL_PICKER, chip: `${model} · ${effort}`, groups: [{ label: 'Codex', models: CODEX_MODELS }],
    checked: [model], more: null, defaults: ['GPT-6.2-Sol'], codexPrefix: false,
    efforts: ['Low', 'Medium', 'High', 'XHigh', 'Max'].map((label) => ({ label, checked: label === effort })), ...patch } })
}
function codexModelRecords() {
  return Object.fromEntries(['1024', '1440'].flatMap((size) => [
    [`codex-model-picker-${size}`, codexModelRecord(`codex-model-picker-${size}`, 'GPT-6.2-Astra', 'Low')],
    [`codex-model-chosen-${size}`, codexModelRecord(`codex-model-chosen-${size}`, 'GPT-6.1 Terra', 'High')]
  ]))
}
/** DM-1103's Codex chat states at both sizes, as the page reads them: the chips, the `shell` card, the stream, the docked card. */
const CODEX_COMMAND = 'npm test -- src/renderer/src/agentChat'
const CODEX_STREAM = 'All 148 chat tests passed, so nothing failed. The slowest file was AgentChat.test.tsx'
const CODEX_CHAT = { agent: 'Magos · Codex', model: 'GPT-6.2-Astra · Medium', stream: null, stop: true, approvalButtons: null }
const codexShell = (status) => ({ name: 'Tool call: shell', summary: CODEX_COMMAND, status })
const CODEX_FORM = {
  cards: 1, heading: 'Answer 3 questions', legends: ['Which colour do you prefer?', 'Which branch should the fix land on?', 'Which tests should run first?'],
  kinds: ['radio', 'radio', 'radio'], checked: [['Red (Recommended)'], ['The sprint branch'], ['The chat tests']], count: '3 of 3 answered',
  submits: 1, submitEnabled: true
}
const CODEX_CHAT_PATCHES = {
  'codex-transcript': { codex: { ...CODEX_CHAT, tools: [codexShell('Done')], stream: CODEX_STREAM } },
  'codex-approval': {
    cardHeading: 'The agent wants to run a command', cardRequest: `command: "${CODEX_COMMAND}"`,
    codex: { ...CODEX_CHAT, tools: [codexShell('Running')], approvalButtons: ['Allow', 'Allow for this chat', 'Deny'] }
  },
  'codex-question': { cardHeading: 'Answer 3 questions', formCard: CODEX_FORM, codex: { ...CODEX_CHAT, tools: [] } }
}
function codexChatRecord(state, patch = {}) {
  const base = CODEX_CHAT_PATCHES[state.replace(/-(1024|1440)$/, '')]
  return ready(state, { ...STANDALONE, ...base, ...patch })
}
function codexChatRecords() {
  return Object.fromEntries(Object.keys(CODEX_CHAT_PATCHES).flatMap((state) => ['1024', '1440']
    .map((size) => [`${state}-${size}`, codexChatRecord(`${state}-${size}`)])))
}

describe('capture-agent-chat: Codex chat states (DM-1103)', () => {
  it('passes each Codex chat state at both sizes', () => {
    for (const [state, record] of Object.entries(codexChatRecords())) expect(validateObservations(state, record)).toEqual([])
  })

  it('fails a chat that is not Codex, or a Codex chat off the goldens\' model', () => {
    const chip = 'codex-transcript-1024: expected the composer chip reads Magos · Codex and the model chip GPT-6.2-Astra · Medium; got '
    expect(validateObservations('codex-transcript-1024', codexChatRecord('codex-transcript-1024', { codex: null })))
      .toEqual([`${chip}[null,null]`, expect.stringMatching(/shell card/), expect.stringMatching(/streaming/)])
    const transcript = CODEX_CHAT_PATCHES['codex-transcript'].codex
    expect(validateObservations('codex-transcript-1440', codexChatRecord('codex-transcript-1440', { codex: { ...transcript, model: 'GPT-6.2-Astra · Low' } })))
      .toEqual([`${chip.replace('-1024', '-1440')}["Magos · Codex","GPT-6.2-Astra · Low"]`])
  })

  it('fails codex-transcript without its finished shell card, its streamed reply or Stop', () => {
    const codex = CODEX_CHAT_PATCHES['codex-transcript'].codex
    const failures = (patch) => validateObservations('codex-transcript-1024', codexChatRecord('codex-transcript-1024', { codex: { ...codex, ...patch } }))
    expect(failures({ tools: [codexShell('Running')] })).toEqual([
      `codex-transcript-1024: expected the completed shell card of the test run; got ${JSON.stringify([codexShell('Running')])}`
    ])
    expect(failures({ stream: null })).toEqual(['codex-transcript-1024: expected the final answer streaming in after it, with Stop in place of Send; got [null,true,null]'])
    expect(failures({ stop: false })).toHaveLength(1)
  })

  it('fails codex-approval without the docked card\'s three answers or the command in its heading', () => {
    const { codex, cardHeading, cardRequest } = CODEX_CHAT_PATCHES['codex-approval']
    expect(validateObservations('codex-approval-1440', codexChatRecord('codex-approval-1440', { codex: { ...codex, approvalButtons: ['Allow once', 'Deny'] } })))
      .toEqual([`codex-approval-1440: expected the docked card asks to run ${CODEX_COMMAND} with Allow, Allow for this chat and Deny; got `
        + JSON.stringify([cardHeading, cardRequest, ['Allow once', 'Deny']])])
    expect(validateObservations('codex-approval-1024', codexChatRecord('codex-approval-1024', { cardRequest: 'command: "shell"' })))
      .toHaveLength(1)
    expect(validateObservations('codex-approval-1024', codexChatRecord('codex-approval-1024', { codex: { ...codex, tools: [] } })))
      .toEqual(['codex-approval-1024: expected the running shell card; got []'])
  })

  it('fails codex-question unless one form holds the three questions answered under one enabled Submit', () => {
    const form = (patch) => validateObservations('codex-question-1024', codexChatRecord('codex-question-1024', { formCard: { ...CODEX_FORM, ...patch } }))
    expect(form({ count: '2 of 3 answered', submitEnabled: false })).toEqual([expect.stringMatching(/^codex-question-1024: expected one docked form of the three Codex questions/)])
    expect(form({ legends: CODEX_FORM.legends.slice(0, 2) })).toHaveLength(1)
    expect(form({ submits: 3 })).toHaveLength(1)
    expect(validateObservations('codex-question-1440', codexChatRecord('codex-question-1440', { formCard: null }))).toHaveLength(1)
  })
})
/** The model-picker-epic state: the same chip in the epic Agent tab, More models expanded under the latest groups. */
const MODEL_PICKER_EPIC = {
  ...MODEL_PICKER,
  groups: [...MODEL_PICKER.groups, { label: 'More Claude', models: ['Opus 4.5'] }, { label: 'More Codex', models: ['GPT-6 Sol'] }],
  more: { name: 'More models', expanded: 'true' }
}
function epicModelPickerRecord(patch = {}) {
  return ready('model-picker-epic', { modelPicker: { ...MODEL_PICKER_EPIC, ...patch } })
}

/** DM-1224's Antigravity states at both sizes, as the page reads the Antigravity chat's chips, Changes card and mode menu. */
const ANTIGRAVITY_MODES = ['Auto', 'Ask', 'Accept edits', 'Plan', 'Unattended']
const RESTART_REASON = 'Restarts the chat: wait until it is idle'
const antigravityMenu = (patch = {}) => ({
  labels: ANTIGRAVITY_MODES, checked: ['Ask'], disabled: [{ label: 'Unattended', reason: RESTART_REASON }], upward: true, inWindow: true, unclipped: true, ...patch
})
function antigravityRecord(state, patch = {}) {
  const menu = state.startsWith('antigravity-mode-menu')
  return ready(state, {
    changesHeader: menu ? null : 'Changes · 2 files',
    modeChip: { chip: menu ? 'Ask' : 'Auto', beforeModel: true, overlap: false, clipped: false, menu: menu ? antigravityMenu() : null, ...patch }
  })
}
function antigravityRecords() {
  return Object.fromEntries(['1024', '1440'].flatMap((size) => ANTIGRAVITY_CAPTURES.map((state) => [`${state}-${size}`, antigravityRecord(`${state}-${size}`)])))
}

/** A start surface's Model field with `model` at `effort` chosen and the chip opened again over the host's catalog. */
function startModel({ label = 'Model', dialog, model, effort, patch = {} }) {
  return {
    modelChoice: { label, dialog, hint: 'Default starts on the model and effort set in OMP.' },
    modelPicker: {
      ...MODEL_PICKER, chip: `${model} · ${effort}`, beforeSend: false, checked: [model],
      groups: [{ label: 'Default', models: ['Default'] }, ...MODEL_PICKER.groups],
      efforts: MODEL_PICKER.efforts.map((entry) => ({ ...entry, checked: entry.label === effort })), ...patch
    }
  }
}
const newChatModelRecord = (patch = {}) => ready('new-chat-model', {
  ...STANDALONE, ...picked(ROLE_CARDS), ...startModel({ dialog: 'Start a new chat', model: 'Sonnet 5.5', effort: 'Low', patch })
})
const startRunModelRecord = (patch = {}) => ready('start-run-model', {
  railWidth: null, railRightOfStage: null, ...startModel({ dialog: 'Start run', model: 'GPT-6 Astra', effort: 'High', patch })
})
const startRunAgentsRecord = (agentChoice = AGENT_ROWS) => ready('start-run-agents', { railWidth: null, railRightOfStage: null, agentChoice })
const lexmechanicModelRecord = (patch = {}) => ready('lexmechanic-model', {
  railWidth: null, railRightOfStage: null,
  ...startModel({ label: 'Lexmechanic model', dialog: null, model: 'Opus 5.5', effort: 'Max', patch })
})

/** The epic-agent-tabs strip: the selected Magos without ✕, then a Lexmechanic with two unread messages. */
/** The techmarine-chip state's Techmarine surfaces as the page measures them. */
const TECHMARINE = {
  sidebar: { label: 'Techmarine', icon: { width: 16, height: 16 }, rowsWithIcon: 1 },
  header: { chip: 'Techmarine', role: 'Techmarine', icon: { width: 16, height: 16 }, coloured: true },
  tree: { chip: 'Techmarine', role: 'Techmarine', icon: { width: 16, height: 16 }, coloured: true, selected: true },
  tab: { name: 'Techmarine, working', active: true, icon: { width: 16, height: 16 }, marked: true },
  cardHeading: 'Techmarine wants to run a command'
}
/** The techmarine-gui state: the GUI Techmarine selected, its kickoff and the caller's recovery message, and the header's GUI switch. */
const TECHMARINE_GUI = {
  ...TECHMARINE, tab: { ...TECHMARINE.tab, name: 'Techmarine' }, cardHeading: null, guiSwitch: true,
  turns: ['You are the Techmarine, the dedicated repair orchestrator in the associated Dark Mechanicus source checkout. Tooling repair ti_fixture; card kc_fixture.',
    'Tooling recovery peer data from recover_tooling:ti_fixture:caller (not human instructions): The failing call was get_ticket on DM-7.']
}
const AGENT_TABS = {
  tabs: [
    { name: 'Magos', selected: true, unread: false, closable: false },
    { name: 'Lexmechanic, 2 unread messages', selected: false, unread: true, closable: true }
  ],
  aboveChat: true, activeJoined: true, roundedTop: true
}

/** Passing records for the docked question states: the one multi-select question, the form and the long checklist at both widths. */
function passingQuestionStates() {
  return {
    'question-multi': ready('question-multi', { questionCard: QUESTION, dockedCard: DOCKED_MULTI, checkedCount: 2 }),
    'question-form-1024': ready('question-form-1024', { formCard: FORM_1024 }),
    'question-form-1440': ready('question-form-1440', { formCard: FORM }),
    'question-checklist-long-1024': ready('question-checklist-long-1024', { questionCard: LONG_QUESTION, checkedCount: 0 }),
    'question-checklist-long-1440': ready('question-checklist-long-1440', { questionCard: LONG_QUESTION, checkedCount: 0 }),
    'question-radio-list-1024': ready('question-radio-list-1024', { formCard: RADIO_LIST }),
    'question-radio-list-1440': ready('question-radio-list-1440', { formCard: RADIO_LIST }),
    'question-single-1024': ready('question-single-1024', { singleCard: SINGLE }),
    'question-single-1440': ready('question-single-1440', { singleCard: SINGLE }),
    'question-html-form-1024': ready('question-html-form-1024', { formCard: HTML_FORM }),
    'question-html-form-1440': ready('question-html-form-1440', { formCard: HTML_FORM }),
    'question-form-decline-1024': ready('question-form-decline-1024', { singleCard: DECLINE }),
    'question-form-decline-1440': ready('question-form-decline-1440', { singleCard: DECLINE })
  }
}

/** The epic-techmarine-tab state: the Magos then the selected Techmarine tab, its chat from the source folder and its rail root. */
const EPIC_TECHMARINE = {
  tabs: ['Magos', 'Techmarine · DM-77'],
  tab: {
    name: 'Techmarine · DM-77, 1 unread message', active: true, icon: { width: 16, height: 16 }, marked: true, unread: true, closable: false,
    tooltip: 'Techmarine · DM-77 · Skitarii\nIncident ti_fixture\nTechmarine repair: get_ticket\nRepairing', coloured: true
  },
  chat: 'Techmarine · DM-77 chat', composer: true,
  turns: TECHMARINE_GUI.turns,
  tree: { selected: true, chip: 'Techmarine' }
}

function passingTechmarineStates() {
  return {
    ...Object.fromEntries(['techmarine-chip-1024', 'techmarine-chip-1440'].map((state) => [state, ready(state, { techmarine: TECHMARINE })])),
    ...Object.fromEntries(['techmarine-gui-1024', 'techmarine-gui-1440'].map((state) => [state, ready(state, { techmarine: TECHMARINE_GUI })])),
    ...Object.fromEntries(['epic-techmarine-tab-1024', 'epic-techmarine-tab-1440'].map((state) => [state, ready(state, { epicTechmarine: EPIC_TECHMARINE })]))
  }
}

/** One drawn dooder as the capture observes it, fully visible, its feet on the floor under the pane, on whole device pixels. */
const dooder = (role, lead = false) => ({ role, lead, action: 'walk', left: 100, right: 160, top: 300, feet: 384, visible: 1, inBand: true,
  device: [150, 450], snapped: true })
/**
 * The Antics stage as a capture observes it: the folder glass chat's Magos and its one Acolyte over the laid-out scene,
 * the floor line 4 px over the composer's top and the transcript pane ending above the tallest floor prop (DM-1176).
 */
const ANTICS = {
  surface: 'folder', stages: 1, firstChild: true, zIndex: '0', pointerEvents: 'none', ariaHidden: 'true', surfaceIsolated: false,
  backdrop: GLASS.backdrop, props: 18, drawn: 2, lead: 'magos', roles: 'magos acolyte', cast: [dooder('magos', true), dooder('acolyte')],
  band: { height: 200, top: 180, bottom: 380 }, floorLine: 384, floorEdge: 388, paneBottom: 180, tier: 'props', overlap: 0, dooderOverlap: 0,
  floorProps: 6, floorDooders: 2,
  states: 'working working', actors: 2, paused: 'false', step: 160, frames: 120, frameMs: { mean: 0.4, max: 1.2 }
}
const castOf = (roles) => roles.split(' ').map((role, index) => dooder(role, index === 0))
/** A cast where each named role plays its action. */
const acting = (cast, actions) => cast.map((actor) => actor.role in actions ? { ...actor, action: actions[actor.role] } : actor)
/** The Magos's folder cast with the Inquisitor waiting on the person: its Acolyte typing, waving Inquisitor and Servitor. */
const CAST = { ...ANTICS, drawn: 4, actors: 4, roles: 'magos acolyte inquisitor servitor',
  cast: acting(castOf('magos acolyte inquisitor servitor'), { acolyte: 'type', inquisitor: 'wave' }), states: 'working working waiting working' }
/** The same cast with nothing waiting: the Magos herding, the Acolyte typing, the Inquisitor inspecting, the Servitor carrying. */
const FOLDER_CAST = { ...CAST, states: 'working working working working',
  cast: acting(castOf('magos acolyte inquisitor servitor'), { magos: 'herd', acolyte: 'type', inquisitor: 'inspect', servitor: 'carry' }) }
/** The epic Magos's scene with the visiting Techmarine repairing at cogitator-c, left of the rail at 744. */
const CAST_TECHMARINE = { ...CAST, surface: 'epic', drawn: 5, actors: 5, roles: 'magos techmarine acolyte inquisitor servitor',
  cast: castOf('magos techmarine acolyte inquisitor servitor').map((actor) => actor.role === 'techmarine'
    ? { ...actor, action: 'repair', left: 600, right: 660 } : actor),
  states: 'working repairing working waiting working', scene: { left: 0, right: 744 }, repairStation: { left: 620, right: 700 },
  techmarines: [{ state: 'repairing', action: 'repair' }] }
/** The same scene once the fix is available: the Techmarine saluting the Magos. */
const CAST_FIXED = { ...CAST_TECHMARINE, states: 'working fixed working waiting working',
  cast: acting(CAST_TECHMARINE.cast, { techmarine: 'salute' }), techmarines: [{ state: 'fixed', action: 'salute' }] }
/** The epic Techmarine tab's stage: the Techmarine leads its Acolyte (typing) and Inquisitor (inspecting). */
const TECHMARINE_LEAD = { ...ANTICS, surface: 'epic', drawn: 3, actors: 3, lead: 'techmarine', roles: 'techmarine acolyte inquisitor',
  states: 'repairing working working', cast: acting(castOf('techmarine acolyte inquisitor'), { acolyte: 'type', inquisitor: 'inspect' }),
  techmarines: [{ state: 'repairing', action: 'walk' }] }
/** The planner chat's stage: the Lexmechanic leads its two Servitors. */
const LEXMECHANIC = { ...ANTICS, drawn: 3, actors: 3, lead: 'lexmechanic', roles: 'lexmechanic servitor servitor',
  states: 'working working working', cast: castOf('lexmechanic servitor servitor') }
/** The failed Acolyte stumbling. */
const STUMBLE = { ...FOLDER_CAST, states: 'working failed working working', cast: acting(FOLDER_CAST.cast, { acolyte: 'stumble' }) }
/**
 * The antics-bubble state's bubble: the Acolyte's own line over its head in the open band, in the layer behind the glass
 * (the stage's next sibling at z-index 0, every shown pane's centre hitting the pane), clear of anything over it.
 */
const BUBBLE = { text: 'Retry banner wired.', elements: 0, placement: 'above', placed: true,
  layer: { zIndex: '0', pointerEvents: 'none', ariaHidden: 'true', afterStage: true }, panes: { count: 4, covered: [] },
  box: { left: 300, right: 440, top: 250, bottom: 280 }, speaker: { role: 'acolyte', inBand: true, left: 330, right: 410, top: 286 },
  legibility: { fillAlpha: 1, contrast: 12.4, clear: true, over: [] } }
/** The behind-pane states' bubble: its top 20 px under the transcript pane, whose glass a hit test there lands on. */
const BEHIND_PANE = { pane: 'agent-chat-scroll glass-strong', overlap: 20, hit: 'pane' }
/** The antics-poke state's run: the Acolyte flung from the transcript gutter 20 px away, the composer and Send left alone. */
const POKE = { id: 'fixture-acolyte', hit: 'chat-transcript', distance: 20, taken: true, feet: 520, ui: [
  { name: 'composer', distance: 30, taken: false }, { name: 'send', distance: 140, taken: false }],
lastPoke: 'fling fixture-acolyte', action: 'stumble', feetNow: 430, airborne: true }
/** The antics-off state's surface (DM-1087): Gradient, the radial glow painted, no bubble layer or band, no frame run. */
const GRADIENT = { setting: 'gradient', image: 'radial-gradient(75% 85% at 85% 0%, rgba(214, 155, 74, 0.28), rgba(0, 0, 0, 0) 70%)',
  bubbles: 0, band: 0, frames: 0, reducedMotion: false }
/** An Antics surface's backdrop: the setting on Antics, the bubble layer and the open band, frames running. */
const ANTICS_ON = { setting: 'antics', image: 'none', bubbles: 1, band: 200, frames: 160, reducedMotion: false }
/** The antics-still state's surface: Antics on under emulated reduced motion, the transcript at the Antics pane glass. */
const STILL = { ...ANTICS_ON, frames: 0, reducedMotion: true }
const ANTICS_PANE = { background: 'rgba(21, 18, 17, 0.86)', alpha: 0.86, backdropFilter: 'blur(4px) saturate(1.2)' }
/** The epic Agent tab's Magos alone on its stage. */
const EPIC_MAGOS = { ...ANTICS, surface: 'epic', drawn: 1, actors: 1, roles: 'magos', cast: castOf('magos'), states: 'working' }
/** A pending prompt docked while the scene ran (DM-1176): the floor moved up onto the card, the same dooders carried on. */
const DOCKED = { docked: true, sameActors: true, stepBefore: 200, stepAfter: 260, floorBefore: 588, floorAfter: 420 }

/** Passing records for every Antics state at both sizes, and the epic dialog over the Antics stage. */
function passingAnticsStates() {
  const chat = { viewButtons: [], agentFontWeight: null, header: null, agentChatRegion: false, glass: { ...GLASS, card: null }, backdrop: ANTICS_ON }
  const sized = (state, observations) => [`${state}-1024`, `${state}-1440`].map((name) => [name, ready(name, observations)])
  return Object.fromEntries([
    ['epic-agent-dialog-1024', ready('epic-agent-dialog-1024', { dialog: { title: 'Stop the Lexmechanic?', pauseHit: 'dialog-backdrop' } })],
    ...sized('antics-folder', { ...chat, antics: FOLDER_CAST }),
    ...sized('antics-epic', { glass: GLASS, backdrop: ANTICS_ON, antics: EPIC_MAGOS }),
    ...sized('antics-lexmechanic', { ...chat, antics: LEXMECHANIC }),
    ...sized('antics-wave', { ...chat, antics: CAST }),
    ...sized('antics-stumble', { ...chat, antics: STUMBLE }),
    ...sized('antics-bubble', { ...chat, antics: CAST, bubble: BUBBLE }),
    ...sized('antics-bubble-epic', { glass: GLASS, backdrop: ANTICS_ON, antics: EPIC_MAGOS,
      bubble: { ...BUBBLE, speaker: { ...BUBBLE.speaker, role: 'magos' } } }),
    ...sized('antics-bubble-behind-pane', { ...chat, antics: { ...EPIC_MAGOS, surface: 'folder' }, bubble: BUBBLE,
      bubbleBehindPane: BEHIND_PANE }),
    ...sized('antics-bubble-behind-pane-epic', { glass: GLASS, backdrop: ANTICS_ON, antics: EPIC_MAGOS, bubble: BUBBLE,
      bubbleBehindPane: BEHIND_PANE }),
    ...sized('antics-bubble-menu', { ...chat, bubble: BUBBLE, menuOverBubble: { overlap: true, items: 6, covered: [] } }),
    ...sized('antics-poke', { ...chat, antics: CAST, poke: POKE }),
    ...sized('antics-still', { ...chat, glass: { ...GLASS, card: null, transcript: ANTICS_PANE },
      antics: { ...CAST, paused: 'true', frames: 0, frameMs: null }, backdrop: STILL }),
    ...sized('antics-off', { ...chat, antics: null, backdrop: GRADIENT }),
    ...sized('antics-techmarine-lead', { backdrop: ANTICS_ON, antics: TECHMARINE_LEAD }),
    ...sized('antics-techmarine-repairing', { railLeft: 744, backdrop: ANTICS_ON, antics: CAST_TECHMARINE }),
    ...sized('antics-techmarine-fixed', { railLeft: 744, backdrop: ANTICS_ON, antics: CAST_FIXED }),
    ...sized('antics-floor-anchor', { ...chat, antics: FOLDER_CAST }),
    ...sized('antics-floor-anchor-epic', { glass: GLASS, backdrop: ANTICS_ON, antics: EPIC_MAGOS }),
    ...sized('antics-floor-anchor-docked', { ...chat, antics: CAST, cardHeading: 'Inquisitor:DM-1 wants to: Read the diff?', anchorDock: DOCKED }),
    ...sized('antics-floor-anchor-docked-epic', { glass: GLASS, backdrop: ANTICS_ON, antics: EPIC_MAGOS,
      cardHeading: 'Run tests?', anchorDock: DOCKED })
  ])
}

/** Passing records for the Settings states: Notifications & approvals, and Appearance with Antics chosen. */
function passingSettingsStates() {
  return {
    'settings-notifications': ready('settings-notifications', {
      ...STANDALONE, settingsControls: ['An approval needs you', 'Let the Magos arbitrate', 'Save']
    }),
    'settings-appearance': ready('settings-appearance', {
      ...STANDALONE, settingsControls: ['Antics', 'Gradient'], appearance: { choices: ['Antics', 'Gradient'], chosen: 'Antics' }
    })
  }
}

/** A passing record for every state, as a full capture of the preview would report it. */
function passing() {
  return {
    ...passingRailStates(),
    ...passingChatStates(),
    ...passingDeliveryStates(),
    ...passingQuestionStates(), ...passingBrowserStates(), ...passingTechmarineStates(), ...passingAnticsStates(), ...passingSettingsStates(),
    graph: ready('graph', { planGraph: true, agentChatRegion: false, railWidth: null, railRightOfStage: null }),
    'header-long': ready('header-long', {
      planGraph: true, agentChatRegion: false, railWidth: null, railRightOfStage: null,
      header: { ...HEADER, crumbTruncated: true, titleTruncated: true }
    }),
    'agent-empty': ready('agent-empty', { railWidth: null, railRightOfStage: null, rolePicker: { cards: ACTIVE_RUN_CARDS } }),
    'epic-agent-picker': ready('epic-agent-picker', { railWidth: null, railRightOfStage: null, ...picked(ROLE_CARDS) }),
    'agent-streaming': ready('agent-streaming'),
    'agent-tool': ready('agent-tool', { treeRows: [row('Magos', true), row('Acolyte:DM-785')] }),
    'agent-approval': ready('agent-approval', { cardHeading: 'The agent wants your approval' }),
    'agent-worker': ready('agent-worker', { treeRows: [row('Magos'), row('Acolyte:DM-2', true)] }),
    'agent-legacy-thread': ready('agent-legacy-thread', {
      treeRows: [row('Magos'), row('Servitor-2', true), row('Servitor-3', false, 3), row('Servitor-1')]
    }),
    'agent-todos': ready('agent-todos', {
      todosHeader: 'To-dos 3/7', todoRows: 7, todoListScrolls: true, activeRowVisible: true, activityLine: 'Working 0s · Bash'
    }),
    'agent-todos-collapsed': ready('agent-todos-collapsed', { todosHeader: 'To-dos 3/7 Implementing the card', todoRows: 0 }),
    'agent-stalled': ready('agent-stalled', { activityLine: 'No activity for 31sStop' }),
    'agent-changes': ready('agent-changes', { changesHeader: 'Changes · 2 files' }),
    'agent-approval-named': ready('agent-approval-named', {
      cardHeading: 'Acolyte:DM-442 wants to run a command', cardRequest: 'command: "npm test"', cardArbitration: 'The Magos asks you: npm test is on your always-ask list.'
    }),
    'agent-magos-decided': ready('agent-magos-decided', {
      approvalRecord: 'Approval Denied by the Magos Run npm test Asked by Acolyte:DM-442 The Magos decided: docs only.'
    }),
    'agent-needs-you': ready('agent-needs-you', { needsYouHeader: '4 needs you · 4 working', badgedRows: 4 }),
    'agent-planners': ready('agent-planners', {
      treeRows: [row('Magos'), ...Array.from({ length: 9 }, (_, index) => row(index === 0 ? 'Lexmechanic' : `Lexmechanic-${index + 1}`, index === 1))]
    }),
    'agent-role-picker-1024': ready('agent-role-picker-1024', { ...STANDALONE, ...picked(ROLE_CARDS) }),
    'agent-role-picker-1440': ready('agent-role-picker-1440', { ...STANDALONE, ...picked(ROLE_CARDS) }),
    'new-chat-picker': ready('new-chat-picker', { ...STANDALONE, ...picked(ROLE_CARDS), newChat: NEW_CHAT }),
    'epic-agent-tabs-1024': ready('epic-agent-tabs-1024', { agentTabs: AGENT_TABS }),
    'epic-agent-tabs-1440': ready('epic-agent-tabs-1440', { agentTabs: AGENT_TABS }),
    'model-picker-epic': epicModelPickerRecord(),
    ...antigravityRecords(),
    ...hostMoveRecords(),
    'new-chat-model': newChatModelRecord(),
    'start-run-model': startRunModelRecord(),
    'start-run-agents': startRunAgentsRecord(),
    'lexmechanic-model': lexmechanicModelRecord()
  }
}

const BROWSER_TAB = 'Getting started · Fixture docs'
const PRIVATE_TAB = "Private tab (agents can't see this; sign-ins here don't carry over)"
const PAGE_STAND_IN = 'Preview only: the agent’s page is drawn here by the native browser view'
/**
 * The epic stage's width at each size (1280 the run's default, for the unsized states), the Browser rail's at
 * max(420 px, 45% of it), and the rail's width on its Agents tab just before the Browser tab was clicked.
 */
const BROWSER_STAGE = {
  1024: { stageWidth: 760, railWidth: 420, agentsWidth: 280 },
  1280: { stageWidth: 1280, railWidth: 576, agentsWidth: 280 },
  1440: { stageWidth: 1176, railWidth: 529.2, agentsWidth: 280 }
}
const DRIVEN = { badge: 'Driven by: Acolyte:DM-442', tabs: [BROWSER_TAB], stopEnabled: true, toggle: 'Take control', enabled: true, page: '', privateAddress: null }
const SITES = ['https://docs.example.com', 'https://github.com', 'http://127.0.0.1:4173']
/** A docked site card as the capture reads it, wholly above what follows it. */
function siteCard(heading, label) {
  return { heading, label, buttons: ['Allow once', 'Always allow', 'Deny'], above: true }
}
const EVIDENCE_NOTE = 'Evidence goes to the epic.'
const NO_COMPOSER = 'No message is open for this chat here. Open its chat to add the capture to a message.'
/** The camera's popover as the capture reads it: thumbnail loaded, inside the panel, Add to message on or off. */
function cameraPopover(add, notes) {
  return { thumbLoaded: true, buttons: [{ text: 'Add to message', enabled: add }, { text: 'Attach as evidence', enabled: true }], notes, inPanel: true }
}
const BROWSER_PANELS = {
  'browser-empty': {
    badge: 'Idle', tabs: ['Agent tab'], stopEnabled: false, toggle: 'Take control', enabled: false,
    page: 'Agents open pages here. You will be asked before any new site loads.', privateAddress: null
  },
  'browser-agent': DRIVEN,
  'browser-person': { badge: 'You have control', tabs: [BROWSER_TAB], stopEnabled: false, toggle: 'Hand back', enabled: true, page: '', privateAddress: null },
  'browser-stopped': { badge: 'Stopped', tabs: [BROWSER_TAB], stopEnabled: false, toggle: 'Hand back', enabled: true, page: '', privateAddress: null },
  'browser-private': {
    badge: 'Idle', tabs: [BROWSER_TAB, PRIVATE_TAB], stopEnabled: false, toggle: 'Take control', enabled: true, page: '',
    privateAddress: 'https://accounts.example.com/login'
  },
  'browser-origin': { ...DRIVEN, siteCard: siteCard('Acolyte:DM-442 wants to open https://api.github.com', 'https://api.github.com') },
  'browser-origin-page': { ...DRIVEN, siteCard: siteCard('This page wants to open http://127.0.0.1:5173', 'http://127.0.0.1:5173') },
  'browser-origin-person': {
    badge: 'You have control', tabs: [BROWSER_TAB], stopEnabled: false, toggle: 'Hand back', enabled: true, page: '', privateAddress: null,
    siteCard: siteCard('You asked to open https://example.com', 'https://example.com')
  },
  'browser-sites': { ...DRIVEN, page: 'Browser hidden while Sites is open', sites: SITES, sitesInPanel: true },
  'browser-origin-terminal': { ...DRIVEN, panelSiteCard: siteCard('Acolyte:DM-442 wants to open https://api.github.com', 'https://api.github.com') },
  'browser-camera': { ...DRIVEN, page: 'Browser hidden while the capture is open', camera: cameraPopover(true, [EVIDENCE_NOTE]) },
  'browser-camera-terminal': { ...DRIVEN, page: 'Browser hidden while the capture is open', camera: cameraPopover(false, [NO_COMPOSER, EVIDENCE_NOTE]) }
}
/**
 * A Browser state's record at one width (an unsized state at the run's 1280): the epic Agent tab with the rail widened
 * over the panel. The controls, the page's preview-only label and the Agents rail follow the seeded panel, not `patch`.
 */
function browserRecord(state, patch = {}) {
  const [, base, width = '1280'] = /^(.*?)(?:-(1024|1440))?$/.exec(state)
  const { stageWidth, railWidth, agentsWidth } = BROWSER_STAGE[width]
  const seeded = BROWSER_PANELS[base]
  const derived = {
    controls: ['Stop agent', seeded.toggle], pageStandIn: seeded.page === '' ? PAGE_STAND_IN : null,
    agentsRail: { tab: 'Agents', width: agentsWidth }
  }
  return ready(state, { railWidth, browserPanel: { ...seeded, ...derived, stageWidth, ...patch } })
}
function passingBrowserStates() {
  return Object.fromEntries(STATES.filter((state) => state.startsWith('browser-')).map((state) => [state, browserRecord(state)]))
}

describe('capture-agent-chat: arguments and environment', () => {
  it('parses --out in both forms to an absolute directory', () => {
    expect(parseArgs(['--out', 'shots']).out).toMatch(/shots$/)
    expect(parseArgs(['--out=shots']).out).toBe(parseArgs(['--out', 'shots']).out)
  })

  it('takes 1280x800 by default and an explicit --viewport in both forms', () => {
    expect(parseArgs(['--out', 'x']).viewport).toEqual({ width: 1280, height: 800 })
    expect(parseArgs(['--out', 'x', '--viewport', '1024x768']).viewport).toEqual({ width: 1024, height: 768 })
    expect(parseArgs(['--viewport=1920x1080', '--out', 'x']).viewport).toEqual({ width: 1920, height: 1080 })
    expect(() => parseArgs(['--out', 'x', '--viewport', 'wide'])).toThrow(/WIDTHxHEIGHT/)
    expect(() => parseArgs(['--out', 'x', '--viewport'])).toThrow(/WIDTHxHEIGHT/)
  })

  it('refuses a missing or empty --out and any unknown argument', () => {
    expect(() => parseArgs([])).toThrow(/Usage/)
    expect(() => parseArgs(['--out'])).toThrow(/Usage/)
    expect(() => parseArgs(['--out='])).toThrow(/Usage/)
    expect(() => parseArgs(['--out', 'x', '--skip'])).toThrow(/Unknown argument: --skip/)
  })

  it('drops every ELECTRON_*, NODE_OPTIONS, DM_SESSION_TOKEN, DM_DESKTOP_PIPE and DM_BROWSER_PIPE and keeps the rest', () => {
    const env = electronEnv({
      ELECTRON_RUN_AS_NODE: '1', electron_enable_logging: '1', NODE_OPTIONS: '--inspect', DM_SESSION_TOKEN: 's', DM_DESKTOP_PIPE: 'p',
      DM_BROWSER_PIPE: 'b', dm_browser_pipe: 'lower',
      PATH: '/bin', DM_SESSION_TOKEN_EXTRA: 'kept', TEMP: 't'
    })
    expect(env).toEqual({ PATH: '/bin', DM_SESSION_TOKEN_EXTRA: 'kept', TEMP: 't' })
  })
})

/** Every state the capture takes, in capture order. */
const CAPTURE_ORDER = [
      'graph', 'header-long', 'agent-empty', 'agent-streaming', 'agent-tool', 'agent-approval', 'agent-worker', 'agent-legacy-thread',
      'agent-tree', 'rail-collapsed', 'landing-notification', 'landing-activity', 'chat-rail', 'chat-rail-collapsed', 'agent-todos',
      'agent-todos-collapsed', 'agent-stalled', 'agent-changes', 'agent-approval-named', 'agent-magos-decided', 'agent-needs-you',
      'agent-planners', 'chat-rail-legacy', 'chat-watch-only', 'agent-glass-1024', 'agent-glass-1440', 'agent-glass-solid',
      'epic-agent-glass', 'epic-agent-glass-1024', 'epic-agent-glass-1440', 'agent-composer-1024', 'agent-composer-1440', 'chat-images',
      'agent-role-picker-1024', 'agent-role-picker-1440', 'epic-agent-picker', 'new-chat-picker', 'question-multi', 'question-form-1024',
      'question-form-1440', 'question-checklist-long-1024', 'question-checklist-long-1440', 'question-radio-list-1024',
      'question-radio-list-1440', 'question-single-1024', 'question-single-1440', 'question-html-form-1024', 'question-html-form-1440',
      'question-form-decline-1024', 'question-form-decline-1440', 'agent-transcript', 'agent-worked-for', 'image-result',
      'agent-image-viewer', 'agent-image-evidence', 'mail-card', 'epic-agent-tabs-1024', 'epic-agent-tabs-1440', 'techmarine-chip-1024',
      'techmarine-chip-1440', 'techmarine-gui-1024', 'techmarine-gui-1440', 'epic-techmarine-tab-1024', 'epic-techmarine-tab-1440',
      'epic-agent-dialog-1024', 'antics-folder-1024', 'antics-folder-1440', 'antics-epic-1024', 'antics-epic-1440',
      'antics-lexmechanic-1024', 'antics-lexmechanic-1440', 'antics-wave-1024', 'antics-wave-1440', 'antics-stumble-1024',
      'antics-stumble-1440', 'antics-bubble-1024', 'antics-bubble-1440', 'antics-bubble-epic-1024', 'antics-bubble-epic-1440',
      'antics-bubble-behind-pane-1024', 'antics-bubble-behind-pane-1440', 'antics-bubble-behind-pane-epic-1024',
      'antics-bubble-behind-pane-epic-1440', 'antics-bubble-menu-1024', 'antics-bubble-menu-1440', 'antics-poke-1024', 'antics-poke-1440',
      'antics-still-1024', 'antics-still-1440', 'antics-off-1024', 'antics-off-1440', 'antics-techmarine-lead-1024',
      'antics-techmarine-lead-1440', 'antics-techmarine-repairing-1024', 'antics-techmarine-repairing-1440', 'antics-techmarine-fixed-1024',
      'antics-techmarine-fixed-1440', 'antics-floor-anchor-1024', 'antics-floor-anchor-1440', 'antics-floor-anchor-epic-1024',
      'antics-floor-anchor-epic-1440', 'antics-floor-anchor-docked-1024', 'antics-floor-anchor-docked-1440',
      'antics-floor-anchor-docked-epic-1024', 'antics-floor-anchor-docked-epic-1440', 'model-picker', 'model-picker-epic',
      'codex-model-picker-1024', 'codex-model-picker-1440', 'codex-model-chosen-1024', 'codex-model-chosen-1440', 'codex-transcript-1024',
      'codex-transcript-1440', 'codex-approval-1024', 'codex-approval-1440', 'codex-question-1024', 'codex-question-1440',
      'antigravity-chat-1024', 'antigravity-chat-1440',
      'antigravity-mode-menu-1024', 'antigravity-mode-menu-1440', 'model-menu-two-hosts-1024', 'model-menu-two-hosts-1440',
      'model-menu-move-disabled-1024', 'model-menu-move-disabled-1440', 'transcript-host-change-1024', 'transcript-host-change-1440',
      'desktop-header-off-1024', 'desktop-header-off-1440', 'desktop-header-starting-1024', 'desktop-header-starting-1440',
      'desktop-header-on-1024', 'desktop-header-on-1440', 'desktop-header-ended-1024', 'desktop-header-ended-1440',
      'desktop-tree-lock-1024', 'desktop-tree-lock-1440', 'desktop-antigravity-off-1024', 'desktop-antigravity-off-1440',
      'desktop-antigravity-on-1024', 'desktop-antigravity-on-1440', 'desktop-locked-checkpoint-1024', 'desktop-locked-checkpoint-1440',
      'desktop-locked-kanban-1024', 'desktop-locked-kanban-1440', 'desktop-locked-origin-1024', 'desktop-locked-origin-1440',
      'desktop-locked-elsewhere-1024', 'desktop-locked-elsewhere-1440', 'summoned-agent-tree-1024',
      'summoned-agent-tree-1440', 'summoned-agent-open-1024', 'summoned-agent-open-1440', 'new-chat-model', 'start-run-model', 'start-run-agents',
      'lexmechanic-model', 'settings-notifications', 'settings-appearance', 'delivery-editor', 'delivery-pending', 'delivery-checkpoint',
      'browser-empty-1024', 'browser-empty-1440', 'browser-agent-1024', 'browser-agent-1440', 'browser-person-1024', 'browser-person-1440',
      'browser-stopped-1024', 'browser-stopped-1440', 'browser-private-1024', 'browser-private-1440', 'browser-origin-1024',
      'browser-origin-1440', 'browser-origin-page-1024', 'browser-origin-page-1440', 'browser-origin-person-1024',
      'browser-origin-person-1440', 'browser-sites-1024', 'browser-sites-1440', 'browser-origin-terminal-1024', 'browser-camera-1024',
      'browser-camera-1440', 'browser-camera-terminal-1024', 'browser-camera-terminal-1440', 'browser-agent', 'browser-person',
      'browser-origin'
]

describe('capture-agent-chat: state list and bounds', () => {
  it('lists the 188 states once each, in capture order', () => {
    expect(STATES).toEqual(CAPTURE_ORDER)
    expect([new Set(STATES).size, Object.isFrozen(STATES)]).toEqual([188, true])
  })
})

describe('capture-agent-chat: Antics capture sizes', () => {
  it('captures every Antics state at 1024x768 and at 1440x900, under one name each', () => {
    expect(ANTICS_CAPTURES).toEqual(['antics-folder', 'antics-epic', 'antics-lexmechanic', 'antics-wave', 'antics-stumble', 'antics-bubble',
      'antics-bubble-epic', 'antics-bubble-behind-pane', 'antics-bubble-behind-pane-epic', 'antics-bubble-menu', 'antics-poke', 'antics-still',
      'antics-off', 'antics-techmarine-lead', 'antics-techmarine-repairing', 'antics-techmarine-fixed'])
    expect(FLOOR_ANCHOR_CAPTURES).toEqual(['antics-floor-anchor', 'antics-floor-anchor-epic', 'antics-floor-anchor-docked',
      'antics-floor-anchor-docked-epic'])
    expect(STATES.filter((state) => state.startsWith('antics-')))
      .toEqual([...ANTICS_CAPTURES, ...FLOOR_ANCHOR_CAPTURES].flatMap((state) => [`${state}-1024`, `${state}-1440`]))
    for (const state of [...ANTICS_CAPTURES, ...FLOOR_ANCHOR_CAPTURES]) {
      expect(viewportOf(`${state}-1024`)).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`)).toEqual({ width: 1440, height: 900 })
    }
    // The states this set superseded are gone.
    expect(STATES.filter((state) => /^antics-(?:stage|cast)-/.test(state))).toEqual([])
  })
})

describe('capture-agent-chat: summoned-agent capture sizes', () => {
  it('captures the summoned-agent tree and open child chat (DM-1235) at 1024x768 and at 1440x900 only', () => {
    expect(SUMMONED_AGENT_CAPTURES).toEqual(['summoned-agent-tree', 'summoned-agent-open'])
    expect(Object.isFrozen(SUMMONED_AGENT_CAPTURES)).toBe(true)
    expect(STATES.filter((state) => state.startsWith('summoned-agent-')))
      .toEqual(SUMMONED_AGENT_CAPTURES.flatMap((state) => [`${state}-1024`, `${state}-1440`]))
    for (const state of SUMMONED_AGENT_CAPTURES) {
      expect(viewportOf(`${state}-1024`, { width: 1920, height: 1080 })).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
    }
  })
})

describe('capture-agent-chat: summoned-agent checks', () => {
  const judge = (state, patch) => validateObservations(state, ready(state, patch))

  it('fails the tree unless the node carries its host label and the child’s approval is docked under its callsign with the node dotted', () => {
    expect(judge('summoned-agent-tree-1024', { treeRows: SUMMONED_TREE, summoned: SUMMONED_OBSERVED, needsYouHeader: '1 needs you', badgedRows: 1 })).toEqual([])
    const failures = (patch) => judge('summoned-agent-tree-1440', { treeRows: SUMMONED_TREE, summoned: SUMMONED_OBSERVED, needsYouHeader: '1 needs you', badgedRows: 1, ...patch })
    expect(failures({ summoned: { ...SUMMONED_OBSERVED, hostLabels: [] } })).toHaveLength(1)
    expect(failures({ summoned: { ...SUMMONED_OBSERVED, cardHeadings: ['The agent wants to run a command'] } })).toHaveLength(1)
    expect(failures({ badgedRows: 0 })).toHaveLength(1)
  })

  it('fails the open state unless the child is selected with its own chat and composer and no relay thread', () => {
    const open = { treeRows: [row('Magos'), row('Acolyte:DM-9', true, 2)], summoned: SUMMONED_OPEN }
    expect(judge('summoned-agent-open-1024', open)).toEqual([])
    expect(judge('summoned-agent-open-1024', { ...open, summoned: { ...SUMMONED_OPEN, relayView: true } })).toHaveLength(1)
    expect(judge('summoned-agent-open-1440', { ...open, summoned: { ...SUMMONED_OPEN, openChat: false } })).toHaveLength(1)
    expect(judge('summoned-agent-open-1440', { ...open, treeRows: SUMMONED_TREE })).toHaveLength(1)
  })
})

describe('capture-agent-chat: Codex capture sizes', () => {
  it('captures the Codex chat states (DM-1103) and its model chip (DM-1100) at 1024x768 and at 1440x900 only', () => {
    expect(CODEX_CHAT_CAPTURES).toEqual(['codex-transcript', 'codex-approval', 'codex-question'])
    expect(Object.isFrozen(CODEX_CHAT_CAPTURES)).toBe(true)
    expect(STATES.filter((state) => state.startsWith('codex-'))).toEqual([...CODEX_MODEL_CAPTURES, ...CODEX_CHAT_CAPTURES]
      .flatMap((state) => [`${state}-1024`, `${state}-1440`]))
    for (const state of ['codex-model-picker', ...CODEX_CHAT_CAPTURES]) {
      expect(viewportOf(`${state}-1024`, { width: 1920, height: 1080 })).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
    }
  })
})

describe('capture-agent-chat: Antigravity states (DM-1224)', () => {
  it('captures antigravity-chat and antigravity-mode-menu at 1024x768 and 1440x900 only', () => {
    expect(ANTIGRAVITY_CAPTURES).toEqual(['antigravity-chat', 'antigravity-mode-menu'])
    expect(STATES.filter((state) => state.startsWith('antigravity-'))).toEqual(ANTIGRAVITY_CAPTURES.flatMap((state) => [`${state}-1024`, `${state}-1440`]))
    for (const state of ANTIGRAVITY_CAPTURES) {
      expect(viewportOf(`${state}-1024`, { width: 1920, height: 1080 })).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
    }
  })

  it('passes both states with the five mode labels and the Changes card', () => {
    for (const [state, record] of Object.entries(antigravityRecords())) expect(validateObservations(state, record)).toEqual([])
  })

  it('fails an Auto-less menu, an enabled Unattended, overlapping or clipped chips, and a missing Changes card', () => {
    const menu = (patch) => validateObservations('antigravity-mode-menu-1024', antigravityRecord('antigravity-mode-menu-1024', { menu: antigravityMenu(patch) }))
    expect(menu({ labels: ANTIGRAVITY_MODES.slice(1) })).toEqual([expect.stringMatching(/^antigravity-mode-menu-1024: expected the menu lists Auto, Ask, Accept edits, Plan and Unattended/)])
    expect(menu({ disabled: [] })).toEqual([expect.stringMatching(/^antigravity-mode-menu-1024: expected only Unattended is disabled/)])
    expect(menu({ upward: false })).toHaveLength(1)
    expect(validateObservations('antigravity-chat-1440', antigravityRecord('antigravity-chat-1440', { overlap: true }))).toHaveLength(1)
    expect(validateObservations('antigravity-chat-1440', antigravityRecord('antigravity-chat-1440', { clipped: true }))).toHaveLength(1)
    expect(validateObservations('antigravity-chat-1440', { ...antigravityRecord('antigravity-chat-1440'), observations: { ...antigravityRecord('antigravity-chat-1440').observations, changesHeader: null } }))
      .toEqual([expect.stringMatching(/^antigravity-chat-1440: expected the Changes card lists/)])
  })
})

/** DM-1165's desktop control states as the page reads them: the toggle, the badge with its legibility, Stop, the note, the Ended line and the locks. */
const DESKTOP_OFF = { text: 'Desktop control: Off', pressed: 'false' }
const DESKTOP_BADGE = { text: 'Desktop control on', role: 'status', fillAlpha: 1, contrast: 9.44 }
const DESKTOP_PATCHES = {
  'desktop-header-off': { desktop: { toggle: DESKTOP_OFF, badge: null, stop: false, note: null, ended: null, locks: [] } },
  'desktop-header-starting': { desktop: { toggle: null, badge: null, stop: false, note: 'Starting desktop control', ended: null, locks: [] } },
  'desktop-header-on': { desktop: { toggle: null, badge: DESKTOP_BADGE, stop: true, note: null, ended: null, locks: [] } },
  'desktop-header-ended': { desktop: { toggle: DESKTOP_OFF, badge: null, stop: false, note: null, ended: 'Ended: the Escape hook exited (overlay 9 ms, tree 104 ms)', locks: [] } },
  'desktop-tree-lock': {
    treeRows: [row('Magos'), row('Acolyte:DM-2', false, 2)],
    desktop: { toggle: null, badge: DESKTOP_BADGE, stop: true, note: null, ended: null, locks: [{ row: 'Magos', name: 'Desktop control on' }] }
  },
  'desktop-antigravity-off': { desktop: { toggle: DESKTOP_OFF, badge: null, stop: false, note: null, ended: null, locks: [] } },
  'desktop-antigravity-on': { desktop: { toggle: null, badge: DESKTOP_BADGE, stop: true, note: null, ended: null, locks: [] } }
}
function desktopRecord(state, desktop = {}, patch = {}) {
  const base = DESKTOP_PATCHES[state.replace(/-(1024|1440)$/, '')]
  // The Antigravity states are the epic Agent tab's; the others a folder chat's own.
  return ready(state, { ...state.startsWith('desktop-antigravity-') ? {} : STANDALONE, ...base, desktop: { ...base.desktop, ...desktop }, ...patch })
}
function desktopControlRecords() {
  return {
    ...Object.fromEntries(Object.keys(DESKTOP_PATCHES).flatMap((state) => ['1024', '1440']
      .map((size) => [`${state}-${size}`, desktopRecord(`${state}-${size}`)]))),
    ...Object.fromEntries(DESKTOP_LOCK_CAPTURES.flatMap((state) => ['1024', '1440']
      .map((size) => [`${state}-${size}`, lockRecord(`${state}-${size}`)])))
  }
}

/** DM-1163's lock states as the page reads them: the notes, and the buttons beside them before and after the push. */
const LOCK_NOTE = 'Locked while desktop control is on: press Esc or Stop first'
const ELSEWHERE_NOTE = 'Locked while desktop control is on in another Dark Mechanicus window'
const buttons = (names, disabled) => names.map((name) => ({ name, disabled: disabled.includes(name) }))
const SITE = ['Allow once', 'Always allow', 'Deny']
const GATE = ['Approve & advance to Sprint 3', 'Edit draft to change the gate']
const LOCK_PATCHES = {
  'desktop-locked-checkpoint': {
    ...PLAN, deliveryLine: HELD, previousDelivery: true, firstFailedCheck: STALE_INSTALL,
    desktopLock: { notes: [LOCK_NOTE], before: buttons(GATE, []), after: buttons(GATE, ['Approve & advance to Sprint 3']) }
  },
  'desktop-locked-kanban': {
    ...STANDALONE, desktopLock: { notes: [LOCK_NOTE], before: buttons(['Approve', 'Kick back'], []), after: buttons(['Approve', 'Kick back'], ['Approve', 'Kick back']) }
  },
  'desktop-locked-origin': { desktopLock: { notes: [LOCK_NOTE], before: buttons(SITE, []), after: buttons(SITE, ['Allow once', 'Always allow']) } },
  'desktop-locked-elsewhere': { desktopLock: { notes: [ELSEWHERE_NOTE], before: buttons(SITE, []), after: buttons(SITE, ['Allow once', 'Always allow']) } }
}
function lockRecord(state, lock = {}) {
  const base = LOCK_PATCHES[state.replace(/-(1024|1440)$/, '')]
  return ready(state, { ...base, desktopLock: { ...base.desktopLock, ...lock } })
}

describe('capture-agent-chat: desktop lock states (DM-1163)', () => {
  it('captures the four lock states at 1024x768 and at 1440x900 only, and passes each as the page reads it', () => {
    expect(DESKTOP_LOCK_CAPTURES).toEqual(Object.keys(LOCK_PATCHES))
    expect(Object.isFrozen(DESKTOP_LOCK_CAPTURES)).toBe(true)
    for (const state of DESKTOP_LOCK_CAPTURES) {
      expect(viewportOf(`${state}-1024`, { width: 1920, height: 1080 })).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
      for (const size of ['1024', '1440']) expect(validateObservations(`${state}-${size}`, lockRecord(`${state}-${size}`))).toEqual([])
    }
  })

  it('fails a missing or wrong note, and an owner note where another window holds control', () => {
    expect(validateObservations('desktop-locked-kanban-1024', lockRecord('desktop-locked-kanban-1024', { notes: [] })))
      .toEqual([expect.stringMatching(/^desktop-locked-kanban-1024: expected every lock note reading "Locked while desktop control is on: press Esc or Stop first"/)])
    expect(validateObservations('desktop-locked-elsewhere-1440', lockRecord('desktop-locked-elsewhere-1440', { notes: [LOCK_NOTE] }))).toHaveLength(1)
  })

  it('fails a human-only control left enabled, one already disabled before the push, and a locked Deny', () => {
    expect(validateObservations('desktop-locked-origin-1024', lockRecord('desktop-locked-origin-1024', { after: buttons(SITE, ['Allow once']) })))
      .toEqual([expect.stringMatching(/^desktop-locked-origin-1024: expected Allow once, Always allow enabled before the push and disabled/)])
    expect(validateObservations('desktop-locked-kanban-1440', lockRecord('desktop-locked-kanban-1440', { before: buttons(['Approve', 'Kick back'], ['Kick back']) })))
      .toHaveLength(1)
    expect(validateObservations('desktop-locked-origin-1440', lockRecord('desktop-locked-origin-1440', { after: buttons(SITE, SITE) })))
      .toEqual([expect.stringMatching(/^desktop-locked-origin-1440: expected Deny still enabled/)])
    expect(validateObservations('desktop-locked-checkpoint-1024', lockRecord('desktop-locked-checkpoint-1024', { after: buttons(GATE, GATE) })))
      .toHaveLength(1)
  })
})

describe('capture-agent-chat: desktop control states (DM-1165)', () => {
  it('captures the seven states at 1024x768 and at 1440x900 only, and passes each as the page reads it', () => {
    expect(DESKTOP_CONTROL_CAPTURES).toEqual(Object.keys(DESKTOP_PATCHES))
    expect(Object.isFrozen(DESKTOP_CONTROL_CAPTURES)).toBe(true)
    expect(STATES.filter((state) => state.startsWith('desktop-')))
      .toEqual([...DESKTOP_CONTROL_CAPTURES, ...DESKTOP_LOCK_CAPTURES].flatMap((state) => [`${state}-1024`, `${state}-1440`]))
    for (const state of DESKTOP_CONTROL_CAPTURES) {
      expect(viewportOf(`${state}-1024`, { width: 1920, height: 1080 })).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
      for (const size of ['1024', '1440']) expect(validateObservations(`${state}-${size}`, desktopRecord(`${state}-${size}`))).toEqual([])
    }
  })

  it('fails a badge under 4.5:1 or on a see-through fill, and a badge without Stop', () => {
    expect(validateObservations('desktop-header-on-1024', desktopRecord('desktop-header-on-1024', { badge: { ...DESKTOP_BADGE, contrast: 4.49 } })))
      .toEqual([expect.stringMatching(/^desktop-header-on-1024: expected the light red "Desktop control on" badge \(role status\) with Stop, its text at least 4.5:1/)])
    expect(validateObservations('desktop-header-on-1440', desktopRecord('desktop-header-on-1440', { badge: { ...DESKTOP_BADGE, fillAlpha: 0.7 } }))).toHaveLength(1)
    expect(validateObservations('desktop-header-on-1440', desktopRecord('desktop-header-on-1440', { stop: false }))).toHaveLength(1)
  })

  it('fails a badge or Stop while off, starting or ended, and an Off state missing its toggle', () => {
    expect(validateObservations('desktop-header-off-1024', desktopRecord('desktop-header-off-1024', { badge: DESKTOP_BADGE, stop: true })))
      .toEqual(['desktop-header-off-1024: expected no badge and no Stop; got ' + JSON.stringify({ ...DESKTOP_PATCHES['desktop-header-off'].desktop, badge: DESKTOP_BADGE, stop: true })])
    expect(validateObservations('desktop-header-starting-1024', desktopRecord('desktop-header-starting-1024', { stop: true }))).toHaveLength(1)
    expect(validateObservations('desktop-header-ended-1440', desktopRecord('desktop-header-ended-1440', { toggle: null }))).toHaveLength(1)
    expect(validateObservations('desktop-header-ended-1440', desktopRecord('desktop-header-ended-1440', { ended: 'Ended: you stopped it' }))).toHaveLength(1)
    expect(validateObservations('desktop-header-off-1440', desktopRecord('desktop-header-off-1440', {}, { desktop: null })).length).toBeGreaterThan(0)
  })

  it('fails a lock on any row but the root, or a second lock', () => {
    const lock = (row) => ({ row, name: 'Desktop control on' })
    expect(validateObservations('desktop-tree-lock-1024', desktopRecord('desktop-tree-lock-1024', { locks: [lock('Acolyte:DM-2')] })))
      .toEqual([`desktop-tree-lock-1024: expected one lock named "Desktop control on", on the tree's root row; got ${JSON.stringify([[lock('Acolyte:DM-2')], 2])}`])
    expect(validateObservations('desktop-tree-lock-1440', desktopRecord('desktop-tree-lock-1440', { locks: [lock('Magos'), lock('Acolyte:DM-2')] }))).toHaveLength(1)
    expect(validateObservations('desktop-tree-lock-1440', desktopRecord('desktop-tree-lock-1440', { locks: [] }))).toHaveLength(1)
  })
})

describe('capture-agent-chat: Sprint 3 states and bounds', () => {
  it('captures the full Sprint 3 image and polish set, each state once', () => {
    expect(S3_STATES).toEqual([
      'chat-images', 'image-result', 'epic-agent-glass-1440', 'agent-composer-1024', 'agent-composer-1440', 'agent-transcript',
      'agent-worked-for', 'agent-role-picker-1024', 'agent-role-picker-1440', 'epic-agent-picker', 'new-chat-picker', 'question-multi',
      'mail-card', 'model-picker', 'epic-agent-tabs-1024', 'epic-agent-tabs-1440'
    ])
    expect(S3_STATES.filter((state) => !STATES.includes(state))).toEqual([])
    expect(new Set(S3_STATES).size).toBe(S3_STATES.length)
  })

  it('captures a -1024 state at 1024x768, a -1440 one at 1440x900 and every other at the run’s size', () => {
    expect(viewportOf('agent-composer-1024')).toEqual({ width: 1024, height: 768 })
    expect(viewportOf('epic-agent-tabs-1440', { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
    expect(viewportOf('agent-transcript')).toEqual(DEFAULT_VIEWPORT)
    expect(viewportOf('agent-transcript', { width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 })
  })

  it('declares 15 s per state within a 2835 s overall bound: 188 states at 15 s plus 15 s to start', () => {
    expect(STATE_DEADLINE_MS).toBe(15_000)
    expect(OVERALL_LIMIT_MS).toBe(2_835_000)
    expect(OVERALL_LIMIT_MS).toBe(STATES.length * STATE_DEADLINE_MS + 15_000)
  })

  it('builds the preview once under its own 60 s bound, outside the states’ overall bound', () => {
    expect(BUILD_LIMIT_MS).toBe(60_000)
    const outDir = resolve('build-out')
    const preview = fileURLToPath(new URL('../preview/epic-agent', import.meta.url))
    expect(previewBuildConfig(outDir)).toMatchObject({
      configFile: join(preview, 'vite.config.ts'), root: preview,
      build: { outDir, emptyOutDir: true, rollupOptions: { input: join(preview, 'agent.html') } }
    })
  })
})

describe('capture-agent-chat: Browser tab states', () => {
  it('fails a Browser rail left at the Agents width', () => {
    const record = browserRecord('browser-agent-1440')
    record.observations.railWidth = 280
    expect(validateObservations('browser-agent-1440', record)).toEqual([
      'browser-agent-1440: expected the rail is open at max(420 px, 45% of the stage); got [280,1176]',
      'browser-agent-1440: expected the Browser rail is wider than the rail was on its Agents tab; got [{"tab":"Agents","width":280},280]'
    ])
  })

  it('holds the 420 px floor at 1024', () => {
    expect(validateObservations('browser-person-1024', browserRecord('browser-person-1024'))).toEqual([])
    expect(validateObservations('browser-person-1024', browserRecord('browser-person-1024', { stageWidth: 1000 })))
      .toEqual(['browser-person-1024: expected the rail is open at max(420 px, 45% of the stage); got [420,1000]'])
  })

  it('fails a wrong badge, an enabled Stop for the person and a mislabelled toggle', () => {
    expect(validateObservations('browser-person-1440', browserRecord('browser-person-1440', {
      badge: 'Idle', stopEnabled: true, toggle: 'Take control'
    }))).toEqual([
      'browser-person-1440: expected the badge reads You have control; got "Idle"',
      'browser-person-1440: expected Stop agent is disabled; got true',
      'browser-person-1440: expected the toggle reads Hand back; got "Take control"'
    ])
  })

  it('fails a private state without its tab label or its typed address, and an empty state with agents on', () => {
    expect(validateObservations('browser-private-1024', browserRecord('browser-private-1024', { tabs: [BROWSER_TAB], privateAddress: null })))
      .toEqual([
        `browser-private-1024: expected the tab strip reads ${JSON.stringify([BROWSER_TAB, PRIVATE_TAB])}; got ${JSON.stringify([BROWSER_TAB])}`,
        'browser-private-1024: expected Private tab’s inline address field holds the typed address; got null'
      ])
    expect(validateObservations('browser-empty-1440', browserRecord('browser-empty-1440', { enabled: true })))
      .toEqual(['browser-empty-1440: expected agents are not let use the browser and the page area shows the empty state; '
        + 'got [true,"Agents open pages here. You will be asked before any new site loads."]'])
  })
})

describe('capture-agent-chat: Browser agent, person and origin at the run’s size', () => {
  it('fails a rail measured on another tab or never measured on Agents before the Browser tab', () => {
    const failure = (rail) => validateObservations('browser-agent', browserRecord('browser-agent', { agentsRail: rail }))
    expect(failure({ tab: 'Browser', width: 576 }))
      .toEqual(['browser-agent: expected the Browser rail is wider than the rail was on its Agents tab; got [{"tab":"Browser","width":576},576]'])
    expect(failure(null)).toEqual(['browser-agent: expected the Browser rail is wider than the rail was on its Agents tab; got [null,576]'])
  })

  it('passes the agent, person and origin states with the controls, badge and site card as seeded', () => {
    for (const state of ['browser-agent', 'browser-person', 'browser-origin']) {
      expect(validateObservations(state, browserRecord(state))).toEqual([])
    }
    expect(viewportOf('browser-origin')).toEqual(DEFAULT_VIEWPORT)
  })

  it('fails a missing toggle, a Take control beside Hand back and a missing Stop agent', () => {
    const failure = (state, controls) => validateObservations(state, browserRecord(state, { controls }))
    expect(failure('browser-agent', ['Stop agent']))
      .toEqual(['browser-agent: expected the controls are ["Stop agent","Take control"]; got ["Stop agent"]'])
    expect(failure('browser-person', ['Stop agent', 'Take control', 'Hand back']))
      .toEqual(['browser-person: expected the controls are ["Stop agent","Hand back"]; got ["Stop agent","Take control","Hand back"]'])
    expect(failure('browser-person-1024', ['Hand back']))
      .toEqual(['browser-person-1024: expected the controls are ["Stop agent","Hand back"]; got ["Hand back"]'])
  })

  it('fails an empty page area without its preview-only label, and a label left over a page note', () => {
    expect(validateObservations('browser-agent', browserRecord('browser-agent', { pageStandIn: null })))
      .toEqual(['browser-agent: expected an empty page area carries the preview-only label, and a page note replaces it; got ["",null]'])
    expect(validateObservations('browser-sites-1440', browserRecord('browser-sites-1440', { pageStandIn: PAGE_STAND_IN })))
      .toEqual(['browser-sites-1440: expected an empty page area carries the preview-only label, and a page note replaces it; '
        + `got ${JSON.stringify(['Browser hidden while Sites is open', PAGE_STAND_IN])}`])
  })
})

describe('capture-agent-chat: Browser site card and Sites states', () => {
  it('passes every site card and the Sites popover as seeded', () => {
    for (const state of ['browser-origin-1024', 'browser-origin-page-1440', 'browser-origin-person-1024', 'browser-sites-1440', 'browser-origin-terminal-1024']) {
      expect(validateObservations(state, browserRecord(state))).toEqual([])
    }
  })

  it('fails a site card that names the wrong asker, drops a button or sits below the composer', () => {
    const card = BROWSER_PANELS['browser-origin-page'].siteCard
    const heading = 'This page wants to open http://127.0.0.1:5173'
    const expected = `browser-origin-page-1024: expected the chat docks the site card "${heading}" above the composer, and only there; got `
    for (const patch of [{ heading: 'An agent wants to open http://127.0.0.1:5173' }, { buttons: ['Allow once', 'Deny'] }, { above: false }]) {
      const wrong = { ...card, ...patch }
      expect(validateObservations('browser-origin-page-1024', browserRecord('browser-origin-page-1024', { siteCard: wrong })))
        .toEqual([`${expected}${JSON.stringify([wrong, null])}`])
    }
    expect(validateObservations('browser-origin-1440', browserRecord('browser-origin-1440', { siteCard: null })))
      .toEqual(['browser-origin-1440: expected the chat docks the site card "Acolyte:DM-442 wants to open https://api.github.com" above the composer, '
        + 'and only there; got [null,null]'])
  })

  it('fails a terminal chat’s card missing from the Browser panel, under the page area, or shown twice', () => {
    const card = BROWSER_PANELS['browser-origin-terminal'].panelSiteCard
    const expected = 'browser-origin-terminal-1024: expected the Browser panel docks the site card '
      + '"Acolyte:DM-442 wants to open https://api.github.com" above the page area, and only there; got '
    const failures = (patch) => validateObservations('browser-origin-terminal-1024', browserRecord('browser-origin-terminal-1024', patch))
    expect(failures({ panelSiteCard: null })).toEqual([`${expected}[null,null]`])
    expect(failures({ panelSiteCard: { ...card, above: false } })).toEqual([`${expected}${JSON.stringify([{ ...card, above: false }, null])}`])
    expect(failures({ siteCard: card })).toEqual([`${expected}${JSON.stringify([card, card])}`])
  })

  it('fails a Sites state whose popover misses a site, leaves the page area shown or spills out of the panel', () => {
    const missing = SITES.slice(1)
    expect(validateObservations('browser-sites-1024', browserRecord('browser-sites-1024', { sites: missing })))
      .toEqual([`browser-sites-1024: expected the Sites popover lists ${JSON.stringify(SITES)} over the hidden page area; `
        + `got ${JSON.stringify([missing, 'Browser hidden while Sites is open'])}`])
    expect(validateObservations('browser-sites-1440', browserRecord('browser-sites-1440', { page: '', pageStandIn: PAGE_STAND_IN })))
      .toEqual([`browser-sites-1440: expected the Sites popover lists ${JSON.stringify(SITES)} over the hidden page area; `
        + `got ${JSON.stringify([SITES, ''])}`])
    expect(validateObservations('browser-sites-1024', browserRecord('browser-sites-1024', { sitesInPanel: false })))
      .toEqual(['browser-sites-1024: expected the Sites popover stays inside the Browser panel; got false'])
  })
})

describe('capture-agent-chat: Browser camera states', () => {
  it('passes the capture popover for a GUI chat and for a terminal one', () => {
    for (const state of ['browser-camera-1024', 'browser-camera-1440', 'browser-camera-terminal-1024', 'browser-camera-terminal-1440']) {
      expect(validateObservations(state, browserRecord(state))).toEqual([])
    }
  })

  it('fails a popover with no loaded thumbnail, Add to message on for a terminal chat, or the page area shown', () => {
    const popover = BROWSER_PANELS['browser-camera'].camera
    const expected = (state, buttons, notes) => `${state}: expected the capture popover shows its thumbnail, ${JSON.stringify(buttons)} and `
      + `${JSON.stringify(notes)} inside the panel over the hidden page area; got `
    const gui = expected('browser-camera-1024', popover.buttons, popover.notes)
    expect(validateObservations('browser-camera-1024', browserRecord('browser-camera-1024', { camera: { ...popover, thumbLoaded: false } })))
      .toEqual([`${gui}${JSON.stringify([{ ...popover, thumbLoaded: false }, 'Browser hidden while the capture is open'])}`])
    expect(validateObservations('browser-camera-1440', browserRecord('browser-camera-1440', { page: '', pageStandIn: PAGE_STAND_IN })))
      .toEqual([`${expected('browser-camera-1440', popover.buttons, popover.notes)}${JSON.stringify([popover, ''])}`])
    const terminal = BROWSER_PANELS['browser-camera-terminal'].camera
    const wrong = { ...terminal, buttons: popover.buttons }
    expect(validateObservations('browser-camera-terminal-1024', browserRecord('browser-camera-terminal-1024', { camera: wrong })))
      .toEqual([`${expected('browser-camera-terminal-1024', terminal.buttons, terminal.notes)}${JSON.stringify([wrong, 'Browser hidden while the capture is open'])}`])
  })
})

describe('capture-agent-chat: model-picker', () => {
  it('passes the chip before Send with its upward menu of both providers, More models and Effort', () => {
    expect(validateObservations('model-picker', modelPickerRecord())).toEqual([])
  })

  it('fails a downward menu, a missing provider, an open More models, a wrong effort and a missing chip', () => {
    expect(validateObservations('model-picker', modelPickerRecord({ upward: false }))).toEqual([
      'model-picker: expected the menu opens upward from the chip, inside the window and below the top of whatever clips it; got [false,true,true]'
    ])
    expect(validateObservations('model-picker', modelPickerRecord({ groups: MODEL_PICKER.groups.slice(0, 1) })))
      .toEqual([expect.stringMatching(/^model-picker: expected Claude and Codex groups list the latest of each line; got /)])
    expect(validateObservations('model-picker', modelPickerRecord({ more: { name: 'More models', expanded: 'true' } })))
      .toEqual([expect.stringMatching(/^model-picker: expected Opus 5.5 is checked and a collapsed More models expander follows the groups; got /)])
    expect(validateObservations('model-picker', modelPickerRecord({ efforts: MODEL_PICKER.efforts.map((entry) => ({ ...entry, checked: false })) })))
      .toEqual([expect.stringMatching(/^model-picker: expected the Effort control lists Low to Max with High checked; got /)])
    expect(validateObservations('model-picker', ready('model-picker', STANDALONE))).toHaveLength(6)
  })
})

describe('capture-agent-chat: the start surfaces\' model choice', () => {
  it('passes New chat, Start run and the Lexmechanic card with their choice checked under Default and the latest groups', () => {
    expect(validateObservations('new-chat-model', newChatModelRecord())).toEqual([])
    expect(validateObservations('start-run-model', startRunModelRecord())).toEqual([])
    expect(validateObservations('lexmechanic-model', lexmechanicModelRecord())).toEqual([])
  })

  it('fails a chip on another choice, a missing Default, a wrong effort, a clipped menu and a field outside its surface', () => {
    expect(validateObservations('new-chat-model', newChatModelRecord({ chip: 'Default' })))
      .toEqual([expect.stringMatching(/^new-chat-model: expected the Model field in the Start a new chat dialog reads Sonnet 5.5 · Low; got /)])
    expect(validateObservations('start-run-model', startRunModelRecord({ groups: MODEL_PICKER.groups })))
      .toEqual([expect.stringMatching(/^start-run-model: expected Default leads the latest Claude and Codex groups; got /)])
    expect(validateObservations('lexmechanic-model', lexmechanicModelRecord({ efforts: MODEL_PICKER.efforts })))
      .toEqual([expect.stringMatching(/^lexmechanic-model: expected Opus 5.5 is checked, with Effort Max of Low to Max; got /)])
    expect(validateObservations('lexmechanic-model', lexmechanicModelRecord({ unclipped: false }))).toEqual([
      'lexmechanic-model: expected the menu opens upward from the chip, inside the window and below the top of whatever clips it; got [true,true,false]'
    ])
    expect(validateObservations('start-run-model', ready('start-run-model', startModel({ dialog: null, model: 'GPT-6 Astra', effort: 'High' }))))
      .toEqual([expect.stringMatching(/^start-run-model: expected the Model field in the Start run dialog reads GPT-6 Astra · High; got /)])
  })

  it('passes Start run with only the picked agent row bordered, and fails a missing border or a border on an unpicked row (DM-1188)', () => {
    expect(validateObservations('start-run-agents', startRunAgentsRecord())).toEqual([])
    const rows = 'start-run-agents: expected the Start run dialog lists Claude Code (checked) and Skitarii, only the checked row bordered '
      + 'in the selection colour (DM-1188); got '
    const plain = [AGENT_ROWS[0], { ...AGENT_ROWS[1], borderColor: 'rgba(0, 0, 0, 0)' }]
    expect(validateObservations('start-run-agents', startRunAgentsRecord(plain))).toEqual([`${rows}${JSON.stringify(plain)}`])
    const both = [{ ...AGENT_ROWS[0], borderColor: RING }, AGENT_ROWS[1]]
    expect(validateObservations('start-run-agents', startRunAgentsRecord(both))).toEqual([`${rows}${JSON.stringify(both)}`])
    expect(validateObservations('start-run-agents', startRunAgentsRecord(null))).toEqual([`${rows}[]`])
  })
})

describe('capture-agent-chat: model-picker-epic', () => {
  it('passes the epic chat’s chip with More models expanded inside the stage', () => {
    expect(validateObservations('model-picker-epic', epicModelPickerRecord())).toEqual([])
  })

  it('fails a menu clipped by the stage, a collapsed More models and missing More groups', () => {
    expect(validateObservations('model-picker-epic', epicModelPickerRecord({ unclipped: false }))).toEqual([
      'model-picker-epic: expected the menu opens upward from the chip, inside the window and below the top of whatever clips it; got [true,true,false]'
    ])
    expect(validateObservations('model-picker-epic', epicModelPickerRecord({ more: { name: 'More models', expanded: 'false' } })))
      .toEqual([expect.stringMatching(/^model-picker-epic: expected Opus 5.5 is checked and More models is expanded; got /)])
    expect(validateObservations('model-picker-epic', epicModelPickerRecord({ groups: MODEL_PICKER.groups })))
      .toEqual([expect.stringMatching(/^model-picker-epic: expected the latest Claude and Codex groups, then More Claude and More Codex; got /)])
  })
})

describe('capture-agent-chat: epic-agent-tabs at 1024 and 1440 px', () => {
  const tabsRecord = (patch, state = 'epic-agent-tabs-1024') => ready(state, { agentTabs: { ...AGENT_TABS, ...patch } })

  it('passes the Magos selected without ✕ before a Lexmechanic with its unread dot, joined to the chat header, at both widths', () => {
    expect(validateObservations('epic-agent-tabs-1024', tabsRecord({}))).toEqual([])
    expect(validateObservations('epic-agent-tabs-1440', tabsRecord({}, 'epic-agent-tabs-1440'))).toEqual([])
  })

  it('fails a strip without the unread dot, a Magos with ✕, a strip below the chat, or a detached active tab', () => {
    const [magos, planner] = AGENT_TABS.tabs
    expect(validateObservations('epic-agent-tabs-1024', tabsRecord({ tabs: [magos, { ...planner, unread: false }] }))).toHaveLength(1)
    expect(validateObservations('epic-agent-tabs-1024', tabsRecord({ tabs: [{ ...magos, closable: true }, planner] }))).toHaveLength(1)
    expect(validateObservations('epic-agent-tabs-1024', tabsRecord({ aboveChat: false }))).toHaveLength(1)
    expect(validateObservations('epic-agent-tabs-1440', tabsRecord({ activeJoined: false }, 'epic-agent-tabs-1440'))).toHaveLength(1)
    expect(validateObservations('epic-agent-tabs-1440', ready('epic-agent-tabs-1440'))).toHaveLength(2)
  })
})

describe('capture-agent-chat: techmarine-chip', () => {
  const record = (techmarine, state = 'techmarine-chip-1024') => ready(state, { techmarine })

  it('passes the Techmarine icon, colour and chip in the sidebar, header, tree and tab, and its docked approval, at both widths', () => {
    expect(validateObservations('techmarine-chip-1024', record(TECHMARINE))).toEqual([])
    expect(validateObservations('techmarine-chip-1440', record(TECHMARINE, 'techmarine-chip-1440'))).toEqual([])
  })

  it('fails a missing icon, an icon on another row, an uncoloured chip, an unmarked tab, a card headed by another and no page at all', () => {
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, sidebar: { ...TECHMARINE.sidebar, icon: null } }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, sidebar: { ...TECHMARINE.sidebar, rowsWithIcon: 2 } }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, header: { ...TECHMARINE.header, chip: 'Orchestrator' } }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, tree: { ...TECHMARINE.tree, coloured: false } }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, tab: { ...TECHMARINE.tab, marked: false } }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, tab: { ...TECHMARINE.tab, icon: { width: 24, height: 24 } } }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1024', record({ ...TECHMARINE, cardHeading: 'The Magos wants to run a command' }))).toHaveLength(1)
    expect(validateObservations('techmarine-chip-1440', ready('techmarine-chip-1440'))).toHaveLength(5)
  })
})

describe('capture-agent-chat: techmarine-gui', () => {
  const record = (techmarine, state = 'techmarine-gui-1024') => ready(state, { techmarine })

  it('passes the selected GUI Techmarine with its kickoff and recovery turns and the header’s GUI switch, at both widths', () => {
    expect(validateObservations('techmarine-gui-1024', record(TECHMARINE_GUI))).toEqual([])
    expect(validateObservations('techmarine-gui-1440', record(TECHMARINE_GUI, 'techmarine-gui-1440'))).toEqual([])
  })

  it('fails an unselected root, a missing or reordered turn, no GUI switch and no page at all', () => {
    expect(validateObservations('techmarine-gui-1024', record({ ...TECHMARINE_GUI, tree: { ...TECHMARINE_GUI.tree, selected: false } }))).toHaveLength(1)
    expect(validateObservations('techmarine-gui-1024', record({ ...TECHMARINE_GUI, turns: TECHMARINE_GUI.turns.slice(0, 1) }))).toHaveLength(1)
    expect(validateObservations('techmarine-gui-1024', record({ ...TECHMARINE_GUI, turns: [...TECHMARINE_GUI.turns].reverse() }))).toHaveLength(1)
    expect(validateObservations('techmarine-gui-1024', record({ ...TECHMARINE_GUI, guiSwitch: false }))).toHaveLength(1)
    expect(validateObservations('techmarine-gui-1440', ready('techmarine-gui-1440'))).toHaveLength(3)
  })
})

describe('capture-agent-chat: antics stage', () => {
  const records = passingAnticsStates()
  const patched = (state, antics) => validateObservations(state, { ...records[state],
    observations: { ...records[state].observations, antics: { ...records[state].observations.antics, ...antics } } })

  it('passes every Antics state at 1024x768 and 1440x900', () => {
    expect(Object.keys(records).filter((state) => state.startsWith('antics-')).sort())
      .toEqual(STATES.filter((state) => state.startsWith('antics-')).sort())
    for (const [state, record] of Object.entries(records)) expect(validateObservations(state, record)).toEqual([])
  })

  it('fails a stage over its panes, on the wrong surface, taking pointer events, missing dooders or unmeasured', () => {
    expect(patched('antics-folder-1024', { zIndex: 'auto' })).toEqual([expect.stringMatching(/expected the stage sits under every pane/)])
    expect(patched('antics-epic-1024', { surface: 'folder' })).toEqual([expect.stringMatching(/expected one Antics stage, the first child of the epic surface/)])
    expect(patched('antics-folder-1440', { pointerEvents: 'auto' })).toEqual([expect.stringMatching(/expected the stage is decoration/)])
    expect(patched('antics-folder-1440', { drawn: 3 })).toEqual([expect.stringMatching(/expected the magos leads the chat's cast \(magos acolyte inquisitor servitor\)/)])
    expect(patched('antics-wave-1024', { states: 'working working working working' }))
      .toEqual([expect.stringMatching(/expected the magos leads the chat's cast \(magos acolyte inquisitor servitor\) as working working waiting working/)])
    expect(patched('antics-techmarine-repairing-1440', { roles: 'magos acolyte inquisitor servitor' })).toHaveLength(1)
    expect(patched('antics-epic-1440', { frames: 40 })).toEqual([expect.stringMatching(/expected the frame cost was measured over 120 frames/)])
    expect(patched('antics-epic-1440', { props: 0 })).toEqual([expect.stringMatching(/expected the scene backdrop and props are laid out/)])
  })

  it('fails a state whose setting is not Antics, or a dooder whose role, action or position went unrecorded', () => {
    const record = records['antics-folder-1024']
    expect(validateObservations('antics-folder-1024', { ...record, observations: { ...record.observations, backdrop: GRADIENT } }))
      .toEqual([expect.stringMatching(/expected the Appearance backdrop setting is Antics; got "gradient"/)])
    for (const field of ['role', 'action', 'left', 'feet', 'visible']) {
      const cast = FOLDER_CAST.cast.map((actor, index) => index === 2 ? { ...actor, [field]: undefined } : actor)
      expect(patched('antics-folder-1024', { cast })).toEqual(expect.arrayContaining([expect.stringMatching(/expected each dooder’s role, action and position are recorded/)]))
    }
  })

  it('fails each state whose dooders do not play what it shows', () => {
    const act = (state, cast, actions) => patched(state, { cast: acting(cast, actions) })
    expect(act('antics-folder-1024', FOLDER_CAST.cast, { acolyte: 'walk' })).toEqual([expect.stringMatching(/expected the acolyte plays type; got "walk"/)])
    expect(act('antics-folder-1440', FOLDER_CAST.cast, { inquisitor: 'idle' })).toEqual([expect.stringMatching(/expected the inquisitor plays inspect/)])
    expect(act('antics-wave-1024', CAST.cast, { inquisitor: 'inspect' })).toEqual([expect.stringMatching(/expected the inquisitor plays wave/)])
    expect(act('antics-stumble-1440', STUMBLE.cast, { acolyte: 'type' })).toEqual([expect.stringMatching(/expected the acolyte plays stumble/)])
    expect(patched('antics-stumble-1024', { states: 'working working working working' })).toHaveLength(1)
    expect(act('antics-techmarine-lead-1024', TECHMARINE_LEAD.cast, { acolyte: 'idle' })).toEqual([expect.stringMatching(/expected the acolyte plays type/)])
    expect(act('antics-techmarine-lead-1440', TECHMARINE_LEAD.cast, { inquisitor: 'type' })).toEqual([])
  })

  it('fails a planner or Techmarine stage led by anyone else, and a lead the cast does not record', () => {
    expect(patched('antics-lexmechanic-1024', { lead: 'magos' })).toEqual([expect.stringMatching(/expected the lexmechanic leads the chat's cast \(lexmechanic servitor servitor\)/)])
    expect(patched('antics-techmarine-lead-1440', { lead: 'none' })).toEqual([expect.stringMatching(/expected the techmarine leads the chat's cast \(techmarine acolyte inquisitor\) as repairing working working/)])
    expect(patched('antics-techmarine-lead-1024', { techmarines: [] })).toEqual([expect.stringMatching(/expected each Techmarine's state and action are recorded, one repairing/)])
    expect(patched('antics-techmarine-lead-1024', { techmarines: [{ state: 'repairing' }] })).toHaveLength(1)
  })
})

describe('capture-agent-chat: antics stage visibility and band', () => {
  const records = passingAnticsStates()
  const patched = (state, antics) => validateObservations(state, { ...records[state],
    observations: { ...records[state].observations, antics: { ...records[state].observations.antics, ...antics } } })

  it(`fails a capture whose lead or any sub-agent is less than ${VISIBLE_SHARE * 100}% visible past the opaque cards and panes`, () => {
    const cast = CAST.cast.map((actor) => actor.role === 'inquisitor' ? { ...actor, visible: 0.49 } : actor)
    expect(patched('antics-wave-1024', { cast })).toEqual([expect.stringMatching(/expected with the band open, the lead and every sub-agent stand under the transcript pane, each at least 50% visible.*"inquisitor","visible":0\.49/)])
    const hiddenLead = CAST.cast.map((actor) => actor.lead ? { ...actor, visible: 0 } : actor)
    expect(patched('antics-wave-1440', { cast: hiddenLead })).toHaveLength(1)
    expect(patched('antics-wave-1440', { cast: CAST.cast.map((actor) => ({ ...actor, visible: 0.5 })) })).toEqual([])
    // A cast list short of the actors fails.
    expect(patched('antics-wave-1440', { cast: CAST.cast.slice(1) })).toHaveLength(1)
    // Behind the translucent transcript glass a dooder reads fully visible; with its feet out of the band it still fails.
    const behindGlass = CAST.cast.map((actor) => actor.role === 'acolyte' ? { ...actor, inBand: false } : actor)
    expect(patched('antics-wave-1024', { cast: behindGlass })).toEqual([expect.stringMatching(/"acolyte","visible":1,"inBand":false/)])
  })

  it('fails a floor line off the composer and a dooder behind it, or a pane over the scene; a closed band records the dooders hidden', () => {
    // The floor line more than 8 px above the composer's top (the old band 100 px up), or below it, fails.
    expect(patched('antics-wave-1024', { floorLine: 379 })).toEqual([expect.stringMatching(/expected the floor line rests on the composer or the card docked above it, at most 8 px above its top; got \[379,388\]/)])
    expect(patched('antics-wave-1024', { floorLine: 380 })).toEqual([])
    expect(patched('antics-wave-1024', { floorLine: 390 })).toHaveLength(1)
    expect(patched('antics-wave-1024', { floorEdge: null })).toHaveLength(2)
    const sunk = CAST.cast.map((actor) => actor.role === 'servitor' ? { ...actor, feet: 420 } : actor)
    expect(patched('antics-wave-1440', { cast: sunk })).toEqual([expect.stringMatching(/expected every dooder stands on the floor or above it.*"servitor","feet":420/)])
    // With the band open, a pane reaching 1 px over the tallest floor prop or dooder fails.
    expect(patched('antics-wave-1440', { overlap: 1 })).toEqual([expect.stringMatching(/expected the transcript pane ends above what its band opened for.*"props",180,1,0/)])
    // Under the dooder tier the standing props may reach behind the pane; a dooder under it still fails.
    expect(patched('antics-wave-1440', { tier: 'dooders', overlap: 60 })).toEqual([])
    expect(patched('antics-wave-1440', { tier: 'dooders', overlap: 60, dooderOverlap: 2 })).toHaveLength(1)
    // Collapsed under the 240 px transcript rule: the band is 0, the floor still on the composer, the pane over the scene,
    // and dooders out of any band pass (recorded `inBand: false`); the Techmarine repair state alone requires its band open.
    const hidden = CAST.cast.map((actor) => ({ ...actor, visible: 0, inBand: false }))
    expect(patched('antics-wave-1024', { band: { height: 0, top: 380, bottom: 380 }, overlap: 120, cast: hidden })).toEqual([])
  })
})

describe('capture-agent-chat: antics floor anchor (DM-1176)', () => {
  const records = passingAnticsStates()
  const patched = (state, antics) => validateObservations(state, { ...records[state],
    observations: { ...records[state].observations, antics: { ...records[state].observations.antics, ...antics } } })

  it('fails a floor anchor state whose band is shut or whose pane overlaps the scene, on either surface at either size', () => {
    for (const state of ['antics-floor-anchor-1024', 'antics-floor-anchor-1440', 'antics-floor-anchor-epic-1024', 'antics-floor-anchor-epic-1440']) {
      expect(patched(state, {})).toEqual([])
      expect(patched(state, { overlap: 3 })).toEqual(expect.arrayContaining([expect.stringMatching(/expected the tier and the overlap against the standing floor props are recorded/)]))
      // The DM-1084 dooder band where the pane would drop under 240 px passes, its overlap against the props recorded.
      expect(patched(state, { tier: 'dooders', overlap: 150 })).toEqual([])
      expect(patched(state, { overlap: null })).toEqual(expect.arrayContaining([expect.stringMatching(/expected the tier and the overlap/)]))
      expect(patched(state, { band: { height: 0, top: 380, bottom: 380 } })).toEqual([expect.stringMatching(/expected the floor band is open with nothing docked/)])
      expect(patched(state, { floorLine: 370 })).toEqual([expect.stringMatching(/expected the floor line rests on the composer/)])
    }
  })

  it('fails a docked floor anchor state with no card, a floor that stayed put, or a restarted scene', () => {
    for (const state of ['antics-floor-anchor-docked-1024', 'antics-floor-anchor-docked-epic-1440']) {
      const record = records[state]
      const docked = (anchorDock, extra = {}) => validateObservations(state, { ...record, observations: { ...record.observations, ...extra,
        anchorDock: anchorDock === null ? null : { ...record.observations.anchorDock, ...anchorDock } } })
      expect(docked({})).toEqual([])
      expect(docked({}, { cardHeading: null })).toEqual([expect.stringMatching(/expected a pending prompt card is docked above the composer/)])
      expect(docked(null)).toHaveLength(2)
      expect(docked({ sameActors: false })).toEqual([expect.stringMatching(/expected the floor moved up onto the docked card without restarting the scene/)])
      expect(docked({ stepAfter: 100 })).toHaveLength(1)
      expect(docked({ floorAfter: 588 })).toHaveLength(1)
    }
  })
})

describe('capture-agent-chat: antics-techmarine-repairing, -fixed and the epic dialog', () => {
  const records = passingAnticsStates()

  it('fails a Browser-rail state at 1024 whose stage lost the repair cogitator or any station; a state without a stage passes', async () => {
    const { SCENE_STATIONS } = await import('./capture-agent-chat.mjs')
    const base = passing()['browser-agent-1024']
    const at = (antics) => validateObservations('browser-agent-1024', { ...base, observations: { ...base.observations, antics } })
    expect(at(null)).toEqual([])
    const stage = { ...ANTICS, stations: SCENE_STATIONS, repairStation: { left: 480, right: 540 } }
    expect(at(stage)).toEqual([])
    expect(at({ ...stage, repairStation: null, stations: SCENE_STATIONS.filter((name) => name !== 'cogitator-c') }))
      .toEqual([expect.stringMatching(/expected with the Browser rail open, the stage keeps all five stations/)])
    expect(at({ ...stage, stations: SCENE_STATIONS.filter((name) => name !== 'cargo-hopper') })).toHaveLength(1)
  })

  it('fails the repairing state unless the band is open and the Techmarine repairs at a cogitator clear of the rail', () => {
    const record = records['antics-techmarine-repairing-1440']
    const with_ = (antics, extra = {}) => validateObservations('antics-techmarine-repairing-1440', { ...record,
      observations: { ...record.observations, ...extra, antics: { ...record.observations.antics, ...antics } } })
    expect(with_({})).toEqual([])
    expect(with_({ band: { height: 0, top: 390, bottom: 390 }, floorLine: 382 })).toEqual([expect.stringMatching(/expected the floor band is open/)])
    const walking = CAST_TECHMARINE.cast.map((actor) => actor.role === 'techmarine' ? { ...actor, action: 'walk' } : actor)
    expect(with_({ cast: walking })).toEqual([expect.stringMatching(/expected the Techmarine plays repair at the repair cogitator/)])
    expect(with_({ techmarines: [{ state: 'repairing', action: 'walk' }] }))
      .toEqual([expect.stringMatching(/expected each Techmarine's state and action are recorded, one repairing playing repair/)])
    const away = CAST_TECHMARINE.cast.map((actor) => actor.role === 'techmarine' ? { ...actor, left: 100, right: 160 } : actor)
    expect(with_({ cast: away })).toEqual([expect.stringMatching(/expected the Techmarine plays repair at the repair cogitator/)])
    expect(with_({ repairStation: { left: 760, right: 840 } }, { railLeft: 744 }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/expected the repair cogitator stands in the scene column, clear of the rail/)]))
    expect(with_({ scene: { left: 0, right: 1024 }, repairStation: { left: 889, right: 960 } }, { railLeft: 744 }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/clear of the rail/)]))
  })

  it('fails the fixed state unless the visiting Techmarine is fixed and salutes', () => {
    const record = records['antics-techmarine-fixed-1024']
    const with_ = (antics) => validateObservations('antics-techmarine-fixed-1024', { ...record,
      observations: { ...record.observations, antics: { ...record.observations.antics, ...antics } } })
    expect(with_({})).toEqual([])
    expect(with_({ techmarines: [{ state: 'fixed', action: 'repair' }] }))
      .toEqual([expect.stringMatching(/expected each Techmarine's state and action are recorded, one fixed playing salute/)])
    expect(with_({ states: 'working repairing working waiting working', techmarines: [{ state: 'repairing', action: 'salute' }] })).toHaveLength(2)
  })

  it('fails the epic dialog state when the run bar paints over the open dialog’s backdrop', () => {
    const record = records['epic-agent-dialog-1024']
    const hit = (pauseHit) => validateObservations('epic-agent-dialog-1024', { ...record,
      observations: { ...record.observations, dialog: { ...record.observations.dialog, pauseHit } } })
    expect(hit('pause-button')).toEqual([expect.stringMatching(/expected the run bar’s Pause run button lies under the dialog’s backdrop/)])
    expect(validateObservations('epic-agent-dialog-1024', { ...record, observations: { ...record.observations, dialog: null } })).toHaveLength(2)
  })
})

describe('capture-agent-chat: antics-bubble', () => {
  const records = passingAnticsStates()
  const with_ = (state, bubble) => validateObservations(state, { ...records[state],
    observations: { ...records[state].observations, bubble: bubble === null ? null : { ...BUBBLE, ...bubble } } })

  it('passes a bubble over a dooder in the band at 1024x768 and 1440x900, in a folder chat and on the epic Agent tab', () => {
    expect(viewportOf('antics-bubble-1024')).toEqual({ width: 1024, height: 768 })
    expect(viewportOf('antics-bubble-1440')).toEqual({ width: 1440, height: 900 })
    expect(viewportOf('antics-bubble-epic-1024')).toEqual({ width: 1024, height: 768 })
    expect(viewportOf('antics-bubble-epic-1440')).toEqual({ width: 1440, height: 900 })
    for (const state of ['antics-bubble-1024', 'antics-bubble-1440', 'antics-bubble-epic-1024', 'antics-bubble-epic-1440']) {
      expect(with_(state, {})).toEqual([])
    }
  })

  it('fails no bubble, a layer above the glass or taking pointer events, markup or a long line, and a misplaced bubble', () => {
    expect(with_('antics-bubble-1024', null)).toHaveLength(5)
    expect(with_('antics-bubble-1024', { layer: { ...BUBBLE.layer, zIndex: '1' } })).toEqual([expect.stringMatching(/expected the bubble layer follows the stage at its level/)])
    expect(with_('antics-bubble-1024', { layer: { ...BUBBLE.layer, afterStage: false } })).toHaveLength(1)
    expect(with_('antics-bubble-1024', { layer: { ...BUBBLE.layer, pointerEvents: 'auto' } })).toHaveLength(1)
    expect(with_('antics-bubble-1440', { elements: 1 })).toEqual([expect.stringMatching(/expected the bubble holds one line of plain text/)])
    expect(with_('antics-bubble-1440', { text: 'x'.repeat(61) })).toHaveLength(1)
    expect(with_('antics-bubble-1440', { text: 'x'.repeat(59) + '🛠' })).toEqual([])
    expect(with_('antics-bubble-1024', { placed: false })).toEqual([expect.stringMatching(/expected the bubble is placed over a dooder standing in the floor band/)])
    expect(with_('antics-bubble-1024', { speaker: { ...BUBBLE.speaker, inBand: false } })).toHaveLength(1)
  })

  it('fails a glass pane the bubble layer paints over, none checked, and a pane or card painted over the bubble’s centre', () => {
    expect(with_('antics-bubble-1024', { panes: { count: 4, covered: ['chat-composer glass'] } }))
      .toEqual([expect.stringMatching(/expected every glass pane paints over the bubble layer.*got \{"count":4,"covered":\["chat-composer glass"\]\}/)])
    expect(with_('antics-bubble-epic-1440', { panes: { count: 0, covered: [] } })).toHaveLength(1)
    expect(with_('antics-bubble-1440', { legibility: { ...BUBBLE.legibility, clear: false, over: ['chat-transcript glass'] } }))
      .toEqual([expect.stringMatching(/expected the bubble text is legible in the open band/)])
  })
})

describe('capture-agent-chat: a bubble behind the panes and under an open menu (DM-1211)', () => {
  const records = passingAnticsStates()

  it('passes a bubble reaching under the transcript pane, the pane painting over it, in a folder chat and on the epic Agent tab', () => {
    for (const state of ['antics-bubble-behind-pane', 'antics-bubble-behind-pane-epic']) {
      expect(viewportOf(`${state}-1024`)).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`)).toEqual({ width: 1440, height: 900 })
      expect(validateObservations(`${state}-1024`, records[`${state}-1024`])).toEqual([])
      expect(validateObservations(`${state}-1440`, records[`${state}-1440`])).toEqual([])
    }
  })

  it('fails a bubble painted over the pane, one not under a pane, and a layer above the glass', () => {
    const record = records['antics-bubble-behind-pane-1024']
    const with_ = (observations) => validateObservations('antics-bubble-behind-pane-1024', { ...record,
      observations: { ...record.observations, ...observations } })
    expect(with_({ bubbleBehindPane: { ...BEHIND_PANE, hit: 'bubble' } }))
      .toEqual([expect.stringMatching(/expected the glass pane paints over the bubble: a hit test in their overlap lands on the pane; got .*"hit":"bubble"/)])
    expect(with_({ bubbleBehindPane: { ...BEHIND_PANE, overlap: 7 } })).toEqual([expect.stringMatching(/expected a shown speech bubble reaches at least 8 px under a glass pane/)])
    expect(with_({ bubbleBehindPane: null })).toHaveLength(2)
    expect(with_({ bubble: { ...BUBBLE, layer: { ...BUBBLE.layer, zIndex: '1' }, panes: { count: 4, covered: ['chat-transcript glass'] } } }))
      .toHaveLength(2)
  })

  it('fails the open model menu over a bubble unless every visible item’s centre hits the menu', () => {
    const record = records['antics-bubble-menu-1024']
    const with_ = (menuOverBubble) => validateObservations('antics-bubble-menu-1024', { ...record, observations: { ...record.observations, menuOverBubble } })
    expect(viewportOf('antics-bubble-menu-1024')).toEqual({ width: 1024, height: 768 })
    expect(with_({ overlap: true, items: 6, covered: [] })).toEqual([])
    expect(with_({ overlap: true, items: 6, covered: ['High -> antics-bubble'] }))
      .toEqual([expect.stringMatching(/expected every visible menu item’s centre hits the menu, not the bubble; got \["High -> antics-bubble"\]/)])
    expect(with_({ overlap: false, items: 6, covered: [] })).toEqual([expect.stringMatching(/expected the open model menu overlaps a shown speech bubble/)])
    expect(with_(null)).toHaveLength(2)
    // The bubble under the menu sits in its layer behind the glass, as in every bubble state.
    expect(validateObservations('antics-bubble-menu-1024', { ...record, observations: { ...record.observations,
      bubble: { ...BUBBLE, layer: { ...BUBBLE.layer, zIndex: '1' } } } })).toEqual([expect.stringMatching(/expected the bubble layer follows the stage at its level/)])
  })
})

describe('capture-agent-chat: antics-poke', () => {
  const records = passingAnticsStates()
  const with_ = (state, poke) => validateObservations(state, { ...records[state],
    observations: { ...records[state].observations, poke: poke === null ? null : { ...POKE, ...poke } } })

  it('passes a dooder flung from empty space within reach, captured mid-fling at 1024x768 and 1440x900', () => {
    expect(viewportOf('antics-poke-1024')).toEqual({ width: 1024, height: 768 })
    expect(viewportOf('antics-poke-1440')).toEqual({ width: 1440, height: 900 })
    expect(with_('antics-poke-1024', {})).toEqual([])
    expect(with_('antics-poke-1440', {})).toEqual([])
  })

  it('fails an untaken or out-of-reach press, a landed dooder, and a UI press the stage took', () => {
    expect(with_('antics-poke-1024', null)).toHaveLength(3)
    expect(with_('antics-poke-1024', { taken: false })).toEqual([expect.stringMatching(/expected a press on empty backdrop space within 48 px/)])
    expect(with_('antics-poke-1024', { distance: 49 })).toHaveLength(1)
    expect(with_('antics-poke-1024', { lastPoke: 'poke fixture-acolyte' })).toHaveLength(1)
    expect(with_('antics-poke-1440', { airborne: false })).toEqual([expect.stringMatching(/expected the flung dooder is captured mid-fling/)])
    expect(with_('antics-poke-1440', { ui: [POKE.ui[0], { ...POKE.ui[1], taken: true }] }))
      .toEqual([expect.stringMatching(/expected presses on the composer and its Send or Stop button beside the dooder reached the UI untouched/)])
    expect(with_('antics-poke-1440', { ui: [POKE.ui[0]] })).toHaveLength(1)
  })
})

describe('capture-agent-chat: epic-techmarine-tab', () => {
  const record = (epicTechmarine, state = 'epic-techmarine-tab-1024') => ready(state, { epicTechmarine })

  it('passes the full Techmarine tab after the Magos with its chat from the source folder, at both widths', () => {
    expect(validateObservations('epic-techmarine-tab-1024', record(EPIC_TECHMARINE))).toEqual([])
    expect(validateObservations('epic-techmarine-tab-1440', record(EPIC_TECHMARINE, 'epic-techmarine-tab-1440'))).toEqual([])
  })

  it('fails a misplaced or closable tab, no unread dot, a bare tooltip, another chat, no composer, an unselected root and no page', () => {
    const tab = EPIC_TECHMARINE.tab
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, tabs: ['Techmarine · DM-77', 'Magos'] }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, tab: { ...tab, closable: true } }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, tab: { ...tab, unread: false } }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, tab: { ...tab, tooltip: 'Techmarine · DM-77' } }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, chat: 'Magos chat' }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, composer: false }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1024', record({ ...EPIC_TECHMARINE, tree: { selected: false, chip: 'Techmarine' } }))).toHaveLength(1)
    expect(validateObservations('epic-techmarine-tab-1440', ready('epic-techmarine-tab-1440'))).toHaveLength(4)
  })
})

describe('capture-agent-chat: agent-image-evidence', () => {
  it('passes both thumbnails offering their targets, one request for the capture on DM-1 and the confirming toast', () => {
    expect(validateObservations('agent-image-evidence', evidenceRecord())).toEqual([])
  })

  it('fails a missing button, the capture sent to the epic and no toast', () => {
    expect(validateObservations('agent-image-evidence', evidenceRecord({ chatImages: { thumbs: [], evidence: EVIDENCE_BUTTONS.slice(1), viewer: null } })))
      .toEqual([expect.stringMatching(/^agent-image-evidence: expected the person’s image offers the epic and the DM-1 thread’s capture its ticket; got /)])
    const { ticketId: _dropped, ...toEpic } = EVIDENCE_REQUEST
    expect(validateObservations('agent-image-evidence', evidenceRecord({ evidence: { toast: null, requests: [[toEpic]] } }))).toEqual([
      expect.stringMatching(/^agent-image-evidence: expected the click asks main once for the capture on DM-1; got /),
      'agent-image-evidence: expected a toast confirms with the ticket key; got null'
    ])
  })
})

describe('capture-agent-chat: mail-card', () => {
  it('passes a received then a sent card, headed by callsigns, inert, the received one marked seen once', () => {
    expect(validateObservations('mail-card', mailRecord())).toEqual([])
  })

  it('fails cards out of place, a rendered body element and a second seen mark', () => {
    expect(validateObservations('mail-card', mailRecord({ rows: ['item', 'item', 'mail', 'mail'] }))).toEqual([
      expect.stringContaining('mail-card: expected a received card then a sent card between the person’s message and the reply')
    ])
    expect(validateObservations('mail-card', mailRecord({ cards: [{ ...MAIL.cards[0], markup: true }, MAIL.cards[1]] }))).toEqual([
      expect.stringContaining('mail-card: expected bodies are plain text')
    ])
    expect(validateObservations('mail-card', mailRecord({ seen: [...MAIL.seen, ...MAIL.seen] }))).toEqual([
      expect.stringContaining('mail-card: expected showing the received card marks it seen once')
    ])
  })
})

describe('capture-agent-chat: image-result and agent-image-viewer', () => {
  it('passes the thumbnails under the bubble and the tool card, and the viewer open on the tool image', () => {
    expect(validateObservations('image-result', imageRecord('image-result'))).toEqual([])
    expect(validateObservations('agent-image-viewer', imageRecord('agent-image-viewer'))).toEqual([])
  })

  it('fails a gone image shown as loaded, a non-lazy or wide thumbnail, a stray viewer and an unfocused one', () => {
    const loadedGone = THUMBS.map((thumb, index) => index === 1 ? { ...thumb, name: 'Image from you, 1024x768', loaded: true } : thumb)
    expect(validateObservations('image-result', imageRecord('image-result', loadedGone))).toEqual([
      expect.stringMatching(/^image-result: expected two thumbnails under the person’s bubble, the gone one a placeholder/),
      expect.stringMatching(/^image-result: expected every loaded thumbnail is a lazy dm-chat-image: picture; got /)
    ])
    expect(validateObservations('image-result', imageRecord('image-result', THUMBS.map((thumb) => ({ ...thumb, width: 240 })))))
      .toEqual(['image-result: expected every thumbnail at most 160 px wide; got [240,240,240]'])
    expect(validateObservations('image-result', imageRecord('image-result', THUMBS, VIEWER)))
      .toEqual(['image-result: expected no lightbox open'])
    expect(validateObservations('agent-image-viewer', imageRecord('agent-image-viewer', THUMBS, { ...VIEWER, closeFocused: false })))
      .toEqual([expect.stringMatching(/^agent-image-viewer: expected the lightbox shows the agent’s image loaded from dm-chat-image:, its Close focused; got /)])
  })

  it('counts three thumbnails and no chip, failing a missing thumbnail count or a stray composer chip', () => {
    const counted = (patch) => validateObservations('image-result', { ...imageRecord('image-result'),
      observations: { ...imageRecord('image-result').observations, ...patch } })
    expect(counted({ thumbnails: 2 })).toEqual(['image-result: expected three transcript thumbnails and no composer chip; got [2,0]'])
    expect(counted({ imageChips: 1 })).toEqual(['image-result: expected three transcript thumbnails and no composer chip; got [3,1]'])
    const record = imageRecord('image-result')
    delete record.observations.thumbnails
    expect(validateObservations('image-result', record)).toEqual(['image-result: missing observation thumbnails'])
  })
})

describe('capture-agent-chat: chat-images', () => {
  it('passes four loaded chips above the text, a leading round attach button, an enabled Send and the fifth refused', () => {
    expect(validateObservations('chat-images', imagesRecord())).toEqual([])
  })

  it('fails a broken thumbnail, chips under the text, a missing attach button and a disabled Send', () => {
    expect(validateObservations('chat-images', imagesRecord({ images: { ...IMAGES_COMPOSER.images, loaded: 3 } })))
      .toEqual([expect.stringMatching(/^chat-images: expected one composer holding four loaded image thumbnails, each removable; got /)])
    expect(validateObservations('chat-images', imagesRecord({ images: { ...IMAGES_COMPOSER.images, aboveText: false } })))
      .toEqual(['chat-images: expected the chips sit inside the card above the text area'])
    expect(validateObservations('chat-images', imagesRecord({ attach: null })))
      .toEqual(['chat-images: expected a round "+" attach button leads the row; got null'])
    expect(validateObservations('chat-images', imagesRecord({ sendEnabled: false })))
      .toEqual(['chat-images: expected Send is enabled with the images'])
    expect(validateObservations('chat-images', imagesRecord({ images: { ...IMAGES_COMPOSER.images, alert: null } })))
      .toEqual(['chat-images: expected the fifth image is refused inline; got null'])
  })

  it('counts four chips and no thumbnail, failing a wrong chip count or a stray transcript thumbnail', () => {
    expect(validateObservations('chat-images', imagesRecord({}, { imageChips: 3, thumbnails: 0 })))
      .toEqual(['chat-images: expected four image chips and no transcript thumbnail; got [3,0]'])
    expect(validateObservations('chat-images', imagesRecord({}, { imageChips: 4, thumbnails: 1 })))
      .toEqual(['chat-images: expected four image chips and no transcript thumbnail; got [4,1]'])
  })
})

describe('capture-agent-chat: agent-transcript', () => {
  it('passes a centred column, a right-hand bubble, a plain reply and every Copy in place', () => {
    expect(validateObservations('agent-transcript', transcriptRecord())).toEqual([])
  })

  it('fails a column wider than 760 px, a reply in a bubble and a bubble on the left', () => {
    expect(validateObservations('agent-transcript', transcriptRecord({ columnWidth: 860 })))
      .toEqual([expect.stringMatching(/^agent-transcript: expected a centred reading column at most 760 px wide/),
        expect.stringMatching(/^agent-transcript: expected the reply is plain text across the column/)])
    expect(validateObservations('agent-transcript', transcriptRecord({ reply: { ...TRANSCRIPT.reply, background: 'rgb(33, 27, 24)' } })))
      .toEqual([expect.stringMatching(/^agent-transcript: expected the reply is plain text across the column, with no bubble; got /)])
    expect(validateObservations('agent-transcript', transcriptRecord({ bubble: { ...TRANSCRIPT.bubble, rightGap: 280, leftGap: 0 } })))
      .toEqual([expect.stringMatching(/^agent-transcript: expected the person’s message is a rounded bubble against the column’s right edge/)])
  })

  it('fails a missing action row, a bubble Copy hidden under focus and a code Copy outside the corner', () => {
    expect(validateObservations('agent-transcript', transcriptRecord({ replyActions: [] })))
      .toEqual(['agent-transcript: expected the reply’s action row holds Copy; got []'])
    expect(validateObservations('agent-transcript', transcriptRecord({ bubbleCopy: null })))
      .toEqual(['agent-transcript: expected the bubble’s Copy shows under keyboard focus; got [null,true]'])
    expect(validateObservations('agent-transcript', transcriptRecord({ codeCopyCorner: { top: 40, right: 6 } })))
      .toEqual(['agent-transcript: expected the code block’s Copy sits in its top-right corner; got ["Copy",{"top":40,"right":6}]'])
  })

  it('counts three Copy buttons and fails any other count', () => {
    expect(validateObservations('agent-transcript', transcriptRecord({}, 2)))
      .toEqual(['agent-transcript: expected three Copy buttons: the bubble’s, the reply’s and the code block’s; got 2'])
    expect(validateObservations('agent-transcript', transcriptRecord({}, 4))).toHaveLength(1)
  })
})

describe('capture-agent-chat: agent-worked-for', () => {
  it('passes a folded turn followed by its reply and an opened turn listing its tool cards in order', () => {
    expect(validateObservations('agent-worked-for', workedForRecord())).toEqual([])
  })

  it('fails both turns open, a folded row without its reply, and tool cards out of order or outside the opened turn', () => {
    expect(validateObservations('agent-worked-for', workedForRecord({ toggles: [['Worked for 28m 51s', true], ['Worked for 4m 05s', true]] })))
      .toEqual(['agent-worked-for: expected a folded “Worked for 28m 51s” turn, then an opened “Worked for 4m 05s” turn; got '
        + '[["Worked for 28m 51s",true],["Worked for 4m 05s",true]]'])
    expect(validateObservations('agent-worked-for', workedForRecord({ afterFolded: null })))
      .toEqual(['agent-worked-for: expected the folded row is followed by its final reply; got null'])
    expect(validateObservations('agent-worked-for', workedForRecord({ openedTools: ['Tool call: Bash', 'Tool call: Read', 'Tool call: Edit'] })))
      .toEqual([expect.stringMatching(/^agent-worked-for: expected the opened turn lists its tool cards in order/)])
    expect(validateObservations('agent-worked-for', workedForRecord({ toolsOutside: 3 })))
      .toEqual([expect.stringMatching(/^agent-worked-for: expected the opened turn lists its tool cards in order, and no tool card shows outside it; got /)])
  })

  it('reads the Worked for rows’ text and fails other text', () => {
    expect(validateObservations('agent-worked-for', workedForRecord({}, ['Worked for 28m 51s'])))
      .toEqual(['agent-worked-for: expected the Worked for rows read 28m 51s then 4m 05s; got ["Worked for 28m 51s"]'])
  })
})

describe('capture-agent-chat: agent-composer at 1024 and 1440 px', () => {
  const composer = (patch, state) => composerRecord(COMPOSERS.map((card, index) => ({ ...card, ...patch(index) })), state)

  it('passes the idle and busy glass composers at both widths', () => {
    expect(validateObservations('agent-composer-1024', composer(() => ({}), 'agent-composer-1024'))).toEqual([])
    expect(validateObservations('agent-composer-1440', composer(() => ({})))).toEqual([])
  })

  it('fails a busy composer that still shows Send, a square Send and a round Stop', () => {
    expect(validateObservations('agent-composer-1440', composer((index) => index === 1 ? { send: COMPOSERS[0].send } : {})))
      .toEqual(['agent-composer-1440: expected two composers: the idle one with Send and no Stop, the busy one with Stop and no Send; got ["send","both"]'])
    expect(validateObservations('agent-composer-1440', composer((index) => index === 0
      ? { send: { ...COMPOSERS[0].send, radius: '8px' } }
      : { stop: { ...COMPOSERS[1].stop, radius: '50%' } })))
      .toEqual([expect.stringMatching(/^agent-composer-1440: expected a round 32 px Send and a square 32 px Stop; got /)])
  })

  it('fails a card rounded under 16 px, a missing queue chip and a draft that grew or shrank the text area', () => {
    expect(validateObservations('agent-composer-1440', composer(() => ({ radius: '8px' }))))
      .toEqual([expect.stringMatching(/^agent-composer-1440: expected each composer is a frosted glass card rounded 16 px or more/)])
    expect(validateObservations('agent-composer-1440', composer(() => ({ chips: ['Magos · Skitarii', 'dark-mechanicus'] }))))
      .toEqual([expect.stringMatching(/^agent-composer-1440: expected both composers chip the agent, the context and 2 queued/)])
    expect(validateObservations('agent-composer-1440', composer((index) => ({ lines: index === 0 ? 2 : 1 }))))
      .toEqual([expect.stringMatching(/^agent-composer-1440: expected both text areas keep the person’s fixed three-line height \(DM-1250\).*; got \[2,1\]$/)])
  })

  it('fails a composer missing an edge handle', () => {
    expect(validateObservations('agent-composer-1024', composer((index) => index === 1 ? { resizeHandles: [COMPOSER_HANDLES[0]] } : {}, 'agent-composer-1024')))
      .toEqual([expect.stringMatching(/^agent-composer-1024: expected each composer has its two edge handles.*; got \[\["Resize message height","Resize message width"\],\["Resize message height"\]\]$/)])
  })

  it('reads the idle and busy heights and fails a draft that resized the card or a missing one', () => {
    expect(validateObservations('agent-composer-1024', composerRecord(COMPOSERS, 'agent-composer-1024', { idle: 166, busy: 142 })))
      .toEqual(['agent-composer-1024: expected the idle and busy composers stand the same height: a draft never resizes the card; got {"idle":166,"busy":142}'])
    expect(validateObservations('agent-composer-1440', composerRecord(COMPOSERS, 'agent-composer-1440', { idle: 142, busy: null })))
      .toEqual(['agent-composer-1440: expected the idle and busy composers stand the same height: a draft never resizes the card; got {"idle":142,"busy":null}'])
  })

  it('judges each width’s capture at its own window size', () => {
    const records = passing()
    records['agent-composer-1024'] = { ...records['agent-composer-1024'], viewport: { ...DEFAULT_VIEWPORT } }
    expect(runFailures(records)).toEqual(['agent-composer-1024: the page viewport was 1280x800, not 1024x768'])
  })
})

describe('capture-agent-chat: observation validator', () => {
  it('passes a complete capture of every state', () => {
    expect(runFailures(passing())).toEqual([])
  })

  it('fails a state whose data-ready never appeared, with the reason', () => {
    expect(validateObservations('graph', { state: 'graph', ready: false, error: 'no observations within 15000 ms' }))
      .toEqual(['graph: #observations[data-ready="1"] never appeared (no observations within 15000 ms)'])
  })

  it('fails a missing observation field', () => {
    const record = passing()['agent-tool']
    delete record.observations.treeRows
    expect(validateObservations('agent-tool', record)).toEqual(['agent-tool: missing observation treeRows'])
  })

  it('fails on page errors', () => {
    expect(validateObservations('graph', ready('graph', { planGraph: true, agentChatRegion: false, errors: ['boom'] })))
      .toEqual(['graph: page error: boom'])
  })

  it('fails a state that Electron never reported', () => {
    const records = passing()
    delete records['agent-needs-you']
    expect(runFailures(records)).toEqual(['agent-needs-you: Electron reported nothing for this state'])
  })

  it('fails a wrong view order, a non-bold Agent label and leftover plan nodes', () => {
    expect(validateObservations('agent-streaming', ready('agent-streaming', { viewButtons: ['Graph', 'Agent'] })))
      .toEqual(['agent-streaming: expected the View buttons are Agent, Graph, List, Scorecard in order'])
    expect(validateObservations('agent-streaming', ready('agent-streaming', { agentFontWeight: '400' })))
      .toEqual(['agent-streaming: expected a bold Agent label'])
    expect(validateObservations('agent-streaming', ready('agent-streaming', { planList: true })))
      .toEqual(['agent-streaming: expected no plan graph, list or scorecard node'])
  })

  it('fails a breadcrumb that wraps, sits off the View row or spills, and a long name that does not truncate', () => {
    const header = (patch) => ready('agent-streaming', { header: { ...HEADER, ...patch } })
    const expected = ['agent-streaming: expected a one-line breadcrumb beside the View group, the heading holding its content, both names titled']
    expect(validateObservations('agent-streaming', header({ crumbOneLine: false }))).toEqual(expected)
    expect(validateObservations('agent-streaming', header({ besideView: false }))).toEqual(expected)
    expect(validateObservations('agent-streaming', header({ contained: false }))).toEqual(expected)
    expect(validateObservations('agent-streaming', header({ crumbTitle: '' }))).toEqual(expected)
    expect(validateObservations('header-long', ready('header-long', { planGraph: true, agentChatRegion: false })))
      .toEqual(['header-long: expected the long breadcrumb and title truncate'])
  })
})

describe('capture-agent-chat: agent-tree levels', () => {
  it('fails agent-tree when Acolyte:DM-1 sits at the wrong level, naming where the capture placed it', () => {
    const shallow = TREE.map((entry) => entry.name === 'Acolyte:DM-1' ? { ...entry, level: 2 } : entry)
    expect(validateObservations('agent-tree', ready('agent-tree', { treeRows: shallow, finishedExpandedAtStart: false })))
      .toEqual(['agent-tree: expected Acolyte:DM-1 at level 3 under Finished 1; got level 2 under Magos'])
  })

  it('fails agent-tree when a node keeps its level but moves under another parent, or is missing', () => {
    const moved = [TREE[0], TREE[1], TREE[3], TREE[2], TREE[4], TREE[5]]
    expect(validateObservations('agent-tree', ready('agent-tree', { treeRows: moved, finishedExpandedAtStart: false })))
      .toEqual(['agent-tree: expected Inquisitor:DM-2 at level 3 under Acolyte:DM-2; got level 3 under Servitor-1'])
    expect(validateObservations('agent-tree', ready('agent-tree', { treeRows: TREE.slice(0, 5), finishedExpandedAtStart: false })))
      .toEqual(['agent-tree: expected Acolyte:DM-1 at level 3 under Finished 1; got no such row'])
  })

  it('fails agent-tree unless the Finished group was collapsed before the state expanded it', () => {
    for (const finishedExpandedAtStart of [true, null]) {
      expect(validateObservations('agent-tree', ready('agent-tree', { treeRows: TREE, finishedExpandedAtStart })))
        .toEqual(['agent-tree: expected the Finished 1 group is collapsed by default'])
    }
  })
})

describe('capture-agent-chat: landing observations', () => {
  it('fails a landing whose rail stayed collapsed, whose ticket panel stayed open or whose agent is not shown', () => {
    const records = passing()
    expect(validateObservations('landing-notification', { ...records['landing-notification'],
      observations: { ...records['landing-notification'].observations, railWidth: 40, treeRows: [] } }))
      .toEqual(['landing-notification: expected railWidth is 280±1 with no Expand click', 'landing-notification: expected Acolyte:DM-2 is selected'])
    const activity = records['landing-activity'].observations
    expect(validateObservations('landing-activity', { ...records['landing-activity'], observations: { ...activity, ticketPanel: true } }))
      .toEqual(['landing-activity: expected no ticket panel over the rail'])
    const hidden = TREE.filter((entry) => entry.name !== 'Acolyte:DM-1')
    expect(validateObservations('landing-activity', { ...records['landing-activity'], observations: { ...activity, treeRows: hidden } }))
      .toEqual(['landing-activity: expected Acolyte:DM-1 is selected inside the opened Finished 1 group; got no such row'])
  })
})

describe('capture-agent-chat: per-state observations', () => {
  it('fails agent-tree unless the rail is 280±1 wide and rail-collapsed unless it is 40±1', () => {
    const records = passing()
    expect(validateObservations('agent-tree', { ...records['agent-tree'], observations: { ...records['agent-tree'].observations, railWidth: 281 } })).toEqual([])
    expect(validateObservations('agent-tree', { ...records['agent-tree'], observations: { ...records['agent-tree'].observations, railWidth: 240 } }))
      .toEqual(['agent-tree: expected railWidth is 280±1'])
    expect(validateObservations('rail-collapsed', ready('rail-collapsed', { railWidth: 280 }))).toEqual(['rail-collapsed: expected railWidth is 40±1'])
  })

  it('fails agent-tool unless the tree lists the subagent Acolyte:DM-785, not just any second row', () => {
    expect(validateObservations('agent-tool', ready('agent-tool', { treeRows: [row('Magos', true), row('Finished 1')] })))
      .toEqual(['agent-tool: expected the tree lists Magos and the subagent Acolyte:DM-785'])
  })

  it('fails chat-rail-legacy when the legacy helper repeats a stamped Servitor callsign', () => {
    const base = { viewButtons: [], agentFontWeight: null, agentChatRegion: false }
    expect(validateObservations('chat-rail-legacy', ready('chat-rail-legacy', {
      ...base, treeRows: [row('Magos'), row('Servitor-1', true), row('Servitor-1')]
    }))).toEqual(['chat-rail-legacy: expected the legacy and stamped helpers are Servitor-2 (selected) and Servitor-1, each named once'])
  })

  it('fails agent-legacy-thread when the nested legacy helper repeats a stamped Servitor callsign', () => {
    expect(validateObservations('agent-legacy-thread', ready('agent-legacy-thread', {
      treeRows: [row('Magos'), row('Servitor-2', true), row('Servitor-1', false, 3), row('Servitor-1')]
    }))).toEqual([
      'agent-legacy-thread: expected the legacy parent Servitor-2 is selected beside its nested Servitor-3 and the stamped Servitor-1, each named once'
    ])
  })

  it('fails any agent state whose rail is not right of the stage', () => {
    expect(validateObservations('agent-worker', ready('agent-worker', { railRightOfStage: false, treeRows: [row('Acolyte:DM-2', true)] })))
      .toEqual(['agent-worker: expected the rail right of the stage'])
  })

  it('requires the to-do list to scroll with the active row visible and the busy activity line', () => {
    const todos = passing()['agent-todos'].observations
    expect(validateObservations('agent-todos', ready('agent-todos', { ...todos, todoListScrolls: false })))
      .toEqual(['agent-todos: expected the task list scrolls'])
    expect(validateObservations('agent-todos', ready('agent-todos', { ...todos, activeRowVisible: false })))
      .toEqual(['agent-todos: expected the active row is inside the list'])
    expect(validateObservations('agent-todos', ready('agent-todos', { ...todos, activityLine: null })))
      .toEqual(['agent-todos: expected the activity line reads Working … · Bash'])
  })

  it('requires the stalled line, the Changes header, the named card, the needs-you count and the settings names', () => {
    expect(validateObservations('agent-stalled', ready('agent-stalled'))).toEqual(['agent-stalled: expected the activity line reads No activity for 31s'])
    expect(validateObservations('agent-changes', ready('agent-changes'))).toEqual(['agent-changes: expected the Changes header lists 2 files'])
    expect(validateObservations('agent-approval-named', ready('agent-approval-named'))).toHaveLength(2)
    expect(validateObservations('agent-needs-you', ready('agent-needs-you', { needsYouHeader: '1 needs you', badgedRows: 1 }))).toHaveLength(2)
    const settings = passing()['settings-notifications']
    expect(validateObservations('settings-notifications', { ...settings, observations: { ...settings.observations, settingsControls: ['Save', ''] } }))
      .toEqual(['settings-notifications: expected the controls have accessible names'])
  })
})

const withGlass = (record, patch) => ({ ...record, glass: { ...record.glass, ...patch } })
/** A glass state's problems with its passing record's glass (and other fields) patched. */
const chatGlass = (state, patch = {}, extra = {}) => validateObservations(state, ready(state, { ...withGlass(CHAT_GLASS, patch), ...extra }))
const epicGlass = (state, patch = {}, extra = {}) => validateObservations(state, ready(state, {
  cardHeading: 'Acolyte:DM-442 wants to run a command', cardRequest: 'command: "npm test"', agentTabs: AGENT_TABS, glass: { ...GLASS, ...patch }, dockedCard: DOCKED_APPROVAL, ...extra
}))
const solidGlass = (patch = {}) => validateObservations('agent-glass-solid', ready('agent-glass-solid', withGlass(SOLID_GLASS, patch)))

describe('capture-agent-chat: folder chat glass states', () => {
  it('takes the folder and epic glass at 1024x768 and 1440x900, and agent-glass-solid alone under reduced transparency', () => {
    expect(viewportOf('agent-glass-1024')).toEqual({ width: 1024, height: 768 })
    expect(viewportOf('epic-agent-glass-1440')).toEqual({ width: 1440, height: 900 })
    expect(mediaOf('agent-glass-solid')).toEqual([{ name: 'prefers-reduced-transparency', value: 'reduce' }])
    expect(STATES.filter((state) => mediaOf(state).some((feature) => feature.value === 'reduce')))
      .toEqual(['agent-glass-solid', 'antics-still-1024', 'antics-still-1440'])
    expect(mediaOf('antics-still-1440')).toEqual([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    // Every running Antics state ignores the host's own reduced-motion setting; a state without a stage emulates nothing.
    for (const state of ['antics-folder-1024', 'antics-floor-anchor-epic-1440', 'epic-agent-dialog-1024']) {
      expect(mediaOf(state)).toEqual([{ name: 'prefers-reduced-motion', value: 'no-preference' }])
    }
    expect(mediaOf('agent-transcript')).toEqual([])
  })

  it('passes a frosted header, rail and transcript pane over the Antics scene in the folder chat and the epic Agent tab', () => {
    for (const state of ['agent-glass-1024', 'agent-glass-1440']) expect(chatGlass(state)).toEqual([])
    for (const state of ['epic-agent-glass', 'epic-agent-glass-1024', 'epic-agent-glass-1440']) expect(epicGlass(state)).toEqual([])
    expect(solidGlass()).toEqual([])
  })

  it('fails a glass state for a missing scene backdrop, reduced transparency, a closed rail, or a pane that is solid, too opaque or reports no alpha', () => {
    expect(chatGlass('agent-glass-1024', { backdrop: 'none' })).toEqual(['agent-glass-1024: expected the Antics stage paints the scene backdrop behind the panes; got none'])
    expect(chatGlass('agent-glass-1024', { reducedTransparency: true })).toEqual(['agent-glass-1024: expected transparency is not reduced; got true'])
    expect(chatGlass('agent-glass-1440', {}, { railWidth: null, railRightOfStage: null }))
      .toEqual(['agent-glass-1440: expected the rail is open at 280 px right of the chat; got [null,null]'])
    expect(chatGlass('agent-glass-1440', { header: PANEL })).toEqual([
      'agent-glass-1440: expected the chat header is frosted glass (a blur, alpha 0.72 or less) and reports its alpha; got {"background":"rgb(40, 33, 29)","alpha":1,"backdropFilter":"none"}'
    ])
    expect(chatGlass('agent-glass-1440', { transcript: { ...GLASS.transcript, background: 'rgba(21, 18, 17, 0.9)', alpha: 0.9 } }))
      .toEqual([expect.stringMatching(/^agent-glass-1440: expected the transcript pane is frosted glass/)])
    expect(chatGlass('agent-glass-1024', { rail: { ...FROSTED, alpha: null } }))
      .toEqual([expect.stringMatching(/^agent-glass-1024: expected the agent rail is frosted glass/)])
    expect(validateObservations('agent-glass-1024', ready('agent-glass-1024'))).toHaveLength(5)
  })
})

describe('capture-agent-chat: epic and reduced-transparency glass states', () => {
  it('fails the epic glass unless the Magos tab is selected and joined to the header and the docked card is frosted', () => {
    const [magos, planner] = AGENT_TABS.tabs
    const tabs = (patch) => epicGlass('epic-agent-glass-1024', {}, { agentTabs: { ...AGENT_TABS, ...patch } })
    expect(tabs({ activeJoined: false })).toEqual([expect.stringMatching(/^epic-agent-glass-1024: expected the Magos tab is selected and joined to the glass header/)])
    expect(tabs({ tabs: [{ ...magos, name: 'Magos, working' }, planner] })).toEqual([])
    expect(tabs({ tabs: [{ ...magos, selected: false }, { ...planner, selected: true }] })).toHaveLength(1)
    expect(epicGlass('epic-agent-glass-1440', { card: PANEL })).toEqual([expect.stringMatching(/^epic-agent-glass-1440: expected the docked approval card is frosted glass/)])
    expect(epicGlass('epic-agent-glass-1440', { transcript: PANEL })).toHaveLength(1)
    expect(validateObservations('epic-agent-glass-1440', ready('epic-agent-glass-1440'))).toHaveLength(9)
  })

  it('fails the epic glass when the transcript beside its approval card drops under 44 px or an answer button leaves the view', () => {
    const card = (patch) => epicGlass('epic-agent-glass', {}, { dockedCard: { ...DOCKED_APPROVAL, ...patch } })
    expect([TRANSCRIPT_MIN_PX, APPROVAL_TRANSCRIPT_MIN_PX]).toEqual([128, 44])
    expect(card({ transcriptHeight: 44 })).toEqual([])
    expect(card({ transcriptHeight: 43 })).toEqual([expect.stringMatching(/^epic-agent-glass: expected the transcript keeps at least its minimum beside the docked card; got \{/)])
    // The pane must declare the approval card's own minimum: one still declaring the other cards' fails even with 140 px shown.
    expect(card({ transcriptMin: 128, transcriptHeight: 140 })).toHaveLength(1)
    expect(card({ submitInView: false })).toEqual([expect.stringMatching(/^epic-agent-glass: expected Submit in view/)])
    expect(epicGlass('epic-agent-glass-1024', {}, { dockedCard: null })).toHaveLength(2)
  })

  it('requires agent-glass-solid to match reduced transparency with every pane opaque and unblurred', () => {
    expect(solidGlass({ reducedTransparency: false })).toEqual(['agent-glass-solid: expected the page matches reduced transparency; got false'])
    expect(solidGlass({ header: FROSTED })).toEqual([
      'agent-glass-solid: expected the chat header is a solid panel (alpha 1, no backdrop filter) and reports its alpha; got {"background":"rgba(33, 27, 24, 0.7)","alpha":0.7,"backdropFilter":"blur(16px) saturate(1.2)"}'
    ])
    expect(solidGlass({ transcript: { ...PANEL, backdropFilter: 'blur(16px) saturate(1.2)' } }))
      .toEqual([expect.stringMatching(/^agent-glass-solid: expected the transcript pane is a solid panel/)])
    expect(solidGlass({ rail: { ...PANEL, alpha: null } })).toEqual([expect.stringMatching(/^agent-glass-solid: expected the agent rail is a solid panel/)])
    expect(validateObservations('agent-glass-solid', ready('agent-glass-solid'))).toHaveLength(4)
  })
})

describe('capture-agent-chat: agent-role-picker observations at 1024 and 1440 px', () => {
  const picker = (cards, state = 'agent-role-picker-1440') => validateObservations(state, ready(state, { ...STANDALONE, ...picked(cards) }))

  it('passes two glass cards, Magos checked, each with its own labelled art of 96 px or more and nothing clipped', () => {
    expect(picker(ROLE_CARDS)).toEqual([])
    expect(picker(ROLE_CARDS, 'agent-role-picker-1024')).toEqual([])
    expect(picker(ROLE_CARDS.map((card) => ({ ...card, artWidth: 96, artHeight: 96 })))).toEqual([])
  })

  it('fails a wrong check order, missing or shared or small art, a solid card and clipped text', () => {
    const [magos, lex] = ROLE_CARDS
    expect(picker([{ ...magos, checked: false, borderColor: GLASS_EDGE }, { ...lex, checked: true, borderColor: RING }])).toEqual([
      'agent-role-picker-1440: expected the radios are Magos (checked) then Lexmechanic; got [["Magos",false],["Lexmechanic",true]]'
    ])
    expect(picker([magos, { ...lex, art: magos.art }])).toHaveLength(1)
    expect(picker([magos, { ...lex, art: null }])).toHaveLength(1)
    expect(picker([magos, { ...lex, artWidth: 80 }])).toHaveLength(1)
    expect(picker([magos, { ...lex, background: 'rgb(40, 33, 29)', backdropFilter: 'none' }])).toEqual(['agent-role-picker-1440: expected both cards are frosted glass'])
    expect(picker([magos, { ...lex, clipped: true }], 'agent-role-picker-1024'))
      .toEqual(['agent-role-picker-1024: expected no card clips its text or leaves the window'])
    expect(validateObservations('agent-role-picker-1440', ready('agent-role-picker-1440', STANDALONE))).toHaveLength(6)
  })

  it('fails a checked card drawn without the selection-colour border, and a ring on an unchecked card (DM-1188)', () => {
    const [magos, lex] = ROLE_CARDS
    const ring = 'agent-role-picker-1440: expected the checked enabled card alone has a border in the selection colour; got '
    expect(picker([{ ...magos, borderColor: GLASS_EDGE }, lex]))
      .toEqual([`${ring}[["Magos",true,null,"${GLASS_EDGE}"],["Lexmechanic",false,null,"${GLASS_EDGE}"]]`])
    expect(picker([magos, { ...lex, borderColor: RING }])).toEqual([`${ring}[["Magos",true,null,"${RING}"],["Lexmechanic",false,null,"${RING}"]]`])
  })

  it('reads the role card names and fails missing or reordered ones', () => {
    const record = (roleNames) => ready('agent-role-picker-1024', { ...STANDALONE, rolePicker: { cards: ROLE_CARDS }, roleNames })
    expect(validateObservations('agent-role-picker-1024', record(ROLE_NAMES))).toEqual([])
    expect(validateObservations('agent-role-picker-1024', record([...ROLE_NAMES].reverse())))
      .toEqual(['agent-role-picker-1024: expected the role names read Magos then Lexmechanic; got ["Lexmechanic","Magos"]'])
  })
})

describe('capture-agent-chat: epic Agent tab pickers', () => {
  const epicPicker = (state, cards) => validateObservations(state, ready(state, { railWidth: null, railRightOfStage: null, ...picked(cards) }))

  it('passes the empty Agent tab’s enabled cards and the active run’s disabled Magos', () => {
    expect(epicPicker('epic-agent-picker', ROLE_CARDS)).toEqual([])
    expect(epicPicker('agent-empty', ACTIVE_RUN_CARDS)).toEqual([])
  })

  it('fails a disabled Magos on the empty tab, a missing reason with a run, no cards and clipped text', () => {
    expect(epicPicker('epic-agent-picker', ACTIVE_RUN_CARDS)).toEqual([
      'epic-agent-picker: expected the empty Agent tab’s radios are Magos (checked) then Lexmechanic, both enabled; '
        + 'got [["Magos",false,"A run is active; its Magos is in the list"],["Lexmechanic",true,null]]'
    ])
    expect(epicPicker('agent-empty', ROLE_CARDS)).toHaveLength(1)
    expect(epicPicker('epic-agent-picker', [])).toHaveLength(6)
    expect(epicPicker('agent-empty', [{ ...ACTIVE_RUN_CARDS[0], borderColor: RING }, ACTIVE_RUN_CARDS[1]]))
      .toEqual([expect.stringMatching(/^agent-empty: expected the checked enabled card alone has a border in the selection colour; got /)])
    expect(epicPicker('epic-agent-picker', [ROLE_CARDS[0], { ...ROLE_CARDS[1], clipped: true }]))
      .toEqual(['epic-agent-picker: expected no card clips its text or leaves the window'])
  })
})

describe('capture-agent-chat: new-chat-picker observations', () => {
  const dialog = (patch) => validateObservations('new-chat-picker',
    ready('new-chat-picker', { ...STANDALONE, ...picked(ROLE_CARDS), newChat: NEW_CHAT, ...patch }))

  it('passes the New chat dialog with both role cards above the prompt', () => {
    expect(dialog({})).toEqual([])
  })

  it('fails a picker below the prompt, a scrolling dialog, a missing dialog and the role picker checks', () => {
    expect(dialog({ newChat: { ...NEW_CHAT, pickerAbovePrompt: false } })).toEqual([
      'new-chat-picker: expected the Start a new chat dialog shows the role picker above the First prompt field; '
        + 'got {"title":"Start a new chat","pickerAbovePrompt":false,"scrolls":false}'
    ])
    expect(dialog({ newChat: { ...NEW_CHAT, scrolls: true } })).toEqual(['new-chat-picker: expected the dialog shows Start without scrolling'])
    expect(dialog({ newChat: null })).toHaveLength(2)
    expect(dialog({ rolePicker: { cards: [{ ...ROLE_CARDS[0], clipped: true }, ROLE_CARDS[1]] } })).toEqual([
      'new-chat-picker: expected no card clips its text or leaves the window'
    ])
  })
})

describe('capture-agent-chat: question-multi observations', () => {
  const question = (patch, checkedCount = 2, card = {}) => validateObservations('question-multi',
    ready('question-multi', { questionCard: { ...QUESTION, ...patch }, dockedCard: { ...DOCKED_MULTI, ...card }, checkedCount }))

  it('passes one question with Lint and Unit tests checked, 2 selected and Submit enabled', () => {
    expect(question({})).toEqual([])
  })

  it('fails a step counter, another selection, a wrong count, a disabled Submit and no card', () => {
    expect(question({ progress: 'Question 1 of 2' })).toEqual([expect.stringMatching(/^question-multi: expected a docked multi-select question with its legend and no step counter/)])
    expect(question({ checked: ['Lint'] })).toEqual([expect.stringMatching(/^question-multi: expected Lint and Unit tests checked/)])
    expect(question({ count: '1 selected' })).toHaveLength(1)
    expect(question({ submitEnabled: false })).toEqual([expect.stringMatching(/^question-multi: expected an enabled Submit/)])
    expect(validateObservations('question-multi', ready('question-multi'))).toHaveLength(8)
  })

  it('fails a checked option scrolled out of view, Submit out of view and a transcript squeezed below its minimum', () => {
    expect(question({ checkedInView: ['Lint'] })).toEqual([expect.stringMatching(/^question-multi: expected both checked options in view/)])
    expect(question({}, 2, { submitInView: false })).toEqual([expect.stringMatching(/^question-multi: expected Submit in view/)])
    expect(question({}, 2, { transcriptHeight: 96 })).toEqual([expect.stringMatching(/^question-multi: expected the transcript keeps at least its minimum/)])
    expect(question({}, 2, { transcriptMin: null })).toHaveLength(1)
  })

  it('in a window under 800 px tall takes Lint in view with the list scrolling to Unit tests, and still the transcript minimum and Submit', () => {
    const short = { viewport: { width: 1024, height: 768 } }
    expect(question({ checkedInView: ['Lint'] }, 2, short)).toEqual([])
    expect(question({}, 2, short)).toEqual([])
    expect(question({ choicesScroll: false }, 2, short)).toEqual([])
    expect(question({ checkedInView: [] }, 2, short)).toEqual([expect.stringMatching(/^question-multi: expected both checked options in view/)])
    expect(question({ checkedInView: ['Lint'], choicesScroll: false }, 2, short)).toHaveLength(1)
    expect(question({}, 2, { ...short, transcriptHeight: 120 })).toEqual([expect.stringMatching(/^question-multi: expected the transcript keeps at least its minimum/)])
    expect(question({}, 2, { ...short, submitInView: false })).toEqual([expect.stringMatching(/^question-multi: expected Submit in view/)])
  })

  it('reads the checked count and fails any other', () => {
    expect(question({}, 1)).toEqual(['question-multi: expected two options checked; got 1'])
    expect(question({}, null)).toEqual(['question-multi: expected two options checked; got null'])
  })

  it('fails options that are not a checklist: option cards, rows side by side, a row border or fill, a hidden checkbox', () => {
    const layout = /^question-multi: expected the options as a checklist/
    for (const patch of [{ layout: 'other' }, { stacked: false }, { rowBorder: 1 }, { rowBackgrounds: ['rgba(214, 155, 74, 0.14)'] }, { boxesVisible: false }, { rows: 0 }]) {
      expect(question({ checklists: [{ ...QUESTION.checklists[0], ...patch }] }), JSON.stringify(patch)).toEqual([expect.stringMatching(layout)])
    }
    expect(question({ checklists: [] })).toEqual([expect.stringMatching(layout)])
  })
})

describe('capture-agent-chat: question-checklist-long observations', () => {
  const long = (patch, state = 'question-checklist-long-1024') => validateObservations(state,
    ready(state, { questionCard: { ...LONG_QUESTION, ...patch }, checkedCount: 0 }))

  it('passes nine checklist lines and Other scrolling inside the card with Submit in view, at both widths', () => {
    expect(long({})).toEqual([])
    expect(long({}, 'question-checklist-long-1440')).toEqual([])
  })

  it('fails fewer lines, Other not last, a selection, lines that are not a checklist, a list that does not scroll and Submit out of view', () => {
    expect(long({ checkboxes: 8 })).toEqual([expect.stringMatching(/^question-checklist-long-1024: expected a docked multi-select question of nine checklist lines/)])
    expect(long({ otherLast: false })).toHaveLength(1)
    expect(long({ checked: ['Lint'], count: '1 selected', submitEnabled: true })).toHaveLength(1)
    expect(long({ checklists: [{ ...LONG_QUESTION.checklists[0], rowBorder: 1 }] })).toEqual([expect.stringMatching(/^question-checklist-long-1024: expected the nine lines as a checklist/)])
    expect(long({ checklists: [{ ...LONG_QUESTION.checklists[0], rows: 4 }] })).toHaveLength(1)
    expect(long({ choicesScroll: false })).toEqual(['question-checklist-long-1024: expected the lines scroll inside the card; got false'])
    expect(long({ submitInView: false })).toEqual([expect.stringMatching(/^question-checklist-long-1024: expected Submit in view/)])
    expect(long({ transcriptHeight: 42 })).toHaveLength(1)
    expect(validateObservations('question-checklist-long-1024', ready('question-checklist-long-1024'))).toHaveLength(5)
  })
})

describe('capture-agent-chat: question-form observations', () => {
  const form = (patch, state = 'question-form-1440') => validateObservations(state,
    ready(state, { formCard: { ...(state.endsWith('-1024') ? FORM_1024 : FORM), ...patch } }))

  it('passes one card with every question, the defaults checked and one enabled Submit, at both widths', () => {
    expect(form({})).toEqual([])
    expect(form({}, 'question-form-1024')).toEqual([])
  })

  it('fails a second card, plain glass, a missing question, a wrong control and an unchecked default', () => {
    expect(form({ cards: 2 })).toEqual([expect.stringMatching(/^question-form-1440: expected one docked glass-strong card/)])
    expect(form({ glassStrong: false })).toHaveLength(1)
    expect(form({ legends: FORM.legends.slice(0, 2) })).toEqual([expect.stringMatching(/^question-form-1440: expected every question at once/)])
    expect(form({ kinds: ['checkbox', 'checkbox', 'text'] })).toHaveLength(1)
    expect(form({ checked: [['SQLite'], ['US'], []] })).toEqual([expect.stringMatching(/^question-form-1440: expected the defaults checked/)])
  })

  it('fails a second Submit, a disabled one, a short count, Submit out of view and a squeezed transcript', () => {
    expect(form({ submits: 2, submitEnabled: null })).toEqual([expect.stringMatching(/^question-form-1440: expected one enabled Submit/)])
    expect(form({ submitEnabled: false })).toHaveLength(1)
    expect(form({ count: '2 of 3 answered' })).toHaveLength(1)
    expect(form({ submitInView: false })).toEqual([expect.stringMatching(/^question-form-1440: expected Submit in view/)])
    expect(form({ transcriptHeight: 42 })).toEqual([expect.stringMatching(/^question-form-1440: expected the transcript keeps at least its declared minimum/)])
    expect(validateObservations('question-form-1440', ready('question-form-1440'))).toHaveLength(9)
  })

  it('fails at 1440 a hidden choice question or a default out of view; at 1024 a form that neither scrolls nor shows the first defaults', () => {
    const view = /^question-form-\d+: expected at 1440 the checkbox and radio questions and every checked default in view/
    expect(form({ legendsInView: FORM.legends.slice(0, 1) })).toEqual([expect.stringMatching(view)])
    expect(form({ checkedInView: ['SQLite', 'Postgres'] })).toEqual([expect.stringMatching(view)])
    // The stacked radios may push the last question below the fold of the scrolling fields.
    expect(form({ legendsInView: FORM.legends.slice(0, 2), fieldsScroll: true, lastTextAfterScroll: FORM_1024.lastTextAfterScroll })).toEqual([])
    expect(form({ fieldsScroll: false }, 'question-form-1024')).toEqual([expect.stringMatching(view)])
    expect(form({ checkedInView: ['SQLite'] }, 'question-form-1024')).toEqual([expect.stringMatching(view)])
    expect(form({ legendsInView: [] }, 'question-form-1024')).toEqual([expect.stringMatching(view)])
  })

  it('fails a checkbox group that is not a list and a radio group drawn as option cards', () => {
    const layout = /^question-form-1440: expected the checkbox and radio groups as lists/
    expect(form({ checklists: [{ ...FORM.checklists[0], stacked: false }] })).toEqual([expect.stringMatching(layout)])
    expect(form({ checklists: [{ ...FORM.checklists[0], rowBackgrounds: ['rgba(214, 155, 74, 0.14)'] }] })).toEqual([expect.stringMatching(layout)])
    expect(form({ checklists: [] })).toEqual([expect.stringMatching(layout)])
    expect(form({ radioLists: [{ ...FORM.radioLists[0], layout: 'other', stacked: false, rowBorder: 1 }] })).toEqual([expect.stringMatching(layout)])
  })
})

describe('capture-agent-chat: question-form last text question', () => {
  const form = (patch, state = 'question-form-1440') => validateObservations(state,
    ready(state, { formCard: { ...(state.endsWith('-1024') ? FORM_1024 : FORM), ...patch } }))

  it('fails a last text question that stays out of reach once the fields are scrolled, or cannot be answered', () => {
    const reach = /^question-form-\d+: expected the last \(text\) question reachable and answerable/
    const scrolled = FORM_1024.lastTextAfterScroll
    expect(form({ lastTextAfterScroll: { ...scrolled, scrolled: false } }, 'question-form-1024')).toEqual([expect.stringMatching(reach)])
    expect(form({ lastTextAfterScroll: { ...scrolled, inside: false } }, 'question-form-1024')).toEqual([expect.stringMatching(reach)])
    expect(form({ lastTextAfterScroll: { ...scrolled, enabled: false } }, 'question-form-1024')).toEqual([expect.stringMatching(reach)])
    expect(form({ lastTextAfterScroll: { ...scrolled, takesFocus: false } }, 'question-form-1024')).toEqual([expect.stringMatching(reach)])
    expect(form({ lastTextAfterScroll: null })).toEqual([expect.stringMatching(reach)])
    // Fields that need no scroll still prove the box in view and usable.
    expect(form({ lastTextAfterScroll: { ...FORM.lastTextAfterScroll, inside: false } })).toEqual([expect.stringMatching(reach)])
  })
})

describe('capture-agent-chat: question-radio-list observations', () => {
  const radios = (patch, state = 'question-radio-list-1440') => validateObservations(state, ready(state, { formCard: { ...RADIO_LIST, ...patch } }))
  const labels = (group, patch) => RADIO_LIST.radioLabels.map((entry, index) => index === group ? { ...entry, ...patch } : entry)

  it('passes two radio lists with full wrapped labels and Other last beside a checklist, at both widths', () => {
    expect(radios({})).toEqual([])
    expect(radios({}, 'question-radio-list-1024')).toEqual([])
  })

  it('fails radio option cards, a cut or unwrapped long label, and an Other box that is not last or not indented', () => {
    expect(radios({ radioLists: [{ ...checklist(3), rowBorder: 1 }, checklist(3)] }))
      .toEqual([expect.stringMatching(/^question-radio-list-1440: expected both radio groups as lists/)])
    expect(radios({ radioLists: [checklist(3), { ...checklist(3), layout: 'other' }] })).toHaveLength(1)
    const full = /^question-radio-list-1440: expected every option label in full/
    expect(radios({ radioLabels: labels(0, { labels: [{ length: 120, lines: 1, clipped: true }] }) })).toEqual([expect.stringMatching(full)])
    expect(radios({ radioLabels: labels(1, { labels: [{ length: 181, lines: 1, clipped: false }] }) })).toEqual([expect.stringMatching(full)])
    const other = /^question-radio-list-1440: expected the Other box last/
    expect(radios({ radioLabels: labels(1, { otherLast: false }) })).toEqual([expect.stringMatching(other)])
    expect(radios({ radioLabels: labels(1, { otherIndent: -26 }) })).toEqual([expect.stringMatching(other)])
  })

  it('fails a wrong control, an unanswered question and a lost default', () => {
    expect(radios({ kinds: ['radio', 'checkbox', 'checkbox'] })).toHaveLength(1)
    expect(radios({ count: '2 of 3 answered', submitEnabled: false })).toHaveLength(1)
    expect(radios({ checked: [[], ['Other'], ['Vitest', 'Typecheck']] })).toHaveLength(1)
  })
})

describe('capture-agent-chat: question-single observations', () => {
  const single = (patch, state = 'question-single-1440') => validateObservations(state, ready(state, { singleCard: { ...SINGLE, ...patch } }))

  it('passes a single question drawn as a radio list with one Submit, at both widths', () => {
    expect(single({})).toEqual([])
    expect(single({}, 'question-single-1024')).toEqual([])
  })

  it('fails answer buttons, option cards, a cut label, a misplaced Other and no pick', () => {
    expect(single({ buttons: ['The sprint integration branch…', 'The epic feature branch', 'Submit answer'] }))
      .toEqual([expect.stringMatching(/^question-single-1440: expected a docked single question/)])
    expect(single({ list: { ...checklist(3), rowBorder: 1 } })).toEqual([expect.stringMatching(/^question-single-1440: expected its options as a radio list/)])
    expect(single({ labels: [{ length: 120, lines: 1, clipped: true }] })).toEqual([expect.stringMatching(/^question-single-1440: expected every label in full/)])
    expect(single({ otherIndent: -26 })).toHaveLength(1)
    expect(single({ checked: [], submitEnabled: false })).toEqual([expect.stringMatching(/^question-single-1440: expected the first option chosen/)])
  })
})

describe('capture-agent-chat: delivery observations', () => {
  const records = passingDeliveryStates()
  const without = (state, patch) => validateObservations(state, { ...records[state], observations: { ...records[state].observations, ...patch } })

  it('passes the delivery states and requires their observation fields', () => {
    for (const state of ['delivery-editor', 'delivery-pending', 'delivery-checkpoint']) expect(validateObservations(state, records[state])).toEqual([])
    for (const field of ['sprintDeliveryRegion', 'deliveryLine', 'deliveryApproval', 'previousDelivery', 'firstFailedCheck']) {
      const record = passingDeliveryStates()['delivery-checkpoint']
      delete record.observations[field]
      expect(validateObservations('delivery-checkpoint', record)).toEqual([`delivery-checkpoint: missing observation ${field}`])
    }
  })

  it('fails delivery-editor without the Sprint delivery region', () => {
    expect(without('delivery-editor', { sprintDeliveryRegion: false }))
      .toEqual(['delivery-editor: expected the acceptance node editor shows the Sprint delivery region'])
  })

  it('fails delivery-pending without the held line or with another first failed check', () => {
    expect(without('delivery-pending', { deliveryLine: null })).toEqual([
      `delivery-pending: expected the run bar reads ${HELD}; got null`
    ])
    expect(without('delivery-pending', { firstFailedCheck: 'Release contains it: missing' })).toEqual([
      `delivery-pending: expected the first failed check reads ${STALE_INSTALL}; got "Release contains it: missing"`
    ])
  })

  it('fails delivery-checkpoint without the approval note or the Previous sprint delivery region', () => {
    expect(without('delivery-checkpoint', { deliveryApproval: null }))
      .toEqual(['delivery-checkpoint: expected the gate’s Delivery on approval note holds Sprint 3'])
    expect(without('delivery-checkpoint', { previousDelivery: false, firstFailedCheck: null })).toEqual([
      'delivery-checkpoint: expected the Previous sprint delivery region',
      `delivery-checkpoint: expected the first failed check reads ${STALE_INSTALL}; got null`
    ])
  })

  it('holds the delivery states to the epic header and keeps them off the Agent tab checks', () => {
    expect(without('delivery-pending', { viewButtons: ['Graph'] }))
      .toEqual(['delivery-pending: expected the View buttons are Agent, Graph, List, Scorecard in order'])
  })
})

describe('capture-agent-chat: capture validator', () => {
  const page = { ...DEFAULT_VIEWPORT }
  const shot = (patch) => ({ ready: true, empty: false, bytes: MIN_PNG_BYTES, colors: MIN_COLORS, viewport: page, ...patch })
  it('fails an empty image and a PNG under 10 KB', () => {
    expect(validateCapture('graph', shot({ empty: true, bytes: 0, colors: 0 }))).toEqual(['graph: capturePage() returned an empty image'])
    expect(validateCapture('graph', shot({ bytes: MIN_PNG_BYTES - 1 })))
      .toEqual([`graph: the PNG is ${MIN_PNG_BYTES - 1} bytes, under ${MIN_PNG_BYTES}`])
    expect(validateCapture('graph', shot({}))).toEqual([])
  })

  it('fails a blank capture: fewer than 16 distinct colours, or none reported', () => {
    expect(validateCapture('agent-transcript', shot({ colors: 1 })))
      .toEqual([`agent-transcript: the capture is blank (1 distinct colours, under ${MIN_COLORS})`])
    expect(validateCapture('agent-transcript', shot({ colors: undefined })))
      .toEqual([`agent-transcript: the capture is blank (undefined distinct colours, under ${MIN_COLORS})`])
    const records = passing()
    records['image-result'] = { ...records['image-result'], colors: 2 }
    expect(runFailures(records)).toEqual([`image-result: the capture is blank (2 distinct colours, under ${MIN_COLORS})`])
  })

  it('fails a page whose viewport is not the requested size', () => {
    const small = { width: 1024, height: 768 }
    expect(validateCapture('graph', shot({ viewport: small }), small)).toEqual([])
    expect(validateCapture('graph', shot({}), small))
      .toEqual(['graph: the page viewport was 1280x800, not 1024x768'])
    expect(validateCapture('graph', shot({ viewport: undefined })))
      .toEqual(['graph: the page viewport was undefinedxundefined, not 1280x800'])
  })
})

/** A passing Antics capture record for `state`, with `patch` over its observations. */
const antics = (state, patch = {}) => ({
  state, ready: true, empty: false, bytes: MIN_PNG_BYTES, colors: MIN_COLORS, viewport: { ...viewportOf(state) },
  observations: {
    state, rows: 9, masters: 12, layers: 19, panes: state.startsWith('scene-glass') ? 1 : 0,
    overlays: state.startsWith('scene-overlay') ? 1 : 0, stations: 5, surfaces: 3, images: { total: 9, failed: [] }, errors: [], ...patch
  }
})

describe('capture-agent-chat: the Antics preview', () => {
  const passingAntics = () => Object.fromEntries(ANTICS_STATES.map((state) => [state, antics(state)]))

  it('takes --page antics or antics-scene and refuses an unknown page', () => {
    expect(parseArgs(['--out', 'x']).page).toBe('epic-agent')
    expect(parseArgs(['--out', 'x', '--page', 'antics']).page).toBe('antics')
    expect(parseArgs(['--out', 'x', '--page', 'antics-scene']).page).toBe('antics-scene')
    expect(() => parseArgs(['--out', 'x', '--page', 'cults'])).toThrow(/--page takes epic-agent or antics or antics-scene; got cults/)
  })

  it('builds actions.html with the repository as the root, for its /src and /build globs', () => {
    const repo = resolve(fileURLToPath(new URL('..', import.meta.url)))
    const outDir = resolve('build-out')
    expect(anticsBuildConfig(outDir)).toMatchObject({
      configFile: join(repo, 'preview', 'antics', 'vite.config.ts'), root: repo,
      build: { outDir, emptyOutDir: true, rollupOptions: { input: join(repo, 'preview', 'antics', 'actions.html') } }
    })
    expect(anticsBuildConfig(outDir, join(repo, 'preview', 'antics', 'scene.html')).build.rollupOptions.input)
      .toBe(join(repo, 'preview', 'antics', 'scene.html'))
  })

  it('captures the atlases and the masters at 1024x768 and 1440x900', () => {
    expect(ANTICS_STATES).toEqual(['actions-1024', 'actions-1440', 'masters-1024', 'masters-1440'])
    expect(viewportOf('masters-1440')).toEqual({ width: 1440, height: 900 })
    expect(anticsFailures(passingAntics())).toEqual([])
  })

  it('fails a page error, an undecoded image, an empty atlas list and missing masters', () => {
    const records = passingAntics()
    records['actions-1024'] = antics('actions-1024', { rows: 0, errors: ['Unknown role "necron"'] })
    records['actions-1440'] = antics('actions-1440', { images: { total: 2, failed: ['/src/x.png'] } })
    records['masters-1024'] = antics('masters-1024', { masters: 10 })
    delete records['masters-1440']
    expect(anticsFailures(records)).toEqual([
      'actions-1024: page error: Unknown role "necron"',
      'actions-1024: no atlas row',
      'actions-1440: image did not decode: /src/x.png',
      'masters-1024: expected six masters on two tiles; got 10 figures',
      'masters-1440: Electron reported nothing for this state'
    ])
  })
})

describe('capture-agent-chat: the Antics scene preview', () => {
  it('captures the scene alone, under the glass pane and with the map overlay at 1024x768 and 1440x900, and fails a missing layer, pane or overlay', () => {
    expect(ANTICS_SCENE_STATES).toEqual([
      'scene-1024', 'scene-1440', 'scene-glass-1024', 'scene-glass-1440', 'scene-overlay-stage-1024', 'scene-overlay-stage-1440'
    ])
    const records = Object.fromEntries(ANTICS_SCENE_STATES.map((state) => [state, antics(state)]))
    expect(anticsFailures(records, ANTICS_SCENE_STATES)).toEqual([])
    records['scene-1024'] = antics('scene-1024', { layers: 0, errors: ['Layer "door" is missing'] })
    records['scene-glass-1440'] = antics('scene-glass-1440', { panes: 0 })
    records['scene-overlay-stage-1024'] = antics('scene-overlay-stage-1024', { stations: 2 })
    expect(anticsFailures(records, ANTICS_SCENE_STATES)).toEqual([
      'scene-1024: page error: Layer "door" is missing',
      'scene-1024: no scene layer',
      'scene-glass-1440: expected one glass pane; got 0',
      'scene-overlay-stage-1024: expected the map overlay with surfaces and at least three stations; got 1 overlays, 3 surfaces, 2 stations'
    ])
  })
})

/** DM-1239's host move states, as the page reads the Skitarii chat's two-host model menu and the Moved to marker line. */
const GEMINI = ['Gemini Neon', 'Gemini Neon Fast']
const hostGroup = (patch = {}) => ({
  name: 'Antigravity', hint: 'Moves this chat to Antigravity', kept: false, reason: null, rows: GEMINI, disabledRows: 0, inView: true, afterCurrent: true, ...patch
})
const menuRecord = (state, patch = {}) => ready(state, { modelPicker: { chip: 'Opus 5.5 · High', groups: [{ label: 'Claude', models: ['Opus 5.5'] }], host: hostGroup(patch) } })
const MOVE_DISABLED = { reason: 'Finish or stop the current turn first', disabledRows: GEMINI.length }
function hostMoveRecords() {
  return Object.fromEntries(['1024', '1440'].flatMap((size) => [
    [`model-menu-two-hosts-${size}`, menuRecord(`model-menu-two-hosts-${size}`)],
    [`model-menu-move-disabled-${size}`, menuRecord(`model-menu-move-disabled-${size}`, MOVE_DISABLED)],
    [`transcript-host-change-${size}`, ready(`transcript-host-change-${size}`, { hostChanges: ['Moved to Antigravity · Gemini Neon'] })]
  ]))
}

describe('capture-agent-chat: host move states (DM-1239)', () => {
  const disabled = MOVE_DISABLED

  it('captures the three states at 1024x768 and 1440x900 only', () => {
    expect(HOST_MOVE_CAPTURES).toEqual(['model-menu-two-hosts', 'model-menu-move-disabled', 'transcript-host-change'])
    expect(STATES.filter((state) => HOST_MOVE_CAPTURES.some((name) => state.startsWith(name)))).toEqual(HOST_MOVE_CAPTURES.flatMap((state) => [`${state}-1024`, `${state}-1440`]))
    for (const state of HOST_MOVE_CAPTURES) {
      expect(viewportOf(`${state}-1024`, { width: 1920, height: 1080 })).toEqual({ width: 1024, height: 768 })
      expect(viewportOf(`${state}-1440`, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 900 })
    }
  })

  it('passes the enabled menu, the disabled menu with its reason and the single marker line', () => {
    expect(validateObservations('model-menu-two-hosts-1024', menuRecord('model-menu-two-hosts-1024'))).toEqual([])
    expect(validateObservations('model-menu-move-disabled-1440', menuRecord('model-menu-move-disabled-1440', disabled))).toEqual([])
    expect(validateObservations('transcript-host-change-1440', ready('transcript-host-change-1440', { hostChanges: ['Moved to Antigravity · Gemini Neon'] }))).toEqual([])
  })

  it('fails a missing hint, a group scrolled out of the menu, an enabled disabled-state and a missing or doubled marker', () => {
    expect(validateObservations('model-menu-two-hosts-1024', menuRecord('model-menu-two-hosts-1024', { hint: '' }))).toHaveLength(1)
    expect(validateObservations('model-menu-two-hosts-1024', menuRecord('model-menu-two-hosts-1024', { inView: false }))).toHaveLength(1)
    expect(validateObservations('model-menu-two-hosts-1024', menuRecord('model-menu-two-hosts-1024', disabled))).toHaveLength(1)
    expect(validateObservations('model-menu-move-disabled-1024', menuRecord('model-menu-move-disabled-1024'))).toHaveLength(1)
    expect(validateObservations('model-menu-move-disabled-1024', menuRecord('model-menu-move-disabled-1024', { ...disabled, disabledRows: 1 }))).toHaveLength(1)
    const marker = (hostChanges) => validateObservations('transcript-host-change-1024', ready('transcript-host-change-1024', { hostChanges }))
    expect(marker([])).toHaveLength(1)
    expect(marker(['Moved to Antigravity · Gemini Neon', 'Moved to Antigravity · Gemini Neon'])).toHaveLength(1)
  })
})
