// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CommandResult } from '../../../shared/desktop/api'
import type { StoredDeliveryPolicy } from '../../../shared/domain/deliveryPolicy'
import { baselineDeliveryPolicy, defaultPrompts } from '../../../shared/domain/standardsPrompts'
import { deferred } from '../__mocks__/deferred'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { folderView } from '../__mocks__/fixtures'
import { settle } from '../__mocks__/settle'
import { DESKTOP_LOCK_ELSEWHERE_NOTE, DESKTOP_LOCK_NOTE } from '../agentChat/useDesktopControlOwners'
import { DeliveryStandards } from './DeliveryStandards'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const world = folderView({ path: '/world', forgeWorld: { version: 1, owner: 'maintainers', syncMinutes: 5, projects: [] } })
const first = folderView({ name: 'Engine', path: '/world/engine', forgeParent: world.path })
const second = folderView({ name: 'Editor', path: '/world/editor', forgeParent: world.path })

function harness() {
  const records = new Map<string, StoredDeliveryPolicy>()
  const command = vi.fn(async (folder: string, command: string, input?: { policy: StoredDeliveryPolicy['policy']; expectedRevision: number }): Promise<CommandResult<unknown>> => {
    const saved = records.get(folder)
    if (command === 'getProject') return { ok: true, data: { deliveryStandards: saved } }
    if (command !== 'setDeliveryStandards' || !input || input.expectedRevision !== (saved?.revision ?? 0)) throw new Error('Reload and review')
    const next = { revision: input.expectedRevision + 1, policy: input.policy }
    records.set(folder, next)
    return { ok: true, data: next }
  })
  // The window's chat bridge, whose pushes the lock note follows.
  const agentChat = new FakeAgentChat()
  vi.stubGlobal('dm', { command, agentChat, forge: { memberStatus: async () => ({ readiness: 'ready', syncing: false, error: null }) } })
  const launch = vi.fn(async () => {})
  const show = (folder = first, compact = false) => render(<DeliveryStandards folder={folder} folders={[first, second]} launch={launch} compact={compact} />)
  return { show, records, command, launch, agentChat }
}

it('accepts defaults in setup, reopens with the four saved prompts, and launches an explicitly confirmed revision', async () => {
  const h = harness()
  h.show(first, true)
  fireEvent.click(await screen.findByRole('button', { name: 'Accept defaults' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Accept defaults' })).toBeNull())
  expect(h.records.get(first.path)?.policy).toMatchObject({ prompts: defaultPrompts, setupDecision: 'defaults' })
  cleanup()
  h.show()
  expect(await screen.findByText('Saved revision 1')).toBeTruthy()
  expect(screen.getAllByRole('textbox')).toHaveLength(4)
  fireEvent.click(screen.getByRole('button', { name: 'Standardize tickets' }))
  fireEvent.click(screen.getByRole('button', { name: 'Later' }))
  expect(h.launch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Standardize tickets' }))
  fireEvent.click(screen.getByRole('button', { name: 'Yes, apply revision 1' }))
  expect(h.launch).toHaveBeenCalledWith(first, expect.stringContaining('revision 1'))
})

it('edits only the expanded member and prepares a chat for the other member', async () => {
  const h = harness()
  h.show(world)
  fireEvent.click(await screen.findByText('Engine'))
  const ticket = await screen.findByRole('textbox', { name: 'Ticket standards' })
  fireEvent.change(ticket, { target: { value: 'Run both interface contract cases.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save standards' }))
  expect(await screen.findByText('Saved revision 1')).toBeTruthy()
  expect(h.records.get(first.path)?.policy.prompts).toEqual({ ...defaultPrompts, ticket: 'Run both interface contract cases.' })
  expect(h.records.has(second.path)).toBe(false)
  fireEvent.click(screen.getByText('Editor', { selector: 'summary' }))
  const member = screen.getByText('Editor', { selector: 'summary' }).parentElement!
  fireEvent.click(await within(member).findByRole('button', { name: 'Prepare with agent' }))
  expect(h.launch).toHaveBeenCalledWith(second, expect.stringContaining('set_delivery_standards'))
  expect(h.records.has(world.path)).toBe(false)
})

it('prepares edits to a saved policy at its own revision without accepting defaults or applying them to tickets', async () => {
  const h = harness()
  h.records.set(second.path, { revision: 7, policy: baselineDeliveryPolicy })
  h.show(second)
  fireEvent.click(await screen.findByRole('button', { name: 'Prepare with agent' }))
  expect(h.launch).toHaveBeenCalledWith(second, expect.stringContaining('starting from revision 7'))
  expect(h.launch).toHaveBeenCalledWith(second, expect.stringContaining('Read the saved prompts from get_project'))
  expect(h.launch).not.toHaveBeenCalledWith(second, expect.stringContaining('explicitly approved including in-progress work'))
  expect(h.command.mock.calls.map(([, command]) => command)).toEqual(['getProject'])
})

it('surfaces a failed read before offering setup and recovers on explicit reload', async () => {
  const h = harness()
  h.command.mockRejectedValueOnce(new Error('Store unavailable'))
  h.show()
  expect(await screen.findByText(/Store unavailable/)).toBeTruthy()
  expect(screen.queryByText('Accept defaults')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('button', { name: 'Accept defaults' })).toBeTruthy()
})

it.each(['success', 'failure'] as const)('discards a delayed standards read %s after collapsing a different Forge member', async outcome => {
  const h = harness()
  const loading = deferred()
  const policy = { ...baselineDeliveryPolicy, prompts: { ...defaultPrompts, ticket: 'Use the Editor project’s test matrix.' } }
  h.records.set(second.path, { revision: 5, policy })
  h.command.mockImplementationOnce(async () => {
    await loading.promise
    if (outcome === 'failure') throw new Error('Engine store unavailable')
    return { ok: true, data: { deliveryStandards: { revision: 3, policy: baselineDeliveryPolicy } } }
  })
  h.show(world)
  const engine = screen.getByText('Engine', { selector: 'summary' })
  fireEvent.click(engine)
  await waitFor(() => expect(h.command.mock.calls[0]?.slice(0, 2)).toEqual([first.path, 'getProject']))
  fireEvent.click(engine)
  fireEvent.click(screen.getByText('Editor', { selector: 'summary' }))
  expect(await screen.findByText('Saved revision 5')).toBeTruthy()
  loading.resolve()
  await settle()
  expect(screen.queryByText('Saved revision 3')).toBeNull()
  expect(screen.queryByText(/Engine store unavailable/)).toBeNull()
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ticket standards' }).value).toBe('Use the Editor project’s test matrix.')
})

const LOCK_REFUSAL: CommandResult<unknown> = { ok: false, error: { code: 'desktop_control_active', message: 'Locked while desktop control is on: press Esc or Stop first.' } }

it('shows a lock refusal of Accept defaults as the live lock note, cleared when the other window frees control (DM-1152)', async () => {
  const h = harness()
  h.agentChat.elsewhereResult = { ok: true, data: true }
  h.show()
  const accept = await screen.findByRole('button', { name: 'Accept defaults' })
  h.command.mockResolvedValueOnce(LOCK_REFUSAL)
  fireEvent.click(accept)
  expect((await screen.findByRole('alert')).textContent).toBe(`${DESKTOP_LOCK_ELSEWHERE_NOTE} Reload saved standards`)
  act(() => h.agentChat.emit({ type: 'desktop_control_elsewhere', held: false }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Accept defaults' }))
  expect(await screen.findByText('Saved revision 1')).toBeTruthy()
})

it('shows the lock note for a refusal whose push is late until desktop control turns off, and keeps an ordinary error (DM-1152)', async () => {
  const h = harness()
  h.show()
  const accept = await screen.findByRole('button', { name: 'Accept defaults' })
  h.command.mockResolvedValueOnce(LOCK_REFUSAL)
  fireEvent.click(accept)
  expect((await screen.findByRole('alert')).textContent).toBe(`${DESKTOP_LOCK_NOTE} Reload saved standards`)
  act(() => h.agentChat.emit({ folder: first.path, chatId: 'owner', type: 'desktop_control', phase: 'active' }))
  expect(screen.getByRole('alert').textContent).toBe(`${DESKTOP_LOCK_NOTE} Reload saved standards`)
  act(() => h.agentChat.emit({ folder: first.path, chatId: 'owner', type: 'desktop_control', phase: 'off' }))
  expect(screen.queryByRole('alert')).toBeNull()

  h.command.mockRejectedValueOnce(new Error('Store unavailable'))
  fireEvent.click(screen.getByRole('button', { name: 'Accept defaults' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Store unavailable Reload saved standards')
  act(() => h.agentChat.emit({ type: 'desktop_control_elsewhere', held: true }))
  act(() => h.agentChat.emit({ type: 'desktop_control_elsewhere', held: false }))
  expect(screen.getByRole('alert').textContent).toBe('Store unavailable Reload saved standards')
})
