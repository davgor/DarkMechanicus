import { askHuman, humanAnswer } from '../humanQuestions'
import { notifyHuman } from '../notices'
import { requireCapability, type Capability } from '../authz'
import { COMMAND_SCHEMAS } from '../commandSchemas'
import { fail } from '../errors'
import type { CommandTable, WorkspaceCore } from './types'

function authorize(core: WorkspaceCore, capability: Capability): void {
  if (core.isInitialized()) requireCapability(core.ctx().session, capability)
  else if (!core.roleCapabilities().includes(capability)) fail('unauthorized', `This session is not permitted to use "${capability}".`)
}

export const questionCommands = {
  askHuman: {
    schema: COMMAND_SCHEMAS.askHuman, mutates: false, beforeInit: true,
    run(core, { question, waitId }) {
      authorize(core, 'human.ask')
      return askHuman(core.homeDir, core.repoRoot, question, waitId)
    }
  },
  getHumanAnswer: {
    schema: COMMAND_SCHEMAS.getHumanAnswer, mutates: false, beforeInit: true,
    run(core, { questionId }) {
      authorize(core, 'human.ask')
      return humanAnswer(core.homeDir, core.repoRoot, questionId)
    }
  },
  notifyHuman: {
    schema: COMMAND_SCHEMAS.notifyHuman, mutates: false, beforeInit: true,
    run(core, { title, body, key }) {
      authorize(core, 'human.notify')
      return notifyHuman(core.homeDir, core.repoRoot, { title, body, key })
    }
  }
} satisfies Partial<CommandTable>
