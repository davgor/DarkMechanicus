import { expect, it } from 'vitest'
import { connectedAgents, memoryChatFs, memoryChatStore, REPO } from './__mocks__/chatFixtures'
import { createChatRecords, type LocalChatRecords } from './chatRecords'

const FIRST_PROMPT = '  Investigate the refresh flow without changing this chat identity.  '

function reopenedChat(request: Omit<Parameters<LocalChatRecords['createChat']>[0], 'folder' | 'agent'>) {
  const fs = memoryChatFs()
  const records = createChatRecords({ store: memoryChatStore(fs), agentFor: connectedAgents() })
  const chat = records.createChat({ folder: REPO, agent: 'codex', ...request })
  return memoryChatStore(fs).getChat(chat)
}

it('persists an unnamed planner chat as awaiting the first prompt and its inferred title', () => {
  const chat = reopenedChat({ role: 'planner', firstPrompt: FIRST_PROMPT })
  expect(chat).toMatchObject({
    role: 'planner', allowSave: true, title: 'Naming chat…', titleStatus: 'pending',
    firstPrompt: FIRST_PROMPT, firstPromptDelivery: 'pending'
  })
})

it('does not await delivery or title generation for an empty planner chat', () => {
  const chat = reopenedChat({ role: 'planner' })
  expect(chat).toMatchObject({ title: 'New chat' })
  expect(chat).not.toHaveProperty('titleStatus')
  expect(chat).not.toHaveProperty('firstPromptDelivery')
})

it('keeps the explicit Artis title and ignores requested save access even with a first prompt', () => {
  const chat = reopenedChat({ role: 'artist', allowSave: true, title: 'Artis', firstPrompt: FIRST_PROMPT })
  expect(chat).toMatchObject({ role: 'artist', allowSave: false, title: 'Artis', firstPrompt: FIRST_PROMPT, firstPromptDelivery: 'pending' })
  expect(chat).not.toHaveProperty('titleStatus')
})

it.each([
  { role: 'orchestrator', runId: 'rn_2' },
  { role: 'orchestrator', transferEpicId: 'ep_transfer' },
  { role: 'worker', cardId: 'kc_card' },
  { role: 'orchestrator', conversation: { epicId: 'ep_board' } }
] as const)('queues a first prompt without enabling inferred naming on a system-bound chat: %j', (binding) => {
  const chat = reopenedChat({ ...binding, firstPrompt: FIRST_PROMPT })
  expect(chat).toMatchObject({ ...binding, title: 'New chat', firstPrompt: FIRST_PROMPT, firstPromptDelivery: 'pending' })
  expect(chat).not.toHaveProperty('titleStatus')
})
