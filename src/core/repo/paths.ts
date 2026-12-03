import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fail } from '../errors'
import { type IdKind, isStableId } from '../ids'
import { isProfileName } from '../profileNames'
import type { AttachmentMime } from '../../shared/domain/views'
import type { FsAdapter, RepoLayout } from './types'

function checkedId(value: string, kind: IdKind): string {
  if (!isStableId(value, kind)) {
    fail('unsafe_path', `Refusing to build a repository path from an invalid ${kind} id.`, { kind })
  }
  return value
}

function checkedProfileName(name: string): string {
  if (!isProfileName(name)) {
    fail('unsafe_path', 'Refusing to build a repository path from an invalid profile name.')
  }
  return name
}

/**
 * App-generated paths of repository-owned records. Every segment comes from a validated stable id
 * (or profile name), so no caller-supplied text can introduce separators or traversal.
 */
/** Which record folder an attachment's `attachments/` folder sits in: a run's history, a Kanban card, or an epic. */
type AttachmentFolderKind = 'run' | 'kanban_card' | 'epic'

export interface AttachmentFolder {
  kind: AttachmentFolderKind
  id: string
}

/** The file extension an attachment of each type is written with. */
export const ATTACHMENT_EXTENSIONS: Record<AttachmentMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'application/pdf': 'pdf',
  'text/markdown': 'md'
}

function checkedSha256(value: string): string {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    fail('unsafe_path', 'Refusing to build a repository path from an invalid SHA-256 digest.')
  }
  return value
}

export function ownedPaths(layout: RepoLayout) {
  const epicDir = (epicId: string): string => join(layout.epicsDir, checkedId(epicId, 'epic'))
  const snapshotsDir = (epicId: string): string => join(epicDir(epicId), 'snapshots')
  const runDir = (runId: string): string => join(layout.historyDir, checkedId(runId, 'run'))
  const commentsDir = (epicId: string): string => join(epicDir(epicId), 'comments')
  /** An epic's observations; project-level ones (no epic) sit in `observations/` at the top of the owned folder. */
  const observationsDir = (epicId: string | null): string =>
    epicId === null ? join(layout.dmDir, 'observations') : join(epicDir(epicId), 'observations')
  const kanbanCardDir = (cardId: string): string => join(layout.kanbanDir, checkedId(cardId, 'kanbanCard'))
  const kanbanEventsDir = (cardId: string): string => join(kanbanCardDir(cardId), 'events')
  // The record folder each attachment folder kind sits in: a run's history, a Kanban card, or an epic.
  const attachmentsDir = (folder: AttachmentFolder): string => join({ run: runDir, kanban_card: kanbanCardDir, epic: epicDir }[folder.kind](folder.id), 'attachments')
  return {
    epicDir,
    attachmentsDir,
    attachmentFile: (folder: AttachmentFolder, sha256: string, mime: AttachmentMime): string =>
      join(attachmentsDir(folder), `${checkedSha256(sha256)}.${ATTACHMENT_EXTENSIONS[mime]}`),
    attachmentSidecarFile: (folder: AttachmentFolder, attachmentId: string): string =>
      join(attachmentsDir(folder), `${checkedId(attachmentId, 'attachment')}.json`),
    snapshotsDir,
    snapshotFile: (epicId: string, revisionId: string): string =>
      join(snapshotsDir(epicId), `${checkedId(revisionId, 'revision')}.json`),
    epicPointerFile: (epicId: string): string => join(epicDir(epicId), 'current.json'),
    epicStateFile: (epicId: string): string => join(epicDir(epicId), 'state.json'),
    runDir,
    runHistoryFile: (runId: string): string => join(runDir(runId), 'run.json'),
    /** A report revision's frozen scorecard, beside its run's history: one immutable file per revision. */
    scorecardFile: (runId: string, reportId: string): string => join(runDir(runId), 'scorecards', `${checkedId(reportId, 'report')}.json`),
    profileFile: (name: string): string => join(layout.profilesDir, `${checkedProfileName(name)}.json`),
    commentsDir,
    commentFile: (epicId: string, commentId: string): string =>
      join(commentsDir(epicId), `${checkedId(commentId, 'comment')}.json`),
    observationsDir,
    observationFile: (epicId: string | null, observationId: string): string =>
      join(observationsDir(epicId), `${checkedId(observationId, 'metricObservation')}.json`),
    kanbanCardDir,
    kanbanCardFile: (cardId: string): string => join(kanbanCardDir(cardId), 'card.json'),
    kanbanEventsDir,
    kanbanEventFile: (cardId: string, eventId: string): string =>
      join(kanbanEventsDir(cardId), `${checkedId(eventId, 'kanbanEvent')}.json`),
    /** Machine-local (under `local/`, never committed): what this machine's latest export of the epic was about to write. */
    exportIntentFile: (epicId: string): string => join(layout.localDir, 'exports', `${checkedId(epicId, 'epic')}.json`),
    // DM-935: learnings (one file per learning, with its history) and learning integration recovery manifests.
    learningRecordsDir: (): string => join(layout.dmDir, 'learnings', 'records'),
    learningRecordFile: (learningId: string): string => join(layout.dmDir, 'learnings', 'records', `${checkedId(learningId, 'learningRecord')}.json`),
    learningIntegrationsDir: (): string => join(layout.dmDir, 'learnings', 'integrations'),
    learningIntegrationFile: (id: string): string => join(layout.dmDir, 'learnings', 'integrations', `${checkedId(id, 'learningIntegration')}.json`)
  }
}

/**
 * Path with forward slashes for messages and results, never absolute: relative to the repository
 * root in `repo` mode, and to the project directory in `db` mode (whose absolute location the
 * storage status reports once, rather than in every message).
 */
export function displayPath(layout: RepoLayout, path: string): string {
  return relative(layout.displayBase, resolve(path)).split(sep).join('/')
}

/** What the containment messages call the directory every owned path must stay inside. */
function baseLabel(layout: RepoLayout): string {
  return layout.mode === 'repo' ? '.darkmechanicus' : 'the project directory'
}

/** Whether `target` lies below `base` (not `base` itself), compared lexically. */
export function isStrictlyInside(base: string, target: string): boolean {
  const rel = relative(base, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** `base/a`, `base/a/b`, … down to `target` (which must be strictly inside `base`). */
function componentsBelow(base: string, target: string): string[] {
  const parts = relative(base, target).split(sep)
  return parts.map((_, index) => join(base, ...parts.slice(0, index + 1)))
}

interface ContainmentCheck {
  layout: RepoLayout
  fs: FsAdapter
  realBase: string
}

function unsafe(layout: RepoLayout, path: string, reason: string): never {
  const shown = displayPath(layout, path)
  return fail('unsafe_path', `Unsafe repository path ${shown}: ${reason}.`, { path: shown })
}

/** Refuses a linked or escaping component; true when it exists (and is contained). */
function checkComponent(check: ContainmentCheck, component: string): boolean {
  if (check.fs.isSymlink(component)) {
    unsafe(check.layout, component, `symbolic links and junctions are not allowed inside ${baseLabel(check.layout)}`)
  }
  if (!check.fs.exists(component)) return false
  if (!isStrictlyInside(check.realBase, check.fs.realpath(component))) {
    unsafe(check.layout, component, `it resolves outside ${baseLabel(check.layout)}`)
  }
  return true
}

/**
 * The existing components one flush already found contained, with the real base they were checked against. Only reads
 * and staging decisions consult it; a check without a memo, right before each write, rename or removal, still looks
 * at every component, so a folder swapped for a link since is refused before anything is written through it.
 */
export interface ContainmentMemo {
  realBase: string | null
  checked: Set<string>
}

export function newContainmentMemo(): ContainmentMemo {
  return { realBase: null, checked: new Set() }
}

/**
 * Fails closed with `unsafe_path` unless `target` is lexically inside the owned base directory
 * (`.darkmechanicus/`, or the project directory in `db` mode), no component from that base down to
 * it is a link (symlink or junction), and every existing component's real path stays inside the
 * real base. Call before each owned read or write so a path replaced since the last check is
 * caught at use. With a `memo`, components it already holds are not looked at again, and every existing component
 * found contained is added to it; a missing component is always looked at.
 */
export function assertContained(layout: RepoLayout, fs: FsAdapter, target: string, memo?: ContainmentMemo): void {
  const base = resolve(layout.dmDir)
  const resolved = resolve(target)
  if (!isStrictlyInside(base, resolved)) {
    unsafe(layout, resolved, `it is outside ${baseLabel(layout)}`)
  }
  const check: ContainmentCheck = { layout, fs, realBase: memo?.realBase ?? realBaseOf(layout, fs, base) }
  if (memo !== undefined) memo.realBase = check.realBase
  for (const component of componentsBelow(base, resolved)) {
    if (memo?.checked.has(component) === true) continue
    if (checkComponent(check, component)) memo?.checked.add(component)
  }
}

function realBaseOf(layout: RepoLayout, fs: FsAdapter, base: string): string {
  if (fs.isSymlink(base) || !fs.isDirectory(base)) {
    unsafe(layout, base, `${baseLabel(layout)} must be a real directory, not a link`)
  }
  return fs.realpath(base)
}
