import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_MAIL_LIMITS, getBinding, getEndpoint, provisionEndpoint, readInbox } from '../../core/services/agentMailStore'
import { createStagedAttachment } from '../../core/services/attachments'
import { pngBytes } from '../../test/images'
import { createHarness } from '../../test/workspaceHarness'
import { createChatStore } from '../agents/chatStore'
import { testWorkspace } from './__mocks__/projectWorkspaceFixture'

const fixtures: ReturnType<typeof createHarness>[] = []
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup()
})

async function fixture() {
  const h = createHarness()
  fixtures.push(h)
  const store = createChatStore({ root: join(h.homeDir, 'chats') })
  const workspace = testWorkspace(h.open('desktop'), h.homeDir)
  await workspace.initializeRepository({ name: 'Mailbox project' })
  return { workspace, ctx: workspace.ctx(), store }
}

it('retires a later-page orphan without touching the same chat identity on another machine', async () => {
  const { workspace, ctx } = await fixture()
  const chats = Array.from({ length: AGENT_MAIL_LIMITS.endpointPageSize + 1 }, (_, index) => ({
    id: 'chat-sweep-' + index, agent: 'omp' as const, title: 'Mailbox ' + index
  }))
  const orphan = chats.at(-1)!
  const { endpoints } = await workspace.call('provisionMailboxes', [], chats)
  const local = endpoints.get(orphan.id)!
  const foreign = provisionEndpoint(ctx, { machineId: 'foreign-machine', chatId: orphan.id, name: 'Remote mailbox' })
  await workspace.call('deleteOrphanMailboxes', [orphan.id])
  expect(getEndpoint(ctx, local)?.state).toBe('deleted')
  expect(getEndpoint(ctx, foreign.id)?.state).toBe('open')
  expect(getEndpoint(ctx, endpoints.get(chats[0]!.id)!)?.state).toBe('open')
  expect(await workspace.call('listMailboxRoutes', [chats[0]!.id, orphan.id])).toEqual([
    { chatId: chats[0]!.id, endpointId: endpoints.get(chats[0]!.id) }
  ])
})

it('does not serve a foreign or retired mailbox even when the chat ID still matches', async () => {
  const { workspace, ctx, store } = await fixture()
  const chat = store.createChat({ folder: workspace.repoRoot, agent: 'omp', model: null, role: 'worker', allowSave: false })
  const foreign = provisionEndpoint(ctx, { machineId: 'foreign-machine', chatId: chat.id, name: 'Remote mailbox' })
  const { endpoints } = await workspace.call('provisionMailboxes', [], [chat])
  const local = { ...chat, endpointId: endpoints.get(chat.id) }
  await expect(workspace.call('mailState', { ...chat, endpointId: foreign.id })).rejects.toMatchObject({ code: 'not_found' })
  await expect(workspace.call('mailState', local)).resolves.toMatchObject({ endpointId: local.endpointId })
  await workspace.call('deleteMailbox', chat)
  await expect(workspace.call('mailState', local)).rejects.toMatchObject({ code: 'not_found' })
})

it('rolls back the whole order if a grant becomes unusable after project selection (DM-1276)', async () => {
  const { workspace, ctx } = await fixture()
  const members = []
  for (const id of ['magos', 'brass', 'ivory']) {
    const { grant } = await workspace.call('issueChatGrant', { role: 'worker', label: id })
    const endpointId = await workspace.call('bindMailbox', { id, agent: 'omp', title: id }, grant.id)
    members.push({ id, grantIds: [grant.id], endpointId })
  }
  const grants = await workspace.call('cultOrderGrants', members)
  if (!grants) throw new Error('Expected a usable route')
  await workspace.call('revokeChatGrant', grants.ivory!, false)
  await expect(workspace.call('sendCultOrder', {
    senderChatId: 'magos', recipientChatIds: ['brass', 'ivory'], grants, orderId: 'co_test', body: 'Report.'
  })).rejects.toMatchObject({ code: 'invalid_state' })
  for (const { endpointId } of members) expect(readInbox(ctx, { endpointId }).messages).toEqual([])
  expect(await workspace.call('cultOrderGrants', members)).toBeNull()
})

it('revokes the durable grant even if its mailbox binding cannot be closed', async () => {
  const { workspace, ctx, store } = await fixture()
  const chat = store.createChat({ folder: workspace.repoRoot, agent: 'omp', model: null, role: 'worker', allowSave: false })
  const { grant } = await workspace.call('issueChatGrant', { role: 'worker', label: 'Lost terminal' })
  await workspace.call('bindMailbox', chat, grant.id)
  ctx.db.exec(`CREATE TRIGGER refuse_mailbox_close BEFORE UPDATE OF closed_at ON agent_mail_bindings
    BEGIN SELECT RAISE(ABORT, 'fixture mailbox write failure'); END;`)
  try {
    await expect(workspace.call('revokeChatGrant', grant.id, true)).resolves.toBe(true)
    await expect(workspace.call('verifyChatGrant', grant.id, '', null)).rejects.toMatchObject({ code: 'unauthorized' })
    expect(getBinding(ctx, grant.id)?.closedAt).toBeNull()
  } finally {
    ctx.db.exec('DROP TRIGGER refuse_mailbox_close')
  }
  await expect(workspace.call('revokeChatGrant', grant.id, true)).resolves.toBe(false)
  expect(getBinding(ctx, grant.id)?.closedAt).not.toBeNull()
})

it('serves an attachment\'s stored bytes, and nothing for one marked missing or unknown', async () => {
  const { workspace, ctx } = await fixture()
  const png = pngBytes(4, 3)
  const image = createStagedAttachment(ctx, { bytes: png, label: 'Pasted image', purpose: 'reference' })
  const served = await workspace.call('attachment', image.id)
  expect([served?.mime, Buffer.from(served!.bytes).equals(png)]).toEqual(['image/png', true])
  ctx.db.run('UPDATE attachments SET data = NULL, missing = 1 WHERE id = ?', image.id)
  await expect(workspace.call('attachment', image.id)).resolves.toBeNull()
  await expect(workspace.call('attachment', 'at_unknown')).resolves.toBeNull()
})
