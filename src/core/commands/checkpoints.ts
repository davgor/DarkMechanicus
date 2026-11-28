import { COMMAND_SCHEMAS } from '../commandSchemas'
import type { Ctx } from '../context'
import { withKnowledgeContext } from '../knowledge/push'
import { approveWithRedraft } from '../services/approveRedraft'
import { acknowledgeAutoRetry, retryTicket } from '../services/autoRetry'
import { closeOptionalTicket } from '../services/ticketClosures'
import {
  advanceSprint,
  approveAndAdvance,
  approveCheckpoint,
  authorizeAutoContinue,
  getCheckpoint,
  grantRetry
} from '../services/checkpoints'
import { createCorrections, previewCorrections } from '../services/corrections'
import { expireLeasesOnRead } from '../services/execution'
import { getExperiment, recordExperimentEvent } from '../services/experiments'
import { redraftNextSprint } from '../services/redraft'
import { getSprintReport, submitSprintReport } from '../services/reports'
import { getRetroFindings } from '../services/retroFindings'
import { requireRunView } from './execution'
import type { CommandTable } from './types'

/** Gates read attempt states as stored, so overdue leases are expired before evaluating them. */
function swept(ctx: Ctx, runId: string): Ctx {
  expireLeasesOnRead(ctx, runId)
  return ctx
}

const checkpointCommands = {
  redraftNextSprint: {
    schema: COMMAND_SCHEMAS.redraftNextSprint,
    mutates: true,
    run: (core, input) => redraftNextSprint(core.ctx(), input)
  },
  previewCorrections: {
    schema: COMMAND_SCHEMAS.previewCorrections,
    mutates: false,
    run: (core, input) => previewCorrections(core.ctx(), input)
  },
  createCorrections: {
    schema: COMMAND_SCHEMAS.createCorrections,
    mutates: true,
    run: (core, input) => createCorrections(core.ctx(), input)
  },
  submitSprintReport: {
    schema: COMMAND_SCHEMAS.submitSprintReport,
    mutates: true,
    run: (core, input) => withKnowledgeContext(core, submitSprintReport(core.ctx(), input), 'sprint.reported')
  },
  getSprintReport: {
    schema: COMMAND_SCHEMAS.getSprintReport,
    mutates: false,
    run: (core, input) => getSprintReport(core.ctx(), input)
  },
  getRetroFindings: {
    schema: COMMAND_SCHEMAS.getRetroFindings,
    mutates: false,
    run: (core, input) => getRetroFindings(core.ctx(), input)
  },
  getExperiment: {
    schema: COMMAND_SCHEMAS.getExperiment,
    mutates: false,
    run: (core, input) => getExperiment(core.ctx(), input)
  },
  recordExperimentEvent: {
    schema: COMMAND_SCHEMAS.recordExperimentEvent,
    mutates: true,
    run: (core, input) => recordExperimentEvent(core.ctx(), input)
  },
  getCheckpoint: {
    schema: COMMAND_SCHEMAS.getCheckpoint,
    mutates: true,
    run: (core, input) => getCheckpoint(swept(core.ctx(), input.runId), input)
  },
  approveCheckpoint: {
    schema: COMMAND_SCHEMAS.approveCheckpoint,
    mutates: true,
    run: (core, input) => approveCheckpoint(swept(core.ctx(), input.runId), input)
  },
  advanceSprint: {
    schema: COMMAND_SCHEMAS.advanceSprint,
    mutates: true,
    run: (core, input) => {
      advanceSprint(swept(core.ctx(), input.runId), input)
      return withKnowledgeContext(core, requireRunView(core.ctx(), input.runId), 'checkpoint.approved')
    }
  },
  approveAndAdvance: {
    schema: COMMAND_SCHEMAS.approveAndAdvance,
    mutates: true,
    run: (core, input) => {
      approveAndAdvance(swept(core.ctx(), input.runId), input)
      return requireRunView(core.ctx(), input.runId)
    }
  },
  approveWithRedraft: {
    schema: COMMAND_SCHEMAS.approveWithRedraft,
    mutates: true,
    run: (core, input) => {
      // The flush completes the save (snapshot written, revision made current) before adoption reads it.
      const outcome = approveWithRedraft(core.ctx(), input, () => core.safeFlush())
      return { ...outcome, run: requireRunView(core.ctx(), input.runId) }
    }
  },
  authorizeAutoContinue: {
    schema: COMMAND_SCHEMAS.authorizeAutoContinue,
    mutates: true,
    run: (core, input) => {
      authorizeAutoContinue(core.ctx(), input)
      return requireRunView(core.ctx(), input.runId)
    }
  },
  grantRetry: {
    schema: COMMAND_SCHEMAS.grantRetry,
    mutates: true,
    run: (core, input) => {
      grantRetry(core.ctx(), input)
      return requireRunView(core.ctx(), input.runId)
    }
  },
  retryTicket: {
    schema: COMMAND_SCHEMAS.retryTicket,
    mutates: true,
    run: (core, input) => {
      const retry = retryTicket(core.ctx(), input)
      return { ...retry, run: requireRunView(core.ctx(), input.runId) }
    }
  },
  closeOptionalTicket: {
    schema: COMMAND_SCHEMAS.closeOptionalTicket,
    mutates: true,
    run: (core, input) => {
      const ticket = closeOptionalTicket(core.ctx(), input)
      return { ticket, run: requireRunView(core.ctx(), input.runId) }
    }
  },
  acknowledgeAutoRetry: {
    schema: COMMAND_SCHEMAS.acknowledgeAutoRetry,
    mutates: true,
    run: (core, input) => acknowledgeAutoRetry(core.ctx(), input)
  }
} satisfies Partial<CommandTable>

export { checkpointCommands }
