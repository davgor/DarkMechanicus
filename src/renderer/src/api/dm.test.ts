// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import type { DmApi } from '../../../shared/desktop/api'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { DESKTOP_LOCK_ELSEWHERE_NOTE, DESKTOP_LOCK_NOTE } from '../agentChat/useDesktopControlOwners'
import { CommandError, errorMessage } from './dm'

afterEach(() => {
  window.dm = undefined as unknown as DmApi
})

it('reads a desktop_control_active refusal as the lock note, and as the other-window note once that push is in (dc-lock-ui)', () => {
  const agentChat = new FakeAgentChat()
  window.dm = { agentChat } as Pick<DmApi, 'agentChat'> as DmApi
  const refusal = new CommandError({ code: 'desktop_control_active', message: 'Desktop control is active' })
  expect(errorMessage(refusal)).toBe(DESKTOP_LOCK_NOTE)
  agentChat.emit({ type: 'desktop_control_elsewhere', held: true })
  expect(errorMessage(refusal)).toBe(DESKTOP_LOCK_ELSEWHERE_NOTE)
  expect(errorMessage(new CommandError({ code: 'invalid_state', message: 'Not now' }))).toBe('Not now')
})
