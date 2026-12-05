import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { ReconcileResultView } from '../../shared/domain/views'

/**
 * A member-relative path to rejected or conflicting records, with the importer's reason.
 * `onOrigin` marks records origin's main holds exactly as this checkout does.
 */
export interface RecordProblem {
  path: string
  message: string
  onOrigin?: boolean
}

/** One member's problems, named by its folder in the world. */
export interface MemberProblems {
  folder: string
  problems: RecordProblem[]
}

export function recordProblems(result: ReconcileResultView): RecordProblem[] {
  return [
    ...result.rejected.map(({ path, message }) => ({ path, message })),
    ...result.conflicts.map(conflict => ({ path: conflict.path ?? `.darkmechanicus/epics/${conflict.epicId}`, message: conflict.message })),
    ...result.profileConflicts.map(conflict => ({ path: `.darkmechanicus/profiles/${conflict.name}.json`, message: conflict.message })),
    ...result.kanbanConflicts.map(conflict => ({ path: conflict.path ?? `.darkmechanicus/kanban/${conflict.cardId}/card.json`, message: conflict.message }))
  ]
}

export function problemKey(problem: RecordProblem): string {
  return JSON.stringify([problem.path, problem.message])
}

/** One line per problem: the member, the record path (and whether origin's history brought it), the importer's reason. */
function problemLines(members: readonly MemberProblems[]): string {
  return members.flatMap(({ folder, problems }) => problems.map(problem =>
    `${folder}: ${problem.path}${problem.onOrigin ? ' (also on origin)' : ''}: ${problem.message}`)).join('\n')
}

/** The error of a reconcile that left `problems` in the member `folder`. */
export function reconcileError(folder: string, problems: readonly RecordProblem[]): Error {
  return new Error('Ticket records need reconciliation:\n' + problemLines([{ folder, problems: [...problems] }]))
}

/** The error of a sync whose merge added `problems`: nothing that merge holds is published. */
export function heldMergeError(members: readonly MemberProblems[]): Error {
  return new Error('Forge World sync held back the merge with origin: it adds ticket records that need reconciliation.\n' + problemLines(members))
}

/** The warning of a sync that went ahead past `members`' problems, which this checkout already had. */
export function knownProblemsWarning(members: readonly MemberProblems[]): string | null {
  const shown = members.filter(member => member.problems.length > 0)
  return shown.length === 0 ? null : 'Synced with ticket records that still need reconciliation:\n' + problemLines(shown)
}

/**
 * Each member's accepted problems: those this checkout already held when a sync last validated the member. A sync
 * holds back a merge only for problems outside this set. Machine-local, kept in the world's Git directory and never
 * committed.
 */
type AcceptedProblems = Map<string, Set<string>>

const ACCEPTED_FILE = join('darkmechanicus', 'forge-accepted-problems.json')
const FORMAT = 'darkmechanicus.forge-accepted-problems/1'
const STORED = z.object({ format: z.literal(FORMAT), members: z.record(z.string(), z.array(z.string())) })

/** The accepted problems under `gitDir`; absent or corrupt data provides no evidence. */
export function readAcceptedProblems(gitDir: string): AcceptedProblems | undefined {
  let text: string
  try { text = readFileSync(join(gitDir, ACCEPTED_FILE), 'utf8') }
  catch { return undefined }
  let stored: unknown
  try { stored = JSON.parse(text) }
  catch { return undefined }
  const parsed = STORED.safeParse(stored)
  return parsed.success ? new Map(Object.entries(parsed.data.members).map(([folder, keys]) => [folder, new Set(keys)])) : undefined
}

export function writeAcceptedProblems(gitDir: string, accepted: AcceptedProblems): void {
  const file = join(gitDir, ACCEPTED_FILE)
  mkdirSync(dirname(file), { recursive: true })
  const members = Object.fromEntries([...accepted].map(([folder, keys]) => [folder, [...keys]]))
  writeFileSync(file + '.tmp', JSON.stringify({ format: FORMAT, members }))
  renameSync(file + '.tmp', file)
}

/**
 * An unpublished merge needs prior evidence for each problem. Published revisions instead advance the baseline
 * and warn: there is nothing to hold back. Both discard accepted problems that have since been fixed.
 */
export function judgeProblems(accepted: AcceptedProblems, reports: readonly MemberProblems[], published: boolean) {
  const next: AcceptedProblems = new Map(accepted)
  const introduced: MemberProblems[] = []
  const known: MemberProblems[] = []
  for (const { folder, problems } of reports) {
    const entry = accepted.get(folder)
    const added: RecordProblem[] = []
    const kept: RecordProblem[] = []
    for (const problem of problems) {
      if (published || entry?.has(problemKey(problem))) kept.push(problem)
      else added.push(problem)
    }
    next.set(folder, new Set(kept.map(problemKey)))
    if (added.length > 0) introduced.push({ folder, problems: added })
    known.push({ folder, problems: kept })
  }
  return { next, introduced, known }
}
