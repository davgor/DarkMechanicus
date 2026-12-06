// @vitest-environment jsdom
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import actions from './deliveryStandardsActions.cjs'

function setup(desktopElsewhere) {
  const page = document.implementation.createHTMLDocument()
  const button = page.createElement('button')
  button.textContent = 'Accept defaults'
  page.body.append(button)
  const clicked = vi.fn()
  button.addEventListener('click', clicked)
  const context = { document: page, window: { dm: { agentChat: { desktopElsewhere } } } }
  return { clicked, ...actions.desktopActions(expression => runInNewContext(expression, context)) }
}

it('waits for a free desktop before clicking Accept defaults once', async () => {
  const read = vi.fn().mockResolvedValueOnce({ ok: true, data: true }).mockResolvedValue({ ok: true, data: false })
  const fixture = setup(read)
  await fixture.acceptDefaults()
  expect(fixture.clicked).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(2)
  expect(fixture.clicked.mock.invocationCallOrder[0]).toBeGreaterThan(read.mock.invocationCallOrder[1])
})

it('surfaces a failed desktop readiness read without clicking', async () => {
  const fixture = setup(async () => ({ ok: false, error: { code: 'read_failed', message: 'Desktop state unavailable' } }))
  await expect(fixture.acceptDefaults()).rejects.toThrow('Desktop state unavailable')
  expect(fixture.clicked).not.toHaveBeenCalled()
})
