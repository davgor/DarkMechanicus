import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { CommandResult } from '../../shared/desktop/api'
import { bridgeFixture, data, desktop, desktopLogger, track } from './__mocks__/desktopBridgeFixture'

it('opens the founding-document picker over the focused window, or unparented without one', async () => {
  const f = await bridgeFixture()
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await data(f.invoke<CommandResult<unknown[]>>('cults:pickDocuments', 0))).toEqual([])
  expect(desktop.showOpenDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Choose founding documents' }))

  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await data(f.invoke<CommandResult<string | null>>('cults:pickPortfolioFolder', 0))).toBeNull()
  expect(desktop.showOpenDialog).toHaveBeenLastCalledWith(window, expect.objectContaining({ title: 'Choose a portfolio folder' }))
})

it('fails closed on a corrupt tooling-recovery journal: open repairs are refused and the failure is logged', async () => {
  const f = await bridgeFixture({ seed: (userData) => {
    mkdirSync(join(userData, 'agents'), { recursive: true })
    writeFileSync(join(userData, 'agents', 'tooling-recovery.json'), '{ not json')
  } })
  const folder = await track(f, 'caller-project')
  expect(await f.invoke('recovery:openRepairs', { folder: join(f.root, 'untracked') })).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(await f.invoke('recovery:openRepairs', { folder: folder.path })).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(desktopLogger.error).toHaveBeenCalledWith('Open repairs failed:', expect.objectContaining({
    message: 'Tooling recovery state is unavailable; no repair chat is launched.'
  }))
})

it('lists no open repairs for a tracked folder with an empty journal', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'clean-project')
  expect(await data(f.invoke<CommandResult<unknown[]>>('recovery:openRepairs', { folder: folder.path }))).toEqual([])
  expect(desktopLogger.error).not.toHaveBeenCalledWith('Open repairs failed:', expect.anything())
})
