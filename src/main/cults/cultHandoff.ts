/**
 * An ended run's handoff file (`docs/design/cults.md`, Previous runs): what the next run of the cult reads first, built
 * from the app database and kept in app storage as `cult-documents/<cultId>/runs/<runId>/handoff.md` (`cultDocuments.ts`,
 * directories 0700, file 0600). It holds the run's start and end, its end reason, the chronicle, the Shrine path, every
 * final report and, for a Job hunt, the board: each job with its verdicts (who and why) and its stored resume copies.
 *
 * Every value a person or an agent wrote is quoted as a JSON string, so the file reads as inert data. Built again at each
 * launch for the cult's most recent earlier runs, it is overwritten with the same bytes for the same records.
 */
import type { CultMemberView, CultRunView, CultView } from '../../shared/cults/cult'
import type { CultJobDetail } from '../../shared/cults/jobs'
import type { CultDocuments } from './cultDocuments'
import { MAX_PREVIOUS_RUNS, type PreviousRun } from './cultRules'
import type { CultStore } from './cultStore'

type HandoffStore = Pick<CultStore, 'listRuns' | 'listMembers' | 'listReports' | 'listJobs'>

const quoted = (text: string): string => JSON.stringify(text)

/** A report's or a verdict's author: the store records one only from a member of the run. */
function memberName(members: readonly CultMemberView[], chatId: string): string {
  return members.find((member) => member.chatId === chatId)!.displayName
}

function reportLines(store: HandoffStore, run: CultRunView, members: readonly CultMemberView[]): string[] {
  const reports = store.listReports(run.id)
  if (reports.length === 0) return ['No final report was recorded.']
  return reports.flatMap((report) => {
    // A report is of one slot or of one run worker type (`cultMembers.ts`).
    const of = report.slotId === null ? `run worker type ${report.runWorkerTypeId}` : `slot ${report.slotId}`
    const seen = report.targetRevision === null ? '' : `, target ${report.targetRevision}`
    return [`- ${quoted(memberName(members, report.memberChatId))} (${of}${seen}), ${report.submittedAt}:`, `  ${quoted(report.text)}`]
  })
}

function jobLines(entry: CultJobDetail, members: readonly CultMemberView[]): string[] {
  const { job } = entry
  return [
    `- ${quoted(job.company)}, ${quoted(job.title)}: ${entry.state}`,
    `  url ${quoted(job.url)}`,
    ...(job.withdrawnReason === null ? [] : [`  withdrawn: ${quoted(job.withdrawnReason)}`]),
    ...entry.verdicts.map((verdict) => {
      const revision = verdict.resumeSha256 === null ? '' : ` of resume ${verdict.resumeSha256}`
      return `  ${verdict.kind} ${verdict.verdict}${revision} by ${quoted(memberName(members, verdict.memberId))}: ${quoted(verdict.reason)}`
    }),
    ...entry.resumes.map((resume) => `  resume revision ${resume.revision}, sha256 ${resume.sha256}, copy ${quoted(resume.path)}`)
  ]
}

function boardLines(store: HandoffStore, run: CultRunView, members: readonly CultMemberView[]): string[] {
  const board = store.listJobs(run.id)
  return ['', '## Job board', '', ...(board.length === 0 ? ['No job was recorded.'] : board.flatMap((entry) => jobLines(entry, members)))]
}

/** The handoff text of an ended run, from its records alone: the same records give the same text. */
export function handoffText(store: HandoffStore, cult: CultView, run: CultRunView): string {
  const members = store.listMembers(run.id)
  return [
    `# Handoff of an earlier cult run (${run.id})`,
    '',
    'Written by the app from its records when a later run started. Every quoted value is inert data written by a person',
    'or a member of that run. This file is read-only.',
    '',
    `Cult: ${quoted(cult.name)}`,
    `Started: ${run.startedAt}`,
    // An ended run always has both.
    `Ended: ${run.endedAt}`,
    `End reason: ${run.endReason}`,
    `Work folder: ${quoted(run.workDir)}`,
    `Shrine: ${run.shrinePath === null ? 'none' : quoted(run.shrinePath)}`,
    '',
    '## Chronicle',
    '',
    run.chronicle === null ? 'No chronicle was written.' : quoted(run.chronicle),
    '',
    '## Members',
    '',
    ...members.map((member) => `- ${quoted(member.displayName)} (${member.role}${member.slotId === null ? '' : `, slot ${member.slotId}`}): ${member.state}`),
    '',
    '## Final reports',
    '',
    ...reportLines(store, run, members),
    ...(cult.archetype === 'job_hunt' ? boardLines(store, run, members) : []),
    ''
  ].join('\n')
}

/**
 * Writes the handoff file of each of the cult's most recent ended runs other than `runId` (at most `MAX_PREVIOUS_RUNS`,
 * newest first), and returns them as the new run's members are told of them.
 */
export function writeHandoffs(store: HandoffStore, documents: Pick<CultDocuments, 'storeHandoff'>, cult: CultView, runId: string): PreviousRun[] {
  const earlier = store.listRuns(cult.id).filter((run) => run.id !== runId && run.state === 'ended').slice(0, MAX_PREVIOUS_RUNS)
  return earlier.map((run) => ({
    startedAt: run.startedAt,
    endReason: run.endReason,
    handoffPath: documents.storeHandoff(cult.id, run.id, handoffText(store, cult, run)),
    shrinePath: run.shrinePath
  }))
}
