/**
 * How the app learns an OMP chat's session (`docs/reports/omp-cli.md`, 4 and 5). OMP mints the session id itself
 * (a UUIDv7) and offers no flag to choose it, and a start with no prompt writes no session file until the first
 * turn. So each OMP chat gets a session folder of its own (`--session-dir`), and the id is read from the name of
 * the one file OMP wrote there, `<timestamp>_<uuid>.jsonl`; a chat whose folder holds none has no session to
 * resume. `--resume <uuid>` with the same `--session-dir` then finds it.
 *
 * The same folder holds a config overlay: `setupVersion: 3`, because OMP's first-run Setup wizard opens
 * instead of the chat until its current setup marker is present, the Skitarii theme (`ompSkitariiTheme.ts`) and the
 * startup and status line settings the Skitarii extension's look needs (`resources/skitarii/extension/`).
 * An overlay given with `--config` applies to one launch without changing the person's own `~/.omp`.
 * OMP 18.17.0 was exercised with this production overlay and a fresh isolated agent folder. An orchestrator's
 * overlay also lets its task tool start each worker on the model it claimed (`OMP_MAGOS_OVERLAY`, `workerModelGrants`).
 */
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ANTIGRAVITY_MODEL_PREFIX } from '../../core/hostCatalogs/antigravity'
import { hostCatalog } from '../../core/schemas'
import { chatIdSchema, type ChatRole } from '../../shared/agents/chat'
import { SKITARII_THEME_NAME } from './ompSkitariiTheme'
import { writePrivateFile } from './privateFile'

const SESSION_FILE = /^\d{4}-\d{2}-\d{2}T[\d-]+Z_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

/**
 * OMP's `default` status line (`packages/tui/src/status-line/presets.ts` in OMP 18.16.0) without its `pi` brand
 * segment, which draws `π`. Segment lists are read only under `preset: custom`, so the overlay names the preset too.
 */
const STATUS_LINE = [
  'statusLine:',
  '  preset: custom',
  '  leftSegments: [vim, model, mode, collab, stream, path, git, pr, context_pct, cost]',
  '  rightSegments: [session_name]',
  '  separator: powerline-thin',
  '  segmentOptions:',
  '    model: { showThinkingLevel: true }',
  '    path: { abbreviate: true, maxLength: 40, stripWorkPrefix: true }',
  '    git: { showBranch: true, showStaged: true, showUnstaged: true, showUntracked: true }'
]

/**
 * The overlay text for the launch it is given to: skips the first-run Setup wizard, picks the Skitarii theme (both
 * slots), hides OMP's own logo and welcome (`startup.quiet`; the Skitarii extension draws the mascot banner instead) and
 * drops the `π` brand from the status line.
 */
export const OMP_CONFIG_OVERLAY = [
  'setupVersion: 3',
  'startup:',
  '  quiet: true',
  'theme:',
  `  dark: ${SKITARII_THEME_NAME}`,
  `  light: ${SKITARII_THEME_NAME}`,
  ...STATUS_LINE,
  ''
].join('\n')

/**
 * What the overlay of a chat that orchestrates a run adds: OMP's task tool takes a per-subagent `model`
 * (`provider/id[:level]`) only with `task.perCallModel: on` (default `off`, which refuses the call; project settings
 * cannot turn it on). The Magos starts each worker on the model and effort it claimed (`core/hostCatalogs/omp.ts`).
 * Verified on omp 18.20.2. On its own it approves no model but the Magos's own: see `workerModelGrants`.
 */
const OMP_MAGOS_OVERLAY = ['task:', '  perCallModel: "on"', ''].join('\n')

/**
 * The chat role an orchestrator's overlay names its worker models in. OMP 19.2.1's task tool approves a per-call model
 * only when a chat role configured outside project settings names it (or it is the agent's own frontmatter model or the
 * parent's model; `packages/coding-agent/src/task/model-approval.ts`): `task.perCallModel: on` and a model being in
 * OMP's catalog approve nothing. Every `modelRoles` entry grants, except `image`, `web`, `speech`, `dictation` and
 * `judge`, so a role of the app's own grants the models without changing which model any built-in role picks.
 */
export const OMP_WORKER_MODELS_ROLE = 'darkmechanicus-workers'

/** The `register_host` input Start run writes for a Skitarii Magos (`agents/workerCatalog.ts`), beside its overlay. */
const WORKER_CATALOG_FILE = 'host-catalog.json'

export interface OmpFiles {
  /** `--session-dir`: the chat's own session folder. */
  sessionDir: string
  /** `--config`: the overlay file. */
  config: string
}

export function ompFilePaths(userData: string, chatId: string): OmpFiles {
  if (!chatIdSchema.safeParse(chatId).success) {
    throw new Error(`${JSON.stringify(chatId)} is not a chat id.`)
  }
  const root = join(userData, 'agents', 'omp', chatId)
  return { sessionDir: join(root, 'sessions'), config: join(root, 'config.yml') }
}

/** Where Start run writes a Magos's worker-model catalog: its chat's own OMP folder, removed with the chat. */
export function ompWorkerCatalogPath(userData: string, chatId: string): string {
  return join(dirname(ompFilePaths(userData, chatId).config), WORKER_CATALOG_FILE)
}

/**
 * The overlay part that approves the models of the chat's worker-model catalog for its task tool: every model the
 * Magos registers, and none other, in one `OMP_WORKER_MODELS_ROLE` role. Empty when the chat has no catalog (a folder's
 * Magos, or a Start run whose catalog OMP could not list) or one that is not a `register_host` input; the Magos then
 * has no catalog to register, and its task tool takes only its own model. Read again on every start, so a resumed
 * chat is granted what its catalog lists.
 */
async function workerModelGrants(userData: string, chatId: string): Promise<string> {
  let text: string
  try {
    text = await readFile(ompWorkerCatalogPath(userData, chatId), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return ''
  }
  const catalog = hostCatalog.safeParse(parsed)
  // An `agy/` model is started with summon_agent; OMP's task tool cannot run it, so it is never granted.
  const granted = catalog.success ? catalog.data.models.map((model) => model.id).filter((id) => !id.startsWith(ANTIGRAVITY_MODEL_PREFIX)) : []
  if (granted.length === 0) return ''
  // JSON strings and arrays are YAML flow scalars and sequences, so no id needs escaping.
  return ['modelRoles:', `  ${OMP_WORKER_MODELS_ROLE}: ${JSON.stringify(granted)}`, ''].join('\n')
}

/** The file name of the newest session in the chat's session folder (names start with a sortable timestamp), or null. */
export function ompSessionFileName(sessionDir: string): string | null {
  let names: string[]
  try {
    names = readdirSync(sessionDir)
  } catch {
    return null
  }
  const found = names.filter((name) => SESSION_FILE.test(name)).sort()
  return found[found.length - 1] ?? null
}

/** The id of the newest session in the chat's session folder, or null. */
export function ompSessionId(sessionDir: string): string | null {
  const newest = ompSessionFileName(sessionDir)
  // `<timestamp>_<uuid>.jsonl`: the timestamp holds no `_`, so the id runs from the first `_` to the extension.
  return newest === null ? null : newest.slice(newest.indexOf('_') + 1, -'.jsonl'.length)
}

/**
 * What the overlay of a desktop-control launch adds: OMP's built-in computer use on every display. It never adds
 * `tools.approval`, because held control is retired (design D §10). Only the desktop-control module passes `computer`
 * (`agentChat/desktopOverlayCallers.test.ts`); every other start writes no `computer` key, and the overlay is rewritten
 * at every start, so a resume after control ends reports computer use off (`docs/reports/desktop-control-live-facts.md`,
 * fact 2).
 */
const OMP_COMPUTER_OVERLAY = ['computer:', '  enabled: true', '  display: all', ''].join('\n')

/**
 * Writes the overlay (with the Magos part and its worker-model grants for a chat whose recorded role is
 * `orchestrator`, a run's or a folder's Magos, and the computer-use part for a desktop-control launch) and makes the
 * session folder. A start that forgets the old session (`fresh`) first moves the folder aside, so the old session stays
 * on disk but is not the one resumed. A desktop-control launch also makes its `computer.tempDir`, the folder its
 * `TEMP`/`TMP` name, where OMP saves its screenshots (`agentChatLaunch`).
 */
export async function writeOmpFiles(
  userData: string, chatId: string, start: { fresh: boolean; role: ChatRole; computer?: { tempDir: string } },
  now: () => number = Date.now
): Promise<OmpFiles> {
  const files = ompFilePaths(userData, chatId)
  if (start.fresh && ompSessionId(files.sessionDir) !== null) {
    await rename(files.sessionDir, `${files.sessionDir}.old-${now()}`)
  }
  await mkdir(files.sessionDir, { recursive: true, mode: 0o700 })
  if (start.computer !== undefined) await mkdir(start.computer.tempDir, { recursive: true, mode: 0o700 })
  const magos = start.role === 'orchestrator' ? OMP_MAGOS_OVERLAY + (await workerModelGrants(userData, chatId)) : ''
  const computer = start.computer === undefined ? '' : OMP_COMPUTER_OVERLAY
  await writePrivateFile(files.config, OMP_CONFIG_OVERLAY + magos + computer, 0o600)
  return files
}

/**
 * Removes a deleted chat's whole OMP folder (overlay and every session). The id is validated by `ompFilePaths` before
 * anything is touched, so a bad id throws and deletes nothing; a missing folder is not an error.
 */
export async function removeOmpFolder(userData: string, chatId: string): Promise<void> {
  const folder = dirname(ompFilePaths(userData, chatId).config)
  await rm(folder, { recursive: true, force: true })
}
