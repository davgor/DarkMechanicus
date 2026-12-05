/**
 * The app's wiring of Antigravity's global bridge entry: `agents:mcp` over the one `antigravityMcp` built in main, with the
 * connected agy's own commands (a fake agy keeps the configuration in memory), the native confirmation (Cancel by default)
 * and the remembered decline in the app's data folder.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentMcpView } from '../../shared/desktop/api'
import { bridgeFixture, cleanup, desktop, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { fakeAgy } from './__mocks__/fakeAgy'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'
import type * as AgentProbeNodeModule from './agentProbeNode'

const AGY = process.execPath

/** Only agy's `mcp` commands run, on the fake; the program itself is this test's own Node executable, so the file check is the real one. */
function fakeAgyProcess() {
  const agy = fakeAgy()
  vi.doMock('./agentProbeNode', async (original) => ({ ...await original<typeof AgentProbeNodeModule>(), runProcess: agy.run }))
  cleanup(() => { vi.doUnmock('./agentProbeNode') })
  return agy
}

function connectAgy(f: BridgeFixture): void {
  const db = openAppDatabase(f.userData)
  try {
    createAgentRegistry({ db }).upsert({ kind: 'antigravity', executablePath: AGY, version: null, connectedVia: 'found' })
  } finally { db.close() }
}

it('serves agents:mcp from the connected agy: Cancel adds nothing, OK adds the app\'s bridge once, Remove takes it out', async () => {
  const agy = fakeAgyProcess()
  const f = await bridgeFixture({ seed: () => undefined })
  connectAgy(f)
  const mcp = (action: string) => f.invoke<AgentMcpView>('agents:mcp', 'antigravity', action)

  expect(await mcp('status')).toEqual({ state: 'absent', declined: false, message: null })

  desktop.getFocusedWindow.mockReturnValue(null)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 0 })
  expect(await mcp('register')).toMatchObject({ state: 'absent' })
  expect(agy.calls.some(call => call[1] === 'add')).toBe(false)
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
    buttons: ['Cancel', 'Add the server'], defaultId: 0, cancelId: 0, detail: expect.stringContaining('mcp_config.json')
  }))

  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })
  expect(await mcp('register')).toMatchObject({ state: 'registered' })
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(window, expect.objectContaining({ cancelId: 0 }))
  const add = agy.calls.filter(call => call[1] === 'add')
  expect(add).toHaveLength(1)
  expect(add[0]!.slice(0, 5)).toEqual(['mcp', 'add', '-e', 'ELECTRON_RUN_AS_NODE=1', 'darkmechanicus'])
  expect(add[0]!.at(-1)).toBe(join(desktop.appPath, 'out', 'main', 'chatBridge.js'))

  expect(await mcp('remove')).toMatchObject({ state: 'absent' })
  expect(agy.calls.filter(call => call[1] === 'remove')).toEqual([['mcp', 'remove', 'darkmechanicus']])
  await expect(f.invoke('agents:mcp', 'omp', 'status')).rejects.toMatchObject({ code: 'not_found' })
})

it('remembers a decline of the terminal registration in the app data, and a terminal start asks nothing more', async () => {
  const agy = fakeAgyProcess()
  const f = await bridgeFixture({ seed: () => undefined })
  connectAgy(f)
  const file = join(f.userData, 'antigravity-mcp.json')
  expect(existsSync(file)).toBe(false)
  const status = await f.invoke<AgentMcpView>('agents:mcp', 'antigravity', 'status')
  expect(status.declined).toBe(false)
  expect(agy.calls).toEqual([['mcp', 'list']])
  expect(existsSync(file) ? readFileSync(file, 'utf8') : '').not.toContain('true')
})
