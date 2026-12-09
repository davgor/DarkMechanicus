import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { expect, it, onTestFinished } from 'vitest'
import { DM_CLIENT_DESCRIPTOR_ENV } from '../../../resources/skitarii/extension/dmClient'
import { parseWorldMailDescriptor } from '../../../resources/skitarii/extension/worldDmClient'
import { openWorkspace } from '../../core/workspace'
import { seedForgeFixture } from '../../test/forgeFixture'
import { TEST_STORAGE } from '../../test/workspaceHarness'
import { createChatGrants } from '../agents/chatGrants'
import { createTestWorkspacePool } from '../desktop/__mocks__/projectWorkspaceFixture'
import { gate } from '../terminals/__mocks__/terminalSessionsRig'
import { agentChatRig } from './__mocks__/agentChatRig'

async function fixture() {
  const r = agentChatRig('omp'), member = join(r.repo, 'Software'), other = join(r.root, 'Other')
  mkdirSync(member); mkdirSync(other)
  seedForgeFixture(r.repo, 'example', [{ folder: 'Software', repository: 'example/software' }])
  const pool = createTestWorkspacePool(repoRoot => openWorkspace({ repoRoot, homeDir: r.userData, role: 'desktop', transport: 'desktop', label: 'GUI world fixture', ...TEST_STORAGE }), r.userData)
  const grants = createChatGrants({ workspaceFor: pool.get, cliFor: r.deps.cliFor, minutes: 60, log: () => undefined })
  onTestFinished(async () => { await r.sessions.dispose(); await grants.dispose(); await pool.closeAll(); await r.cleanup() })
  await pool.get(member).initializeRepository({ name: 'Software', mode: 'repo' })
  Object.assign(r.deps, grants)
  const tracked = new Set([member, other])
  r.deps.reachFolders = () => [...tracked]
  const spawn = r.deps.startProcess!, launches: Parameters<typeof spawn>[0][] = []
  r.deps.startProcess = spec => { launches.push(spec); return spawn(spec) }
  return { r, member, other, grants, tracked, launches, pool }
}

async function firstReply(r: ReturnType<typeof agentChatRig>, folder: string, text: string) {
  const chat = r.newChat(text, folder), reply = gate<void>(), push = r.deps.push
  r.deps.push = event => {
    push(event)
    if (event.type === 'item' && event.chatId === chat.id && event.item.kind === 'assistant_text') reply.open()
  }
  try {
    expect(await r.sessions.start(chat)).not.toMatchObject({ status: 'failed' })
    await reply.promise
    expect(r.store.readTranscript(chat)?.items).toContainEqual(expect.objectContaining({ kind: 'user_message', text }))
    return chat
  } finally { r.deps.push = push }
}

it('answers the world’s first GUI prompt in its own cwd, using only explicitly scoped member grants', async () => {
  const { r, member, other, grants, launches, pool } = await fixture()
  const chat = await firstReply(r, r.repo, '[text] world')
  expect(r.store.getChat(chat)).toMatchObject({ folder: r.repo, firstPromptDelivery: 'submitted' })
  expect(launches[0]?.cwd).toBe(r.repo)
  const descriptor = launches[0]!.env![DM_CLIENT_DESCRIPTOR_ENV]!
  const routes = parseWorldMailDescriptor(descriptor, readFileSync(descriptor, 'utf8'))!.routes
  expect(routes.map(route => route.descriptor.folder)).toEqual([member])
  expect(dirname(routes[0]!.tokenFile)).toBe(join(r.userData, 'agents', 'scratch', chat.id, '.dm', 'grants'))
  const token = readFileSync(routes[0]!.tokenFile, 'utf8').trim()
  expect(grants.authorizeNaming(token)).toMatchObject({ folder: r.repo, chatId: chat.id })
  await expect(grants.authorizeNaming(token).verifyAuthority?.('plan.save')).rejects.toThrow()
  expect(await pool.get(member).call('listMailboxRoutes', [chat.id])).toEqual([{ chatId: chat.id, endpointId: expect.any(String) }])
  expect(existsSync(join(r.repo, '.darkmechanicus'))).toBe(false)
  await r.sessions.releaseFolder(other, () => undefined)
  expect(r.sessions.isLive(chat)).toBe(true)
  await r.sessions.releaseFolder(member, () => undefined)
  expect(r.sessions.isLive(chat)).toBe(false)
  expect(() => grants.authorizeNaming(token)).toThrow()
  expect(existsSync(descriptor)).toBe(false)

  const memberChat = await firstReply(r, member, '[text] member')
  expect(launches[1]?.cwd).toBe(member)
  expect(grants.authorizeNaming(launches[1]!.env!.DM_SESSION_TOKEN!)).toMatchObject({ folder: member, chatId: memberChat.id })
})

it('starts a world with no eligible members without borrowing a grant from another project', async () => {
  const { r, member, tracked, launches } = await fixture()
  tracked.delete(member)
  const chat = r.newChat()
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  expect(launches[0]?.cwd).toBe(r.repo)
  expect(launches[0]?.env?.DM_SESSION_TOKEN).toBeUndefined()
  expect(r.store.getChat(chat)?.grantIds).toEqual([])
})

it('refuses a world launch if a member ceases to be eligible during sign-in', async () => {
  const { r, member, tracked, launches } = await fixture()
  r.deps.checkAuth = async () => { tracked.delete(member); return { state: 'signed_in', reason: 'Fixture' } }
  expect(await r.sessions.start(r.newChat())).toMatchObject({ status: 'failed' })
  expect(launches).toEqual([])
})

it('revokes a pending world grant before the untracked member workspace is forgotten', async () => {
  const { r, member, launches, grants } = await fixture()
  const issued = gate<void>(), deliver = gate<void>(), events: string[] = []
  r.deps.issueReachCli = async (...args) => {
    const value = await grants.issueReachCli(...args)
    issued.open()
    await deliver.promise
    return value
  }
  r.deps.revokeChatGrant = async id => { await grants.revokeChatGrant(id); events.push('revoked') }
  const starting = r.sessions.start(r.newChat())
  await issued.promise
  const untracking = r.sessions.releaseFolder(member, () => { events.push('forgotten') })
  // Let cancellation finish, without resolving the in-flight grant request in the same microtask.
  await nextTurn()
  deliver.open()
  await untracking
  expect(await starting).toMatchObject({ status: 'failed' })
  expect(events).toEqual(['revoked', 'forgotten'])
  expect(launches).toEqual([])
})
