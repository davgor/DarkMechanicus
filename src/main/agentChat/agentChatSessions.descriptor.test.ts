/**
 * DM-1118: a GUI start cancelled, or a manager disposed, while the launch's DM client descriptor is being written
 * leaves no descriptor behind once that write lands. The write is held at its end (after the file exists) through the
 * one module boundary the manager writes it through, so the stop or dispose lands deterministically meanwhile.
 *
 * DM-1226: an Antigravity launch writes its chat bridge's descriptor under its own chat folder, names it in agy's
 * environment, and keeps the grant out of every frame it writes to agy.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DM_CLIENT_DESCRIPTOR_ENV, parseDmClientDescriptor } from '../../../resources/skitarii/extension/dmClient'
import type * as TerminalFiles from '../terminals/terminalFiles'
import { agentChatRig } from './__mocks__/agentChatRig'

/** A frame the manager wrote to agy, as far as these tests read it. */
interface SessionFrame { method?: string; params?: { mcpServers?: unknown[]; _meta?: { antigravity: { systemPrompt: { append: string } } } } }

const held = vi.hoisted(() => ({ written: [] as string[], release: (): void => undefined, gate: Promise.resolve() }))

vi.mock('../terminals/terminalFiles', async (importOriginal) => {
  const actual = await importOriginal<typeof TerminalFiles>()
  return {
    ...actual,
    writeLaunchDmClient: async (options: TerminalFiles.LaunchDmClientOptions) => {
      const path = await actual.writeLaunchDmClient(options)
      if (path !== null) held.written.push(path)
      await held.gate
      return path
    }
  }
})

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  held.release()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** A rig whose omp grant has a mailbox, with the next descriptor write held until `held.release()`. */
function heldRig() {
  const r = agentChatRig('omp')
  cleanups.push(r.cleanup)
  const issue = r.deps.issueChatCli
  r.deps.issueChatCli = async (folder, grant, chat) => ({ ...await issue(folder, grant, chat), endpointId: 'me_gui' })
  held.written = []
  held.gate = new Promise<void>(resolve => { held.release = resolve })
  return r
}

/** Polls real file and process state (the descriptor write runs on the fs thread pool; no fake clock drives it). */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected condition was not reached within 3 seconds.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('omp GUI launch: a descriptor written while its start ends (DM-1118)', () => {
  it('removes the descriptor a cancelled start’s write leaves, and spawns nothing', async () => {
    const r = heldRig(), chat = r.newChat()
    const starting = r.sessions.start(chat)
    await eventually(() => held.written.length === 1)
    await r.sessions.stop(chat)
    expect(await starting).toMatchObject({ status: 'failed' })
    held.release()
    await eventually(() => !existsSync(held.written[0]!))
    expect(r.children).toHaveLength(0)
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('removes the descriptor a write leaves once the manager is disposed meanwhile', async () => {
    const r = heldRig(), chat = r.newChat()
    const starting = r.sessions.start(chat)
    await eventually(() => held.written.length === 1)
    const disposed = r.sessions.dispose()
    held.release()
    await disposed
    await starting
    await eventually(() => !existsSync(held.written[0]!))
    expect(r.children).toHaveLength(0)
  })
})

describe('antigravity GUI launch: the chat bridge descriptor (DM-1226)', () => {
  it('writes the descriptor under the antigravity chat folder, names it in agy\'s environment, and writes no grant to agy', async () => {
    const r = agentChatRig('antigravity')
    cleanups.push(r.cleanup)
    held.written = []
    held.gate = Promise.resolve()
    const specs: { env?: NodeJS.ProcessEnv }[] = []
    const start = r.deps.startProcess!
    r.deps.startProcess = (...args) => { specs.push(args[0]); return start(...args) }
    const chat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    const [path] = held.written
    expect(held.written).toHaveLength(1)
    expect(path!.startsWith(join(r.userData, 'agents', 'antigravity', chat.id, 'dm-client'))).toBe(true)
    expect(parseDmClientDescriptor(path!, readFileSync(path!, 'utf8'))).toMatchObject({ ok: true, value: { chatId: chat.id, folder: r.repo } })
    expect(readFileSync(path!, 'utf8')).not.toContain(r.token)
    expect(specs).toHaveLength(1)
    expect(specs[0]!.env).toMatchObject({ [DM_CLIENT_DESCRIPTOR_ENV]: path, DM_SESSION_TOKEN: r.token })
    // The chat's session manifest (`dm usage`) sits in the chat's own folder and is named in agy's environment (DM-1241).
    expect(specs[0]!.env).toMatchObject({ DM_HOST_SESSIONS: join(r.userData, 'agents', 'antigravity', chat.id, 'host-sessions.json') })
    expect(existsSync(join(r.userData, 'agents', 'antigravity', chat.id, 'host-sessions.json'))).toBe(true)
    const frames = r.writes.map(line => JSON.parse(line) as SessionFrame)
    const starts = frames.filter(frame => frame.method === 'session/new')
    expect(starts).toHaveLength(1)
    expect(starts[0]!.params!.mcpServers).toEqual([expect.objectContaining({ name: 'darkmechanicus' })])
    expect(starts[0]!.params!._meta?.antigravity.systemPrompt.append).toContain('`dm_call` tool of the `darkmechanicus` MCP server')
    expect(r.writes.join('\n')).not.toContain('dmg_')
    await r.sessions.stop(chat)
    expect(existsSync(path!)).toBe(false)
  })

  it('gives a project-less Antigravity chat no descriptor and no MCP server', async () => {
    const r = agentChatRig('antigravity')
    cleanups.push(r.cleanup)
    held.written = []
    held.gate = Promise.resolve()
    const chat = r.newChat(undefined, null)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    expect(held.written).toEqual([])
    const starts = r.writes.map(line => JSON.parse(line) as SessionFrame).filter(frame => frame.method === 'session/new')
    expect(starts.map(frame => frame.params!.mcpServers)).toEqual([[]])
    expect(starts[0]!.params!._meta?.antigravity.systemPrompt.append).toContain('There is no MCP server in this chat')
    expect(r.writes.join('\n')).not.toContain('dmg_')
  })
})

describe('antigravity GUI launch: agy\'s global bridge entry (DM-1246)', () => {
  it.each([[true, 0], [false, 1]])('passes agy no server of its own when the global entry is registered: %s (servers passed: %s)', async (registered, count) => {
    const r = agentChatRig('antigravity', { nativeBridge: { registered: async () => registered } })
    cleanups.push(r.cleanup)
    held.written = []
    held.gate = Promise.resolve()
    const specs: { env?: NodeJS.ProcessEnv }[] = []
    const start = r.deps.startProcess!
    r.deps.startProcess = (...args) => { specs.push(args[0]); return start(...args) }
    const chat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    const starts = r.writes.map(line => JSON.parse(line) as SessionFrame).filter(frame => frame.method === 'session/new')
    expect(starts.map(frame => frame.params!.mcpServers!.length)).toEqual([count])
    // The descriptor and the grant reach the global entry through agy's environment either way.
    expect(specs[0]!.env).toMatchObject({ [DM_CLIENT_DESCRIPTOR_ENV]: held.written[0], DM_SESSION_TOKEN: r.token })
    await r.sessions.stop(chat)
  })
})
