/**
 * Hand-written `CommandApi` stand-in for adapter tests (MCP tools, IPC handlers). Methods without
 * an override fail loudly, and every call is recorded so tests can assert on what an adapter sent.
 * Not shipped.
 */
import { DomainError } from '../core/errors'
import type { CommandApi, CommandName } from '../shared/domain/api'

interface StubCall {
  name: string
  input: unknown
}

export type StubApi = CommandApi & { calls: StubCall[] }

/** Any command method: `never` parameters accept every concrete method signature. */
type AnyMethod = (input: never) => Promise<unknown>

/** A `Record` over every command name makes the compiler flag a missing or misspelled entry. */
const COMMAND_FLAGS: Record<CommandName, true> = {
  getCapabilities: true,
  askHuman: true,
  getHumanAnswer: true,
  notifyHuman: true,
  nameChat: true,
  recoverTooling: true,
  browserStatus: true,
  browserNavigate: true,
  browserClick: true,
  browserType: true,
  browserPress: true,
  browserRead: true,
  browserScreenshot: true,
  cultStatus: true,
  cultSummonAcolyte: true,
  cultDismissAcolyte: true,
  cultListAcolytes: true,
  cultPetition: true,
  cultOrderAll: true,
  cultConcludeRun: true,
  cultConcludeService: true,
  cultCreateWorkerType: true,
  cultListWorkerTypes: true,
  cultRetireWorkerType: true,
  cultRecordSynthesis: true,
  cultPublishShrine: true,
  cultRecordJob: true,
  cultRecordVerdict: true,
  cultWithdrawJob: true,
  cultListJobs: true,
  cultRecordResume: true,
  cultRecordFactCheck: true,
  getProject: true,
  standardizeProjectWork: true,
  setDeliveryStandards: true,
  setDefinitionOfDone: true,
  setGamedevSkills: true,
  rescanRepositories: true,
  initializeRepository: true,
  getStorageStatus: true,
  switchStorageMode: true,
  flushPortableState: true,
  reconcileRepository: true,
  resolveEpicConflict: true,
  searchHistory: true,
  listBranchEpics: true,
  backupDatabase: true,
  listSessions: true,
  issueGrant: true,
  listGrants: true,
  revokeGrant: true,
  renewGrant: true,
  requestSavePermission: true,
  listSavePermissionRequests: true,
  decideSavePermission: true,
  listEpics: true,
  createEpic: true,
  getEpic: true,
  setEpicStatus: true,
  setEpicBranch: true,
  deleteEpic: true,
  previewBoardImport: true,
  importBoard: true,
  getPlan: true,
  openDraft: true,
  updatePlanDraft: true,
  validatePlan: true,
  savePlan: true,
  discardPlanDraft: true,
  listRevisions: true,
  listTickets: true,
  getTicket: true,
  setTicketStatus: true,
  deleteTicket: true,
  addAttachment: true,
  uploadAttachment: true,
  getAttachment: true,
  addComment: true,
  listComments: true,
  createKanbanCard: true,
  updateKanbanCard: true,
  listKanbanCards: true,
  getKanbanOpenCount: true,
  getKanbanCard: true,
  addKanbanMessage: true,
  listKanbanMessages: true,
  playKanbanCard: true,
  launchKanbanCards: true,
  claimKanbanCard: true,
  heartbeatKanbanCard: true,
  submitKanbanCard: true,
  failKanbanCard: true,
  approveKanbanCard: true,
  kickBackKanbanCard: true,
  deleteKanbanCard: true,
  listProfiles: true,
  getProfile: true,
  saveProfile: true,
  registerHost: true,
  matchCapabilities: true,
  queueRun: true,
  startRun: true,
  getRun: true,
  getReadyTickets: true,
  claimTicket: true,
  heartbeatAttempt: true,
  submitAttempt: true,
  acceptAttempt: true,
  rejectAttempt: true,
  failAttempt: true,
  reconcileAttempt: true,
  nameSprintIncrement: true,
  carryForwardTicket: true,
  recordRowCheck: true,
  recordDelivery: true,
  waiveDelivery: true,
  pauseRun: true,
  resumeRun: true,
  cancelRun: true,
  takeoverRun: true,
  adoptRevision: true,
  recordAttemptMetrics: true,
  recordRunMetrics: true,
  getRunMetrics: true,
  getPlannedBaselines: true,
  getTicketGrade: true,
  getSprintGrade: true,
  getRunGrade: true,
  getEpicGrade: true,
  getReportScorecard: true,
  reassessReportScorecard: true,
  getSpaceSignals: true,
  getTicketPerformance: true,
  getEscapedDefects: true,
  getRunEfficiency: true,
  getRunTiming: true,
  getMetricsSummary: true,
  getGradingPolicy: true,
  recordHumanFeedback: true,
  recordEscapedDefects: true,
  setTicketBudget: true,
  redraftNextSprint: true,
  previewCorrections: true,
  createCorrections: true,
  submitSprintReport: true,
  getSprintReport: true,
  getRetroFindings: true,
  getExperiment: true,
  recordExperimentEvent: true,
  getCheckpoint: true,
  approveCheckpoint: true,
  advanceSprint: true,
  approveAndAdvance: true,
  approveWithRedraft: true,
  authorizeAutoContinue: true,
  grantRetry: true,
  retryTicket: true,
  closeOptionalTicket: true,
  acknowledgeAutoRetry: true,
  listEvents: true,
  getEventHead: true,
  getAttemptTimeline: true,
  getRunTimeline: true,
  getContext: true,
  queueTransfer: true,
  cancelTransfer: true,
  startTransfer: true,
  recordTransferItem: true,
  getTransfer: true,
  submitTransferReadback: true,
  getAgentIdentity: true,
  listAgentPeers: true,
  sendAgentMessage: true,
  readAgentInbox: true,
  acknowledgeAgentMessages: true,
  getAgentMailStatus: true,
  listLearnings: true,
  getLearning: true,
  getStagedLearningDrafts: true,
  retireLearning: true,
  replaceLearning: true
}

export const COMMAND_NAMES = Object.keys(COMMAND_FLAGS) as CommandName[]

function stubMethod(name: CommandName, override: AnyMethod | undefined, calls: StubCall[]): AnyMethod {
  return async (input?: unknown) => {
    calls.push({ name, input })
    if (override === undefined) {
      throw new DomainError('internal', `not stubbed: ${name}`)
    }
    return override(input as never)
  }
}

export function createStubApi(overrides: Partial<CommandApi> = {}): StubApi {
  const calls: StubCall[] = []
  const methods: Record<string, AnyMethod | StubCall[]> = { calls }
  for (const name of COMMAND_NAMES) {
    methods[name] = stubMethod(name, overrides[name], calls)
  }
  return methods as unknown as StubApi
}

/**
 * Stub whose listed methods resolve to fixed JSON-shaped values. Adapter tests only care that a
 * value passes through untouched, so this avoids building complete view fixtures for every command.
 */
export function createCannedApi(canned: Partial<Record<CommandName, unknown>>): StubApi {
  const overrides: Record<string, AnyMethod> = {}
  for (const name of COMMAND_NAMES) {
    if (name in canned) {
      overrides[name] = async () => canned[name]
    }
  }
  return createStubApi(overrides as Partial<CommandApi>)
}
