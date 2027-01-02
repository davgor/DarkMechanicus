import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/jitlessZod'
import '../../src/renderer/src/styles.css'
import './preview.css'
import { browserScheduler } from '../../src/renderer/src/app/scheduler'
import { CultPage } from '../../src/renderer/src/cults/CultPage'
import { FakeCults, cultView, memberDetail, runDetail } from '../../src/renderer/src/__mocks__/fakeCults'
import { exportBoardFixture, jobBoardFixture } from '../../src/renderer/src/__mocks__/fakeJobs'
import { FakeDm } from '../../src/renderer/src/__mocks__/fakeDm'
import { FakeExpansion } from '../../src/renderer/src/__mocks__/fakeExpansion'
import { agentView, chatRecord, folderView } from '../../src/renderer/src/__mocks__/fixtures'
import { Sidebar } from '../../src/renderer/src/sidebar/Sidebar'
import { AttachmentGallery, type GalleryAttachment } from '../../src/renderer/src/attachments/AttachmentGallery'
import type { AgentChatApi, AgentChatSnapshot } from '../../src/shared/agents/agentChat'
import type { ChatItem } from '../../src/shared/agents/chat'
import type { CultMemberDetail, CultPipelineEntry, CultRunDetail, PipelineMember } from '../../src/shared/cults/cultApi'
import type { CultPetitionView } from '../../src/shared/cults/cult'

/**
 * The Cult page over the renderer fakes, with the real sidebar, chamber and GUI chats, for screenshots. `?state=` picks the
 * state; the page reaches it with real DOM clicks after mount, then sets `data-ready` on `#root`. The `shrine-*` states
 * show the run's Shrine in the viewscreen (DM-632): its content loads from `dm-shrine:`, which only a host serving that
 * scheme (an Electron capture over `src/main/cults/shrineProtocol.ts`) answers. The live chamber states (DM-667):
 * `live` delivers new tool calls and mail after the page opened, `order-all` an order to every acolyte, and
 * `sprite-inspector` clicks an acolyte in the room; `dark` is the room with no active run. The comms GUI states (DM-1148):
 * `comms-magos-gui` is the Magos's interactive chat with a draft in its composer, `comms-watch-gui` an acolyte's
 * watch-only chat opened from the inspector. The ended-run states (DM-1272): `ended` is a Job hunt cult with no active run,
 * showing its latest ended run's Shrine on the dark viewscreen and its kept Magos's chat; `ended-past` opens Past runs,
 * each run with its Shrine.
 */
const params = new URLSearchParams(window.location.search)
const state = params.get('state') ?? 'idle'
const WORK = '/home/u/code/alpha'
const alpha = folderView({ path: WORK, name: 'alpha', displayPath: '~/code/alpha' })
const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString()

const ACOLYTES: [string, string, string, string | null, string | null][] = [
  ['Acolyte Ferrum-3', 'anthropic/claude-sonnet', 'normal', 'Needs deeper layout reasoning.', 'ui_ux'],
  ['Acolyte Cogitas-3', 'anthropic/claude-haiku', 'low', null, 'quality'],
  ['Acolyte Vox-4', 'openai/gpt-5', 'high', 'Security review of the IPC boundary.', 'security'],
  ['Acolyte Aurum-3', 'anthropic/claude-haiku', 'low', null, null]
]

function members(at: string): CultMemberDetail[] {
  const acolytes = ACOLYTES.map(([displayName, model, tier, tierReason, slot], index) => memberDetail({
    chatId: `a${index + 1}`, role: 'acolyte', displayName, model, tier, tierReason, joinedAt: new Date(Date.parse(at) + (index + 1) * 60_000).toISOString(),
    slotId: slot, workerType: slot as CultMemberDetail['workerType'], typeOrigin: slot === null ? 'magos_created' : 'definition_slot',
    runWorkerTypeId: slot === null ? 'dyn_1' : null, reported: index === 1
  }))
  const activity = (index: number): CultMemberDetail['activity'] => index === 0
    ? { working: true, tool: { name: 'edit', target: 'cults/CultPage.tsx' }, at }
    : index === 2 ? { working: true, tool: { name: 'bash', target: 'npm run typecheck' }, at } : { working: false, tool: { name: 'read', target: 'docs/design/cults.md' }, at }
  const departed = state.startsWith('pipeline') ? [memberDetail({
    chatId: 'a5', role: 'acolyte', displayName: 'Acolyte Rubric-9', model: 'anthropic/claude-haiku', tier: 'low', state: 'dismissed',
    joinedAt: new Date(Date.parse(at) + 5 * 60_000).toISOString(), leftAt: minutesAgo(4)
  })] : []
  return [memberDetail({ joinedAt: at, activity: { working: false, tool: null, at } }), ...acolytes.map((member, index) => ({ ...member, activity: activity(index) })), ...departed]
}

function petition(patch: Partial<CultPetitionView>): CultPetitionView {
  return { id: 'pt', runId: 'run_1', kind: 'acolytes', additional: null, folderPath: null, reason: '', state: 'pending', granted: null, createdAt: minutesAgo(3), decidedAt: null, ...patch }
}

/** The published Shrine each `shrine-*` state shows; null for the empty viewscreen. */
function shrineOf(): CultRunDetail['shrine'] {
  const base = { publishedBy: 'Acolyte Ferrum-3', updatedAt: minutesAgo(1) }
  if (state === 'shrine-image') return { ...base, path: `${WORK}/gerry/gerry.png`, kind: 'image', revision: '4' }
  if (state === 'shrine-html' || state === 'shrine-enlarged') return { ...base, path: `${WORK}/gerry/index.html`, kind: 'html', revision: '7' }
  return null
}

function activeRun(): CultRunDetail {
  const at = minutesAgo(12)
  const paused = state === 'paused'
  const detail = runDetail({
    state: paused ? 'paused' : 'running', startedAt: at, runningSince: paused ? null : at, accumulatedRunningMs: paused ? 9 * 60_000 + 25_000 : 0,
    timeLimitMs: 90 * 60_000, workDir: WORK
  }, members(at))
  const petitions = state === 'petitions' ? [
    petition({ id: 'pt_a', kind: 'acolytes', additional: 3, reason: 'The schema review needs two more reviewers to finish before the window closes.', createdAt: minutesAgo(5) }),
    petition({ id: 'pt_f', kind: 'folder_access', folderPath: '/home/u/code/beta', reason: 'Read the shared IPC schema in beta.', createdAt: minutesAgo(4) }),
    petition({ id: 'pt_s', kind: 'allow_save', reason: 'Save the drafted shrine plan to the board.', createdAt: minutesAgo(2) })
  ] : []
  return {
    ...detail, petitions, shrine: shrineOf(),
    workerTypes: [{ id: 'dyn_1', displayName: 'Lore keeper', description: 'd', mission: 'm', rationale: 'Keeps the chronicle of decisions.', requiredForConclusion: false, creatorMemberId: 'chat_magos', createdAt: at, updatedAt: at, retiredAt: null, origin: 'magos_created', state: 'active', assignedChatIds: ['a4'], reportCount: 0 }]
  }
}

const CHRONICLE = 'Day 1: the council met. <script>alert("x")</script> <b>Not bold</b> **not markdown**\nThe shrine plan was drafted; Vox raised two IPC risks and Ferrum fixed the layout.'

const endedState = state === 'ended' || state === 'ended-past'

/** The latest run of the ended-run states: expired, its Magos concluded but kept open, its acolytes gone. */
function endedRun(): CultRunDetail {
  const at = '2026-11-27T09:00:00.000Z'
  const left = (member: CultMemberDetail): CultMemberDetail => ({ ...member, state: member.role === 'magos' ? 'concluded' : 'left', leftAt: '2026-11-27T10:00:00.000Z', activity: null })
  const shrine = { publishedBy: 'Magos Vettius', updatedAt: '2026-11-27T09:58:00.000Z', path: `${WORK}/gerry/gerry.png`, kind: 'image' as const, revision: '4' }
  return {
    ...runDetail({ id: 'run_1', state: 'ended', endReason: 'expired', startedAt: at, endedAt: '2026-11-27T10:00:00.000Z', runningSince: null, chronicle: CHRONICLE }),
    members: members(at).map(left), shrine, jobs: jobBoardFixture()
  }
}

function pastRuns(): CultRunDetail[] {
  const shrine = endedState ? { publishedBy: 'Acolyte Ferrum-3', updatedAt: '2026-11-26T10:30:00.000Z', path: `${WORK}/gerry/index.html`, kind: 'html' as const, revision: '7' } : null
  return [
    { ...runDetail({ id: 'run_0', state: 'ended', endReason: 'completed', startedAt: '2026-11-26T09:00:00.000Z', endedAt: '2026-11-26T10:32:15.000Z', runningSince: null, chronicle: CHRONICLE }), members: members('2026-11-26T09:00:00.000Z'), shrine },
    runDetail({ id: 'run_m', state: 'ended', endReason: 'killed', startedAt: '2026-11-25T14:00:00.000Z', endedAt: '2026-11-25T14:03:40.000Z', runningSince: null })
  ]
}

/** A member's GUI chat transcript (DM-1148): the Magos steering the run, or an acolyte at work, with tool cards. */
function chatItems(chatId: string): ChatItem[] {
  const at = minutesAgo(4)
  if (chatId === 'chat_magos') {
    return [
      { id: 'u1', at, kind: 'user_message', text: 'How is the shrine plan going?' },
      { id: 't1', at, kind: 'tool_call', name: 'Read', input: { path: 'docs/design/cults.md' }, status: 'completed', resultSummary: 'Read 412 lines' },
      { id: 't2', at, kind: 'tool_call', name: 'Bash', input: { command: 'npm run typecheck' }, status: 'completed', resultSummary: 'No errors' },
      { id: 'a1', at, kind: 'assistant_text', text: 'Ferrum-3 is on the **roster strip**, Vox-4 reviews the IPC boundary. I ordered reports within three minutes.' }
    ]
  }
  return [
    { id: 'u1', at, kind: 'user_message', text: 'Lay out the roster strip under the room.' },
    { id: 't1', at, kind: 'tool_call', name: 'Edit', input: { path: 'src/renderer/src/cults/CultPage.tsx' }, status: 'completed', resultSummary: 'Edited' },
    { id: 'a1', at, kind: 'assistant_text', text: 'The strip sits under the room; checking the **typecheck** next.' },
    { id: 't2', at, kind: 'tool_call', name: 'Bash', input: { command: 'npm run typecheck' }, status: 'running', resultSummary: null }
  ]
}

/** Each member's chat answers its own transcript: the Magos idle and waiting, an acolyte busy. */
function memberSnapshot(chatId: string): AgentChatSnapshot {
  return { items: chatItems(chatId), status: chatId === 'chat_magos' ? 'idle' : 'busy', pending: null, queued: 0, surface: 'gui', todos: [] }
}

/** The `pipeline` state's timeline: the Magos and acolytes talking, an order to all, a pause and a petition, a departed member. */
function pipelineEntries(): CultPipelineEntry[] {
  const who = (chatId: string, displayName: string): PipelineMember => ({ chatId, displayName, role: chatId === 'chat_magos' ? 'magos' : 'acolyte' })
  const magos = who('chat_magos', 'Magos Vettius')
  const [ferrum, cogitas, vox, aurum] = ACOLYTES.map(([name], index) => who(`a${index + 1}`, name))
  const rubric = who('a5', 'Acolyte Rubric-9')
  const base = { eventKind: null, orderId: null, messageIds: [], inReplyTo: null, truncated: false }
  const rows: Omit<CultPipelineEntry, 'seq' | 'at'>[] = [
    { ...base, kind: 'event', eventKind: 'summoned', sender: rubric, recipients: [], text: 'Acolyte Rubric-9 was summoned.' },
    { ...base, kind: 'message', sender: magos, recipients: [ferrum!], messageIds: ['m1'], text: 'Draft the shrine layout: a hero image, the plan summary and the ticket list.' },
    { ...base, kind: 'message', sender: ferrum!, recipients: [magos], messageIds: ['m2'], inReplyTo: 'm1', text: 'Layout drafted in gerry/index.html. <b>Not bold</b> and **not markdown**: shown as typed.' },
    { ...base, kind: 'message', sender: vox!, recipients: [ferrum!], messageIds: ['m3'], text: 'Your IPC call needs a zod schema before it reaches main.' },
    { ...base, kind: 'message', sender: rubric, recipients: [magos], messageIds: ['m4'], text: 'My audit notes are in notes/rubric.md. Leaving the run now.' },
    { ...base, kind: 'event', eventKind: 'dismissed', sender: rubric, recipients: [], text: 'Acolyte Rubric-9 was dismissed.' },
    { ...base, kind: 'event', eventKind: 'petition_created', sender: magos, recipients: [], text: 'Petition (acolytes): The schema review needs two more reviewers.' },
    { ...base, kind: 'event', eventKind: 'paused', sender: null, recipients: [], text: 'The run was paused.' },
    { ...base, kind: 'event', eventKind: 'resumed', sender: null, recipients: [], text: 'The run was resumed.' },
    { ...base, kind: 'order_all', eventKind: 'order_all', sender: magos, recipients: [ferrum!, cogitas!, vox!, aurum!], orderId: 'co_01m8', messageIds: ['o1', 'o2', 'o3', 'o4'], text: 'Conclude your reports within three minutes; send me your findings.' },
    { ...base, kind: 'message', sender: cogitas!, recipients: [magos], messageIds: ['m5'], text: 'Quality report submitted: two flaky tests fixed, none skipped.' }
  ]
  return rows.map((row, index) => ({ ...row, seq: index + 1, at: minutesAgo(11 - index) }))
}

const dm = new FakeDm()
const cults = new FakeCults()
dm.cults = cults
dm.agentChat.snapshot = async (request: Parameters<AgentChatApi['snapshot']>[0]) => ({ ok: true, data: memberSnapshot(request.chatId) })
dm.folders = [alpha]
window.dm = dm
// The `jobs-board` states (DM-1135): a Job hunt cult whose run holds one job in every state, the Jobs tab open.
// The export states (DM-1142): three ready jobs, one already exported, and a database-mode folder tracked beside alpha.
const jobsExport = state === 'jobs-export' || state === 'jobs-export-repo-warning' || state === 'jobs-exported'
const jobsBoard = state === 'jobs-board' || state === 'jobs-board-expanded' || jobsExport || endedState
const board = jobsExport ? exportBoardFixture() : jobBoardFixture()
if (jobsExport) {
  dm.folders = [folderView({ path: '/home/u/code/applications', name: 'applications', displayPath: '~/code/applications', storageMode: 'db' }), alpha]
  const exported = { runId: 'run_1', folderPath: '/home/u/code/applications', createdAt: minutesAgo(30), savedAt: minutesAgo(29) }
  cults.exportsByRun = { run_1: [{ ...exported, id: 'ex_1', epicId: 'ep_01m8applications0000000001', jobIds: ['cj_8'] }] }
  cults.exportAnswers = [{ ok: true, data: { ...exported, id: 'ex_2', epicId: 'ep_01m8applications0000000002', jobIds: ['cj_1', 'cj_9'], createdAt: minutesAgo(0), savedAt: minutesAgo(0) } }]
}
cults.cults = [jobsBoard
  ? cultView({ name: 'Shrine Builders', archetype: 'job_hunt', charter: 'Find remote staff engineering roles over $180k that fit my resume.' })
  : cultView({ name: 'Shrine Builders', archetype: 'research_creative', charter: 'Build the Gerry Shrine: a plan, its tickets and the review of each, before the window closes.' })]
const latest = endedState ? endedRun() : { ...activeRun(), jobs: jobsBoard ? board : [] }
cults.runsByCult = { cult_1: state === 'idle' || state === 'dark' ? pastRuns() : [latest, ...pastRuns()] }
cults.pipelines = { run_1: pipelineEntries(), run_0: pipelineEntries().slice(1, 6) }
cults.boards = { run_1: board }
const names = ['Magos Vettius', ...ACOLYTES.map(([name]) => name)]
dm.chats.chats = ['chat_magos', 'a1', 'a2', 'a3', 'a4'].map((id, index) => chatRecord({ id, folder: WORK, agent: 'omp', role: index === 0 ? 'orchestrator' : 'worker', title: names[index], cultRunId: 'run_1', cultRole: index === 0 ? 'magos' : 'acolyte' }))

const click = (element: Element | null | undefined): void => (element as HTMLElement | null)?.click()
const byLabel = (label: string): Element | null => document.querySelector(`[aria-label="${label}"]`)
const buttonNamed = (text: string): Element | undefined => [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)
// The preview's ES2022 lib predates Promise.withResolvers, so the executor form stays here.
function tick(ms = 200): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/** The inspector and watch states: an acolyte opened from the roster, and its watch tab. */
async function driveMember(): Promise<void> {
  const watching = state === 'watch' || state === 'comms-watch-gui'
  if (state === 'comms-magos-gui') return draftToMagos()
  if (state === 'inspector' || watching) {
    click(document.querySelector('.cult-chip[data-member-id="a1"]'))
    await tick()
  }
  if (watching) {
    click(buttonNamed('Watch chat'))
    await tick(500)
    click(byLabel('Close inspector'))
  }
}

/** The `comms-magos-gui` state: the Magos's chat with a reply typed into its composer, not sent. */
async function draftToMagos(): Promise<void> {
  await tick(300)
  const box = document.querySelector<HTMLTextAreaElement>('.agent-chat textarea')
  if (box === null) return
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'Have Vox-4 report the IPC findings first.')
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

/** The pipeline states: the live tab with the order's recipients expanded, or a past run's pipeline opened. */
async function drivePipeline(): Promise<void> {
  if (state === 'pipeline-past') {
    click(buttonNamed('Past runs'))
    await tick()
    click(document.querySelector('.cult-past-pipeline-toggle > summary'))
    return
  }
  click(buttonNamed('Pipeline'))
  await tick(500)
  click(document.querySelector('.cult-pipe-recipients > summary'))
  await tick()
  // The person scrolls down to the newest entry, or up, where the timeline stops following and offers Jump to newest.
  const list = document.querySelector('.cult-pipeline-list')
  list?.scrollTo({ top: state === 'pipeline-top' ? 0 : list.scrollHeight })
}

/** After the page opened, as a live run delivers them: new tool calls in a snapshot, and new mail in the pipeline. */
function deliverLive(): void {
  const now = new Date().toISOString()
  const run = activeRun()
  const activity = (working: boolean, name: string, target: string): CultMemberDetail['activity'] => ({ working, tool: { name, target }, at: now })
  const changed: Record<string, CultMemberDetail['activity']> = { a2: activity(true, 'grep', 'useChamberLog') }
  const members = run.members.map((member) => (member.chatId in changed ? { ...member, activity: changed[member.chatId]! } : member))
  const [magos, ferrum, , vox, aurum] = members.map((member): PipelineMember => ({ chatId: member.chatId, displayName: member.displayName, role: member.role }))
  const base = { eventKind: null, orderId: null, inReplyTo: null, truncated: false, at: now, kind: 'message' as const }
  cults.pipelines.run_1!.push(
    { ...base, seq: 12, sender: magos!, recipients: [vox!], messageIds: ['n1'], text: 'Sweep the nave of stale imports.\nThen report to me.' },
    { ...base, seq: 13, sender: aurum!, recipients: [ferrum!], messageIds: ['n2'], text: '<b>Schema</b> first: zod at the IPC edge.' }
  )
  cults.push({ ...run, members })
}

/** After the page opened, the Magos orders every acolyte at once. */
function deliverOrder(): void {
  const run = activeRun()
  const [magos, ...acolytes] = run.members.map((member): PipelineMember => ({ chatId: member.chatId, displayName: member.displayName, role: member.role }))
  cults.pipelines.run_1!.push({
    seq: 12, at: new Date().toISOString(), kind: 'order_all', eventKind: 'order_all', sender: magos!, recipients: acolytes, orderId: 'co_live',
    messageIds: acolytes.map((_, index) => `o${index}`), inReplyTo: null, truncated: false, text: 'Conclude your reports within three minutes.'
  })
  cults.push(run)
}

/** The live chamber states, reached once the room has settled: what arrives, or a click on a sprite. */
async function driveChamber(): Promise<void> {
  if (state === 'sprite-inspector') click(document.querySelector('.cc-acolyte[data-member-id="a3"] .pg-mascot-sprite'))
  if (state === 'live') deliverLive()
  if (state.startsWith('order-all')) deliverOrder()
  // Packets and the order's ring are in flight, the bubbles up; an opened inspector has painted.
  if (state === 'live' || state.startsWith('order-all') || state === 'sprite-inspector') await tick(state === 'live' ? 700 : 450)
}

/** Found a cult with Job hunt chosen: its charter template, four-slot roster and Documents section. */
async function driveJobHunt(): Promise<void> {
  click(byLabel('Found a cult'))
  await tick()
  click(document.querySelector('input[name="archetype"][value="job_hunt"]'))
  await tick()
  document.querySelector('.cult-roster')?.scrollIntoView({ block: 'start' })
}

/** The Found a cult dialog: its Documents section with staged documents (and a refused third), or Job hunt chosen. */
async function driveFound(): Promise<void> {
  // Each state spelled `state === '<name>'`, so the capture script finds it in this source.
  if (state === 'found-job-hunt') return driveJobHunt()
  if (!(state === 'found-documents' || state === 'found-documents-error')) return
  cults.documentPicks = [{ ok: true, data: [
    { stagedId: 'cd_01m8resume00000000000000000', name: 'David Gorden resume.pdf', mime: 'application/pdf', bytes: 184_320 },
    { stagedId: 'cd_01m8cover000000000000000000', name: 'cover-letter.md', mime: 'text/markdown', bytes: 3_412 }
  ] }]
  if (state === 'found-documents-error') cults.documentPicks.push({ ok: false, error: { code: 'document_too_large', message: 'portfolio-reel.pdf is over 10 MiB.' } })
  click(byLabel('Found a cult'))
  await tick()
  click(buttonNamed('Add documents…'))
  await tick()
  if (state === 'found-documents-error') click(buttonNamed('Add documents…'))
  await tick()
  document.querySelector('.cult-founding-files')?.scrollIntoView({ block: 'start' })
}

/**
 * The Jobs tab of a Job hunt run: `jobs-board` scrolled to its end (In progress, Rejected and Withdrawn with their
 * reasons), or `jobs-board-expanded` with the ready job opened to its verdicts and Markdown resume.
 */
async function driveJobs(): Promise<void> {
  // The ended-run states keep the Magos's chat open: the Jobs tab is only offered there.
  if (!jobsBoard || endedState) return
  click(document.querySelector('#cult-tab-jobs'))
  await tick(300)
  if (jobsExport) return driveExport()
  if (state === 'jobs-board') {
    const slot = document.querySelector('.cult-jobs-slot')
    slot?.scrollTo({ top: slot.scrollHeight })
    return
  }
  click(document.querySelector('.cult-job[data-state="ready"] .cult-job-toggle'))
  await tick()
}

/**
 * The Export to epic dialog: `jobs-export` open on the database-mode folder, `jobs-export-repo-warning` with the
 * repo-mode alpha chosen (the PII warning shown), and `jobs-exported` after the export, its Open epic offered.
 */
async function driveExport(): Promise<void> {
  click(buttonNamed('Export to epic'))
  await tick()
  if (state === 'jobs-export-repo-warning') {
    const select = document.querySelector<HTMLSelectElement>('.cult-job-export select')
    if (select !== null) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, WORK)
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }
  if (state === 'jobs-exported') click(buttonNamed('Export'))
  await tick()
}

/** Real DOM clicks to reach the state. */
async function drive(): Promise<void> {
  await tick(600)
  click(byLabel('Runs of Shrine Builders'))
  if (state === 'idle') click(document.querySelector('.cult-overrides > summary'))
  await driveMember()
  if (state === 'past' || state === 'ended-past') click(buttonNamed('Past runs'))
  if (state.startsWith('pipeline')) await drivePipeline()
  if (state === 'shrine-enlarged') click(document.querySelector('.cc-viewscreen-window .shrine-enlarge'))
  await document.fonts.ready
  // The chamber's walk-ins settle before the capture.
  await tick(4000)
  await driveChamber()
  await driveFound()
  await driveJobs()
  document.getElementById('root')?.setAttribute('data-ready', state)
}

/**
 * The `gallery-documents` state (DM-1139): a ticket's attachments, one PNG thumbnail beside a PDF and a Markdown chip,
 * in a panel over the Cult page (the capture still records the room's rects under it).
 */
const GALLERY_DOCUMENTS: GalleryAttachment[] = [
  { id: 'im_01m8gallerypng0000000000001', label: 'Board mockup', purpose: 'reference', mime: 'image/png', bytes: 48_211, width: 1280, height: 800 },
  { id: 'im_01m8gallerypdf0000000000002', label: 'Resume.pdf', purpose: 'reference', mime: 'application/pdf', bytes: 86_016 },
  { id: 'im_01m8gallerymd00000000000003', label: 'cover-letter.md', purpose: 'evidence', mime: 'text/markdown', bytes: 3_412 }
]

function galleryDocuments(): JSX.Element {
  return (
    <section aria-label="Ticket attachments" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 100, padding: 24, background: 'var(--bg)', borderBottom: '1px solid var(--line-strong)' }}>
      <h2>Attachments</h2>
      <AttachmentGallery folderKey="0123456789abcdef0123456789abcdef" attachments={GALLERY_DOCUMENTS} />
    </section>
  )
}

const noop = (): void => undefined
const cultPage = (
  <div className="app-shell">
    <Sidebar version="0.87.0" folders={[alpha]} lists={{ [alpha.path]: { status: 'ready', epics: [], error: null } }}
      selection={{ folderPath: alpha.path, epicId: null, agentPane: { kind: 'cult', cultId: 'cult_1' } }} agents={[agentView({ kind: 'omp' })]}
      agentStatuses={{}} expansion={new FakeExpansion({ collapsedFolders: [alpha.path] })} footer={null}
      chats={{ lists: {}, onNew: noop, onOpen: noop, onRename: async () => true, onDelete: async () => true }}
      agentChats={{ list: { status: 'ready', chats: [] }, onOpen: noop, onRename: async () => true, onDelete: async () => true, onSummon: noop }}
      onTrack={noop} onClone={noop} onAddAgent={noop} onSelectAgent={noop} onSelectCult={noop} onOpenCultMember={noop} onAgentStatus={noop}
      onSelectFolder={noop} onSelectEpic={noop} kanbanCounts={{}} onSelectKanban={noop} onRequestUntrack={noop} />
    <main className="app-main" aria-label="Workspace">
      <CultPage cultId="cult_1" agentName={() => 'OMP'} scheduler={browserScheduler} />
    </main>
  </div>
)
createRoot(document.getElementById('root') as HTMLElement).render(<>{cultPage}{state === 'gallery-documents' ? galleryDocuments() : null}</>)
void drive()
