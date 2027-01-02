// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CultMemberDetail, CultRunDetail } from '../../../shared/cults/cultApi'
import type { CultPetitionView } from '../../../shared/cults/cult'
import { jobBoardFixture } from '../__mocks__/fakeJobs'
import { cultView, FakeCults, memberDetail, runDetail } from '../__mocks__/fakeCults'
import { FakeDm } from '../__mocks__/fakeDm'
import { chatRecord } from '../__mocks__/fixtures'
import { createManualClock } from '../__mocks__/manualClock'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { ClockContext, type Clock } from '../epic/clock'
import { CultPage } from './CultPage'

const T0 = Date.parse('2026-11-27T12:10:00.000Z')
const WORK = '/home/u/code/alpha'

let cults: FakeCults
let dm: FakeDm
let clock: Clock & { advance(ms: number): void }

class NoObserver {
  observe(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  dm = new FakeDm()
  cults = new FakeCults()
  dm.cults = cults
  window.dm = dm
  clock = createManualClock(T0)
  vi.stubGlobal('ResizeObserver', NoObserver)
  vi.stubGlobal('IntersectionObserver', NoObserver)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const MAGOS = memberDetail()
const FERRUM = memberDetail({
  chatId: 'chat_a', role: 'acolyte', displayName: 'Acolyte Ferrum-3', model: 'anthropic/claude-sonnet', tier: 'normal',
  tierReason: 'Needs deeper layout reasoning.', slotId: 'ui_ux', workerType: 'ui_ux', typeOrigin: 'definition_slot',
  joinedAt: '2026-11-27T12:01:00.000Z', activity: { working: true, tool: { name: 'edit', target: 'cults/CultPage.tsx' }, at: '2026-11-27T12:09:00.000Z' }
})
const VOX = memberDetail({ chatId: 'chat_b', role: 'acolyte', displayName: 'Acolyte Vox-4', model: 'anthropic/claude-haiku', tier: 'low', joinedAt: '2026-11-27T12:02:00.000Z' })

function petition(patch: Partial<CultPetitionView>): CultPetitionView {
  return { id: 'pt_1', runId: 'run_1', kind: 'acolytes', additional: null, folderPath: null, reason: 'More hands.', state: 'pending', granted: null,
    createdAt: '2026-11-27T12:05:00.000Z', decidedAt: null, ...patch }
}

/** Ten minutes into a 30-minute running run of the Magos and two acolytes. */
function running(patch: Partial<CultRunDetail['run']> = {}, members: CultMemberDetail[] = [MAGOS, FERRUM, VOX]): CultRunDetail {
  return runDetail({ runningSince: '2026-11-27T12:00:00.000Z', ...patch }, members)
}

function seed(runs: CultRunDetail[], cult = cultView()): void {
  cults.cults = [cult]
  cults.runsByCult = { [cult.id]: runs }
  dm.chats.chats = [
    chatRecord({ id: 'chat_magos', folder: WORK, agent: 'omp', title: 'Magos Vettius', cultRunId: 'run_1', cultRole: 'magos' }),
    chatRecord({ id: 'chat_a', folder: WORK, agent: 'omp', title: 'Acolyte Ferrum-3', cultRunId: 'run_1', cultRole: 'acolyte' }),
    chatRecord({ id: 'chat_b', folder: WORK, agent: 'omp', title: 'Acolyte Vox-4', cultRunId: 'run_1', cultRole: 'acolyte' })
  ]
}

async function show(props: { openMember?: { chatId: string } | null } = {}): Promise<void> {
  render(
    <ClockContext.Provider value={clock}>
      <CultPage cultId="cult_1" agentName={(agent) => (agent === 'omp' ? 'OMP' : 'Antigravity')} scheduler={new ManualScheduler()} {...props} />
    </ClockContext.Provider>
  )
  await settle()
}

const bar = () => within(screen.getByRole('banner', { name: 'Cult commands' }))
const timer = (): string => screen.getByRole('timer', { name: 'Time left' }).textContent ?? ''

describe('CultPage command bar', () => {
  it('offers Start (with per-run overrides) and Past runs with no active run, and shows the dark empty room', async () => {
    seed([])
    await show()
    expect(bar().getByRole('button', { name: 'Start' })).toBeTruthy()
    expect(bar().getByRole('button', { name: 'Past runs' })).toBeTruthy()
    for (const name of ['Pause', 'Resume', 'Stop', 'Kill now', 'Raise']) expect(bar().queryByRole('button', { name })).toBeNull()
    expect(bar().getByText('Idle')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Empty chamber: no active run' })).toBeTruthy()
    expect(document.querySelector('.cc-magos, .cc-acolyte')).toBeNull()

    fireEvent.change(bar().getByLabelText('Acolyte cap'), { target: { value: '9' } })
    fireEvent.click(bar().getByLabelText('Unlimited'))
    fireEvent.click(bar().getByRole('button', { name: 'Start' }))
    await settle()
    expect(cults.controls).toEqual([['start', 'cult_1', { timeLimitMs: null, cap: 9, acolyteGraceMs: 180_000, magosWindowMs: 120_000 }]])
  })

  it('refuses Start while an override is out of bounds', async () => {
    seed([])
    await show()
    fireEvent.change(bar().getByLabelText('Acolyte cap'), { target: { value: '25' } })
    expect(bar().getByRole('alert').textContent).toBe('The acolyte cap cannot exceed 24.')
    expect((bar().getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true)
  })

})

describe('CultPage command bar while a run is live', () => {
  it('shows Pause, Stop, Kill now and the cap with Raise while running, with a live countdown', async () => {
    seed([running()])
    await show()
    expect(bar().getByText('Running')).toBeTruthy()
    for (const name of ['Pause', 'Stop', 'Kill now', 'Raise', 'Past runs']) expect(bar().getByRole('button', { name })).toBeTruthy()
    expect(bar().queryByRole('button', { name: 'Start' })).toBeNull()
    expect(bar().queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(bar().getByText('Cap 6')).toBeTruthy()
    expect(timer()).toBe('20m left')
    act(() => clock.advance(65_000))
    expect(timer()).toBe('18m 55s left')

    fireEvent.click(bar().getByRole('button', { name: 'Pause' }))
    fireEvent.change(bar().getByLabelText('New cap'), { target: { value: '10' } })
    fireEvent.click(bar().getByRole('button', { name: 'Raise' }))
    await settle()
    expect(cults.controls).toEqual([['pause', 'run_1'], ['raiseCap', 'run_1', 10]])
  })

  it('freezes the countdown while paused and offers Resume instead of Pause', async () => {
    seed([running({ state: 'paused', runningSince: null, accumulatedRunningMs: 7 * 60_000 })])
    await show()
    expect(bar().getByText('Paused')).toBeTruthy()
    expect(bar().getByRole('button', { name: 'Resume' })).toBeTruthy()
    expect(bar().queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(timer()).toBe('23m left (paused)')
    act(() => clock.advance(10 * 60_000))
    expect(timer()).toBe('23m left (paused)')
    fireEvent.click(bar().getByRole('button', { name: 'Resume' }))
    await settle()
    expect(cults.controls).toEqual([['resume', 'run_1']])
  })

  it('shows Unlimited with the elapsed running time for a run with no limit', async () => {
    seed([running({ timeLimitMs: null })])
    await show()
    expect(timer()).toBe('Unlimited · 10m elapsed')
    act(() => clock.advance(30_000))
    expect(timer()).toBe('Unlimited · 10m 30s elapsed')
  })

})

describe('CultPage ending a run', () => {
  it('asks before Kill now (destructive) and Stop (graceful shutdown), and Cancel sends nothing', async () => {
    seed([running()])
    await show()
    fireEvent.click(bar().getByRole('button', { name: 'Kill now' }))
    const kill = within(screen.getByRole('dialog', { name: 'Kill this run now?' }))
    expect(cults.controls).toEqual([])
    fireEvent.click(kill.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(cults.controls).toEqual([])

    fireEvent.click(bar().getByRole('button', { name: 'Kill now' }))
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Kill now' })
    expect(confirm.className).toContain('btn-danger')
    fireEvent.click(confirm)
    await settle()
    expect(cults.controls).toEqual([['killNow', 'run_1']])

    fireEvent.click(bar().getByRole('button', { name: 'Stop' }))
    const stop = within(screen.getByRole('dialog', { name: 'Stop this run?' }))
    expect(stop.getByText(/Graceful shutdown/)).toBeTruthy()
    fireEvent.click(stop.getByRole('button', { name: 'Stop gracefully' }))
    await settle()
    expect(cults.controls).toEqual([['killNow', 'run_1'], ['stop', 'run_1']])
  })
})

describe('CultPage petition banners', () => {
  it('shows each pending petition kind over the room, newest first, with kind, reason and the Magos’s name', async () => {
    const run = running()
    run.petitions = [
      petition({ id: 'pt_a', kind: 'acolytes', additional: 4, reason: 'Two more reviewers.', createdAt: '2026-11-27T12:03:00.000Z' }),
      petition({ id: 'pt_f', kind: 'folder_access', folderPath: '/home/u/code/beta', reason: 'Read the shared schema.', createdAt: '2026-11-27T12:04:00.000Z' }),
      petition({ id: 'pt_s', kind: 'allow_save', reason: 'Save the drafted plan.', createdAt: '2026-11-27T12:05:00.000Z' }),
      petition({ id: 'pt_old', kind: 'allow_save', state: 'denied', reason: 'Decided already.' })
    ]
    seed([run])
    await show()
    const banners = within(screen.getByRole('list', { name: 'Pending petitions' })).getAllByRole('listitem')
    expect(banners.map((banner) => banner.getAttribute('aria-label'))).toEqual([
      'Allow save petition from Magos Vettius', 'Folder access petition from Magos Vettius', 'More acolytes petition from Magos Vettius'
    ])
    expect(within(banners[0]).getByText('Save the drafted plan.')).toBeTruthy()
    expect(within(banners[0]).getByRole('note').textContent).toMatch(/^Warning: approving lets the Magos save plans/)
    expect(within(banners[1]).getByText('/home/u/code/beta')).toBeTruthy()
    expect(within(banners[2]).getByText('Two more reviewers.')).toBeTruthy()
    expect(screen.queryByText('Decided already.')).toBeNull()
    expect(screen.getByRole('list', { name: 'Pending petitions' }).closest('.cult-room')).toBeTruthy()
  })

  it('approves an acolytes petition with a grant bounded by what was asked and the ceiling of 24', async () => {
    const run = running({ cap: 22 })
    run.petitions = [petition({ id: 'pt_a', additional: 5 })]
    seed([run])
    await show()
    const banner = within(screen.getByRole('listitem', { name: 'More acolytes petition from Magos Vettius' }))
    const grant = banner.getByLabelText('Acolytes to grant') as HTMLInputElement
    expect(grant.value).toBe('2')
    expect(grant.max).toBe('2')
    fireEvent.change(grant, { target: { value: '9' } })
    fireEvent.click(banner.getByRole('button', { name: 'Approve' }))
    await settle()
    fireEvent.change(grant, { target: { value: '1' } })
    fireEvent.click(banner.getByRole('button', { name: 'Approve' }))
    await settle()
    expect(cults.controls).toEqual([['decidePetition', 'pt_a', true, 2], ['decidePetition', 'pt_a', true, 1]])
  })

})

describe('CultPage petition decisions', () => {
  it('denies, and approves Allow save and folder access with no grant', async () => {
    const run = running()
    run.petitions = [petition({ id: 'pt_s', kind: 'allow_save' }), petition({ id: 'pt_f', kind: 'folder_access', folderPath: '/b', createdAt: '2026-11-27T12:01:00.000Z' })]
    seed([run])
    await show()
    fireEvent.click(within(screen.getByRole('listitem', { name: /^Allow save/ })).getByRole('button', { name: 'Deny' }))
    await settle()
    fireEvent.click(within(screen.getByRole('listitem', { name: /^Folder access/ })).getByRole('button', { name: 'Approve' }))
    await settle()
    expect(cults.controls).toEqual([['decidePetition', 'pt_s', false, undefined], ['decidePetition', 'pt_f', true, undefined]])
  })
})

describe('CultPage roster and inspector', () => {
  it('lists every member, the Magos first, as focusable chips with state, model, tier and the reason as a description', async () => {
    seed([running()])
    await show()
    const chips = within(screen.getByRole('list', { name: 'Roster' })).getAllByRole('button')
    expect(chips.map((chip) => chip.querySelector('.cult-chip-name')?.textContent)).toEqual(['Magos Vettius', 'Acolyte Ferrum-3', 'Acolyte Vox-4'])
    expect(chips[1].textContent).toBe('Acolyte Ferrum-3workingUI/UXanthropic/claude-sonnetnormalno report yet')
    expect(document.getElementById(chips[1].getAttribute('aria-describedby') as string)?.textContent).toBe('Tier reason: Needs deeper layout reasoning.')
    expect(chips[2].textContent).toContain('idle')
    chips[1].focus()
    expect(document.activeElement).toBe(chips[1])
  })

  it('lists all 24 acolytes of a full run, none hidden', async () => {
    const many = Array.from({ length: 24 }, (_, index) => memberDetail({ chatId: `chat_${index}`, role: 'acolyte', displayName: `Acolyte ${index}`, joinedAt: `2026-11-27T12:${String(index + 10)}:00.000Z` }))
    seed([running({ cap: 24 }, [MAGOS, ...many])])
    await show()
    expect(within(screen.getByRole('list', { name: 'Roster' })).getAllByRole('button')).toHaveLength(25)
  })

  it('opens the inspector from a chip with the keyboard, showing the activity as plain text, and Escape closes it', async () => {
    seed([running()])
    await show()
    const chip = within(screen.getByRole('list', { name: 'Roster' })).getByRole('button', { name: /^Acolyte Ferrum-3/ })
    chip.focus()
    fireEvent.keyDown(chip, { key: 'Enter' })
    fireEvent.click(chip)
    const inspector = screen.getByRole('region', { name: 'Inspector: Acolyte Ferrum-3' })
    const facts = Object.fromEntries([...inspector.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]))
    expect(facts).toMatchObject({
      Role: 'Acolyte', 'Worker type': 'UI/UX', Model: 'anthropic/claude-sonnet', Tier: 'normal', Reason: 'Needs deeper layout reasoning.',
      State: 'Working', Report: 'Not reported yet', 'Latest activity': 'Working · edit cults/CultPage.tsx'
    })
    expect(document.activeElement).toBe(inspector)
    expect(within(inspector).getByRole('button', { name: 'Watch chat' })).toBeTruthy()
    expect(within(inspector).getByRole('button', { name: 'Dismiss' })).toBeTruthy()
    fireEvent.keyDown(inspector, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: /^Inspector/ })).toBeNull()
  })

  it('asks before Dismiss and dismisses through the API', async () => {
    seed([running()])
    await show()
    fireEvent.click(screen.getByRole('button', { name: /^Acolyte Vox-4/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(cults.controls).toEqual([])
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Dismiss Acolyte Vox-4?' })).getByRole('button', { name: 'Dismiss' }))
    await settle()
    expect(cults.controls).toEqual([['dismissAcolyte', 'run_1', 'chat_b']])
  })
})

describe('CultPage comms pane', () => {
  it('defaults to the Magos’s interactive GUI chat, headed by its name, whose composer sends through the API', async () => {
    seed([running()])
    await show()
    const tabs = within(screen.getByRole('tablist', { name: 'Comms channels' })).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Magos Vettius', 'Pipeline'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    const chat = within(screen.getByRole('region', { name: 'Magos Vettius chat' }))
    expect(chat.getByRole('heading', { level: 2, name: 'Magos Vettius' })).toBeTruthy()
    expect(dm.agentChat.callsOf('snapshot')).toEqual([[{ folder: WORK, chatId: 'chat_magos' }]])
    expect(chat.queryByRole('button', { name: 'Terminal' })).toBeNull()
    expect(chat.getByRole('button', { name: /^Agents/ })).toBeTruthy()
    expect(chat.queryByText('Watch only')).toBeNull()
    fireEvent.change(chat.getByRole('textbox', { name: 'Message Magos Vettius' }), { target: { value: 'hello' } })
    fireEvent.click(chat.getByRole('button', { name: 'Send' }))
    await settle()
    expect(dm.agentChat.callsOf('send')).toEqual([[{ folder: WORK, chatId: 'chat_magos', text: 'hello' }]])
    expect(document.querySelector('[data-testid="terminal-host"]')).toBeNull()

    fireEvent.click(tabs[1])
    expect(document.querySelector('[data-slot="pipeline"]')).toBeTruthy()
  })

  it('Watch chat opens a watch-only GUI chat headed by the acolyte’s name with no composer; closing it returns to the Magos', async () => {
    seed([running()])
    await show()
    fireEvent.click(screen.getByRole('button', { name: /^Acolyte Ferrum-3/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Watch chat' }))
    await settle()
    const tab = screen.getByRole('tab', { name: /Acolyte Ferrum-3/ })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    const chat = within(screen.getByRole('region', { name: 'Acolyte Ferrum-3 chat' }))
    expect(chat.getByRole('heading', { level: 2, name: 'Acolyte Ferrum-3' })).toBeTruthy()
    expect(chat.getByText('Watch only')).toBeTruthy()
    expect(chat.queryByRole('textbox')).toBeNull()
    for (const name of ['Send', 'Stop', 'Terminal']) expect(chat.queryByRole('button', { name })).toBeNull()
    expect(dm.agentChat.callsOf('snapshot').at(-1)).toEqual([{ folder: WORK, chatId: 'chat_a' }])
    expect(dm.agentChat.callsOf('start').filter(([request]) => (request as { chatId: string }).chatId === 'chat_a')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Close Acolyte Ferrum-3' }))
    await settle()
    expect(screen.queryByRole('tab', { name: /Acolyte Ferrum-3/ })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Magos Vettius' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('region', { name: 'Magos Vettius chat' })).toBeTruthy()
  })
})

describe('CultPage comms pane of an Antigravity cult', () => {
  it('names the host an Antigravity cult runs on and gives its Magos that host’s controls, never Skitarii’s', async () => {
    seed([running()], cultView({ agent: 'antigravity', magosModelId: 'gemini-4-neon' }))
    await show()
    const chat = within(screen.getByRole('region', { name: 'Magos Vettius chat' }))
    expect(chat.getByText('Magos · Antigravity')).toBeTruthy()
    expect(chat.queryByText('Magos · OMP')).toBeNull()
    expect(chat.getByRole('button', { name: /^Mode:/ })).toBeTruthy()
  })
})

describe('CultPage Jobs tab (DM-1135 c3)', () => {
  const tabNames = (): string[] => within(screen.getByRole('tablist', { name: 'Comms channels' })).getAllByRole('tab').map((tab) => tab.textContent ?? '')

  it('shows no Jobs tab for a Delivery cult, nor for a general one', async () => {
    for (const archetype of ['delivery', 'general'] as const) {
      seed([running()], cultView({ archetype }))
      await show()
      expect(tabNames()).toEqual(['Magos Vettius', 'Pipeline'])
      expect(screen.queryByRole('tab', { name: /^Jobs/ })).toBeNull()
      cleanup()
    }
  })

  it('shows the Jobs tab after Pipeline for a Job hunt cult, with its group counts, and opens the run’s board', async () => {
    const board = jobBoardFixture()
    seed([{ ...running(), jobs: board }], cultView({ archetype: 'job_hunt' }))
    cults.boards = { run_1: board }
    await show()
    expect(tabNames()).toEqual(['Magos Vettius', 'Pipeline', 'Jobs1411'])
    const tab = screen.getByRole('tab', { name: /^Jobs/ })
    expect(within(tab).getByLabelText('1 ready, 4 in progress, 1 rejected, 1 withdrawn')).toBeTruthy()
    fireEvent.click(tab)
    await settle()
    expect(cults.jobsCalls).toEqual(['run_1'])
    expect(screen.getByRole('region', { name: 'Ready' }).textContent).toContain('Staff Engineer at Acme')
  })

  it('offers each past run’s board read-only for a Job hunt cult, loaded when opened', async () => {
    const ended = runDetail({ id: 'run_0', state: 'ended', endReason: 'completed', startedAt: '2026-11-26T09:00:00.000Z', endedAt: '2026-11-26T10:00:00.000Z', runningSince: null })
    seed([ended], cultView({ archetype: 'job_hunt' }))
    cults.boards = { run_0: jobBoardFixture() }
    await show()
    fireEvent.click(bar().getByRole('button', { name: 'Past runs' }))
    const toggle = screen.getByText('Jobs', { selector: 'summary' }).closest('details') as HTMLDetailsElement
    expect(cults.jobsCalls).toEqual([])
    toggle.open = true
    fireEvent(toggle, new Event('toggle'))
    await settle()
    expect(cults.jobsCalls).toEqual(['run_0'])
    expect(toggle.querySelector('[data-slot="past-jobs"]')).toBeTruthy()
  })
})

describe('CultPage comms opened from the sidebar', () => {
  it('opens a member asked for from the sidebar: an acolyte in a watch tab, through the run’s sanctum work folder', async () => {
    const sanctum = '/Users/u/Library/Application Support/dark-mechanicus/sanctums/cult_1'
    seed([running({ workDir: sanctum })], cultView({ scope: 'sanctum', folderPath: null }))
    dm.chats.chats = dm.chats.chats.map((chat) => ({ ...chat, folder: sanctum }))
    await show({ openMember: { chatId: 'chat_b' } })
    expect(screen.getByRole('tab', { name: /Acolyte Vox-4/ }).getAttribute('aria-selected')).toBe('true')
    expect(dm.chats.calls.filter((call) => call.method === 'read').map((call) => call.args[0])).toEqual([{ folder: sanctum, chatId: 'chat_b' }])
    expect(dm.agentChat.callsOf('snapshot')).toEqual([[{ folder: sanctum, chatId: 'chat_b' }]])
    expect(screen.getByRole('region', { name: 'Acolyte Vox-4 chat' }).dataset.watchOnly).toBe('true')
  })

  it('opens the Magos asked for from the sidebar in its interactive tab, for a folder cult', async () => {
    seed([running()])
    await show({ openMember: { chatId: 'chat_magos' } })
    expect(screen.getByRole('tab', { name: 'Magos Vettius' }).getAttribute('aria-selected')).toBe('true')
    expect(dm.agentChat.callsOf('snapshot')).toEqual([[{ folder: WORK, chatId: 'chat_magos' }]])
    expect(screen.getByRole('region', { name: 'Magos Vettius chat' }).dataset.watchOnly).toBeUndefined()
  })
})

describe('CultPage Past runs drawer', () => {
  it('lists ended runs with end reason, duration and the chronicle as inert text, not HTML', async () => {
    const chronicle = '<img src=x onerror="alert(1)"><b>Bold</b> **not markdown**'
    seed([
      running(),
      runDetail({ id: 'run_0', state: 'ended', endReason: 'expired', startedAt: '2026-11-26T09:00:00.000Z', endedAt: '2026-11-26T10:30:05.000Z', runningSince: null, chronicle }),
      runDetail({ id: 'run_z', state: 'ended', endReason: 'killed', startedAt: '2026-11-25T09:00:00.000Z', endedAt: '2026-11-25T09:00:40.000Z', runningSince: null })
    ])
    await show()
    expect(screen.queryByRole('complementary', { name: 'Past runs' })).toBeNull()
    fireEvent.click(bar().getByRole('button', { name: 'Past runs' }))
    const drawer = screen.getByRole('complementary', { name: 'Past runs' })
    const items = within(drawer).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(within(items[0]).getByText('Time ran out')).toBeTruthy()
    expect(within(items[0]).getByText('1h 30m 5s')).toBeTruthy()
    const text = items[0].querySelector('.cult-chronicle') as HTMLElement
    expect(text.textContent).toBe(chronicle)
    expect(text.children).toHaveLength(0)
    expect(drawer.querySelector('img, b')).toBeNull()
    expect(within(items[1]).getByText('Killed')).toBeTruthy()
    expect(within(items[1]).getByText('No chronicle was written.')).toBeTruthy()
    expect(items[0].querySelector('[data-slot="past-pipeline"]')).toBeTruthy()
  })
})

const ENDED_SHRINE = { path: `${WORK}/board.html`, revision: '4', kind: 'html' as const, publishedBy: 'Magos Vettius', updatedAt: '2026-11-27T11:00:00.000Z' }

/** The latest run, ended by its time limit: its Magos concluded (no longer live) but kept open, with a board and a Shrine. */
function latestEnded(): CultRunDetail {
  const magos = memberDetail({ state: 'concluded', leftAt: '2026-11-27T11:00:00.000Z' })
  const acolyte = { ...FERRUM, state: 'left' as const, leftAt: '2026-11-27T11:00:00.000Z' }
  const run = runDetail({ state: 'ended', endReason: 'expired', runningSince: null, startedAt: '2026-11-27T10:00:00.000Z', endedAt: '2026-11-27T11:00:00.000Z' }, [magos, acolyte])
  return { ...run, shrine: ENDED_SHRINE, jobs: jobBoardFixture() }
}

describe('CultPage after a run has ended (DM-1272)', () => {

  it('shows the latest ended run: its Shrine on the dark viewscreen, its Magos as an interactive chat, its Jobs board, and Start', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(960)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(540)
    const older = runDetail({ id: 'run_0', state: 'ended', endReason: 'killed', runningSince: null, startedAt: '2026-11-26T10:00:00.000Z', endedAt: '2026-11-26T11:00:00.000Z' })
    const latest = latestEnded()
    seed([latest, older], cultView({ archetype: 'job_hunt' }))
    cults.boards = { run_1: jobBoardFixture() }
    await show()

    expect(screen.queryByRole('img', { name: 'Empty chamber: no active run' })).toBeNull()
    const room = document.querySelector('.cult-room[data-active="false"]') as HTMLElement
    expect(room.dataset.endedRun).toBe('run_1')
    expect(room.querySelector('.cc-scene.cc-lights-off')).toBeTruthy()
    const viewscreen = room.querySelector('.cc-viewscreen-window') as HTMLElement
    expect(within(viewscreen).getByRole('region', { name: 'Shrine' }).getAttribute('data-compact')).toBe('true')
    expect(viewscreen.querySelector('iframe')?.getAttribute('src')).toBe('dm-shrine://shrine/run_1/4')

    expect(bar().getByRole('button', { name: 'Start' })).toBeTruthy()
    expect(bar().getByText('Idle')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Magos Vettius' }).getAttribute('aria-selected')).toBe('true')
    expect(dm.agentChat.callsOf('snapshot')).toEqual([[{ folder: WORK, chatId: 'chat_magos' }]])
    const chat = screen.getByRole('region', { name: 'Magos Vettius chat' })
    expect(chat.dataset.watchOnly).toBeUndefined()
    expect(within(chat).getByRole('textbox')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Pipeline' }))
    expect(document.querySelector('[data-slot="pipeline"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /^Jobs/ }))
    await settle()
    expect(screen.getByRole('region', { name: 'Ready' }).textContent).toContain('Staff Engineer at Acme')
    vi.restoreAllMocks()
  })
})

describe('CultPage Past runs with Shrines (DM-1272)', () => {
  it('shows each past run\'s Shrine beside its chronicle in Past runs', async () => {
    const older = runDetail({ id: 'run_0', state: 'ended', endReason: 'killed', runningSince: null, startedAt: '2026-11-26T10:00:00.000Z', endedAt: '2026-11-26T11:00:00.000Z' })
    seed([latestEnded(), older])
    await show()
    fireEvent.click(bar().getByRole('button', { name: 'Past runs' }))
    const items = within(screen.getByRole('complementary', { name: 'Past runs' })).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    const shrines = items.map((item) => within(item).getByRole('region', { name: 'Shrine' }))
    expect(shrines.map((panel) => panel.getAttribute('data-compact'))).toEqual(['true', 'true'])
    expect(shrines[0]!.querySelector('iframe')?.getAttribute('src')).toBe('dm-shrine://shrine/run_1/4')
    expect(within(shrines[1]!).getByRole('status').textContent).toContain('No offering yet')
  })
})

describe('CultPage room', () => {
  /** jsdom lays nothing out: the chamber draws its viewscreen only once the room has a size. */
  function sizedRoom(): void {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(960)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(540)
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mounts the chamber for an active run, selects a member from the room and shows the empty Shrine in the viewscreen', async () => {
    sizedRoom()
    seed([running()])
    await show()
    expect(screen.queryByRole('img', { name: /Empty chamber/ })).toBeNull()
    expect(document.querySelector('.cult-room .cc-chamber')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Acolyte Vox-4/ }))
    expect(document.querySelector('.cult-room')?.getAttribute('data-selected-member')).toBe('chat_b')
    const viewscreen = document.querySelector('.cc-viewscreen-window') as HTMLElement
    expect(within(viewscreen).getByRole('region', { name: 'Shrine' }).getAttribute('data-compact')).toBe('true')
    expect(within(viewscreen).getByRole('status').textContent).toContain('No offering yet')
  })

  it('updates the viewscreen Shrine live from cults:event, without reopening the page (DM-632 c3)', async () => {
    sizedRoom()
    const shrine = { path: `${WORK}/gerry/index.html`, revision: '1', kind: 'html' as const, publishedBy: 'Acolyte Vox-4', updatedAt: '2026-11-27T12:09:00.000Z' }
    seed([{ ...running(), shrine }])
    await show()
    const viewscreen = document.querySelector('.cc-viewscreen-window') as HTMLElement
    const frame = (): HTMLIFrameElement => viewscreen.querySelector('iframe') as HTMLIFrameElement
    expect(frame().getAttribute('src')).toBe('dm-shrine://shrine/run_1/1')
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts')
    act(() => cults.push({ ...running(), shrine: { ...shrine, revision: '2' } }))
    expect(frame().getAttribute('src')).toBe('dm-shrine://shrine/run_1/2')
    act(() => cults.push({ ...running(), shrine: { ...shrine, revision: '3', kind: 'image', path: `${WORK}/gerry.png` } }))
    expect(viewscreen.querySelector('iframe')).toBeNull()
    expect(within(viewscreen).getByRole('img', { name: 'Shrine: gerry.png' }).getAttribute('src')).toBe('dm-shrine://shrine/run_1/3')
  })
})

describe('CultPage Plan Forge council', () => {
  it('links the target plan and shows coverage, Magos-created types beside the fixed slots, and names what the conclusion waits for', async () => {
    const run = running()
    run.slots = [
      { slotId: 'ui_ux', workerType: 'ui_ux', label: 'UI/UX', required: true, liveMemberChatIds: ['chat_a'], reportCount: 1, lastReportAt: '2026-11-27T12:08:00.000Z', origin: 'definition_slot' },
      { slotId: 'security', workerType: 'security', label: 'Security', required: true, liveMemberChatIds: [], reportCount: 0, lastReportAt: null, origin: 'definition_slot' }
    ]
    run.workerTypes = [{ id: 'dyn_1', displayName: 'Lore keeper', description: 'd', mission: 'm', rationale: 'Keeps the record.', requiredForConclusion: true, creatorMemberId: 'chat_magos',
      createdAt: 'a', updatedAt: 'a', retiredAt: null, origin: 'magos_created', state: 'active', assignedChatIds: ['chat_b'], reportCount: 0 }]
    run.missing = { slots: ['security'], workerTypes: ['dyn_1'] }
    seed([run], cultView({ archetype: 'plan_forge', targetEpicId: 'ep_9' }))
    const opened: string[] = []
    render(
      <ClockContext.Provider value={clock}>
        <CultPage cultId="cult_1" agentName={(agent) => (agent === 'omp' ? 'OMP' : 'Antigravity')} scheduler={new ManualScheduler()} onOpenEpic={(folder, id) => opened.push(`${folder}:${id}`)} />
      </ClockContext.Provider>
    )
    await settle()
    fireEvent.click(bar().getByRole('button', { name: 'Target plan: ep_9' }))
    expect(opened).toEqual([`${WORK}:ep_9`])
    const coverage = within(screen.getByRole('region', { name: 'Council coverage' }))
    const items = coverage.getAllByRole('listitem')
    expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([
      'UI/UX: reported, Acolyte Ferrum-3', 'Security: waiting, unassigned', 'Lore keeper: waiting, Acolyte Vox-4'
    ])
    expect(within(items[2]).getByText('Magos-created')).toBeTruthy()
    for (const item of items) expect(item.tabIndex).toBe(0)
    expect(coverage.getByRole('status').textContent).toBe('Collecting: waiting for Security, Lore keeper')
  })
})
