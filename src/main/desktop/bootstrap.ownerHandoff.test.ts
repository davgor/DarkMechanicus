import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { openWorkspace } from '../../core/workspace'
import type { ChatRecord } from '../../shared/agents/chat'
import type { TerminalAttachWire, TerminalPortGrant } from '../../shared/agents/terminalApi'
import type { CommandResult } from '../../shared/desktop/api'
import { createChatStore } from '../agents/chatStore'
import type * as ProcessTreeModule from '../agents/processTree'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'
import { bridgeFixture, cleanup, data, desktop, track, type TestMessagePort } from './__mocks__/desktopBridgeFixture'

vi.mock('node:child_process', () => {
  const refuse = () => { throw new Error('Unexpected subprocess in desktop owner handoff test') }
  return { exec: refuse, execFile: refuse, execFileSync: refuse, execSync: refuse, fork: refuse, spawn: refuse, spawnSync: refuse }
})

function offlineTerminal(): FakePtyHost {
  const host = new FakePtyHost()
  vi.stubGlobal('fetch', () => { throw new Error('Unexpected network request') })
  vi.doMock('./agentProbeNode', async (original) => ({
    ...await original<typeof AgentProbeNodeModule>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'auth status') throw new Error('Unexpected executable probe')
      return { kind: 'exited', exitCode: 0, output: '{"loggedIn":true}' }
    }) satisfies typeof AgentProbeNodeModule.runProcess
  }))
  vi.doMock('../agents/processTree', async (original) => ({
    ...await original<typeof ProcessTreeModule>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Cannot stop an unrelated process')
      // Like node-pty, report exit after the kill request returns to the session manager.
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => {
    vi.doUnmock('./agentProbeNode')
    vi.doUnmock('../agents/processTree')
  })
  desktop.startPty.mockResolvedValue(host)
  desktop.keepAwake.mockReturnValue(54)
  return host
}

async function startAssetReview() {
  const host = offlineTerminal()
  const f = await bridgeFixture({ seed: userData => {
    const home = dirname(userData)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'))
    const db = openAppDatabase(userData)
    try { createAgentRegistry({ db }).upsert({ kind: 'claude', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
    finally { db.close() }
  } })
  const { path: folder } = await track(f, 'asset-review')
  await f.command(folder, 'initializeRepository', { name: 'Asset review' })
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Review local assets' })
  const draft = await f.command<{ draftRevision: number }>(folder, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'asset', sprint: '1', ticket: { title: 'Review staging icons' } }]
  })
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  const chat = await data(f.invoke<CommandResult<ChatRecord>>('chats:create', { folder, agent: 'claude', role: 'orchestrator', title: 'Asset coordinator' }))
  const ref = { folder, chatId: chat.id }
  expect(await f.invoke('agentChat:setSurface', { ...ref, surface: 'terminal' })).toMatchObject({ ok: true, data: { surface: 'terminal' } })

  const postMessage = vi.fn<(name: string, grant: TerminalPortGrant, ports: TestMessagePort[]) => void>()
  const senderFrame = { postMessage } as unknown as Electron.WebFrameMain
  expect(await data(f.invokeFrom<CommandResult<TerminalAttachWire>>({ senderFrame }, 'terminals:attach', ref))).toMatchObject({ state: 'running' })
  const port = postMessage.mock.lastCall?.[2][0]
  if (port === undefined) throw new Error('The running terminal did not post its port')
  cleanup(() => port.close())
  const received = vi.fn()
  const closed = vi.fn()
  port.on('message', received)
  port.once('close', closed)
  const pty = host.last()
  const grantToken = pty.spec.env['DM_SESSION_TOKEN']
  if (grantToken === undefined) throw new Error('No grant issued to the test terminal')
  const control = createDesktopClient({ env: pty.spec.env })
  const agent = openWorkspace({ repoRoot: folder, homeDir: join(f.root, 'state'), grantToken, role: 'reader', transport: 'cli', label: 'Offline caller', autoReconcile: false })
  cleanup(() => agent.close())
  const run = await agent.startRun({ epicId })
  const bound = () => data(f.invoke<CommandResult<string | null>>('chats:boundTerminal', { folder, runId: run.id }))
  const saved = () => createChatStore({ root: join(f.userData, 'agents', 'chats') }).getChat({ folder, id: chat.id })
  const terminal = saved()
  expect(terminal).toMatchObject({ surface: 'terminal', sessionId: expect.any(String), grantIds: [expect.any(String)] })
  expect(await bound()).toBe(chat.id)
  return { f, host, chat, ref, received, closed, pty, control, agent, bound, saved, terminal }
}

it('keeps the terminal owner without sender-window approval and retires it before saving an approved GUI switch', async () => {
  const { f, host, chat, ref, received, closed, pty, control, agent, bound, saved, terminal } = await startAssetReview()

  const missing = { id: 1 } as Electron.WebContents
  const destroyed = { id: 2 } as Electron.WebContents
  const live = { id: 3 } as Electron.WebContents
  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue({ isDestroyed: () => false })
  desktop.fromWebContents.mockImplementation(sender => sender === live ? window : sender === destroyed ? { isDestroyed: () => true } : null)
  const switchToGui = (sender: Electron.WebContents) => f.invokeFrom({ sender }, 'agentChat:setSurface', { ...ref, surface: 'gui' })
  const cancelled = { ok: false, error: { code: 'cancelled', message: 'The terminal was left running.' } }
  desktop.showMessageBox.mockResolvedValue({ response: 1 })
  for (const sender of [missing, destroyed]) {
    expect(await switchToGui(sender)).toMatchObject(cancelled)
    expect(saved()).toEqual(terminal)
    expect(pty.exited).toBe(false)
    expect(await bound()).toBe(chat.id)
  }
  expect(desktop.showMessageBox).not.toHaveBeenCalled()

  desktop.showMessageBox.mockResolvedValueOnce({ response: 0 })
  expect(await switchToGui(live)).toMatchObject(cancelled)
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(window, expect.objectContaining({
    message: expect.stringContaining(chat.title), buttons: ['Cancel', 'Stop terminal and switch'], defaultId: 0, cancelId: 0
  }))
  expect(saved()).toEqual(terminal)
  expect(pty.exited).toBe(false)
  expect(await bound()).toBe(chat.id)
  pty.emitData('Still reviewing local assets')
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith({ data: { type: 'output', data: 'Still reviewing local assets' } }))

  expect(await switchToGui(live)).toMatchObject({ ok: true, data: { surface: 'gui' } })
  expect(saved()).toMatchObject({ surface: 'gui', sessionId: terminal?.sessionId, grantIds: terminal?.grantIds })
  expect(pty.exited).toBe(true)
  expect(host.spawns.filter(candidate => !candidate.exited)).toEqual([])
  expect(f.bridge.chats.busy()).toBe(false)
  await vi.waitFor(() => expect(closed).toHaveBeenCalled())
  expect(await control.request({ op: 'name_chat', args: { title: 'Retired chat title' } })).toMatchObject({
    ok: false, error: { code: 'unauthorized' }
  })
  await expect(agent.createEpic({ title: 'A retired process must not write to the board' })).rejects.toMatchObject({ code: 'unauthorized' })
  // Revoking live access does not erase the run's historical routing back to this chat.
  expect(await bound()).toBe(chat.id)
  expect(saved()?.title).toBe(chat.title)
})
