/**
 * Captures the epic Agent tab's states unattended: `node scripts/capture-agent-chat.mjs --out <dir>` builds
 * `preview/epic-agent` once with the repo's Vite, serves the built page, opens each `?state=` in the repo's own
 * Electron (hidden windows, one temporary profile) and writes `<state>.png` per state plus `observations.json`. Any
 * launch failure, missed deadline, page error, missing observation or empty/small capture fails the run with its
 * reason; nothing is reported as skipped. The preview server, the Electron process tree, the build and the temporary
 * profile never outlive the run.
 *
 * `--page antics` captures `preview/antics/actions.html` the same way instead (built with the repository as Vite's root,
 * since its globs start at `/src` and `/build`): ANTICS_STATES, each judged by its loaded images and page errors.
 * `--page antics-scene` captures `preview/antics/scene.html` (the scene map's layout, alone, under the Antics pane glass
 * and with the map's debug overlay on the real stage right of the sidebar): ANTICS_SCENE_STATES, judged the same way.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PREVIEW = join(REPO, 'preview', 'epic-agent')
const ANTICS_PAGE = join(REPO, 'preview', 'antics', 'actions.html')
const ANTICS_SCENE_PAGE = join(REPO, 'preview', 'antics', 'scene.html')
const ELECTRON_ENTRY = join(REPO, 'scripts', 'capture-agent-chat.electron.cjs')

/**
 * The Antics states, each captured at 1024x768 and 1440x900: the Magos's folder cast, the epic Agent tab, a planner's
 * Lexmechanic, a sub-agent waving for an approval, one stumbling on failure, a speech bubble (in a folder chat and on the
 * epic Agent tab, in the open floor band and reaching under the transcript pane, and under the open model menu), a poke,
 * reduced motion, the Gradient backdrop, and the Techmarine leading its tab, repairing as a visitor and saluting once its
 * fix is available.
 */
export const ANTICS_CAPTURES = Object.freeze([
  'antics-folder', 'antics-epic', 'antics-lexmechanic', 'antics-wave', 'antics-stumble', 'antics-bubble', 'antics-bubble-epic',
  'antics-bubble-behind-pane', 'antics-bubble-behind-pane-epic', 'antics-bubble-menu', 'antics-poke', 'antics-still', 'antics-off',
  'antics-techmarine-lead', 'antics-techmarine-repairing', 'antics-techmarine-fixed'
])
/**
 * DM-1176's floor anchor states, each captured at 1024x768 and 1440x900: the floor on the composer with the transcript
 * pane clear of the scene, in a folder chat and on the epic Agent tab, and again with a pending prompt docked over the
 * composer while the scene runs.
 */
export const FLOOR_ANCHOR_CAPTURES = Object.freeze([
  'antics-floor-anchor', 'antics-floor-anchor-epic', 'antics-floor-anchor-docked', 'antics-floor-anchor-docked-epic'
])
/** DM-1100's Codex model chip states, each captured at 1024x768 and 1440x900: the flat `model/list` menu open on GPT-6.2-Astra · Low, and reopened after choosing GPT-6.1 Terra at High. */
export const CODEX_MODEL_CAPTURES = Object.freeze(['codex-model-picker', 'codex-model-chosen'])
/**
 * DM-1103's Codex GUI chat states, each captured at 1024x768 and 1440x900: a streamed reply after a `shell` tool card,
 * a docked command approval and a docked form of three questions. Its model chip open over the `model/list` catalog is
 * DM-1100's `codex-model-picker`.
 */
export const CODEX_CHAT_CAPTURES = Object.freeze(['codex-transcript', 'codex-approval', 'codex-question'])
/** DM-1235's summoned-agent states, each captured at 1024x768 and 1440x900: the tree with the node, its host label and its docked prompt, and the child's own chat open. */
export const SUMMONED_AGENT_CAPTURES = Object.freeze(['summoned-agent-tree', 'summoned-agent-open'])
/**
 * DM-1224's Antigravity chat states, each captured at 1024x768 and 1440x900: the Magos on Gemini Neon · High with the Auto
 * mode chip and its Changes card (agy's write and edit), and the same chat busy in Ask mode with its mode menu open
 * (the five modes, Unattended disabled with its reason).
 */
export const ANTIGRAVITY_CAPTURES = Object.freeze(['antigravity-chat', 'antigravity-mode-menu'])
/**
 * DM-1239's host move states, each captured at 1024x768 and 1440x900: a Skitarii chat's model menu with the Antigravity
 * group and its hint, the same menu disabled with the snapshot's reason while a turn runs, and the transcript's one
 * Moved to marker line.
 */
export const HOST_MOVE_CAPTURES = Object.freeze(['model-menu-two-hosts', 'model-menu-move-disabled', 'transcript-host-change'])
/** DM-1249's Antigravity states of `DESKTOP_CONTROL_CAPTURES`. */
const DESKTOP_ANTIGRAVITY_CAPTURES = Object.freeze(['desktop-antigravity-off', 'desktop-antigravity-on'])
/**
 * DM-1165's desktop control states, each captured at 1024x768 and 1440x900: a Skitarii chat's header with desktop
 * control Off, Starting, On (the light red badge and Stop) and Ended by a fail-closed end, and the chat rail's tree with
 * the lock on the owner's root row; and DM-1249's Antigravity Magos in the epic Agent tab, Off and On.
 */
export const DESKTOP_CONTROL_CAPTURES = Object.freeze([
  'desktop-header-off', 'desktop-header-starting', 'desktop-header-on', 'desktop-header-ended', 'desktop-tree-lock',
  ...DESKTOP_ANTIGRAVITY_CAPTURES
])
/**
 * DM-1163's lock states, each captured at 1024x768 and 1440x900: desktop control pushed on over the checkpoint gate, a
 * Ready for review Kanban card and a site card, each human-only control disabled beside the lock note; and the site card
 * again while another Dark Mechanicus window holds control.
 */
export const DESKTOP_LOCK_CAPTURES = Object.freeze([
  'desktop-locked-checkpoint', 'desktop-locked-kanban', 'desktop-locked-origin', 'desktop-locked-elsewhere'
])
/**
 * Every state the preview page knows, in capture order. A `-1024` or `-1440` state is captured at that width, any other
 * at the run's `--viewport` (so `epic-agent-glass` is the epic Agent tab's glass at 1280x800, or 1024x768 when asked).
 */
export const STATES = Object.freeze([
  'graph', 'header-long', 'agent-empty', 'agent-streaming', 'agent-tool', 'agent-approval', 'agent-worker', 'agent-legacy-thread',
  'agent-tree', 'rail-collapsed', 'landing-notification', 'landing-activity', 'chat-rail', 'chat-rail-collapsed', 'agent-todos',
  'agent-todos-collapsed', 'agent-stalled', 'agent-changes', 'agent-approval-named', 'agent-magos-decided', 'agent-needs-you',
  'agent-planners', 'chat-rail-legacy', 'chat-watch-only',
  'agent-glass-1024', 'agent-glass-1440', 'agent-glass-solid', 'epic-agent-glass', 'epic-agent-glass-1024', 'epic-agent-glass-1440',
  'agent-composer-1024', 'agent-composer-1440', 'chat-images', 'agent-role-picker-1024', 'agent-role-picker-1440',
  'epic-agent-picker', 'new-chat-picker', 'question-multi', 'question-form-1024', 'question-form-1440', 'question-checklist-long-1024',
  'question-checklist-long-1440', 'question-radio-list-1024', 'question-radio-list-1440', 'question-single-1024', 'question-single-1440',
  'question-html-form-1024', 'question-html-form-1440', 'question-form-decline-1024', 'question-form-decline-1440',
  'agent-transcript', 'agent-worked-for', 'image-result', 'agent-image-viewer',
  'agent-image-evidence', 'mail-card', 'epic-agent-tabs-1024', 'epic-agent-tabs-1440', 'techmarine-chip-1024', 'techmarine-chip-1440',
  'techmarine-gui-1024', 'techmarine-gui-1440', 'epic-techmarine-tab-1024', 'epic-techmarine-tab-1440',
  'epic-agent-dialog-1024', ...ANTICS_CAPTURES.flatMap((state) => [`${state}-1024`, `${state}-1440`]),
  ...FLOOR_ANCHOR_CAPTURES.flatMap((state) => [`${state}-1024`, `${state}-1440`]),
  'model-picker', 'model-picker-epic', ...[...CODEX_MODEL_CAPTURES, ...CODEX_CHAT_CAPTURES, ...ANTIGRAVITY_CAPTURES, ...HOST_MOVE_CAPTURES, ...DESKTOP_CONTROL_CAPTURES,
    ...DESKTOP_LOCK_CAPTURES].flatMap((state) => [`${state}-1024`, `${state}-1440`]),
  ...SUMMONED_AGENT_CAPTURES.flatMap((state) => [`${state}-1024`, `${state}-1440`]),
  'new-chat-model', 'start-run-model', 'start-run-agents', 'lexmechanic-model',
  'settings-notifications', 'settings-appearance', 'delivery-editor', 'delivery-pending', 'delivery-checkpoint',
  'browser-empty-1024', 'browser-empty-1440', 'browser-agent-1024', 'browser-agent-1440', 'browser-person-1024', 'browser-person-1440',
  'browser-stopped-1024', 'browser-stopped-1440', 'browser-private-1024', 'browser-private-1440',
  'browser-origin-1024', 'browser-origin-1440', 'browser-origin-page-1024', 'browser-origin-page-1440',
  'browser-origin-person-1024', 'browser-origin-person-1440', 'browser-sites-1024', 'browser-sites-1440', 'browser-origin-terminal-1024',
  'browser-camera-1024', 'browser-camera-1440', 'browser-camera-terminal-1024', 'browser-camera-terminal-1440',
  'browser-agent', 'browser-person', 'browser-origin'
])

/**
 * The Sprint 3 image and polish states every capture run must write, as the review asks for them. Sprint 3's
 * agent-glass (the epic stage's glass) is captured as epic-agent-glass-1440 since the folder chat took that name.
 */
export const S3_STATES = Object.freeze([
  'chat-images', 'image-result', 'epic-agent-glass-1440', 'agent-composer-1024', 'agent-composer-1440', 'agent-transcript',
  'agent-worked-for',
  'agent-role-picker-1024', 'agent-role-picker-1440', 'epic-agent-picker', 'new-chat-picker', 'question-multi', 'mail-card',
  'model-picker', 'epic-agent-tabs-1024', 'epic-agent-tabs-1440'
])

/** The Antics preview's states: every atlas (with stand-ins) and the identity masters, at both capture sizes. */
export const ANTICS_STATES = Object.freeze(['actions-1024', 'actions-1440', 'masters-1024', 'masters-1440'])
/**
 * The Antics scene preview's states: the layers alone, under the Antics transcript pane, and with the scene map's debug
 * overlay on the stage right of the 272 px sidebar, at both capture sizes.
 */
export const ANTICS_SCENE_STATES = Object.freeze([
  'scene-1024', 'scene-1440', 'scene-glass-1024', 'scene-glass-1440', 'scene-overlay-stage-1024', 'scene-overlay-stage-1440'
])

/** Per state, from loading its URL to `#observations[data-ready="1"]`. */
export const STATE_DEADLINE_MS = 15_000
/**
 * A declared bound for building the preview once, before the states' clock starts. A dev server transformed the page's
 * module graph on demand inside the first state's deadline, so that state's time depended on the machine's load; the
 * built page is one bundled script. The build took about 4 s on a quiet Windows host; the bound allows 15 times that.
 */
export const BUILD_LIMIT_MS = 60_000
/** A declared bound once the preview is built: every state at up to 15 s each, plus 15 s for the preview server and Electron start. */
export const OVERALL_LIMIT_MS = STATES.length * STATE_DEADLINE_MS + 15_000
export const MIN_PNG_BYTES = 10 * 1024
/** Fewer distinct colours than this among a capture's sampled pixels is a blank page. */
export const MIN_COLORS = 16

/** The fixed window sizes of the `-1024` and `-1440` states. */
const SIZED = Object.freeze({ 1024: Object.freeze({ width: 1024, height: 768 }), 1440: Object.freeze({ width: 1440, height: 900 }) })
const SIZE_SUFFIX = /-(1024|1440)$/

/** The preview state a capture state shows: a sized state shows its unsized one. */
const baseState = (state) => state.replace(SIZE_SUFFIX, '')

/** The window size a state is captured at: its own for a sized state, else the run's. */
export function viewportOf(state, viewport = DEFAULT_VIEWPORT) {
  const match = SIZE_SUFFIX.exec(state)
  return match === null ? viewport : SIZED[match[1]]
}

/**
 * The CSS media features a state is captured under, for CDP `Emulation.setEmulatedMedia`: a `-solid` state emulates
 * reduced transparency, an `antics-still` state reduced motion and every other Antics state no motion preference, so a
 * running scene runs whatever the host's own Windows setting (one with animations off made every running state fail);
 * every other state none. The harness emulates; it never changes the person's settings.
 */
export function mediaOf(state) {
  if (state.endsWith('-solid')) return [{ name: 'prefers-reduced-transparency', value: 'reduce' }]
  if (baseState(state) === 'antics-still') return [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  return state.startsWith('antics-') || state.startsWith('epic-agent-dialog') ? [{ name: 'prefers-reduced-motion', value: 'no-preference' }] : []
}

/** Inherited variables that would change how Electron starts: `ELECTRON_RUN_AS_NODE=1` alone runs it as plain Node. */
const STRIPPED_ENV = /^(?:ELECTRON_.*|NODE_OPTIONS|DM_SESSION_TOKEN|DM_DESKTOP_PIPE|DM_BROWSER_PIPE)$/i

/** The window's content size when `--viewport` is not given: the ticket's 1280×800. */
export const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 })

function parseViewport(value) {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(value ?? '')
  if (match === null) throw new Error(`--viewport takes WIDTHxHEIGHT, such as 1024x768; got ${value}`)
  return { width: Number(match[1]), height: Number(match[2]) }
}

/** `--page <name>` (default `epic-agent`) and the arguments around it. */
function pageArg(argv) {
  const at = argv.indexOf('--page')
  if (at === -1) return { page: 'epic-agent', rest: argv }
  const page = argv[at + 1]
  if (!(page in PAGES)) throw new Error(`--page takes ${Object.keys(PAGES).join(' or ')}; got ${page}`)
  return { page, rest: [...argv.slice(0, at), ...argv.slice(at + 2)] }
}

export function parseArgs(argv) {
  const { page, rest } = pageArg(argv)
  let out = null
  let viewport = DEFAULT_VIEWPORT
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]
    if (arg.startsWith('--out=')) out = arg.slice('--out='.length)
    else if (arg === '--out') out = rest[++index] ?? null
    else if (arg.startsWith('--viewport=')) viewport = parseViewport(arg.slice('--viewport='.length))
    else if (arg === '--viewport') viewport = parseViewport(rest[++index])
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (out === null || out.trim() === '') throw new Error('Usage: node scripts/capture-agent-chat.mjs --out <dir> [--page antics|antics-scene]')
  return { out: resolve(out), viewport, page }
}

/** A copy of `env` without the variables that would redirect Electron or hand it the app's session. */
export function electronEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !STRIPPED_ENV.test(key)))
}

const BASE_FIELDS = [
  'viewButtons', 'agentFontWeight', 'header', 'planGraph', 'planList', 'scorecard', 'agentChatRegion', 'railWidth', 'railRightOfStage',
  'treeRows', 'finishedExpandedAtStart', 'todosHeader', 'todoRows', 'todoListScrolls', 'activeRowVisible', 'activityLine',
  'changesHeader', 'cardHeading', 'needsYouHeader', 'badgedRows', 'ticketPanel', 'settingsControls', 'agentsPressed',
  'sprintDeliveryRegion', 'deliveryLine', 'deliveryApproval', 'previousDelivery', 'firstFailedCheck',
  'imageChips', 'thumbnails', 'composerHeights', 'copyButtons', 'workedForRows', 'roleNames', 'checkedCount', 'browserPanel', 'errors'
]
const VIEW_BUTTONS = ['Agent', 'Graph', 'List', 'Scorecard']
/** States outside the epic workspace: the standalone chats, the settings form, the role picker and the New chat dialog. */
const CHAT_STATES = new Set([
  'chat-rail', 'chat-rail-collapsed', 'chat-rail-legacy', 'chat-watch-only', 'agent-composer', 'chat-images', 'agent-transcript', 'agent-worked-for',
  'image-result', 'agent-image-viewer', 'mail-card', 'settings-notifications', 'agent-role-picker', 'new-chat-picker', 'model-picker',
  'new-chat-model', 'agent-glass', 'agent-glass-solid', 'antics-folder', 'antics-lexmechanic', 'antics-wave', 'antics-stumble', 'antics-bubble',
  'antics-bubble-behind-pane', 'antics-bubble-menu', 'antics-poke', 'antics-off', 'antics-still', 'settings-appearance', 'antics-floor-anchor',
  'antics-floor-anchor-docked', 'codex-model-picker', 'codex-model-chosen', ...CODEX_CHAT_CAPTURES,
  ...DESKTOP_CONTROL_CAPTURES.filter((state) => !DESKTOP_ANTIGRAVITY_CAPTURES.includes(state)), 'desktop-locked-kanban'
])
const EPIC_STATES = new Set(STATES.filter((state) => !CHAT_STATES.has(baseState(state))))
/** Epic states over the plan, the draft editor or the checkpoint rather than the Agent tab. */
const PLAN_STATES = new Set(['graph', 'header-long', 'delivery-editor', 'delivery-pending', 'delivery-checkpoint',
  'desktop-locked-checkpoint-1024', 'desktop-locked-checkpoint-1440'])
const AGENT_STATES = new Set([...EPIC_STATES].filter((state) => !PLAN_STATES.has(state)))
/** The seeded Sprint 1 delivery check's failure, as the delivery states report their first failed check. */
const STALE_INSTALL = 'Installed app version: 0.49.0 is older than 0.50.0'

const near = (value, target) => typeof value === 'number' && Math.abs(value - target) <= 1
const rowNamed = (o, name) => Array.isArray(o.treeRows) && o.treeRows.find((row) => row.name === name)
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
/** A rendered Techmarine icon at its 16 px size. */
const iconAt16 = (icon) => icon?.width === 16 && icon?.height === 16
/** The alpha of a computed `rgb()`/`rgba()` color; null for anything else. */
const alphaOf = (color) => {
  const match = /^rgba?\([^,]+,[^,]+,[^,)]+(?:,\s*([\d.]+))?\)$/.exec(typeof color === 'string' ? color : '')
  return match === null ? null : match[1] === undefined ? 1 : Number(match[1])
}
/**
 * A frosted surface: a translucent background under a backdrop blur, at most 0.72 alpha, or on an Antics surface the
 * Antics glass (DM-1087): `--glass-bg-pane-antics` (0.86, proven by sceneContrast.test.ts) under the 4 px Antics blur.
 */
const frosted = (surface) => matches(surface?.backdropFilter, /blur\(\d+px\)/) && alphaOf(surface?.background) > 0
  && (alphaOf(surface?.background) <= 0.72 || (alphaOf(surface.background) === 0.86 && matches(surface.backdropFilter, /^blur\(4px\)/)))
/** A solid surface, as the glass fallbacks paint it: an opaque background and no backdrop filter. */
const solid = (surface) => alphaOf(surface?.background) === 1 && surface?.backdropFilter === 'none'
/** The panes every glass state measures, by their key in the glass observations. */
const GLASS_PANES = [['header', 'the chat header'], ['rail', 'the agent rail'], ['transcript', 'the transcript pane']]
/** A pane's surface carries the alpha the page read off its computed background. */
const reportsAlpha = (surface) => typeof surface?.alpha === 'number' && surface.alpha === alphaOf(surface.background)
/** The Antics scene behind the glass, with transparency as the person left it. */
const GLASS_STAGE_CHECKS = [
  ['the Antics stage paints the scene backdrop behind the panes', (o) => matches(o.glass?.backdrop, /^url\(".*backdrop[^"]*\.png"\)$/), (o) => o.glass?.backdrop],
  ['transparency is not reduced', (o) => o.glass?.reducedTransparency === false, (o) => JSON.stringify(o.glass?.reducedTransparency)],
  ['the rail is open at 280 px right of the chat', (o) => near(o.railWidth, 280) && o.railRightOfStage === true,
    (o) => JSON.stringify([o.railWidth, o.railRightOfStage])],
  ...GLASS_PANES.map(([key, name]) => [`${name} is frosted glass (a blur, alpha 0.72 or less) and reports its alpha`,
    (o) => frosted(o.glass?.[key]) && reportsAlpha(o.glass[key]), (o) => JSON.stringify(o.glass?.[key])])
]
/**
 * The transcript's least height beside a docked prompt card, in px: agentChat.css's `--agent-transcript-min` (DM-1064).
 * Four transcript lines inside the pane's 20 px padding (96 px held two), and the most on the 8 px grid that keeps
 * every docked card's own acceptance: question-multi's two checked options at 1280x800 and question-form's first
 * question with both its defaults at 1024x768.
 */
export const TRANSCRIPT_MIN_PX = 128
/** The same beside an approval card (pendingPrompt.css), which takes more room so its whole request can be read (DM-1414). */
export const APPROVAL_TRANSCRIPT_MIN_PX = 44
const transcriptMinOf = (o) => o.dockedCard?.kind === 'approval' ? APPROVAL_TRANSCRIPT_MIN_PX : TRANSCRIPT_MIN_PX
/**
 * A docked question or approval card (DM-1064): the transcript beside it keeps its minimum (and declares that
 * minimum), and the card's answer, its Submit or every approval button, shows inside the card and the window.
 */
const DOCKED_CARD_CHECKS = [
  ['the transcript keeps at least its minimum beside the docked card', (o) => o.dockedCard?.transcriptMin === transcriptMinOf(o)
    && o.dockedCard.transcriptHeight >= transcriptMinOf(o), (o) => JSON.stringify(o.dockedCard)],
  ['Submit in view', (o) => o.dockedCard?.submitInView === true, (o) => JSON.stringify(o.dockedCard)]
]
/** The least share of a dooder's box (the lead or a sub-agent) no opaque card or pane may cover in an Antics capture. */
export const VISIBLE_SHARE = 0.5
/**
 * The cast's dooders not seen in the open floor space: under `VISIBLE_SHARE` visible, or with their feet outside it
 * (behind the transcript glass, where a translucent pane reads as uncovered): each one's role, visible share and `inBand`.
 */
const hiddenActors = (cast) => cast.filter((actor) => !(actor.visible >= VISIBLE_SHARE && actor.inBand === true))
  .map(({ role, visible, inBand }) => ({ role, visible, inBand }))
/** Whether the floor band is open (a closed one, under the 240 px transcript rule, leaves the dooders behind the glass). */
const bandOpen = (antics) => (antics?.band?.height ?? 0) > 0
/** The most the floor line may lie above what it rests on (the composer's top or a docked card's), in px (DM-1176). */
export const FLOOR_ANCHOR_PX = 8
/** Dooders whose feet are below the top of the composer or the card docked above it, behind them. */
const sunkActors = (antics) => (antics?.cast ?? []).filter((actor) => !(actor.feet <= antics.floorEdge + 1))
  .map(({ role, feet }) => ({ role, feet }))
/**
 * The floor's checks (DM-1176): the floor line rests on the composer or the card docked above it (at most
 * `FLOOR_ANCHOR_PX` above its top), no dooder behind them, and, with the band open, every dooder's feet in the open
 * floor space under the transcript pane and at least `VISIBLE_SHARE` of it visible. A closed band skips that last check:
 * the capture records it (`band.height` 0, each dooder `inBand: false`).
 */
const BAND_CHECKS = [
  [`the floor line rests on the composer or the card docked above it, at most ${FLOOR_ANCHOR_PX} px above its top`, (o) =>
    typeof o.antics?.floorLine === 'number' && typeof o.antics.floorEdge === 'number'
    && o.antics.floorLine <= o.antics.floorEdge && o.antics.floorEdge - o.antics.floorLine <= FLOOR_ANCHOR_PX,
  (o) => JSON.stringify([o.antics?.floorLine, o.antics?.floorEdge])],
  ['every dooder stands on the floor or above it, none behind the composer or a docked card', (o) => typeof o.antics?.floorEdge === 'number'
    && Array.isArray(o.antics.cast) && sunkActors(o.antics).length === 0, (o) => JSON.stringify(sunkActors(o.antics ?? {}))],
  [`with the band open, the lead and every sub-agent stand under the transcript pane, each at least ${VISIBLE_SHARE * 100}% visible`,
    (o) => Array.isArray(o.antics?.cast) && o.antics.cast.length === o.antics.actors
      && (!bandOpen(o.antics) || hiddenActors(o.antics.cast).length === 0),
    (o) => JSON.stringify([o.antics?.band, hiddenActors(o.antics?.cast ?? [])])],
  ['the transcript pane ends above what its band opened for: every standing floor prop and floor dooder (tier props) or every floor dooder (tier dooders), 0 px overlap',
    (o) => !bandOpen(o.antics) || (o.antics?.tier === 'props' ? o.antics.overlap === 0 : o.antics?.tier === 'dooders' && o.antics.dooderOverlap === 0),
    (o) => JSON.stringify([o.antics?.band, o.antics?.tier, o.antics?.paneBottom, o.antics?.overlap, o.antics?.dooderOverlap])]
]
/**
 * The floor anchor states' checks (DM-1176), over `BAND_CHECKS`: with nothing docked the band is open (tier props, or
 * the DM-1084 dooder band where the pane would drop under 240 px), and the tier and overlap against the standing floor
 * props are recorded for each cell (`overlap` is 0 only under tier props).
 */
const FLOOR_ANCHOR_CHECKS = [
  ['the floor band is open with nothing docked, over the standing props or the dooders', (o) => bandOpen(o.antics)
    && ['props', 'dooders'].includes(o.antics.tier), (o) => JSON.stringify([o.antics?.band, o.antics?.tier])],
  ['the tier and the overlap against the standing floor props are recorded', (o) => typeof o.antics?.overlap === 'number'
    && o.antics.floorProps > 0 && (o.antics.tier !== 'props' || o.antics.overlap === 0),
  (o) => JSON.stringify([o.antics?.tier, o.antics?.paneBottom, o.antics?.overlap, o.antics?.floorProps, o.antics?.floorDooders])]
]
/**
 * The docked floor anchor states' checks (DM-1176): a pending prompt card docks above the composer while the stage
 * runs, and the floor moves onto the card's top without restarting the scene: the same dooder elements, the step
 * counter carried on, the floor line higher than before.
 */
const FLOOR_DOCKED_CHECKS = [
  ['a pending prompt card is docked above the composer', (o) => matches(o.cardHeading, /\S/) && o.anchorDock?.docked === true,
    (o) => JSON.stringify([o.cardHeading, o.anchorDock])],
  ['the floor moved up onto the docked card without restarting the scene: the same dooders, the step carried on', (o) =>
    o.anchorDock?.sameActors === true && o.anchorDock.stepAfter > o.anchorDock.stepBefore
    && o.anchorDock.floorAfter < o.anchorDock.floorBefore, (o) => JSON.stringify(o.anchorDock)]
]
/** The Techmarine in the capture, or undefined. */
const techmarineOf = (o) => (o.antics?.cast ?? []).find((actor) => actor.role === 'techmarine')
/**
 * The epic Techmarine state's checks: the band open, the scene laid over the centre column (clear of the rail), and the
 * Techmarine playing `repair` at the repair cogitator, its box overlapping the cogitator's.
 */
const REPAIR_CHECKS = [
  ['the floor band is open', (o) => bandOpen(o.antics), (o) => JSON.stringify(o.antics?.band)],
  ['the repair cogitator stands in the scene column, clear of the rail', (o) => o.antics?.repairStation != null
    && o.antics.repairStation.left >= o.antics.scene.left && o.antics.repairStation.right <= o.antics.scene.right
    && (o.railRightOfStage !== true || o.antics.scene.right <= o.railLeft), (o) => JSON.stringify([o.antics?.scene, o.antics?.repairStation])],
  ['the Techmarine plays repair at the repair cogitator', (o) => techmarineOf(o)?.action === 'repair'
    && techmarineOf(o).right > o.antics.repairStation?.left && techmarineOf(o).left < o.antics.repairStation?.right,
  (o) => JSON.stringify([techmarineOf(o), o.antics?.repairStation])]
]
/** The least WCAG contrast of a bubble's text on its fill: AA for body text. */
export const BUBBLE_CONTRAST = 4.5
/**
 * The speech bubble states' checks (DM-1085, DM-1211): a bubble shown over a dooder standing in the floor band, in a
 * layer that is part of the scene (the stage's next sibling at z-index 0, behind every glass pane: a hit test at each
 * pane's centre lands on the pane, not the layer) and decoration only (aria-hidden, no pointer events), its line plain
 * text of at most 60 code points, kept inside the window and the scene column with its tail over its speaker, and clear
 * in the open band (only transparent containers over its centre).
 */
const BUBBLE_LAYER_CHECKS = [
  ['the bubble layer follows the stage at its level: z-index 0, aria-hidden, no pointer events', (o) => o.bubble?.layer?.afterStage === true
    && o.bubble.layer.zIndex === '0' && o.bubble.layer.ariaHidden === 'true' && o.bubble.layer.pointerEvents === 'none',
  (o) => JSON.stringify(o.bubble?.layer)],
  ['every glass pane paints over the bubble layer: each pane’s centre hits the pane, not the layer', (o) => o.bubble?.panes?.count > 0
    && Array.isArray(o.bubble.panes.covered) && o.bubble.panes.covered.length === 0, (o) => JSON.stringify(o.bubble?.panes)]
]
/** A shown bubble's line and placement: plain text over a dooder standing in the floor band (its catwalk included). */
const BUBBLE_LINE_CHECKS = [
  ['the bubble holds one line of plain text, at most 60 code points', (o) => typeof o.bubble?.text === 'string' && o.bubble.text.length > 0
    && [...o.bubble.text].length <= 60 && o.bubble.elements === 0, (o) => JSON.stringify([o.bubble?.text, o.bubble?.elements])],
  ['the bubble is placed over a dooder standing in the floor band, inside the window and the scene column', (o) => o.bubble?.placed === true
    && o.bubble.speaker?.inBand === true, (o) => JSON.stringify([o.bubble?.box, o.bubble?.speaker, o.bubble?.placement])]
]
const BUBBLE_CHECKS = [...BUBBLE_LAYER_CHECKS, ...BUBBLE_LINE_CHECKS,
  [`the bubble text is legible in the open band: an opaque fill, at least ${BUBBLE_CONTRAST}:1 text contrast, and nothing but transparent containers over its centre`,
    (o) => o.bubble?.legibility?.fillAlpha === 1 && o.bubble.legibility.contrast >= BUBBLE_CONTRAST && o.bubble.legibility.clear === true,
    (o) => JSON.stringify(o.bubble?.legibility)]
]
/**
 * The open-menu-over-bubble state's checks (DM-1085, DM-1211): the composer's model menu is open over a shown bubble,
 * and a hit test at the centre of each of the menu's visible items lands on the menu, never on the bubble (the bubble
 * layer sits behind the composer's glass pane and everything in it).
 */
const MENU_OVER_BUBBLE_CHECKS = [
  ['the open model menu overlaps a shown speech bubble', (o) => o.menuOverBubble?.overlap === true && o.menuOverBubble.items > 0,
    (o) => JSON.stringify(o.menuOverBubble)],
  ['every visible menu item’s centre hits the menu, not the bubble', (o) => Array.isArray(o.menuOverBubble?.covered)
    && o.menuOverBubble.covered.length === 0, (o) => JSON.stringify(o.menuOverBubble?.covered)]
]
/**
 * The bubble-behind-pane states' checks (DM-1211): the Magos's line, placed over its head in its layer behind the glass,
 * reaches at least 8 px up under a glass pane (the transcript pane), and a hit test at the centre of that overlap lands
 * on the pane, never the bubble: the pane's glass and text paint over the bubble as over the dooder under it.
 */
const BUBBLE_BEHIND_PANE_CHECKS = [...BUBBLE_LAYER_CHECKS, ...BUBBLE_LINE_CHECKS,
  ['a shown speech bubble reaches at least 8 px under a glass pane', (o) => o.bubbleBehindPane?.overlap >= 8,
    (o) => JSON.stringify(o.bubbleBehindPane)],
  ['the glass pane paints over the bubble: a hit test in their overlap lands on the pane', (o) => o.bubbleBehindPane?.hit === 'pane',
    (o) => JSON.stringify(o.bubbleBehindPane)]
]
/**
 * The poke state's checks (DM-1086): the stage's own listener took a press on empty backdrop space it found by a scan
 * within 48 px of a dooder (never a fixed point), flung it, and the dooder is captured in the air above where it stood;
 * presses on the composer's text box and its Send (or, while busy, Stop) button beside it were left to the UI.
 */
const POKE_CHECKS = [
  ['a press on empty backdrop space within 48 px of a dooder was taken and flung it', (o) => o.poke?.taken === true
    && typeof o.poke.distance === 'number' && o.poke.distance <= 48 && o.poke.lastPoke === `fling ${o.poke.id}`,
  (o) => JSON.stringify(o.poke)],
  ['the flung dooder is captured mid-fling, above where it stood', (o) => o.poke?.airborne === true, (o) => JSON.stringify(o.poke)],
  ['presses on the composer and its Send or Stop button beside the dooder reached the UI untouched', (o) => Array.isArray(o.poke?.ui)
    && o.poke.ui.length === 2 && o.poke.ui.every((press) => press.taken === false && press.distance >= 0),
  (o) => JSON.stringify(o.poke?.ui)]
]
/**
 * The Gradient backdrop's checks (DM-1087): the folder chat paints the brass and crimson `--agent-backdrop` glow, mounts
 * no stage (so no loop and no scene art), opens no floor band, and runs no animation frame while it settles.
 */
const ANTICS_OFF_CHECKS = [
  ['the chat paints the Gradient backdrop, a radial glow', (o) => o.backdrop?.setting === 'gradient' && matches(o.backdrop.image, /radial-gradient/),
    (o) => JSON.stringify(o.backdrop)],
  ['no Antics stage, bubble layer or floor band', (o) => o.antics === null && o.backdrop?.bubbles === 0 && o.backdrop.band === 0,
    (o) => JSON.stringify([o.antics, o.backdrop])],
  ['no animation frame ran', (o) => o.backdrop?.frames === 0, (o) => JSON.stringify(o.backdrop?.frames)]
]
/**
 * The reduced-motion scene's checks (DM-1087): with Antics on and reduced motion emulated, the stage draws one still
 * frame of the cast with no animation loop, under the Antics glass (blur 4 px).
 */
const ANTICS_STILL_CHECKS = [
  ['the page matches reduced motion', (o) => o.backdrop?.reducedMotion === true, (o) => JSON.stringify(o.backdrop?.reducedMotion)],
  ['one still Antics stage: paused, the cast drawn, no animation frame', (o) => o.backdrop?.setting === 'antics' && o.antics?.stages === 1
    && o.antics.paused === 'true' && o.antics.drawn === o.antics.actors && o.antics.actors > 0 && o.antics.frames === 0,
  (o) => JSON.stringify([o.backdrop?.setting, o.antics?.stages, o.antics?.paused, o.antics?.drawn, o.antics?.actors, o.antics?.frames])],
  ['the transcript pane wears the Antics glass: the 0.86 pane tint under a 4 px blur', (o) => o.glass?.transcript?.alpha === 0.86
    && matches(o.glass.transcript.backdropFilter, /^blur\(4px\)/), (o) => JSON.stringify(o.glass?.transcript)]
]
/** Each drawn dooder's record: its role, action, box and feet in the window, visible share and whether it stands in the band. */
const actorRecorded = (actor) => typeof actor?.role === 'string' && typeof actor.action === 'string' && typeof actor.visible === 'number'
  && ['left', 'right', 'top', 'feet'].every((key) => typeof actor[key] === 'number') && typeof actor.inBand === 'boolean'
/**
 * The Antics stage behind a surface: one stage, its first child at z-index 0 in a surface that makes no stacking
 * context (so a dialog inside the surface stays modal over the page), decoration only (aria-hidden, no pointer events),
 * the Antics backdrop setting, the scene laid out and the chat's live cast drawn (`roles`, `lead` leading as
 * `data-antics-lead`, in `states` once every newcomer has arrived), each dooder's role, action and position recorded,
 * with the frame cost measured over 120 frames.
 */
const anticsStageChecks = (surface, roles, states, lead = 'magos') => [
  [`one Antics stage, the first child of the ${surface} surface`, (o) => o.antics?.surface === surface && o.antics.stages === 1
    && o.antics.firstChild === true, (o) => JSON.stringify(o.antics)],
  ['the stage sits under every pane: z-index 0 in a surface that isolates nothing', (o) => o.antics?.zIndex === '0' && o.antics.surfaceIsolated === false,
    (o) => JSON.stringify([o.antics?.zIndex, o.antics?.surfaceIsolated])],
  ['the stage is decoration: aria-hidden and no pointer events', (o) => o.antics?.ariaHidden === 'true' && o.antics.pointerEvents === 'none',
    (o) => JSON.stringify([o.antics?.ariaHidden, o.antics?.pointerEvents])],
  ['the Appearance backdrop setting is Antics', (o) => o.backdrop?.setting === 'antics', (o) => JSON.stringify(o.backdrop?.setting)],
  ['the scene backdrop and props are laid out', (o) => matches(o.antics?.backdrop, /backdrop[^"]*\.png/) && o.antics.props > 0,
    (o) => JSON.stringify([o.antics?.backdrop, o.antics?.props])],
  [`the ${lead} leads the chat's cast (${roles}) as ${states}, every one drawn and running`, (o) => o.antics?.lead === lead
    && o.antics.roles === roles && o.antics.states === states && o.antics.actors === roles.split(' ').length
    && o.antics.drawn === o.antics.actors && o.antics.paused === 'false',
  (o) => JSON.stringify(o.antics)],
  ['each dooder’s role, action and position are recorded', (o) => Array.isArray(o.antics?.cast) && o.antics.cast.length > 0
    && o.antics.cast.every(actorRecorded), (o) => JSON.stringify(o.antics?.cast?.filter((actor) => !actorRecorded(actor)))],
  ['every dooder is drawn on whole device pixels (its transform offset snapped), so its pixel art is never resampled soft',
    (o) => Array.isArray(o.antics?.cast) && o.antics.cast.every((actor) => actor.snapped === true),
    (o) => JSON.stringify(o.antics?.cast?.filter((actor) => actor.snapped !== true).map(({ role, device }) => ({ role, device })))],
  ['the frame cost was measured over 120 frames', (o) => o.antics?.frames === 120 && typeof o.antics.frameMs?.mean === 'number',
    (o) => JSON.stringify([o.antics?.frames, o.antics?.frameMs])],
  ...BAND_CHECKS
]
/** The action the first drawn dooder of `role` plays in the capture, or undefined. */
const actionOf = (o, role) => (o.antics?.cast ?? []).find((actor) => actor.role === role)?.action
/** A check that the first drawn dooder of `role` plays one of `actions` in the capture. */
const playing = (role, ...actions) => [`the ${role} plays ${actions.join(' or ')}`, (o) => actions.includes(actionOf(o, role)),
  (o) => JSON.stringify(actionOf(o, role))]
/** The Techmarines' records: each one's state and action, and one in `state` (playing `action`, when one is named). */
const techmarineChecks = (state, action) => [
  [`each Techmarine's state and action are recorded, one ${state}${action === undefined ? '' : ` playing ${action}`}`,
    (o) => Array.isArray(o.antics?.techmarines) && o.antics.techmarines.length > 0
      && o.antics.techmarines.every((tm) => typeof tm.state === 'string' && typeof tm.action === 'string')
      && o.antics.techmarines.some((tm) => tm.state === state && (action === undefined || tm.action === action)),
    (o) => JSON.stringify(o.antics?.techmarines)]
]
/** The Magos's folder cast: its Acolyte, Inquisitor and Servitor. */
const FOLDER_CAST = 'magos acolyte inquisitor servitor'
/** The epic Magos's cast with the visiting Techmarine, the Inquisitor waiting in the needs-you list. */
const VISIT_CAST = 'magos techmarine acolyte inquisitor servitor'
/** A dialog the tab strip opens inside the Agent stage is modal over the whole page: its backdrop covers the run bar. */
const DIALOG_CHECKS = [
  ['the Stop dialog is open', (o) => o.dialog?.title === 'Stop the Lexmechanic?', (o) => JSON.stringify(o.dialog)],
  ['the run bar’s Pause run button lies under the dialog’s backdrop', (o) => o.dialog?.pauseHit === 'dialog-backdrop', (o) => JSON.stringify(o.dialog)]
]
/** A role-picker state's cards as the page measured them; empty when it reported none. */
const roleCards = (o) => Array.isArray(o.rolePicker?.cards) ? o.rolePicker.cards : []
/** Each role card as [name, checked, disabled reason], for the epic Agent tab's picker states. */
const cardStates = (o) => JSON.stringify(roleCards(o).map((card) => [card.name, card.checked, card.reason ?? null]))
/** The selection colour (`--ring`, #ea4134) as Chromium computes a border colour. */
const RING = 'rgb(234, 65, 52)'
/** The selected border (DM-1188): the checked enabled card alone is ringed, so the person can see which role is chosen. */
const RING_CHECK = ['the checked enabled card alone has a border in the selection colour', (o) => roleCards(o).length === 2
  && roleCards(o).every((card) => (card.borderColor === RING) === (card.checked && card.reason === null)),
(o) => JSON.stringify(roleCards(o).map((card) => [card.name, card.checked, card.reason ?? null, card.borderColor]))]
/** What every shown role picker must hold: two labelled illustrations, frosted cards, no clipped text and the selected border. */
const ROLE_CARD_CHECKS = [
  ['each card holds its own labelled illustration, at least 96 px square', (o) => roleCards(o).length === 2
    && new Set(roleCards(o).map((card) => card.art)).size === 2
    && roleCards(o).every((card) => matches(card.art, new RegExp(`^${card.name}: \\S`)) && card.artWidth >= 96 && card.artHeight >= 96),
  (o) => JSON.stringify(roleCards(o).map((card) => [card.art, card.artWidth, card.artHeight]))],
  ['both cards are frosted glass', (o) => roleCards(o).length === 2 && roleCards(o).every(frosted)],
  ['no card clips its text or leaves the window', (o) => roleCards(o).length === 2 && roleCards(o).every((card) => card.clipped === false)],
  ['the role names read Magos then Lexmechanic', (o) => JSON.stringify(o.roleNames) === '["Magos","Lexmechanic"]', (o) => JSON.stringify(o.roleNames)],
  RING_CHECK
]
/** The Start run dialog's agent rows (`AgentChoice`), or none. */
const agentRows = (o) => Array.isArray(o.agentChoice) ? o.agentChoice : []
/** The agent-composer state's composers, or none. */
const composersOf = (o) => Array.isArray(o.composers) ? o.composers : []
/** Which of Send and Stop a composer shows: `send`, `stop`, `both` or `none`. */
const composerButtons = (card) => card?.send && card?.stop ? 'both' : card?.send ? 'send' : card?.stop ? 'stop' : 'none'
/** The composer text area's default height in lines (DM-1250's `DEFAULT_HEIGHT`, three lines), whatever its draft. */
export const COMPOSER_DEFAULT_LINES = 3
/** Each composer card's edge handles (`ComposerResizeHandles`), by their accessible names: bottom, then right. */
export const COMPOSER_HANDLES = ['Resize message height', 'Resize message width']
const round = (button) => button?.radius === '50%' && near(button.width, 32) && near(button.height, 32)
const square = (button) => button?.radius === '8px' && near(button.width, 32) && near(button.height, 32)
/** The image-result transcript's thumbnails as the page measured them; empty when it reported none. */
const thumbsOf = (o) => Array.isArray(o.chatImages?.thumbs) ? o.chatImages.thumbs : []
/** Each thumbnail as [under whose item, name, loaded]: the person's two (the second's file gone), then the tool's one. */
const IMAGE_THUMBS = [
  ['you', 'Image from you, 1280x800', true], ['you', 'Image from you, 1024x768 (image missing)', false],
  ['tool', 'Image from agent, 1440x900', true]
]
/**
 * What both image-result states show: thumbnails under the bubble and the tool card, lazy dm-chat-image: pictures, ≤160 px,
 * and, in a chat outside any epic, no Attach as evidence.
 */
const IMAGE_RESULT_CHECKS = [
  ['two thumbnails under the person’s bubble, the gone one a placeholder, and one under the tool card',
    (o) => JSON.stringify(thumbsOf(o).map((thumb) => [thumb.under, thumb.name, thumb.loaded])) === JSON.stringify(IMAGE_THUMBS),
    (o) => JSON.stringify(thumbsOf(o).map((thumb) => [thumb.under, thumb.name, thumb.loaded]))],
  ['every loaded thumbnail is a lazy dm-chat-image: picture', (o) => thumbsOf(o).length === 3
    && thumbsOf(o).filter((thumb) => thumb.loaded).every((thumb) => thumb.scheme === 'dm-chat-image:' && thumb.lazy === true),
  (o) => JSON.stringify(thumbsOf(o).map((thumb) => [thumb.scheme, thumb.lazy]))],
  ['every thumbnail at most 160 px wide', (o) => thumbsOf(o).length === 3 && thumbsOf(o).every((thumb) => thumb.width > 0 && thumb.width <= 160),
    (o) => JSON.stringify(thumbsOf(o).map((thumb) => thumb.width))],
  ['no Attach as evidence outside an epic', (o) => Array.isArray(o.chatImages?.evidence) && o.chatImages.evidence.length === 0,
    (o) => JSON.stringify(o.chatImages?.evidence)]
]
/** The question-form state's questions as the card heads them: the checkbox group and the text field are optional. */
const FORM_LEGENDS = ['Which databases? (optional)', 'Which region?', 'Anything else? (optional)']
/**
 * At 1440 the form shows its checkbox and radio questions and every checked default without scrolling to them; the
 * radios stack one per line (DM-1178), so the last question may sit below the fold of the scrolling fields.
 */
const formAllInView = (card) => JSON.stringify(card?.legendsInView?.slice(0, 2)) === JSON.stringify(FORM_LEGENDS.slice(0, 2))
  && JSON.stringify(card.checkedInView) === '["SQLite","Postgres","US"]'
/** At 1024 the fields scroll inside the card, the first question and its two defaults in view. */
const formScrollsInCard = (card) => card?.legendsInView?.[0] === FORM_LEGENDS[0] && card.fieldsScroll === true
  && JSON.stringify(card.checkedInView?.slice(0, 2)) === '["SQLite","Postgres"]'
/** The last question's text box after the fields scroll to their end: scrolled there when they scroll, then in view and usable. */
const lastTextReachable = (card) => {
  const box = card?.lastTextAfterScroll
  return box != null && (card.fieldsScroll !== true || box.scrolled === true) && box.inside === true && box.enabled === true && box.takesFocus === true
}

/**
 * A checkbox or radio group drawn as a list: its rows in `ul.agent-prompt-checklist`, stacked one per line, with no row
 * border, a transparent row background and every input visible.
 */
const isChecklist = (group) => group?.layout === 'checklist' && group.rows > 0 && group.stacked === true && group.rowBorder === 0
  && JSON.stringify(group.rowBackgrounds) === '["rgba(0, 0, 0, 0)"]' && group.boxesVisible === true
/** Exactly `count` groups, every one a list. */
const checklists = (groups, count) => Array.isArray(groups) && groups.length === count && groups.every(isChecklist)
/** The question-radio-list state's radio groups: three options (labels of 150+ characters), then two and Other. */
const RADIO_LIST_ROWS = [3, 3]
/** Every label shown in full: none cut, and each one longer than 150 characters wrapping to more than one line. */
const labelsWrapInFull = (groups) => Array.isArray(groups) && groups.length === RADIO_LIST_ROWS.length && groups.every((group) =>
  group.labels.length > 0 && group.labels.every((label) => label.clipped === false && (label.length <= 150 || label.lines > 1)))

/**
 * The agent-tree state's shipped tree in document order, as [name, level, parent]: the Magos root, its live workers
 * (Acolyte:DM-2 with its own Inquisitor:DM-2, then Servitor-1) and last the Finished group, which holds Acolyte:DM-1.
 */
const AGENT_TREE_LEVELS = [
  ['Magos', 1, null], ['Acolyte:DM-2', 2, 'Magos'], ['Inquisitor:DM-2', 3, 'Acolyte:DM-2'], ['Servitor-1', 2, 'Magos'],
  ['Finished 1', 2, 'Magos'], ['Acolyte:DM-1', 3, 'Finished 1']
]

/** Where a tree row sits: its aria-level and its parent, the nearest row before it one level up (rows are in document order). */
function placement(o, name) {
  const rows = Array.isArray(o.treeRows) ? o.treeRows : []
  const index = rows.findIndex((row) => row.name === name)
  if (index < 0) return null
  const { level } = rows[index]
  const parent = rows.slice(0, index).findLast((row) => row.level === level - 1)
  return { level, parent: level === 1 ? null : parent?.name ?? null }
}

const describePlacement = (where) => where === null ? 'no such row' : `level ${where.level} under ${where.parent ?? 'no parent'}`

/** One check per agent-tree node: its tree level and parent, reporting where the capture placed it on a mismatch. */
const treeLevelChecks = AGENT_TREE_LEVELS.map(([name, level, parent]) => [
  `${name} at level ${level} under ${parent ?? 'no parent'}`,
  (o) => { const where = placement(o, name); return where !== null && where.level === level && where.parent === parent },
  (o) => describePlacement(placement(o, name))
])

/** What the role picker shows wherever it is captured: Magos checked first, both illustrated glass cards, nothing clipped. */
const ROLE_PICKER_CHECKS = [
  ['the radios are Magos (checked) then Lexmechanic', (o) => JSON.stringify(roleCards(o).map((card) => [card.name, card.checked]))
    === '[["Magos",true],["Lexmechanic",false]]', (o) => JSON.stringify(roleCards(o).map((card) => [card.name, card.checked]))],
  ...ROLE_CARD_CHECKS
]

/** Both model-picker states: the chip on Opus 5.5 · High before Send, an upward glass menu nothing clips, Effort Low to Max. */
const MODEL_PICKER_CHECKS = [
  ['the chip reads Opus 5.5 · High just left of Send', (o) => o.modelPicker?.chip === 'Opus 5.5 · High' && o.modelPicker?.beforeSend === true,
    (o) => JSON.stringify([o.modelPicker?.chip, o.modelPicker?.beforeSend])],
  ['the menu opens upward from the chip, inside the window and below the top of whatever clips it',
    (o) => o.modelPicker?.upward === true && o.modelPicker?.inWindow === true && o.modelPicker?.unclipped === true,
    (o) => JSON.stringify([o.modelPicker?.upward, o.modelPicker?.inWindow, o.modelPicker?.unclipped])],
  ['the Effort control lists Low to Max with High checked', (o) => JSON.stringify(o.modelPicker?.efforts)
    === JSON.stringify(['Low', 'Medium', 'High', 'XHigh', 'Max'].map((label) => ({ label, checked: label === 'High' }))),
  (o) => JSON.stringify(o.modelPicker?.efforts)],
  ['the menu is blurred glass', (o) => matches(o.modelPicker?.surface?.backdropFilter, /blur\(\d+px\)/) && alphaOf(o.modelPicker?.surface?.background) > 0,
    (o) => JSON.stringify(o.modelPicker?.surface)]
]
const LATEST_MODELS = [
  { label: 'Claude', models: ['Fable 5.2', 'Haiku 5.5', 'Mythos 5.2', 'Opus 5.5', 'Sonnet 5.5'] },
  { label: 'Codex', models: ['GPT-6 Astra', 'GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6.1 Terra'] }
]
const EFFORTS = ['Low', 'Medium', 'High', 'XHigh', 'Max']

/**
 * A start surface's Model field (New chat, Start run, the Lexmechanic card) after `model` at `effort` was chosen and the
 * chip opened again: the field and chip, an upward glass menu nothing clips, Default above the latest of each line,
 * and the choice checked.
 */
function startModelChecks(label, dialog, model, effort) {
  const chip = `${model} · ${effort}`
  return [
    [`the ${label} field ${dialog === null ? 'under the role cards' : `in the ${dialog} dialog`} reads ${chip}`,
      (o) => o.modelChoice?.label === label && o.modelChoice.dialog === dialog && o.modelPicker?.chip === chip,
      (o) => JSON.stringify([o.modelChoice, o.modelPicker?.chip])],
    MODEL_PICKER_CHECKS[1],
    MODEL_PICKER_CHECKS[3],
    ['Default leads the latest Claude and Codex groups', (o) => JSON.stringify(o.modelPicker?.groups?.slice(0, 3))
      === JSON.stringify([{ label: 'Default', models: ['Default'] }, ...LATEST_MODELS]), (o) => JSON.stringify(o.modelPicker?.groups)],
    [`${model} is checked, with Effort ${effort} of Low to Max`, (o) => JSON.stringify(o.modelPicker?.checked) === JSON.stringify([model])
      && JSON.stringify(o.modelPicker?.efforts) === JSON.stringify(EFFORTS.map((level) => ({ label: level, checked: level === effort }))),
    (o) => JSON.stringify([o.modelPicker?.checked, o.modelPicker?.efforts])]
  ]
}

/** The Antigravity chip pair of DM-1224: the mode chip just before the model chip, neither clipped nor overlapping the other. */
const ANTIGRAVITY_CHIP_CHECKS = (mode) => [
  [`the mode chip reads ${mode} and the model chip Gemini Neon · High, the mode chip first`,
    (o) => o.modeChip?.chip === mode && o.modeChip.beforeModel === true, (o) => JSON.stringify(o.modeChip)],
  ['the chips do not overlap and neither label is clipped', (o) => o.modeChip?.overlap === false && o.modeChip.clipped === false, (o) => JSON.stringify(o.modeChip)]
]
const ANTIGRAVITY_MODES = ['Auto', 'Ask', 'Accept edits', 'Plan', 'Unattended']

/** DM-1239: the model menu of a Skitarii chat lists Antigravity after the Skitarii models, with the hint that a pick moves the chat. */
const BUSY_MOVE_REASON = 'Finish or stop the current turn first'
const HOST_MENU_CHECKS = [
  ['the chip reads Opus 5.5 · High and the Skitarii groups come first', (o) => o.modelPicker?.chip === 'Opus 5.5 · High' && o.modelPicker.groups?.[0]?.label === 'Claude',
    (o) => JSON.stringify([o.modelPicker?.chip, o.modelPicker?.groups?.[0]])],
  ['an Antigravity group after them, headed Antigravity with the hint Moves this chat to Antigravity',
    (o) => o.modelPicker?.host?.name === 'Antigravity' && o.modelPicker.host.hint === 'Moves this chat to Antigravity' && o.modelPicker.host.afterCurrent === true,
    (o) => JSON.stringify(o.modelPicker?.host)],
  ['the group lists Gemini Neon and shows inside the menu', (o) => o.modelPicker?.host?.rows?.includes('Gemini Neon') === true && o.modelPicker.host.inView === true,
    (o) => JSON.stringify(o.modelPicker?.host)]
]

/** A Codex chat's `model/list` (the `models` golden) as the flat menu shows it, in its own order. */
const CODEX_MODELS = ['GPT-6.2-Sol', 'GPT-6.2-Astra', 'GPT-6.1 Terra', 'GPT-6.1-Sol', 'GPT-6-Astra', 'GPT-6-Sol', 'GPT-6-Luna', 'GPT-5.6-Luna']

/**
 * A Codex chat's chip on `model` at `effort` with its menu open: one flat Codex group in `model/list` order, no More
 * models, GPT-6.2-Sol marked default, `model` checked, Effort Low to Max (never Ultra) and no `codex/` prefix anywhere.
 */
function codexModelChecks(model, effort) {
  return [
    [`the chip reads ${model} · ${effort} just left of Send`, (o) => o.modelPicker?.chip === `${model} · ${effort}` && o.modelPicker?.beforeSend === true,
      (o) => JSON.stringify([o.modelPicker?.chip, o.modelPicker?.beforeSend])],
    MODEL_PICKER_CHECKS[1],
    MODEL_PICKER_CHECKS[3],
    ['one flat Codex group in model/list order and no More models', (o) => JSON.stringify(o.modelPicker?.groups)
      === JSON.stringify([{ label: 'Codex', models: CODEX_MODELS }]) && o.modelPicker?.more === null, (o) => JSON.stringify([o.modelPicker?.groups, o.modelPicker?.more])],
    ['GPT-6.2-Sol alone is marked default', (o) => JSON.stringify(o.modelPicker?.defaults) === '["GPT-6.2-Sol"]', (o) => JSON.stringify(o.modelPicker?.defaults)],
    [`${model} is checked, with Effort ${effort} of Low to Max`, (o) => JSON.stringify(o.modelPicker?.checked) === JSON.stringify([model])
      && JSON.stringify(o.modelPicker?.efforts) === JSON.stringify(EFFORTS.map((level) => ({ label: level, checked: level === effort }))),
    (o) => JSON.stringify([o.modelPicker?.checked, o.modelPicker?.efforts])],
    ['no codex/ prefix is shown', (o) => o.modelPicker?.codexPrefix === false, (o) => JSON.stringify(o.modelPicker?.codexPrefix)]
  ]
}

/** DM-1103's Codex chat: the `shell` command its states show, the reply streamed in after it, and its three questions. */
const CODEX_COMMAND = 'npm test -- src/renderer/src/agentChat'
const CODEX_STREAM = 'All 148 chat tests passed, so nothing failed. The slowest file was AgentChat.test.tsx'
const CODEX_QUESTIONS = ['Which colour do you prefer?', 'Which branch should the fix land on?', 'Which tests should run first?']
/** The `shell` card of `CODEX_COMMAND` as the page reads it, its status pill reading `status`. */
const codexShell = (status) => ({ name: 'Tool call: shell', summary: CODEX_COMMAND, status })
/** Every Codex chat state: the composer's chip names Codex, and the closed model chip reads the goldens' GPT-6.2-Astra · Medium. */
const CODEX_CHAT_CHECKS = [
  ['the composer chip reads Magos · Codex and the model chip GPT-6.2-Astra · Medium',
    (o) => o.codex?.agent === 'Magos · Codex' && o.codex.model === 'GPT-6.2-Astra · Medium', (o) => JSON.stringify([o.codex?.agent, o.codex?.model])]
]

/** The least WCAG contrast of the desktop control badge's text on its fill: AA for body text. */
const BADGE_CONTRAST = 4.5
const DESKTOP_OFF = { text: 'Desktop control: Off', pressed: 'false' }
const desktopOf = (o) => o.desktop ?? {}
const showsDesktop = (o) => JSON.stringify(desktopOf(o))
const NO_BADGE = ['no badge and no Stop', (o) => o.desktop != null && o.desktop.badge === null && o.desktop.stop === false, showsDesktop]
const OFF_CHECKS = [
  ['the "Desktop control: Off" toggle, unpressed', (o) => JSON.stringify(desktopOf(o).toggle) === JSON.stringify(DESKTOP_OFF), showsDesktop],
  NO_BADGE,
  ['no Starting note and no Ended line', (o) => o.desktop?.note === null && o.desktop.ended === null, showsDesktop]
]
const BADGE_CHECKS = [
  [`the light red "Desktop control on" badge (role status) with Stop, its text at least ${BADGE_CONTRAST}:1 on an opaque fill`,
    (o) => o.desktop?.badge?.text === 'Desktop control on' && o.desktop.badge.role === 'status' && o.desktop.badge.fillAlpha === 1
      && o.desktop.badge.contrast >= BADGE_CONTRAST && o.desktop.stop === true && o.desktop.toggle === null, showsDesktop]
]
/** DM-1165: the header's desktop control in each pushed phase, and the lock on the owner's root row alone. */
const DESKTOP_CONTROL_CHECKS = {
  'desktop-header-off': OFF_CHECKS,
  'desktop-antigravity-off': OFF_CHECKS,
  'desktop-header-starting': [
    ['"Starting desktop control" in place of the toggle', (o) => o.desktop?.note === 'Starting desktop control' && o.desktop.toggle === null, showsDesktop],
    NO_BADGE
  ],
  'desktop-header-on': BADGE_CHECKS,
  'desktop-antigravity-on': BADGE_CHECKS,
  'desktop-header-ended': [
    ['the fail-closed end\'s line "Ended: the Escape hook exited (overlay 9 ms, tree 104 ms)" beside the toggle back Off', (o) => o.desktop?.ended === 'Ended: the Escape hook exited (overlay 9 ms, tree 104 ms)'
      && JSON.stringify(o.desktop.toggle) === JSON.stringify(DESKTOP_OFF), showsDesktop],
    NO_BADGE
  ],
  'desktop-tree-lock': [
    ...BADGE_CHECKS,
    ['one lock named "Desktop control on", on the tree\'s root row', (o) => {
      const root = Array.isArray(o.treeRows) ? o.treeRows.find((row) => row.level === 1)?.name : undefined
      return root !== undefined && JSON.stringify(o.desktop?.locks) === JSON.stringify([{ row: root, name: 'Desktop control on' }])
    }, (o) => JSON.stringify([o.desktop?.locks, o.treeRows?.length])]
  ]
}
const DESKTOP_LOCK_NOTE = 'Locked while desktop control is on: press Esc or Stop first'
const DESKTOP_LOCK_ELSEWHERE_NOTE = 'Locked while desktop control is on in another Dark Mechanicus window'
const showsLock = (o) => JSON.stringify(o.desktopLock)
/**
 * A lock state's checks: the one `note` shown, the `locked` buttons enabled before the push and disabled after it, and
 * the `kept` ones (Deny, the draft editor) enabled after it.
 */
function lockChecks(note, locked, kept = []) {
  const named = (list, name) => (list ?? []).find((button) => button.name === name)
  return [
    [`every lock note reading "${note}"`, (o) => Array.isArray(o.desktopLock?.notes) && o.desktopLock.notes.length > 0
      && o.desktopLock.notes.every((shown) => shown === note), showsLock],
    [`${locked.join(', ')} enabled before the push and disabled beside the note after it`, (o) => locked.every((name) =>
      named(o.desktopLock?.before, name)?.disabled === false && named(o.desktopLock.after, name)?.disabled === true), showsLock],
    ...kept.length === 0 ? [] : [[`${kept.join(', ')} still enabled`, (o) => kept.every((name) => named(o.desktopLock?.after, name)?.disabled === false), showsLock]]
  ]
}
const SITE_LOCKED = ['Allow once', 'Always allow']
/** DM-1163: each human-only control locked with its note while desktop control is on (D §5.6). */
const DESKTOP_LOCK_CHECKS = {
  'desktop-locked-checkpoint': lockChecks(DESKTOP_LOCK_NOTE, ['Approve & advance to Sprint 3'], ['Edit draft to change the gate']),
  'desktop-locked-kanban': lockChecks(DESKTOP_LOCK_NOTE, ['Approve', 'Kick back']),
  'desktop-locked-origin': lockChecks(DESKTOP_LOCK_NOTE, SITE_LOCKED, ['Deny']),
  'desktop-locked-elsewhere': lockChecks(DESKTOP_LOCK_ELSEWHERE_NOTE, SITE_LOCKED, ['Deny'])
}

/** The agent tab's fixture page title, and the private tab's label (red-team Fix 55) beside it. */
const BROWSER_TAB = 'Getting started · Fixture docs'
const PRIVATE_TAB = "Private tab (agents can't see this; sign-ins here don't carry over)"
/** The preview's own label over an empty page area: no native view exists there, so a capture proves the chrome only. */
const PAGE_STAND_IN = 'Preview only: the agent’s page is drawn here by the native browser view'
/**
 * What every Browser state shows: the rail widened to max(420 px, 45% of the stage) from its narrower Agents width, the
 * ownership badge, Stop agent enabled only while an agent drives, the toggle reading Take control or Hand back beside
 * it, and the preview-only label wherever the page area holds no note of its own.
 */
function browserChecks(badge, { stop, toggle, tabs = [BROWSER_TAB] }) {
  const panel = (o) => o.browserPanel ?? {}
  const controls = ['Stop agent', toggle]
  return [
    ['the rail is open at max(420 px, 45% of the stage)', (o) => typeof panel(o).stageWidth === 'number'
      && near(o.railWidth, Math.max(420, 0.45 * panel(o).stageWidth)), (o) => JSON.stringify([o.railWidth, panel(o).stageWidth])],
    ['the Browser rail is wider than the rail was on its Agents tab', (o) => matches(panel(o).agentsRail?.tab, /^Agents\b/)
      && typeof panel(o).agentsRail.width === 'number' && panel(o).agentsRail.width + 1 < o.railWidth,
      (o) => JSON.stringify([panel(o).agentsRail ?? null, o.railWidth])],
    [`the badge reads ${badge}`, (o) => panel(o).badge === badge, (o) => JSON.stringify(panel(o).badge)],
    [`Stop agent is ${stop ? 'enabled' : 'disabled'}`, (o) => panel(o).stopEnabled === stop, (o) => JSON.stringify(panel(o).stopEnabled)],
    [`the toggle reads ${toggle}`, (o) => panel(o).toggle === toggle, (o) => JSON.stringify(panel(o).toggle)],
    [`the controls are ${JSON.stringify(controls)}`, (o) => JSON.stringify(panel(o).controls) === JSON.stringify(controls),
      (o) => JSON.stringify(panel(o).controls)],
    [`the tab strip reads ${JSON.stringify(tabs)}`, (o) => JSON.stringify(panel(o).tabs) === JSON.stringify(tabs), (o) => JSON.stringify(panel(o).tabs)],
    ['an empty page area carries the preview-only label, and a page note replaces it',
      (o) => panel(o).pageStandIn === (panel(o).page === '' ? PAGE_STAND_IN : null), (o) => JSON.stringify([panel(o).page, panel(o).pageStandIn])]
  ]
}

/** The folder's always-allowed sites the Sites state seeds, and the page area's note while the popover hides the view. */
const BROWSER_SITES = ['https://docs.example.com', 'https://github.com', 'http://127.0.0.1:4173']
const BROWSER_HIDDEN = 'Browser hidden while Sites is open'
const SITE_BUTTONS = ['Allow once', 'Always allow', 'Deny']

/** The page area's note while the camera's popover hides the view, and why a chat with no composer cannot add. */
const CAMERA_HIDDEN = 'Browser hidden while the capture is open'
const CAMERA_NO_COMPOSER = 'No message is open for this chat here. Open its chat to add the capture to a message.'

/** The camera's popover inside the panel over the hidden page area: its loaded thumbnail, both actions and its notes. */
function cameraCheck({ add, notes }) {
  const buttons = [{ text: 'Add to message', enabled: add }, { text: 'Attach as evidence', enabled: true }]
  const camera = (o) => o.browserPanel?.camera ?? null
  return [`the capture popover shows its thumbnail, ${JSON.stringify(buttons)} and ${JSON.stringify(notes)} inside the panel over the hidden page area`,
    (o) => camera(o)?.thumbLoaded === true && JSON.stringify(camera(o).buttons) === JSON.stringify(buttons)
      && JSON.stringify(camera(o).notes) === JSON.stringify(notes) && camera(o).inPanel === true && o.browserPanel.page === CAMERA_HIDDEN,
    (o) => JSON.stringify([camera(o), o.browserPanel?.page])]
}

/**
 * The site card headed by who asked, labelled by the origin, with its three answers, docked in one place only: above a
 * GUI chat's composer, or (a terminal chat) in the Browser panel above the page area the native view covers.
 */
function siteCardCheck(heading, origin, where = 'chat') {
  const [key, other, place] = where === 'chat' ? ['siteCard', 'panelSiteCard', 'the chat docks'] : ['panelSiteCard', 'siteCard', 'the Browser panel docks']
  const card = (o) => o.browserPanel?.[key] ?? null
  return [`${place} the site card "${heading}" above ${where === 'chat' ? 'the composer' : 'the page area'}, and only there`,
    (o) => card(o)?.heading === heading && card(o).label === origin && JSON.stringify(card(o).buttons) === JSON.stringify(SITE_BUTTONS)
      && card(o).above === true && (o.browserPanel?.[other] ?? null) === null,
    (o) => JSON.stringify([card(o), o.browserPanel?.[other] ?? null])]
}

/** What each state must show, beyond the fields every state reports: [description, check, observed?]. */
const STATE_CHECKS = {
  graph: [['the Plan graph is present', (o) => o.planGraph === true], ['no Agent chat region', (o) => o.agentChatRegion === false]],
  'header-long': [
    ['the Plan graph is present', (o) => o.planGraph === true],
    ['the long breadcrumb and title truncate', (o) => o.header?.crumbTruncated === true && o.header?.titleTruncated === true]
  ],
  'agent-empty': [
    ['no plan graph, list or scorecard', (o) => !o.planGraph && !o.planList && !o.scorecard],
    ['the Magos card shows the active run’s reason and Lexmechanic is checked', (o) => cardStates(o)
      === '[["Magos",false,"A run is active; its Magos is in the list"],["Lexmechanic",true,null]]', cardStates],
    RING_CHECK
  ],
  'epic-agent-picker': [
    ['the empty Agent tab’s radios are Magos (checked) then Lexmechanic, both enabled', (o) => cardStates(o)
      === '[["Magos",true,null],["Lexmechanic",false,null]]', cardStates],
    ...ROLE_CARD_CHECKS
  ],
  'agent-tool': [['the tree lists Magos and the subagent Acolyte:DM-785', (o) => rowNamed(o, 'Magos') && rowNamed(o, 'Acolyte:DM-785')]],
  'agent-approval': [['a docked card heading', (o) => matches(o.cardHeading, /wants your approval/)]],
  'agent-worker': [['Acolyte:DM-2 is selected', (o) => rowNamed(o, 'Acolyte:DM-2')?.selected === true]],
  'agent-legacy-thread': [
    ['the legacy parent Servitor-2 is selected beside its nested Servitor-3 and the stamped Servitor-1, each named once',
      (o) => rowNamed(o, 'Servitor-2')?.selected === true && rowNamed(o, 'Servitor-3') && rowNamed(o, 'Servitor-1')
        && new Set(o.treeRows.map((row) => row.name)).size === o.treeRows.length]
  ],
  'agent-tree': [
    ['railWidth is 280±1', (o) => near(o.railWidth, 280)],
    ['the Finished 1 group is collapsed by default', (o) => o.finishedExpandedAtStart === false],
    ...treeLevelChecks
  ],
  'rail-collapsed': [['railWidth is 40±1', (o) => near(o.railWidth, 40)]],
  'landing-notification': [
    ['railWidth is 280±1 with no Expand click', (o) => near(o.railWidth, 280)],
    ['Acolyte:DM-2 is selected', (o) => rowNamed(o, 'Acolyte:DM-2')?.selected === true]
  ],
  'landing-activity': [
    ['railWidth is 280±1 with no Expand click', (o) => near(o.railWidth, 280)],
    ['no ticket panel over the rail', (o) => o.ticketPanel === false],
    ['Acolyte:DM-1 is selected inside the opened Finished 1 group',
      (o) => rowNamed(o, 'Acolyte:DM-1')?.selected === true && placement(o, 'Acolyte:DM-1')?.parent === 'Finished 1',
      (o) => describePlacement(placement(o, 'Acolyte:DM-1'))]
  ],
  'chat-rail': [
    ['the Chat agents rail is right of the chat', (o) => o.railRightOfStage === true],
    ['Inquisitor:DM-2 is selected', (o) => rowNamed(o, 'Inquisitor:DM-2')?.selected === true]
  ],
  'chat-watch-only': [
    ['the read-only prompt heading shows', (o) => matches(o.cardHeading, /wants your approval/)],
    ['no composer', (o) => o.composerHeights?.idle === null && o.composerHeights?.busy === null, (o) => JSON.stringify(o.composerHeights)]
  ],
  'chat-rail-collapsed': [
    ['no Chat agents rail', (o) => o.railWidth === null],
    ['the Agents toggle reads collapsed', (o) => o.agentsPressed === 'false']
  ],
  'chat-rail-legacy': [
    ['the Chat agents rail is right of the chat', (o) => o.railRightOfStage === true],
    ['the legacy and stamped helpers are Servitor-2 (selected) and Servitor-1, each named once',
      (o) => rowNamed(o, 'Servitor-2')?.selected === true && rowNamed(o, 'Servitor-1')
        && new Set(o.treeRows.map((row) => row.name)).size === o.treeRows.length]
  ],
  'agent-todos': [
    ['a To-dos header', (o) => matches(o.todosHeader, /To-dos/)],
    ['task rows', (o) => o.todoRows > 5],
    ['the task list scrolls', (o) => o.todoListScrolls === true],
    ['the active row is inside the list', (o) => o.activeRowVisible === true],
    ['the activity line reads Working … · Bash', (o) => matches(o.activityLine, /^Working .* · Bash$/)]
  ],
  'agent-todos-collapsed': [
    ['the collapsed header shows the active task', (o) => matches(o.todosHeader, /Implementing the card/)],
    ['no task rows', (o) => o.todoRows === 0]
  ],
  'agent-stalled': [['the activity line reads No activity for 31s', (o) => matches(o.activityLine, /^No activity for 31s(?!\d)/)]],
  'agent-changes': [['the Changes header lists 2 files', (o) => o.changesHeader === 'Changes · 2 files']],
  'agent-approval-named': [
    ['the card is headed Acolyte:DM-442 wants to run a command and holds npm test', (o) => o.cardHeading === 'Acolyte:DM-442 wants to run a command'
      && matches(o.cardRequest, /npm test/), (o) => JSON.stringify([o.cardHeading, o.cardRequest])],
    ['the card says The Magos asks you', (o) => matches(o.cardArbitration, /^The Magos asks you: \S/)]
  ],
  // The Magos's folder chat runs an Acolyte, an Inquisitor and a Servitor; the epic Magos's chat has no sub-agent, so
  // the Magos leads alone there.
  'antics-folder': [...anticsStageChecks('folder', FOLDER_CAST, 'working working working working'), playing('magos', 'herd'),
    playing('acolyte', 'type'), playing('inquisitor', 'inspect'), playing('servitor', 'carry')],
  'antics-epic': [...anticsStageChecks('epic', 'magos', 'working'),
    ...GLASS_STAGE_CHECKS.filter(([description]) => !description.startsWith('the rail is open'))],
  'antics-lexmechanic': anticsStageChecks('folder', 'lexmechanic servitor servitor', 'working working working', 'lexmechanic'),
  'antics-wave': [...anticsStageChecks('folder', FOLDER_CAST, 'working working waiting working'), playing('inquisitor', 'wave')],
  'antics-stumble': [...anticsStageChecks('folder', FOLDER_CAST, 'working failed working working'), playing('acolyte', 'stumble')],
  'antics-bubble': [...anticsStageChecks('folder', FOLDER_CAST, 'working working waiting working'), ...BUBBLE_CHECKS],
  'antics-bubble-epic': [...anticsStageChecks('epic', 'magos', 'working'), ...BUBBLE_CHECKS],
  'antics-bubble-behind-pane': [...anticsStageChecks('folder', 'magos', 'working'), ...BUBBLE_BEHIND_PANE_CHECKS],
  'antics-bubble-behind-pane-epic': [...anticsStageChecks('epic', 'magos', 'working'), ...BUBBLE_BEHIND_PANE_CHECKS],
  'antics-bubble-menu': [...BUBBLE_LAYER_CHECKS, ...MENU_OVER_BUBBLE_CHECKS],
  'antics-poke': [...anticsStageChecks('folder', FOLDER_CAST, 'working working waiting working'), ...POKE_CHECKS],
  'antics-off': ANTICS_OFF_CHECKS,
  'antics-still': ANTICS_STILL_CHECKS,
  // The floor stations allowing inspect (cogitator-a and -c) are held by the Acolyte and the Techmarine, so only the
  // catwalk's cogitator-b is left to the Inquisitor; the capture records its real action while it stands in the band.
  'antics-techmarine-lead': [...anticsStageChecks('epic', 'techmarine acolyte inquisitor', 'repairing working working', 'techmarine'),
    ...techmarineChecks('repairing'), playing('acolyte', 'type')],
  'antics-techmarine-repairing': [...anticsStageChecks('epic', VISIT_CAST, 'working repairing working waiting working'), ...REPAIR_CHECKS,
    ...techmarineChecks('repairing', 'repair')],
  'antics-techmarine-fixed': [...anticsStageChecks('epic', VISIT_CAST, 'working fixed working waiting working'),
    ...techmarineChecks('fixed', 'salute')],
  // DM-1176: the floor on the composer (or a docked card) and the transcript pane clear of the scene, on both surfaces.
  'antics-floor-anchor': [...anticsStageChecks('folder', FOLDER_CAST, 'working working working working'), ...FLOOR_ANCHOR_CHECKS],
  'antics-floor-anchor-epic': [...anticsStageChecks('epic', 'magos', 'working'), ...FLOOR_ANCHOR_CHECKS],
  'antics-floor-anchor-docked': [...anticsStageChecks('folder', FOLDER_CAST, 'working working waiting working'), ...FLOOR_DOCKED_CHECKS],
  // The epic fixture's pending prompt leaves the Magos's node status as it was, so it keeps working (no needs-you wave).
  'antics-floor-anchor-docked-epic': [...anticsStageChecks('epic', 'magos', 'working'), ...FLOOR_DOCKED_CHECKS],
  'epic-agent-dialog': DIALOG_CHECKS,
  'agent-glass': GLASS_STAGE_CHECKS,
  'epic-agent-glass': [
    ...GLASS_STAGE_CHECKS,
    ['the Magos tab is selected and joined to the glass header', (o) => matches(o.agentTabs?.tabs?.find((tab) => tab.selected)?.name, /^Magos(?:,|$)/)
      && o.agentTabs.activeJoined === true, (o) => JSON.stringify(o.agentTabs)],
    ['the docked approval card is frosted glass', (o) => matches(o.cardHeading, / wants /) && frosted(o.glass?.card),
      (o) => JSON.stringify(o.glass?.card)],
    ...DOCKED_CARD_CHECKS
  ],
  'agent-glass-solid': [
    ['the page matches reduced transparency', (o) => o.glass?.reducedTransparency === true, (o) => JSON.stringify(o.glass?.reducedTransparency)],
    ['the rail is open at 280 px right of the chat', (o) => near(o.railWidth, 280) && o.railRightOfStage === true,
      (o) => JSON.stringify([o.railWidth, o.railRightOfStage])],
    ...GLASS_PANES.map(([key, name]) => [`${name} is a solid panel (alpha 1, no backdrop filter) and reports its alpha`,
      (o) => solid(o.glass?.[key]) && reportsAlpha(o.glass[key]), (o) => JSON.stringify(o.glass?.[key])])
  ],
  'agent-role-picker': ROLE_PICKER_CHECKS,
  'new-chat-picker': [
    ['the Start a new chat dialog shows the role picker above the First prompt field',
      (o) => o.newChat?.title === 'Start a new chat' && o.newChat.pickerAbovePrompt === true, (o) => JSON.stringify(o.newChat)],
    ['the dialog shows Start without scrolling', (o) => o.newChat?.scrolls === false],
    ...ROLE_PICKER_CHECKS
  ],
  'agent-magos-decided': [
    ['the record reads Asked by Acolyte:DM-442 and Denied by the Magos with its reason',
      (o) => matches(o.approvalRecord, /Asked by Acolyte:DM-442/) && matches(o.approvalRecord, /Denied by the Magos/)
        && matches(o.approvalRecord, /The Magos decided: \S/)]
  ],
  'agent-needs-you': [
    ['the header reads 4 needs you, the Magos’s browser site among them', (o) => matches(o.needsYouHeader, /^4 needs you/)],
    ['four badged rows, the unwatched planner’s and the Magos’s among them', (o) => o.badgedRows === 4]
  ],
  'agent-composer': [
    ['two composers: the idle one with Send and no Stop, the busy one with Stop and no Send',
      (o) => Array.isArray(o.composers) && o.composers.length === 2 && composerButtons(o.composers[0]) === 'send'
        && composerButtons(o.composers[1]) === 'stop',
      (o) => JSON.stringify(o.composers?.map(composerButtons))],
    ['each composer is a frosted glass card rounded 16 px or more, at most 760 px wide',
      (o) => composersOf(o).every((card) => frosted(card) && parseFloat(card.radius) >= 16 && card.width <= 760),
      (o) => JSON.stringify(composersOf(o).map(({ radius, background, backdropFilter, width }) => ({ radius, background, backdropFilter, width })))],
    ['a round 32 px Send and a square 32 px Stop', (o) => round(composersOf(o)[0]?.send) && square(composersOf(o)[1]?.stop),
      (o) => JSON.stringify([composersOf(o)[0]?.send, composersOf(o)[1]?.stop])],
    ['both composers chip the agent, the context and 2 queued', (o) => composersOf(o).length === 2 && composersOf(o).every((card) =>
      JSON.stringify(card.chips) === JSON.stringify(['Magos · Skitarii', 'dark-mechanicus', '2 queued'])),
      (o) => JSON.stringify(composersOf(o).map((card) => card.chips))],
    ['both text areas keep the person’s fixed three-line height (DM-1250): the idle two-line draft does not grow it, the empty busy one does not shrink it',
      (o) => composersOf(o).length === 2 && composersOf(o).every((card) => card.lines === COMPOSER_DEFAULT_LINES),
      (o) => JSON.stringify(composersOf(o).map((card) => card.lines))],
    ['each composer has its two edge handles: the bottom one for the height, the right one for the width',
      (o) => composersOf(o).length === 2 && composersOf(o).every((card) => JSON.stringify(card.resizeHandles) === JSON.stringify(COMPOSER_HANDLES)),
      (o) => JSON.stringify(composersOf(o).map((card) => card.resizeHandles))],
    ['both placeholders reply to the Magos', (o) => composersOf(o).every((card) => card.placeholder === 'Reply to Magos…')],
    ['the idle and busy composers stand the same height: a draft never resizes the card', (o) => o.composerHeights?.busy > 0
      && o.composerHeights.idle === o.composerHeights.busy, (o) => JSON.stringify(o.composerHeights)]
  ],
  'chat-images': [
    ['four image chips and no transcript thumbnail', (o) => o.imageChips === 4 && o.thumbnails === 0,
      (o) => JSON.stringify([o.imageChips, o.thumbnails])],
    ['one composer holding four loaded image thumbnails, each removable', (o) => composersOf(o).length === 1
      && composersOf(o)[0].images?.chips === 4 && composersOf(o)[0].images?.loaded === 4 && composersOf(o)[0].images?.removable === 4,
      (o) => JSON.stringify(composersOf(o).map((card) => card.images))],
    ['the chips sit inside the card above the text area', (o) => composersOf(o)[0]?.images?.aboveText === true],
    ['a round "+" attach button leads the row', (o) => composersOf(o)[0]?.attach?.radius === '50%',
      (o) => JSON.stringify(composersOf(o)[0]?.attach)],
    ['Send is enabled with the images', (o) => composerButtons(composersOf(o)[0]) === 'send' && composersOf(o)[0]?.sendEnabled === true],
    ['the fifth image is refused inline', (o) => composersOf(o)[0]?.images?.alert === 'At most 4 images can go with one message.',
      (o) => JSON.stringify(composersOf(o)[0]?.images?.alert)]
  ],
  'question-multi': [
    ['a docked multi-select question with its legend and no step counter', (o) => o.questionCard?.progress === null
      && matches(o.questionCard?.legend, /\S/), (o) => JSON.stringify(o.questionCard)],
    ['Lint and Unit tests checked among the checkboxes, reading 2 selected', (o) => o.questionCard?.checkboxes >= 2
      && JSON.stringify(o.questionCard?.checked) === '["Lint","Unit tests"]' && o.questionCard?.count === '2 selected',
    (o) => JSON.stringify(o.questionCard)],
    ['an enabled Submit', (o) => o.questionCard?.submitEnabled === true, (o) => JSON.stringify(o.questionCard)],
    ['two options checked', (o) => o.checkedCount === 2, (o) => JSON.stringify(o.checkedCount)],
    ['both checked options in view, or in a short window Lint visible and the list scrolling to Unit tests',
      (o) => JSON.stringify(o.questionCard?.checkedInView) === '["Lint","Unit tests"]'
        || (o.dockedCard?.viewport?.height < DEFAULT_VIEWPORT.height && o.questionCard?.checkedInView?.[0] === 'Lint'
          && o.questionCard.choicesScroll === true), (o) => JSON.stringify(o.questionCard)],
    ...DOCKED_CARD_CHECKS,
    ['the options as a checklist: stacked one per line, no row border or background, every checkbox visible',
      (o) => checklists(o.questionCard?.checklists, 1), (o) => JSON.stringify(o.questionCard?.checklists)]
  ],
  'question-form': [
    ['one docked glass-strong card headed Answer 3 questions', (o) => o.formCard?.cards === 1 && o.formCard.glassStrong === true
      && o.formCard.heading === 'Answer 3 questions', (o) => JSON.stringify(o.formCard)],
    ['every question at once: a checkbox group, a radio group and a text field under their legends', (o) =>
      JSON.stringify(o.formCard?.legends) === JSON.stringify(FORM_LEGENDS) && JSON.stringify(o.formCard?.kinds) === '["checkbox","radio","text"]',
    (o) => JSON.stringify([o.formCard?.legends, o.formCard?.kinds])],
    ['the defaults checked: SQLite and Postgres, and US', (o) => JSON.stringify(o.formCard?.checked) === '[["SQLite","Postgres"],["US"],[]]',
      (o) => JSON.stringify(o.formCard?.checked)],
    ['one enabled Submit, reading 3 of 3 answered', (o) => o.formCard?.submits === 1 && o.formCard.submitEnabled === true
      && o.formCard.count === '3 of 3 answered', (o) => JSON.stringify(o.formCard)],
    ['at 1440 the checkbox and radio questions and every checked default in view; at 1024 the fields scroll inside the card with the first question and its defaults in view',
      (o) => o.state?.endsWith('-1440') ? formAllInView(o.formCard) : formScrollsInCard(o.formCard),
      (o) => JSON.stringify([o.formCard?.legendsInView, o.formCard?.fieldsScroll, o.formCard?.checkedInView])],
    ['Submit in view', (o) => o.formCard?.submitInView === true, (o) => JSON.stringify(o.formCard)],
    ['the last (text) question reachable and answerable: once the fields are scrolled to their end its box sits inside them and the window, enabled and taking focus',
      (o) => lastTextReachable(o.formCard), (o) => JSON.stringify([o.formCard?.fieldsScroll, o.formCard?.lastTextAfterScroll])],
    ['the transcript keeps at least its declared minimum height beside the card', (o) => o.formCard?.transcriptMin > 0
      && o.formCard?.transcriptHeight >= o.formCard?.transcriptMin, (o) => JSON.stringify(o.formCard)],
    ['the checkbox and radio groups as lists: stacked one per line, no row border or background, every input visible',
      (o) => checklists(o.formCard?.checklists, 1) && checklists(o.formCard?.radioLists, 1),
      (o) => JSON.stringify([o.formCard?.checklists, o.formCard?.radioLists])]
  ],
  'question-checklist-long': [
    ['a docked multi-select question of nine checklist lines with Other last, nothing checked, 0 selected and Submit disabled',
      (o) => o.questionCard?.checkboxes === 9 && o.questionCard.otherLast === true && JSON.stringify(o.questionCard.checked) === '[]'
        && o.questionCard.count === '0 selected' && o.questionCard.submitEnabled === false, (o) => JSON.stringify(o.questionCard)],
    ['the nine lines as a checklist: stacked one per line, no row border or background, every checkbox visible',
      (o) => checklists(o.questionCard?.checklists, 1) && o.questionCard.checklists[0].rows === 9, (o) => JSON.stringify(o.questionCard?.checklists)],
    ['the lines scroll inside the card', (o) => o.questionCard?.choicesScroll === true, (o) => JSON.stringify(o.questionCard?.choicesScroll)],
    ['Submit in view', (o) => o.questionCard?.submitInView === true, (o) => JSON.stringify(o.questionCard)],
    ['the transcript keeps at least its declared minimum height beside the card', (o) => o.questionCard?.transcriptMin > 0
      && o.questionCard?.transcriptHeight >= o.questionCard?.transcriptMin, (o) => JSON.stringify(o.questionCard)]
  ],
  'question-radio-list': [
    ['one docked form of two single-choice questions and a checkbox group, every question answered',
      (o) => o.formCard?.cards === 1 && JSON.stringify(o.formCard.kinds) === '["radio","radio","checkbox"]' && o.formCard.count === '3 of 3 answered'
        && o.formCard.submits === 1 && o.formCard.submitEnabled === true, (o) => JSON.stringify(o.formCard)],
    ['the first default and Other chosen, Vitest and Typecheck checked',
      (o) => JSON.stringify(o.formCard?.checked?.[0]?.map((label) => label?.slice(0, 7))) === '["Land it"]' && JSON.stringify(o.formCard?.checked?.slice(1)) === '[["Other"],["Vitest","Typecheck"]]',
      (o) => JSON.stringify(o.formCard?.checked)],
    ['both radio groups as lists like the checklist: stacked one per line, no row border or background, every radio visible',
      (o) => checklists(o.formCard?.radioLists, 2) && JSON.stringify(o.formCard.radioLists.map((group) => group.rows)) === JSON.stringify(RADIO_LIST_ROWS)
        && checklists(o.formCard?.checklists, 1), (o) => JSON.stringify([o.formCard?.radioLists, o.formCard?.checklists])],
    ['every option label in full: none cut with an ellipsis, the long ones wrapped', (o) => labelsWrapInFull(o.formCard?.radioLabels),
      (o) => JSON.stringify(o.formCard?.radioLabels)],
    ['the Other box last, under every option and indented to the labels', (o) => o.formCard?.radioLabels?.[1]?.otherLast === true
      && Math.abs(o.formCard.radioLabels[1].otherIndent) <= 1, (o) => JSON.stringify(o.formCard?.radioLabels?.[1])],
    ['Submit in view', (o) => o.formCard?.submitInView === true, (o) => JSON.stringify(o.formCard)]
  ],
  'question-single': [
    ['a docked single question with its heading, step counter and one Submit, no answer buttons', (o) => o.singleCard?.heading === 'Which branch should the worker start from?'
      && o.singleCard.progress === 'Question 1 of 2' && JSON.stringify(o.singleCard.buttons) === '["Submit"]', (o) => JSON.stringify(o.singleCard)],
    ['its options as a radio list like the checklist: stacked one per line, no row border or background, every radio visible',
      (o) => isChecklist(o.singleCard?.list) && o.singleCard.list.rows === 3, (o) => JSON.stringify(o.singleCard?.list)],
    ['every label in full, the long one wrapped, and the Other box last, indented to the labels', (o) => labelsWrapInFull([o.singleCard, o.singleCard])
      && o.singleCard.otherLast === true && Math.abs(o.singleCard.otherIndent) <= 1, (o) => JSON.stringify(o.singleCard)],
    ['the first option chosen and Submit enabled', (o) => o.singleCard?.checked?.length === 1 && o.singleCard.checked[0]?.startsWith('The sprint integration branch')
      && o.singleCard.submitEnabled === true, (o) => JSON.stringify(o.singleCard?.checked)]
  ],
  'question-html-form': [
    ['one docked glass-strong card headed Answer 6 questions with its Submit enabled, reading 6 of 6 answered',
      (o) => o.formCard?.cards === 1 && o.formCard.glassStrong === true && o.formCard.heading === 'Answer 6 questions'
        && o.formCard.submits === 1 && o.formCard.submitEnabled === true && o.formCard.count === '6 of 6 answered', (o) => JSON.stringify(o.formCard)],
    ['the six fieldsets titled by their numbered legends: radio, radio, checkbox, radio, radio, checkbox',
      (o) => o.formCard?.legends?.length === 6 && o.formCard.legends.every((legend, index) => legend?.startsWith(`${index + 1}. `))
        && JSON.stringify(o.formCard.kinds) === '["radio","radio","checkbox","radio","radio","checkbox"]',
      (o) => JSON.stringify([o.formCard?.legends, o.formCard?.kinds])],
    ['the agent’s defaults checked: one per radio group, three extras and all six assumptions',
      (o) => JSON.stringify(o.formCard?.checked?.map((labels) => labels.length)) === '[1,1,3,1,1,6]', (o) => JSON.stringify(o.formCard?.checked)],
    ['Submit in view', (o) => o.formCard?.submitInView === true, (o) => JSON.stringify(o.formCard)]
  ],
  'question-form-decline': [
    ['a docked question headed that the form cannot be shown here, Decline its only option, chosen, and one enabled Submit',
      (o) => o.singleCard?.heading === "The agent's form cannot be shown here" && JSON.stringify(o.singleCard.buttons) === '["Submit"]'
        && o.singleCard.list?.rows === 1 && JSON.stringify(o.singleCard.checked) === '["Decline"]' && o.singleCard.submitEnabled === true,
      (o) => JSON.stringify(o.singleCard)]
  ],
  'model-picker': [
    ...MODEL_PICKER_CHECKS,
    ['Claude and Codex groups list the latest of each line', (o) => JSON.stringify(o.modelPicker?.groups) === JSON.stringify(LATEST_MODELS),
      (o) => JSON.stringify(o.modelPicker?.groups)],
    ['Opus 5.5 is checked and a collapsed More models expander follows the groups', (o) => JSON.stringify(o.modelPicker?.checked) === '["Opus 5.5"]'
      && o.modelPicker?.more?.name === 'More models' && o.modelPicker?.more?.expanded === 'false',
    (o) => JSON.stringify([o.modelPicker?.checked, o.modelPicker?.more])]
  ],
  'antigravity-chat': [
    ...ANTIGRAVITY_CHIP_CHECKS('Auto'),
    ['the menu is closed', (o) => o.modeChip?.menu === null, (o) => JSON.stringify(o.modeChip?.menu)],
    ['the Changes card lists the agy write and edit as two files', (o) => o.changesHeader === 'Changes · 2 files', (o) => JSON.stringify(o.changesHeader)]
  ],
  'antigravity-mode-menu': [
    ...ANTIGRAVITY_CHIP_CHECKS('Ask'),
    ['the menu lists Auto, Ask, Accept edits, Plan and Unattended with Ask checked', (o) => JSON.stringify(o.modeChip?.menu?.labels) === JSON.stringify(ANTIGRAVITY_MODES)
      && JSON.stringify(o.modeChip.menu.checked) === '["Ask"]', (o) => JSON.stringify(o.modeChip?.menu)],
    ['only Unattended is disabled, with the restart reason shown', (o) => JSON.stringify(o.modeChip?.menu?.disabled)
      === '[{"label":"Unattended","reason":"Restarts the chat: wait until it is idle"}]', (o) => JSON.stringify(o.modeChip?.menu?.disabled)],
    ['the menu opens upward from the chip and stays inside the window and whatever clips it',
      (o) => o.modeChip?.menu?.upward === true && o.modeChip.menu.inWindow === true && o.modeChip.menu.unclipped === true, (o) => JSON.stringify(o.modeChip?.menu)]
  ],
  'model-menu-two-hosts': [
    ...HOST_MENU_CHECKS,
    ['the Antigravity group is enabled and carries no refusal', (o) => o.modelPicker?.host?.reason === null && o.modelPicker.host.disabledRows === 0,
      (o) => JSON.stringify(o.modelPicker?.host)]
  ],
  'model-menu-move-disabled': [
    ...HOST_MENU_CHECKS,
    [`every Antigravity row is disabled and the group gives the reason "${BUSY_MOVE_REASON}"`,
      (o) => o.modelPicker?.host?.reason === BUSY_MOVE_REASON && o.modelPicker.host.disabledRows === o.modelPicker.host.rows.length,
      (o) => JSON.stringify(o.modelPicker?.host)]
  ],
  'transcript-host-change': [
    ['one marker line reading Moved to Antigravity with the model label', (o) => JSON.stringify(o.hostChanges) === '["Moved to Antigravity · Gemini Neon"]',
      (o) => JSON.stringify(o.hostChanges)]
  ],
  'codex-model-picker': codexModelChecks('GPT-6.2-Astra', 'Low'),
  'codex-model-chosen': codexModelChecks('GPT-6.1 Terra', 'High'),
  ...DESKTOP_CONTROL_CHECKS,
  ...DESKTOP_LOCK_CHECKS,
  'codex-transcript': [
    ...CODEX_CHAT_CHECKS,
    ['the completed shell card of the test run', (o) => JSON.stringify(o.codex?.tools) === JSON.stringify([codexShell('Done')]),
      (o) => JSON.stringify(o.codex?.tools)],
    ['the final answer streaming in after it, with Stop in place of Send', (o) => o.codex?.stream === CODEX_STREAM && o.codex.stop === true
      && o.codex.approvalButtons === null, (o) => JSON.stringify([o.codex?.stream, o.codex?.stop, o.codex?.approvalButtons])]
  ],
  'codex-approval': [
    ...CODEX_CHAT_CHECKS,
    ['the running shell card', (o) => JSON.stringify(o.codex?.tools) === JSON.stringify([codexShell('Running')]), (o) => JSON.stringify(o.codex?.tools)],
    [`the docked card asks to run ${CODEX_COMMAND} with Allow, Allow for this chat and Deny`,
      (o) => o.cardHeading === 'The agent wants to run a command' && o.cardRequest?.includes(CODEX_COMMAND)
        && JSON.stringify(o.codex?.approvalButtons) === '["Allow","Allow for this chat","Deny"]',
      (o) => JSON.stringify([o.cardHeading, o.cardRequest, o.codex?.approvalButtons])]
  ],
  'summoned-agent-tree': [
    ['Acolyte:DM-9 is a node labelled Antigravity', (o) => rowNamed(o, 'Acolyte:DM-9') && JSON.stringify(o.summoned?.hostLabels) === '["Antigravity"]',
      (o) => JSON.stringify([o.treeRows?.map((row) => row.name), o.summoned?.hostLabels])],
    ['the child’s approval is docked under its callsign, in the parent’s view', (o) => JSON.stringify(o.summoned?.cardHeadings) === '["Acolyte:DM-9 wants to run a command"]'
      && o.summoned.openChat === false, (o) => JSON.stringify(o.summoned)],
    ['the node and the tree header show it needs you', (o) => matches(o.needsYouHeader, /^1 needs you/) && o.badgedRows === 1,
      (o) => JSON.stringify([o.needsYouHeader, o.badgedRows])]
  ],
  'summoned-agent-open': [
    ['Acolyte:DM-9 is selected and its own chat is open with a composer to the child, not a relay', (o) => rowNamed(o, 'Acolyte:DM-9')?.selected === true
      && o.summoned?.openChat === true && o.summoned.relayView === false && matches(o.summoned.childComposer, /Acolyte:DM-9/),
    (o) => JSON.stringify([rowNamed(o, 'Acolyte:DM-9'), o.summoned])],
    ['the child’s own approval is the one card shown', (o) => o.summoned?.cardHeadings?.length === 1, (o) => JSON.stringify(o.summoned?.cardHeadings)]
  ],
  'codex-question': [
    ...CODEX_CHAT_CHECKS,
    ['one docked form of the three Codex questions, each a radio list answered, under one enabled Submit', (o) => o.formCard?.cards === 1
      && o.formCard.heading === 'Answer 3 questions' && JSON.stringify(o.formCard.legends) === JSON.stringify(CODEX_QUESTIONS)
      && JSON.stringify(o.formCard.kinds) === '["radio","radio","radio"]'
      && JSON.stringify(o.formCard.checked) === '[["Red (Recommended)"],["The sprint branch"],["The chat tests"]]'
      && o.formCard.count === '3 of 3 answered' && o.formCard.submits === 1 && o.formCard.submitEnabled === true,
    (o) => JSON.stringify(o.formCard && [o.formCard.cards, o.formCard.heading, o.formCard.legends, o.formCard.kinds, o.formCard.checked,
      o.formCard.count, o.formCard.submits, o.formCard.submitEnabled])]
  ],
  'model-picker-epic': [
    ...MODEL_PICKER_CHECKS,
    ['the latest Claude and Codex groups, then More Claude and More Codex', (o) => JSON.stringify(o.modelPicker?.groups?.slice(0, 2))
      === JSON.stringify(LATEST_MODELS) && JSON.stringify(o.modelPicker?.groups?.slice(2).map((group) => group.label)) === '["More Claude","More Codex"]',
    (o) => JSON.stringify(o.modelPicker?.groups?.map((group) => group.label))],
    ['Opus 5.5 is checked and More models is expanded', (o) => JSON.stringify(o.modelPicker?.checked) === '["Opus 5.5"]'
      && o.modelPicker?.more?.expanded === 'true', (o) => JSON.stringify([o.modelPicker?.checked, o.modelPicker?.more])]
  ],
  'new-chat-model': [...startModelChecks('Model', 'Start a new chat', 'Sonnet 5.5', 'Low'), ...ROLE_PICKER_CHECKS],
  'start-run-model': startModelChecks('Model', 'Start run', 'GPT-6 Astra', 'High'),
  'start-run-agents': [
    ['the Start run dialog lists Claude Code (checked) and Skitarii, only the checked row bordered in the selection colour (DM-1188)',
      (o) => JSON.stringify(agentRows(o).map((row) => [row.name, row.checked, row.borderColor === RING]))
        === '[["Skitarii",false,false],["Claude Code",true,true]]', (o) => JSON.stringify(agentRows(o))]
  ],
  'lexmechanic-model': startModelChecks('Lexmechanic model', null, 'Opus 5.5', 'Max'),
  'epic-agent-tabs': [
    ['the tab strip reads Magos (selected, no ✕) then Lexmechanic (unread dot, ✕), above the chat', (o) => JSON.stringify(o.agentTabs?.tabs)
      === '[{"name":"Magos","selected":true,"unread":false,"closable":false},{"name":"Lexmechanic, 2 unread messages","selected":false,"unread":true,"closable":true}]'
      && o.agentTabs?.aboveChat === true, (o) => JSON.stringify(o.agentTabs)],
    ['the active tab is joined to the chat header: the same surface, rounded top corners', (o) => o.agentTabs?.activeJoined === true
      && o.agentTabs?.roundedTop === true, (o) => JSON.stringify(o.agentTabs)]
  ],
  'techmarine-chip': [
    ['the sidebar row of the repair chat, and only it, carries the 16 px Techmarine icon', (o) => o.techmarine?.sidebar?.label === 'Techmarine'
      && o.techmarine.sidebar.rowsWithIcon === 1 && iconAt16(o.techmarine.sidebar.icon), (o) => JSON.stringify(o.techmarine?.sidebar)],
    ['the chat header chip reads Techmarine, with its icon, in the role colour', (o) => o.techmarine?.header?.chip === 'Techmarine'
      && o.techmarine.header.role === 'Techmarine' && iconAt16(o.techmarine.header.icon) && o.techmarine.header.coloured === true,
    (o) => JSON.stringify(o.techmarine?.header)],
    ['the selected agent-tree root is named Techmarine with its icon and role-coloured chip', (o) => o.techmarine?.tree?.chip === 'Techmarine'
      && o.techmarine.tree.role === 'Techmarine' && iconAt16(o.techmarine.tree.icon) && o.techmarine.tree.coloured === true
      && o.techmarine.tree.selected === true, (o) => JSON.stringify(o.techmarine?.tree)],
    ['the active Techmarine tab shows its icon and the role-colour mark', (o) => matches(o.techmarine?.tab?.name, /^Techmarine\b/)
      && o.techmarine.tab.active === true && iconAt16(o.techmarine.tab.icon) && o.techmarine.tab.marked === true, (o) => JSON.stringify(o.techmarine?.tab)],
    ['the docked approval card is headed by the Techmarine', (o) => o.techmarine?.cardHeading === 'Techmarine wants to run a command',
      (o) => JSON.stringify(o.techmarine?.cardHeading)]
  ],
  'techmarine-gui': [
    ['the Techmarine root is selected and its tab active', (o) => o.techmarine?.tree?.selected === true && matches(o.techmarine?.tab?.name, /^Techmarine\b/)
      && o.techmarine.tab.active === true, (o) => JSON.stringify([o.techmarine?.tree, o.techmarine?.tab])],
    ['the GUI Techmarine shows its kickoff and the caller’s recovery message as its two user turns', (o) => o.techmarine?.turns?.length === 2
      && matches(o.techmarine.turns[0], /^You are the Techmarine\b/) && matches(o.techmarine.turns[1], /^Tooling recovery peer data from recover_tooling:ti_fixture:caller\b/),
    (o) => JSON.stringify(o.techmarine?.turns)],
    ['the repair chat’s header offers the GUI switch', (o) => o.techmarine?.guiSwitch === true, (o) => JSON.stringify(o.techmarine?.guiSwitch)]
  ],
  'epic-techmarine-tab': [
    ['the strip reads Magos then Techmarine · DM-77, the Techmarine tab active with its icon, role mark and colour, unread dot and no ✕',
      (o) => JSON.stringify(o.epicTechmarine?.tabs) === '["Magos","Techmarine · DM-77"]' && o.epicTechmarine.tab.active === true
        && iconAt16(o.epicTechmarine.tab.icon) && o.epicTechmarine.tab.marked === true && o.epicTechmarine.tab.coloured === true
        && o.epicTechmarine.tab.unread === true && o.epicTechmarine.tab.closable === false, (o) => JSON.stringify(o.epicTechmarine)],
    ['the tooltip names the incident, the card and the repair state', (o) => matches(o.epicTechmarine?.tab?.tooltip,
      /\nIncident ti_fixture\nTechmarine repair: get_ticket\nRepairing(\n|$)/), (o) => JSON.stringify(o.epicTechmarine?.tab?.tooltip)],
    ['the stage shows the repair chat with its composer, kickoff and the caller’s recovery message', (o) => o.epicTechmarine?.chat
      === 'Techmarine · DM-77 chat' && o.epicTechmarine.composer === true && o.epicTechmarine.turns?.length === 2
      && matches(o.epicTechmarine.turns[0], /^You are the Techmarine\b/), (o) => JSON.stringify(o.epicTechmarine)],
    ['the rail’s Techmarine root is selected with its chip', (o) => o.epicTechmarine?.tree?.selected === true
      && o.epicTechmarine.tree.chip === 'Techmarine', (o) => JSON.stringify(o.epicTechmarine?.tree)]
  ],
  'mail-card': [
    ['a received card then a sent card between the person’s message and the reply', (o) => JSON.stringify(o.mail?.rows)
      === '["item","mail","mail","item"]' && JSON.stringify(o.mail?.cards?.map((card) => card.direction)) === '["received","sent"]',
    (o) => JSON.stringify(o.mail)],
    ['headers read ✉ Lexmechanic → Magos and ✉ Magos → Lexmechanic', (o) => JSON.stringify(o.mail?.cards?.map((card) => card.head))
      === '["✉ Lexmechanic → Magos Received","✉ Magos → Lexmechanic Sent"]', (o) => JSON.stringify(o.mail?.cards?.map((card) => card.head))],
    ['the sent card names the message it answers', (o) => o.mail?.cards?.[1]?.reply === 'Reply to mm_plan14', (o) => JSON.stringify(o.mail?.cards?.[1])],
    ['bodies are plain text: <b> shows as typed and renders no element', (o) => o.mail?.cards?.every((card) => card.markup === false)
      && o.mail.cards[0].body.includes('<b>Not markup</b>'), (o) => JSON.stringify(o.mail?.cards)],
    ['showing the received card marks it seen once', (o) => Array.isArray(o.mail?.seen) && o.mail.seen.length === 1
      && o.mail.seen[0][0]?.chatId === 'fixture-magos' && o.mail.seen[0][0]?.throughSeq === 1, (o) => JSON.stringify(o.mail?.seen)]
  ],
  'agent-transcript': [
    ['a centred reading column at most 760 px wide', (o) => o.transcript?.columnWidth <= 760 && o.transcript.columnWidth >= 600
      && o.transcript.columnOffset <= 1, (o) => JSON.stringify([o.transcript?.columnWidth, o.transcript?.columnOffset])],
    ['the person’s message is a rounded bubble against the column’s right edge', (o) => parseFloat(o.transcript?.bubble?.radius) >= 12
      && alphaOf(o.transcript.bubble.background) > 0 && near(o.transcript.bubble.rightGap, 0) && o.transcript.bubble.leftGap > 40,
    (o) => JSON.stringify(o.transcript?.bubble)],
    ['the reply is plain text across the column, with no bubble', (o) => alphaOf(o.transcript?.reply?.background) === 0
      && o.transcript.reply.border === '0px' && near(o.transcript.reply.width, o.transcript.columnWidth), (o) => JSON.stringify(o.transcript?.reply)],
    ['the reply’s action row holds Copy', (o) => JSON.stringify(o.transcript?.replyActions) === '["Copy"]',
      (o) => JSON.stringify(o.transcript?.replyActions)],
    ['the bubble’s Copy shows under keyboard focus', (o) => o.transcript?.bubbleCopy === 'Copy' && o.transcript.bubbleCopyFocused === true,
      (o) => JSON.stringify([o.transcript?.bubbleCopy, o.transcript?.bubbleCopyFocused])],
    ['the code block’s Copy sits in its top-right corner', (o) => o.transcript?.codeCopy === 'Copy'
      && o.transcript.codeCopyCorner?.top <= 12 && o.transcript.codeCopyCorner.right <= 12,
    (o) => JSON.stringify([o.transcript?.codeCopy, o.transcript?.codeCopyCorner])],
    ['three Copy buttons: the bubble’s, the reply’s and the code block’s', (o) => o.copyButtons === 3, (o) => JSON.stringify(o.copyButtons)]
  ],
  'agent-worked-for': [
    ['a folded “Worked for 28m 51s” turn, then an opened “Worked for 4m 05s” turn',
      (o) => JSON.stringify(o.workedFor?.toggles) === '[["Worked for 28m 51s",false],["Worked for 4m 05s",true]]',
      (o) => JSON.stringify(o.workedFor?.toggles)],
    ['the folded row is followed by its final reply', (o) => o.workedFor?.afterFolded === 'Assistant', (o) => JSON.stringify(o.workedFor?.afterFolded)],
    ['the opened turn lists its tool cards in order, and no tool card shows outside it',
      (o) => JSON.stringify(o.workedFor?.openedTools) === '["Tool call: Read","Tool call: Edit","Tool call: Bash"]' && o.workedFor.toolsOutside === 0,
      (o) => JSON.stringify([o.workedFor?.openedTools, o.workedFor?.toolsOutside])],
    ['the Worked for rows read 28m 51s then 4m 05s', (o) => JSON.stringify(o.workedForRows) === '["Worked for 28m 51s","Worked for 4m 05s"]',
      (o) => JSON.stringify(o.workedForRows)]
  ],
  'image-result': [
    ...IMAGE_RESULT_CHECKS,
    ['three transcript thumbnails and no composer chip', (o) => o.thumbnails === 3 && o.imageChips === 0,
      (o) => JSON.stringify([o.thumbnails, o.imageChips])],
    ['no lightbox open', (o) => o.chatImages?.viewer === null]
  ],
  'agent-image-viewer': [
    ...IMAGE_RESULT_CHECKS,
    ['the lightbox shows the agent’s image loaded from dm-chat-image:, its Close focused', (o) => o.chatImages?.viewer?.name === 'Image from agent, 1440x900'
      && o.chatImages.viewer.scheme === 'dm-chat-image:' && o.chatImages.viewer.loaded === true && o.chatImages.viewer.closeFocused === true,
    (o) => JSON.stringify(o.chatImages?.viewer)]
  ],
  'agent-image-evidence': [
    ['the person’s image offers the epic and the DM-1 thread’s capture its ticket', (o) => JSON.stringify(o.chatImages?.evidence) === JSON.stringify([
      'Attach Image from you, 1440x900 as evidence to the epic', 'Attach Image from agent, 1280x800 as evidence to DM-1'
    ]), (o) => JSON.stringify(o.chatImages?.evidence)],
    ['the click asks main once for the capture on DM-1', (o) => Array.isArray(o.evidence?.requests) && o.evidence.requests.length === 1
      && o.evidence.requests[0]?.[0]?.imageId === 'ci_01m8e000000000000000000032' && o.evidence.requests[0][0].epicId === 'ep_1'
      && o.evidence.requests[0][0].ticketId === 'tk_1', (o) => JSON.stringify(o.evidence?.requests)],
    ['a toast confirms with the ticket key', (o) => o.evidence?.toast === 'Attached the image to DM-1 as evidence.', (o) => JSON.stringify(o.evidence?.toast)]
  ],
  'agent-planners': [
    ['the tree names the Magos and nine planners apart, Lexmechanic-2 selected', (o) => rowNamed(o, 'Magos')
      && rowNamed(o, 'Lexmechanic') && rowNamed(o, 'Lexmechanic-2')?.selected === true && rowNamed(o, 'Lexmechanic-9')
      && new Set(o.treeRows.map((row) => row.name)).size === o.treeRows.length]
  ],
  'settings-appearance': [
    ['the Backdrop choice offers Antics and Gradient, Antics chosen', (o) => JSON.stringify(o.appearance?.choices) === '["Antics","Gradient"]'
      && o.appearance.chosen === 'Antics', (o) => JSON.stringify(o.appearance)],
    ['the controls have accessible names', (o) => Array.isArray(o.settingsControls) && o.settingsControls.length > 0
      && o.settingsControls.every((name) => typeof name === 'string' && name.trim() !== ''), (o) => JSON.stringify(o.settingsControls)]
  ],
  'settings-notifications': [['the controls have accessible names', (o) => Array.isArray(o.settingsControls)
    && o.settingsControls.length > 0 && o.settingsControls.every((name) => typeof name === 'string' && name.trim() !== '')]],
  'delivery-editor': [
    ['the acceptance node editor shows the Sprint delivery region', (o) => o.sprintDeliveryRegion === true]
  ],
  'delivery-pending': [
    ['the run bar reads Sprint 1 delivery to main: the latest check failed',
      (o) => o.deliveryLine === 'Sprint 1 delivery to main: the latest check failed', (o) => JSON.stringify(o.deliveryLine)],
    [`the first failed check reads ${STALE_INSTALL}`, (o) => o.firstFailedCheck === STALE_INSTALL, (o) => JSON.stringify(o.firstFailedCheck)]
  ],
  'delivery-checkpoint': [
    ['the gate’s Delivery on approval note holds Sprint 3', (o) => matches(o.deliveryApproval, /^After approval, Sprint 3 claims wait /)],
    ['the Previous sprint delivery region', (o) => o.previousDelivery === true],
    [`the first failed check reads ${STALE_INSTALL}`, (o) => o.firstFailedCheck === STALE_INSTALL, (o) => JSON.stringify(o.firstFailedCheck)]
  ],
  'browser-empty': [
    ...browserChecks('Idle', { stop: false, toggle: 'Take control', tabs: ['Agent tab'] }),
    ['agents are not let use the browser and the page area shows the empty state',
      (o) => o.browserPanel?.enabled === false && o.browserPanel.page === 'Agents open pages here. You will be asked before any new site loads.',
      (o) => JSON.stringify([o.browserPanel?.enabled, o.browserPanel?.page])]
  ],
  'browser-agent': browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
  'browser-person': browserChecks('You have control', { stop: false, toggle: 'Hand back' }),
  'browser-stopped': browserChecks('Stopped', { stop: false, toggle: 'Hand back' }),
  'browser-private': [
    ...browserChecks('Idle', { stop: false, toggle: 'Take control', tabs: [BROWSER_TAB, PRIVATE_TAB] }),
    ['Private tab’s inline address field holds the typed address', (o) => o.browserPanel?.privateAddress === 'https://accounts.example.com/login',
      (o) => JSON.stringify(o.browserPanel?.privateAddress)]
  ],
  'browser-origin': [
    ...browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
    siteCardCheck('Acolyte:DM-442 wants to open https://api.github.com', 'https://api.github.com')
  ],
  'browser-origin-page': [
    ...browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
    siteCardCheck('This page wants to open http://127.0.0.1:5173', 'http://127.0.0.1:5173')
  ],
  'browser-origin-person': [
    ...browserChecks('You have control', { stop: false, toggle: 'Hand back' }),
    siteCardCheck('You asked to open https://example.com', 'https://example.com')
  ],
  'browser-sites': [
    ...browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
    [`the Sites popover lists ${JSON.stringify(BROWSER_SITES)} over the hidden page area`,
      (o) => JSON.stringify(o.browserPanel?.sites) === JSON.stringify(BROWSER_SITES) && o.browserPanel.page === BROWSER_HIDDEN,
      (o) => JSON.stringify([o.browserPanel?.sites, o.browserPanel?.page])],
    ['the Sites popover stays inside the Browser panel', (o) => o.browserPanel?.sitesInPanel === true,
      (o) => JSON.stringify(o.browserPanel?.sitesInPanel)]
  ],
  'browser-origin-terminal': [
    ...browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
    siteCardCheck('Acolyte:DM-442 wants to open https://api.github.com', 'https://api.github.com', 'panel')
  ],
  'browser-camera': [
    ...browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
    cameraCheck({ add: true, notes: ['Evidence goes to the epic.'] })
  ],
  'browser-camera-terminal': [
    ...browserChecks('Driven by: Acolyte:DM-442', { stop: true, toggle: 'Take control' }),
    cameraCheck({ add: false, notes: [CAMERA_NO_COMPOSER, 'Evidence goes to the epic.'] })
  ]
}

/** What every epic state must show, and the agent states besides: [description, applies, check]. */
const EPIC_CHECKS = [
  ['the View buttons are Agent, Graph, List, Scorecard in order', () => true,
    (o) => JSON.stringify(o.viewButtons) === JSON.stringify(VIEW_BUTTONS)],
  ['a bold Agent label', () => true, (o) => Number(o.agentFontWeight) >= 600],
  ['a one-line breadcrumb beside the View group, the heading holding its content, both names titled', () => true,
    (o) => o.header?.crumbOneLine === true && o.header.besideView === true && o.header.sameRow === true && o.header.contained === true
      && o.header.crumbTitle === o.header.crumb && o.header.titleTitle === o.header.title],
  ['an Agent chat region', (state) => AGENT_STATES.has(state), (o) => o.agentChatRegion === true],
  ['no plan graph, list or scorecard node', (state) => AGENT_STATES.has(state), (o) => !o.planGraph && !o.planList && !o.scorecard],
  ['the rail right of the stage', (state) => AGENT_STATES.has(state), (o) => o.railRightOfStage !== false]
]

/** The five station props every laid-out scene keeps, sorted by image. */
export const SCENE_STATIONS = ['cargo-hopper', 'cogitator-a', 'cogitator-b', 'cogitator-c', 'crate-stack']
/**
 * The Browser rail's narrowest centre column (1024 wide, the rail at 45%): a state with an Antics stage still lays out
 * every station, the repair cogitator among them.
 */
const NARROW_STAGE_CHECKS = [
  ['with the Browser rail open, the stage keeps all five stations and the repair cogitator', (o) => o.antics == null
    || (o.antics.repairStation != null && JSON.stringify(o.antics.stations) === JSON.stringify(SCENE_STATIONS)),
  (o) => JSON.stringify([o.antics?.stations, o.antics?.repairStation])]
]

function stateChecks(state) {
  const epic = EPIC_STATES.has(state) ? EPIC_CHECKS.filter(([, applies]) => applies(state)) : []
  const narrow = /^browser-.*-1024$/.test(state) ? NARROW_STAGE_CHECKS : []
  return [...epic.map(([description, , check]) => [description, check]), ...STATE_CHECKS[baseState(state)] ?? [], ...narrow]
}

const failure = (o) => ([description, , observed]) => observed ? `expected ${description}; got ${observed(o)}` : `expected ${description}`

/** A record's own shape: data-ready, every observation field, the right state and no page errors. */
function shapeProblems(state, record) {
  if (!record || record.ready !== true) return [`#observations[data-ready="1"] never appeared${record?.error ? ` (${record.error})` : ''}`]
  const o = record.observations
  if (o === null || typeof o !== 'object') return ['the observations are not an object']
  const problems = BASE_FIELDS.filter((field) => !(field in o)).map((field) => `missing observation ${field}`)
  if (o.state !== state) problems.push(`observations are for "${o.state}"`)
  if (!Array.isArray(o.errors)) return [...problems, 'errors is not a list']
  return [...problems, ...o.errors.map((error) => `page error: ${error}`)]
}

/**
 * The reasons one state's capture record fails, empty when it passes: no `data-ready`, a missing observation, a
 * page error, or what the state must show.
 */
export function validateObservations(state, record) {
  const shape = shapeProblems(state, record)
  const problems = shape.length > 0
    ? shape
    : stateChecks(state).filter(([, check]) => !check(record.observations)).map(failure(record.observations))
  return problems.map((problem) => `${state}: ${problem}`)
}

function sameSize(page, viewport) {
  return page?.width === viewport.width && page?.height === viewport.height
}

/**
 * The reasons a captured image fails: an empty image, a PNG under 10 KB, a blank page (fewer than 16 distinct colours
 * among its sampled pixels), or a page whose CSS viewport (read from the fresh page itself) is not the requested size.
 */
export function validateCapture(state, record, viewport = DEFAULT_VIEWPORT) {
  if (!record || record.ready !== true) return []
  if (record.empty) return [`${state}: capturePage() returned an empty image`]
  const problems = []
  if (!(record.bytes >= MIN_PNG_BYTES)) problems.push(`${state}: the PNG is ${record.bytes} bytes, under ${MIN_PNG_BYTES}`)
  if (!(record.colors >= MIN_COLORS)) problems.push(`${state}: the capture is blank (${record.colors} distinct colours, under ${MIN_COLORS})`)
  if (!sameSize(record.viewport, viewport)) {
    problems.push(`${state}: the page viewport was ${record.viewport?.width}x${record.viewport?.height}, not ${viewport.width}x${viewport.height}`)
  }
  return problems
}

/**
 * Every reason the run fails, across all states; a state Electron never reported is a failure too. A sized state is
 * judged at its own size, every other one at the run's.
 */
export function runFailures(records, viewport = DEFAULT_VIEWPORT) {
  return STATES.flatMap((state) => {
    const record = records[state]
    if (record === undefined) return [`${state}: Electron reported nothing for this state`]
    return [...validateObservations(state, record), ...validateCapture(state, record, viewportOf(state, viewport))]
  })
}

/** Per kind of Antics state (by its name's prefix): what its observations must show, as [prefix, problem or null]. */
const ANTICS_VIEW_RULES = [
  ['actions', (o) => (o.rows > 0 ? null : 'no atlas row')],
  ['masters', (o) => (o.masters === 12 ? null : `expected six masters on two tiles; got ${o.masters} figures`)],
  ['scene', (o) => (o.layers > 0 ? null : 'no scene layer')],
  ['scene-glass', (o) => (o.panes === 1 ? null : `expected one glass pane; got ${o.panes}`)],
  ['scene-overlay', (o) => (o.overlays === 1 && o.stations >= 3 && o.surfaces >= 1 ? null
    : `expected the map overlay with surfaces and at least three stations; got ${o.overlays} overlays, ${o.surfaces} surfaces, ${o.stations} stations`)]
]

/** What an Antics state's observations must show: no page error, every image decoded, and its atlases, masters or layers. */
function anticsProblems(state, o) {
  const images = o.images ?? { total: 0, failed: [] }
  return [
    ...(o.errors ?? ['no errors list']).map((error) => `page error: ${error}`),
    ...images.failed.map((url) => `image did not decode: ${url}`),
    ...(images.total > 0 ? [] : ['the page showed no image']),
    ...ANTICS_VIEW_RULES.flatMap(([prefix, problem]) => (state.startsWith(prefix) ? [problem(o)] : [])).filter((p) => p !== null)
  ]
}

/**
 * The reasons an Antics preview's states fail (`states`: ANTICS_STATES or ANTICS_SCENE_STATES): a state never reported
 * or never ready, its observations, its capture.
 */
export function anticsFailures(records, states = ANTICS_STATES) {
  return states.flatMap((state) => {
    const record = records[state]
    if (record === undefined) return [`${state}: Electron reported nothing for this state`]
    if (record.ready !== true) return [`${state}: #observations[data-ready="1"] never appeared${record.error ? ` (${record.error})` : ''}`]
    const problems = anticsProblems(state, record.observations ?? {})
    return [...problems.map((problem) => `${state}: ${problem}`), ...validateCapture(state, record, viewportOf(state))]
  })
}

function freePort() {
  const { promise, resolve: done, reject } = Promise.withResolvers()
  const server = createNetServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
  return promise
}

function killTree(child) {
  if (child === null || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
}

/** The preview's own Vite config, building `agent.html` into `outDir` outside the repo. */
export function previewBuildConfig(outDir) {
  return {
    configFile: join(PREVIEW, 'vite.config.ts'), root: PREVIEW, logLevel: 'error', clearScreen: false,
    build: { outDir, emptyOutDir: true, rollupOptions: { input: join(PREVIEW, 'agent.html') } }
  }
}

/** An Antics preview's Vite config (`input`: actions.html or scene.html): the repository is the root, as its `/src` and `/build` globs need. */
export function anticsBuildConfig(outDir, input = ANTICS_PAGE) {
  return {
    configFile: join(REPO, 'preview', 'antics', 'vite.config.ts'), root: REPO, logLevel: 'error', clearScreen: false,
    build: { outDir, emptyOutDir: true, rollupOptions: { input } }
  }
}

/** Each capturable page: its states, its build, the built page's path and how its records are judged. */
const PAGES = {
  'epic-agent': { states: STATES, buildConfig: previewBuildConfig, path: '/agent.html', failures: runFailures },
  antics: { states: ANTICS_STATES, buildConfig: anticsBuildConfig, path: '/preview/antics/actions.html', failures: (records) => anticsFailures(records) },
  'antics-scene': {
    states: ANTICS_SCENE_STATES, buildConfig: (outDir) => anticsBuildConfig(outDir, ANTICS_SCENE_PAGE), path: '/preview/antics/scene.html',
    failures: (records) => anticsFailures(records, ANTICS_SCENE_STATES)
  }
}

async function buildPreview(page, outDir) {
  const { build } = await import('vite')
  await build(page.buildConfig(outDir))
}

async function servePreview(page, outDir) {
  const { preview } = await import('vite')
  const port = await freePort()
  const server = await preview({ ...page.buildConfig(outDir), preview: { host: '127.0.0.1', port, strictPort: true } })
  return { server, base: `http://127.0.0.1:${port}${page.path}` }
}

/**
 * Runs the Electron entry over every state and resolves with its per-state records once it exits 0; rejects when it
 * cannot start, exits otherwise, or outlives the overall limit (its process tree is killed then).
 */
function runElectron({ base, out, userData, session, viewport, states: names }) {
  const { promise, resolve: done, reject } = Promise.withResolvers()
  const states = names.map((state) => ({ state, viewport: viewportOf(state, viewport), media: mediaOf(state) }))
  const config = Buffer.from(JSON.stringify({ base, states, out, deadlineMs: STATE_DEADLINE_MS })).toString('base64')
  const electron = createRequire(import.meta.url)('electron')
  const child = spawn(electron, [ELECTRON_ENTRY, `--user-data-dir=${userData}`, `--capture-config=${config}`],
    { cwd: REPO, env: electronEnv(process.env), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
  session.child = child
  const records = {}
  let started = false
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000) })
  child.stdout.resume()
  child.on('message', (message) => {
    if (message?.type === 'started') started = true
    if (message?.type === 'state') records[message.record.state] = message.record
    if (message?.type === 'fatal') stderr = `${stderr}\n${message.error}`
  })
  child.once('error', (error) => reject(new Error(`Electron failed to start: ${error.message}`)))
  child.once('exit', (code, signal) => {
    if (!started) reject(new Error(`Electron failed to start (exit ${code ?? signal}): ${stderr.trim() || 'no output'}`))
    else if (code !== 0) reject(new Error(`Electron exited with ${code ?? signal}: ${stderr.trim() || 'no output'}`))
    else done(records)
  })
  return promise
}

/** Rejects with `message` once `ms` pass, killing Electron's process tree; replaces any earlier phase's limit. */
function phaseLimit(session, ms, message) {
  const { promise, reject } = Promise.withResolvers()
  clearTimeout(session.timer)
  session.timer = setTimeout(() => {
    killTree(session.child)
    reject(new Error(message))
  }, ms)
  return promise
}

function report(out, names, records, failures) {
  const states = Object.fromEntries(names.map((state) => [state, records[state] ?? null]))
  writeFileSync(join(out, 'observations.json'), `${JSON.stringify({ states, failures }, null, 2)}\n`)
}

async function main() {
  const { out, viewport, page: pageName } = parseArgs(process.argv.slice(2))
  const page = PAGES[pageName]
  mkdirSync(out, { recursive: true })
  const userData = mkdtempSync(join(tmpdir(), 'dm-capture-agent-chat-'))
  const built = mkdtempSync(join(tmpdir(), 'dm-capture-agent-chat-build-'))
  const session = { child: null, timer: null, server: null }
  let records = {}
  let failures
  try {
    const buildStarted = Date.now()
    await Promise.race([buildPreview(page, built),
      phaseLimit(session, BUILD_LIMIT_MS, `Building the preview exceeded its ${BUILD_LIMIT_MS / 1_000} s limit`)])
    console.log(`Built the preview in ${Date.now() - buildStarted} ms`)
    const capture = (async () => {
      const served = await servePreview(page, built)
      session.server = served.server
      return runElectron({ base: served.base, out, userData, session, viewport, states: page.states })
    })()
    records = await Promise.race([capture,
      phaseLimit(session, OVERALL_LIMIT_MS, `The capture exceeded its ${OVERALL_LIMIT_MS / 1_000} s overall limit`)])
    failures = page.failures(records, viewport)
  } catch (error) {
    failures = [error instanceof Error ? error.message : String(error)]
  } finally {
    clearTimeout(session.timer)
    killTree(session.child)
    await session.server?.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(built, { recursive: true, force: true })
  }
  report(out, page.states, records, failures)
  if (failures.length > 0) {
    console.error(`Capture failed (${failures.length}):\n${failures.map((line) => `- ${line}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`Captured ${page.states.length} states into ${out}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main()
}
