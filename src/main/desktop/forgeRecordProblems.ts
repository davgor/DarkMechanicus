import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { ReconcileResultView } from '../../shared/domain/views'

/**
 * A record a member reconcile could not take: a rejected file (its path under the member folder), or a record whose
 * tracked copy disagrees with this database (`epic <id>`, `profile <name>`, `Kanban card <id>`), with the importer's
 * reason. `onOrigin` marks a record file origin's main holds exactly as this checkout does.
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
    ...result.conflicts.map(conflict => ({ path: 'epic ' + conflict.epicId, message: conflict.message })),
    ...result.profileConflicts.map(conflict => ({ path: 'profile ' + conflict.name, message: conflict.message })),
    ...result.kanbanConflicts.map(conflict => ({ path: 'Kanban card ' + conflict.cardId, message: conflict.message }))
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

/** The accepted problems stored under `gitDir`; empty when missing or unreadable, so each member adopts its current problems. */
export function readAcceptedProblems(gitDir: string): AcceptedProblems {
  let text: string
  try { text = readFileSync(join(gitDir, ACCEPTED_FILE), 'utf8') }
  catch { return new Map() }
  let stored: unknown
  try { stored = JSON.parse(text) }
  catch { return new Map() }
  const parsed = STORED.safeParse(stored)
  return parsed.success ? new Map(Object.entries(parsed.data.members).map(([folder, keys]) => [folder, new Set(keys)])) : new Map()
}

export function writeAcceptedProblems(gitDir: string, accepted: AcceptedProblems): void {
  const file = join(gitDir, ACCEPTED_FILE)
  mkdirSync(dirname(file), { recursive: true })
  const members = Object.fromEntries([...accepted].map(([folder, keys]) => [folder, [...keys]]))
  writeFileSync(file + '.tmp', JSON.stringify({ format: FORMAT, members }))
  renameSync(file + '.tmp', file)
}

/**
 * Splits each member's problems against the accepted set: a member with no accepted entry adopts its problems; any
 * other problem outside its entry was introduced since. The next accepted set is the problems this checkout still
 * holds and accepted, so a fixed problem is dropped and the same record breaking again later is new.
 */
export function judgeProblems(accepted: AcceptedProblems, reports: readonly MemberProblems[]) {
  const next: AcceptedProblems = new Map(accepted)
  const introduced: MemberProblems[] = []
  const known: MemberProblems[] = []
  for (const { folder, problems } of reports) {
    const entry = accepted.get(folder)
    const added = entry === undefined ? [] : problems.filter(problem => !entry.has(problemKey(problem)))
    const kept = problems.filter(problem => !added.includes(problem))
    next.set(folder, new Set(kept.map(problemKey)))
    if (added.length > 0) introduced.push({ folder, problems: added })
    known.push({ folder, problems: kept })
  }
  return { next, introduced, known }
}
