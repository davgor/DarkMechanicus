// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE_SETTINGS } from '../../../shared/desktop/appearanceSettings'
import { FakeDm } from '../__mocks__/fakeDm'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { agentChatScenarios } from '../agentChat/__mocks__/agentChatScenario'
import { AgentChat } from '../agentChat/AgentChat'
import { ToastProvider } from '../app/toasts'
import { KeyboardProvider } from '../keyboard/KeyboardProvider'
import { usePrivateSwitch } from '../privacy/usePrivateSwitch'
import { installHighlights } from '../privacy/__mocks__/fakeHighlights'
import { PrivateBadge, PrivateDetails } from '../privacy/PrivateDetails'
import { AppearanceProvider } from './appearance'
import { SettingsView } from './SettingsView'

let dm: FakeDm
let reduced = false
let requested = 0
const frames = new Map<number, FrameRequestCallback>()

class Observer {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  dm = new FakeDm()
  dm.agentChat.snapshotResult = { ok: true, data: agentChatScenarios.empty.snapshot }
  window.dm = dm
  reduced = false
  requested = 0
  frames.clear()
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('IntersectionObserver', Observer)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    requested += 1
    frames.set(requested, callback)
    return requested
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('matchMedia', () => ({ get matches() { return reduced }, addEventListener: () => undefined, removeEventListener: () => undefined }))
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The Settings screen and an open folder GUI chat, side by side under the app's one Appearance provider. */
async function mount(): Promise<HTMLElement> {
  render(
    <ToastProvider scheduler={new ManualScheduler()}>
      <AppearanceProvider>
        <KeyboardProvider><SettingsView onOpenEpic={() => undefined} /></KeyboardProvider>
        <AgentChat folder="/work/dm" chatId="chat_1" agentLabel="Magos" api={dm.agentChat} scheduler={new ManualScheduler()} />
      </AppearanceProvider>
    </ToastProvider>
  )
  await settle()
  return screen.getByRole('region', { name: 'Magos chat' })
}

const radio = (name: RegExp): HTMLInputElement => screen.getByRole('radio', { name }) as HTMLInputElement

describe('Settings → Appearance: the backdrop choice', () => {
  it('shows the Appearance section first, with Antics chosen by default on a fresh profile', async () => {
    const chat = await mount()
    const settings = within(screen.getByRole('region', { name: 'Settings' }))
    const headings = settings.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(headings).toEqual(['Appearance', 'Notifications & approvals', 'Keyboard', 'Usage'])
    expect(screen.getByRole('radiogroup', { name: 'Backdrop behind agent chats' })).toBeTruthy()
    expect(radio(/^Antics/).checked).toBe(true)
    expect(radio(/^Gradient/).checked).toBe(false)
    // The open chat shows the Antics scene, running.
    expect(chat.dataset.backdrop).toBe('antics')
    expect(chat.querySelectorAll('.antics-stage')).toHaveLength(1)
    expect(requested).toBeGreaterThan(0)
  })

  it('saves Gradient through the settings IPC and switches the open chat live: no stage, no floor band, no animation frame', async () => {
    const chat = await mount()
    expect(chat.style.getPropertyValue('--antics-band')).not.toBe('')
    await act(async () => {
      fireEvent.click(radio(/^Gradient/))
    })
    await settle()
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' }])
    expect(dm.settings.appearance).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' })
    expect(radio(/^Gradient/).checked).toBe(true)
    expect(chat.dataset.backdrop).toBe('gradient')
    expect(chat.querySelector('.antics-stage')).toBeNull()
    expect(chat.querySelector('.antics-bubbles')).toBeNull()
    expect(frames.size).toBe(0)
    // The unmounted stage took its floor band with it: the band is 0 and the chat lays out as before Antics.
    expect(chat.style.getPropertyValue('--antics-band')).toBe('')
    const before = requested
    await act(async () => {
      fireEvent.click(radio(/^Antics/))
    })
    await settle()
    expect(dm.settings.savedAppearance.at(-1)).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'antics' })
    expect(chat.querySelectorAll('.antics-stage')).toHaveLength(1)
    expect(requested).toBeGreaterThan(before)
  })
})

describe('Settings → Appearance: a stored choice, reduced motion and failures', () => {
  it('mounts no stage, and loads no scene art, for a stored Gradient choice from the first frame', async () => {
    dm.settings.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' }
    const chat = await mount()
    expect(radio(/^Gradient/).checked).toBe(true)
    expect(chat.dataset.backdrop).toBe('gradient')
    expect(chat.querySelector('.antics-stage')).toBeNull()
    expect(document.querySelector('[style*="antics"]')).toBeNull()
    expect(requested).toBe(0)
  })

  it('keeps a still scene under reduced motion with Antics on: the stage mounts, no frame runs', async () => {
    reduced = true
    const chat = await mount()
    expect(chat.querySelectorAll('.antics-stage')).toHaveLength(1)
    expect(chat.querySelector<HTMLElement>('.antics-stage')!.dataset.anticsPaused).toBe('true')
    expect(requested).toBe(0)
  })

  it('keeps the saved choice and reports the error when main refuses the save', async () => {
    await mount()
    dm.settings.failures.push({ code: 'invalid_input', message: 'The appearance settings are invalid.' })
    await act(async () => {
      fireEvent.click(radio(/^Gradient/))
    })
    await settle()
    expect(radio(/^Antics/).checked).toBe(true)
    expect(dm.settings.appearance.backdrop).toBe('antics')
    expect(screen.getByText('The appearance settings are invalid.')).toBeTruthy()
  })

  it('offers Retry when main cannot be read, and the chat keeps the default Antics scene', async () => {
    const read = vi.spyOn(dm.settings, 'getAppearance').mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    const chat = await mount()
    expect(screen.getByRole('alert').textContent).toContain('Could not load the appearance settings. disk gone')
    expect(chat.querySelectorAll('.antics-stage')).toHaveLength(1)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    await settle()
    expect(read).toHaveBeenCalledTimes(2)
    expect(radio(/^Antics/).checked).toBe(true)
  })
})

/** The Settings screen with the mode running and the sidebar's badge, as the app mounts them. */
async function mountPrivate(): Promise<HTMLInputElement> {
  installHighlights()
  render(
    <ToastProvider scheduler={new ManualScheduler()}>
      <AppearanceProvider>
        <KeyboardProvider>
          <PrivateDetails />
          <PrivateBadge />
          <SettingsView onOpenEpic={() => undefined} />
        </KeyboardProvider>
      </AppearanceProvider>
    </ToastProvider>
  )
  await settle()
  return screen.getByRole<HTMLInputElement>('switch', { name: /^Hide private details/ })
}
const toggle = () => fireEvent.keyDown(document.body, { key: 'p', code: 'KeyP', ctrlKey: true, altKey: true })
const badge = () => screen.queryByText('Private')
const HIDDEN = { ...DEFAULT_APPEARANCE_SETTINGS, privateDetails: true }

describe('Settings → Appearance: private details', () => {
  it('saves the switch, says what is not covered, and shows the badge while on', async () => {
    const box = await mountPrivate()
    expect(screen.getByText(/Text inside images and web pages in the Browser panel is not covered\./).textContent).toContain(
      'Messages sent to Telegram are not hidden by this mode: choose Generic only under Notifications in the sidebar to keep their content out.'
    )
    expect([box.checked, badge()]).toEqual([false, null])
    fireEvent.click(box)
    await settle()
    expect(dm.settings.savedAppearance).toEqual([HIDDEN])
    expect(box.checked).toBe(true)
    expect(badge()).toBeTruthy()
  })

  it('flips with Ctrl+Alt+P, and loses no press made while another is saved', async () => {
    const box = await mountPrivate()
    toggle()
    await settle()
    expect(box.checked).toBe(true)
    toggle()
    toggle()
    await settle()
    expect(dm.settings.savedAppearance.map(({ privateDetails }) => privateDetails)).toEqual([true, false, true])
    expect(box.checked).toBe(true)
    expect(badge()).toBeTruthy()
  })
})

describe('Settings → Appearance: a private-details change that is not saved', () => {
  it('says so, and shows no badge, when turning it on is refused or fails', async () => {
    const box = await mountPrivate()
    dm.settings.failures.push({ code: 'invalid_input', message: 'The appearance settings are invalid.' })
    toggle()
    await settle()
    expect(screen.getByText('Private details are NOT hidden: the change was not saved. The appearance settings are invalid.')).toBeTruthy()
    vi.spyOn(dm.settings, 'setAppearance').mockRejectedValueOnce(new Error('main is gone'))
    toggle()
    await settle()
    expect(screen.getByText('Private details are NOT hidden: the change was not saved. main is gone')).toBeTruthy()
    expect([box.checked, badge()]).toEqual([false, null])
  })

  it('stays on, and says so, when turning it off is refused', async () => {
    dm.settings.appearance = HIDDEN
    const box = await mountPrivate()
    dm.settings.failures.push({ code: 'internal', message: 'disk full' })
    fireEvent.click(box)
    await settle()
    expect(screen.getByText('Private details are still hidden: the change was not saved. disk full')).toBeTruthy()
    expect(box.checked).toBe(true)
    expect(badge()).toBeTruthy()
  })
})

describe('Settings → Appearance: choices before the settings are read, or made twice', () => {
  it('saves nothing for a private-details flip before the settings are read, and flips normally after', async () => {
    let answer = (): void => undefined
    vi.spyOn(dm.settings, 'getAppearance').mockImplementationOnce(() => new Promise((resolve) => {
      answer = () => resolve({ ok: true, data: DEFAULT_APPEARANCE_SETTINGS })
    }))
    let current!: ReturnType<typeof usePrivateSwitch>
    function Probe(): null {
      current = usePrivateSwitch()
      return null
    }
    render(<ToastProvider scheduler={new ManualScheduler()}><AppearanceProvider><Probe /></AppearanceProvider></ToastProvider>)
    act(() => current.flip())
    await settle()
    expect([current.on, current.saving, dm.settings.savedAppearance]).toEqual([null, false, []])
    expect(screen.queryByText(/the change was not saved/)).toBeNull()
    await act(async () => answer())
    await settle()
    act(() => current.flip())
    await settle()
    expect([current.on, dm.settings.savedAppearance]).toEqual([true, [HIDDEN]])
  })

  it('saves a backdrop once when it is picked again while the first pick is saved', async () => {
    await mount()
    await act(async () => {
      fireEvent.click(radio(/^Gradient/))
      fireEvent.click(radio(/^Gradient/))
    })
    await settle()
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' }])
    expect(radio(/^Gradient/).checked).toBe(true)
  })
})
