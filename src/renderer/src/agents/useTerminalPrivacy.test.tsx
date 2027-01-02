// @vitest-environment jsdom
/** What private-details mode asks of the terminals, from the saved settings to the mounted emulator. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CommandResult } from '../../../shared/desktop/api'
import type { AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { FakeDm } from '../__mocks__/fakeDm'
import { FakeSettings } from '../__mocks__/fakeSettings'
import { FakeTerminalKit } from '../__mocks__/fakeTerminalKit'
import { FakeTerminals } from '../__mocks__/fakeTerminals'
import { chatRecord } from '../__mocks__/fixtures'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AppearanceProvider, useAppearance, type AppearanceUpdate } from '../settings/appearance'
import { SignInView } from './SignInView'
import { TerminalPane } from './TerminalPane'

const CHAT = chatRecord({ id: 'chat_a', folder: '/a', title: 'Fix the build', agent: 'claude', role: 'worker' })
const REFUSED = { ok: false, error: { code: 'internal', message: 'no account' } } as const

let settings: FakeSettings
let kit: FakeTerminalKit
let save: (update: AppearanceUpdate) => Promise<CommandResult<AppearanceSettings>>

beforeEach(() => {
  const dm = new FakeDm()
  settings = new FakeSettings()
  dm.settings = settings
  dm.terminals = new FakeTerminals()
  window.dm = dm
  kit = new FakeTerminalKit()
})

afterEach(() => cleanup())

function Saver(): null {
  save = useAppearance().save
  return null
}

async function show(terminal: JSX.Element): Promise<void> {
  render(
    <AppearanceProvider>
      <Saver />
      {terminal}
    </AppearanceProvider>
  )
  await settle()
}

const pane = (): JSX.Element => <TerminalPane folder="/a" chat={CHAT} agentName="Claude Code" kit={kit} scheduler={new ManualScheduler()} />
const turn = async (privateDetails: boolean): Promise<void> => {
  await act(() => save((current) => ({ ...current, privateDetails })))
  await settle()
}
const current = (): unknown => kit.latest().privacy.at(-1)?.privacy

it('covers a chat’s terminal as the switch is turned on, and uncovers it when it is turned off, on the same emulator', async () => {
  await show(pane())
  expect(current()).toBeNull()
  await turn(true)
  expect(current()).toEqual(settings.privacyContext)
  await turn(false)
  expect(current()).toBeNull()
  expect(kit.views).toHaveLength(1)
})

it('has the covers in place before anything is written', async () => {
  settings.appearance = { ...settings.appearance, privateDetails: true }
  await show(pane())
  expect(kit.latest().privacy[0]).toMatchObject({ writes: 0 })
  expect(kit.latest().privacy.every(({ privacy }) => privacy !== null)).toBe(true)
})

it('covers every line until main tells whose details they are, and for good when it cannot', async () => {
  settings.appearance = { ...settings.appearance, privateDetails: true }
  let answer = (_result: CommandResult<PrivacyContext>): void => undefined
  vi.spyOn(settings, 'getPrivacyContext').mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await show(pane())
  expect(current()).toBe('unknown')
  answer(REFUSED)
  await settle()
  expect(current()).toBe('unknown')
})

it('covers every line when main’s answer never comes, or the settings cannot be read', async () => {
  vi.spyOn(settings, 'getPrivacyContext').mockRejectedValue(new Error('gone'))
  vi.spyOn(settings, 'getAppearance').mockResolvedValue(REFUSED)
  await show(pane())
  expect(current()).toBe('unknown')
})

it('asks main again whose details they are each time the mode is turned on, so a full name that came late is covered', async () => {
  settings.privacyContext = { ...settings.privacyContext, fullName: '' }
  await show(pane())
  await turn(true)
  expect(current()).toMatchObject({ fullName: '' })
  // Main leaves the name empty when the system did not tell it in time, and asks the system again at the next read.
  settings.privacyContext = { ...settings.privacyContext, fullName: 'Sam Vimes' }
  await turn(false)
  await turn(true)
  expect(current()).toMatchObject({ fullName: 'Sam Vimes' })
})

it('covers a sign-in terminal too', async () => {
  settings.appearance = { ...settings.appearance, privateDetails: true }
  const request = { agent: 'claude', name: 'Claude Code' }
  await show(<SignInView request={request} kit={kit} scheduler={new ManualScheduler()} onBack={() => undefined} />)
  expect(current()).toEqual(settings.privacyContext)
})
