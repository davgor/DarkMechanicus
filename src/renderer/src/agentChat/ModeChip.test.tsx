// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatPermissionMode } from '../../../shared/agents/chat'
import type { CommandResult } from '../../../shared/desktop/api'
import { ModeChip } from './ModeChip'

afterEach(cleanup)

type State = Parameters<typeof ModeChip>[0]['state']
const IDLE: State = { mode: 'default', modes: ['default', 'auto', 'plan'], status: 'idle', pending: null, queued: 0 }

function mount(state: Partial<State> = {}, choose: (mode: ChatPermissionMode) => Promise<CommandResult<unknown>> = () => Promise.resolve({ ok: true, data: null })) {
  const spy = vi.fn(choose)
  render(<ModeChip state={{ ...IDLE, ...state }} choose={spy} />)
  return spy
}
const chip = (): HTMLElement => screen.getByRole('button', { name: /^Mode: / })
const menu = (): HTMLElement => screen.getByRole('menu', { name: 'Permission mode' })
const item = (name: RegExp): HTMLElement => within(menu()).getByRole('menuitemradio', { name })

it('reads Mode while the live session reports a mode Dark Mechanicus does not know', () => {
  mount({ mode: null })
  expect(chip().textContent).toContain('Mode')
})

it('opens on the checked mode, moves with the arrows, Home and End, and closes on Escape back to the chip', () => {
  mount()
  fireEvent.click(chip())
  expect(document.activeElement).toBe(item(/^Ask/))
  fireEvent.keyDown(menu(), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(item(/^Accept edits/))
  fireEvent.keyDown(menu(), { key: 'ArrowUp' })
  expect(document.activeElement).toBe(item(/^Ask/))
  fireEvent.keyDown(menu(), { key: 'End' })
  expect(document.activeElement).toBe(item(/^Unattended/))
  fireEvent.keyDown(menu(), { key: 'Home' })
  expect(document.activeElement).toBe(item(/^Auto/))
  fireEvent.keyDown(menu(), { key: 'x' })
  expect(document.activeElement).toBe(item(/^Auto/))
  fireEvent.keyDown(menu(), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBe(null)
  expect(document.activeElement).toBe(chip())
})

it('closes on Escape from the chip and on a press outside, and a press inside keeps it open', () => {
  mount()
  fireEvent.click(chip())
  fireEvent.keyDown(chip(), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBe(null)
  fireEvent.keyDown(chip(), { key: 'Escape' })
  fireEvent.click(chip())
  fireEvent.mouseDown(menu())
  expect(screen.getByRole('menu')).toBeTruthy()
  fireEvent.mouseDown(document.body)
  expect(screen.queryByRole('menu')).toBe(null)
})

it('applies a chosen mode once and ignores the mode the chat is already in', async () => {
  const choose = mount()
  fireEvent.click(chip())
  fireEvent.click(item(/^Ask/))
  fireEvent.click(chip())
  fireEvent.click(item(/^Plan/))
  await waitFor(() => expect(choose).toHaveBeenCalledTimes(1))
  expect(choose).toHaveBeenCalledWith('plan')
})

it('shows the refusal text of a failed switch and the message of a thrown error, clearing it on the next try', async () => {
  const choose = mount({}, vi.fn<() => Promise<CommandResult<unknown>>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'busy', message: 'The chat is busy.' } })
    .mockRejectedValueOnce(new Error('Pipe closed.'))
    .mockRejectedValueOnce('odd'))
  for (const expected of ['The chat is busy.', 'Pipe closed.', 'The mode could not be switched.']) {
    fireEvent.click(chip())
    fireEvent.click(item(/^Plan/))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(expected))
  }
  expect(choose).toHaveBeenCalledTimes(3)
})

it('refuses a switch to or from Unattended while a prompt or a queued turn waits, and allows it when idle', async () => {
  const pending = { id: 'p' } as unknown as State['pending']
  const { unmount } = render(<ModeChip state={{ ...IDLE, pending }} choose={vi.fn()} />)
  fireEvent.click(chip())
  expect(item(/^Unattended/).getAttribute('aria-disabled')).toBe('true')
  unmount()
  const queued = mount({ queued: 1 })
  fireEvent.click(chip())
  fireEvent.click(item(/^Unattended/))
  expect(queued).not.toHaveBeenCalled()
  cleanup()
  const idle = mount()
  fireEvent.click(chip())
  expect(item(/^Unattended/).getAttribute('aria-disabled')).toBe(null)
  fireEvent.click(item(/^Unattended/))
  await waitFor(() => expect(idle).toHaveBeenCalledWith('unattended'))
})

it('refuses a switch to or from Unattended while the chat controls the desktop, and allows the other modes', async () => {
  const choose = mount({ desktopControl: 'active' })
  fireEvent.click(chip())
  expect(item(/^Unattended/).textContent).toContain('Restarts the chat: stop desktop control first')
  fireEvent.click(item(/^Unattended/))
  expect(choose).not.toHaveBeenCalled()
  fireEvent.click(item(/^Plan/))
  await waitFor(() => expect(choose).toHaveBeenCalledWith('plan'))
})

it('lists Auto while the chat is in it even when the session no longer offers it', () => {
  mount({ mode: 'auto', modes: ['default'] })
  fireEvent.click(chip())
  expect(within(menu()).getAllByRole('menuitemradio').map((entry) => entry.querySelector('.model-picker-name')?.textContent))
    .toEqual(['Auto', 'Ask', 'Accept edits', 'Plan', 'Unattended'])
})
