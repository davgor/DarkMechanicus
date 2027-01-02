// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap } from '../../../shared/keyboard/keymap'
import { AppHarness } from '../__mocks__/appHarness'
import { deferred } from '../__mocks__/deferred'
import { agentView, folderView } from '../__mocks__/fixtures'
import { fakeForgeSetup } from '../__mocks__/forgeSetup'
import { settle } from '../__mocks__/settle'
import { useFirstLaunch } from '../app/useFirstLaunch'
import { useAgentDetection } from './useAgentDetection'

let h: AppHarness

const fresh = folderView({ path: '/home/u/new-service', name: 'new-service', displayPath: '~/new-service', initialized: false })
const world = folderView({ path: '/world', name: 'Mars', initialized: false, forgeWorld: { version: 1, owner: 'codex', projects: [], syncMinutes: 5 } })

beforeEach(() => {
  window.localStorage.clear()
  h = new AppHarness()
  h.dm.firstLaunch.state = 'pending'
  h.dm.settings.keymap = toSavedKeymap({ 'firstLaunch.open': [keyChord('U', { ctrl: true, alt: true })] })
})

afterEach(cleanup)

const main = () => within(screen.getByRole('main', { name: 'Workspace' }))
const wizard = (): HTMLElement | null => screen.queryByRole('heading', { name: 'Set up Dark Mechanicus' })
const button = (name: string): HTMLButtonElement => main().getByRole<HTMLButtonElement>('button', { name })
const agent = (name: string) => within(screen.getByRole('article', { name }))

async function press(name: string): Promise<void> {
  fireEvent.click(button(name))
  await settle()
}

async function start(): Promise<void> {
  h.mount()
  await settle()
}

async function toFolderStep(): Promise<void> {
  await start()
  await press('Next')
  await press('Next')
}

/** The key the tests bind to Open first-launch setup, which is what its palette row runs. */
async function reopen(): Promise<void> {
  fireEvent.keyDown(document.body, { key: 'u', code: 'KeyU', ctrlKey: true, altKey: true })
  await settle()
}

describe('First-launch wizard: agents', () => {
  it('connects a detected Claude and shows its version and sign-in state', async () => {
    h.dm.detections = [{ kind: 'claude', version: '2.1.0', source: 'path' }]
    h.dm.agentStatuses.claude = { state: 'signed_in', reason: 'Ready' }
    await start()
    expect(agent('Claude Code').getByText('Found · v2.1.0')).toBeTruthy()
    expect(agent('Claude Code').queryByRole('button', { name: 'Find Claude Code' })).toBeNull()
    await press('Connect Claude Code')
    expect(h.dm.agentCallsOf('connectDetectedAgent')).toEqual([['claude']])
    expect(agent('Claude Code').getByText('Connected · v2.1.0')).toBeTruthy()
    expect(agent('Claude Code').getByText('Signed in')).toBeTruthy()
    expect(agent('Claude Code').queryByRole('button')).toBeNull()
  })

  it('offers sign-in for a connected agent that is signed out, and returns to the same step', async () => {
    h.dm.agents = [agentView()]
    h.dm.agentStatuses.claude = { state: 'signed_out', reason: 'Signed out' }
    await start()
    fireEvent.click(agent('Claude Code').getByRole('button', { name: 'Sign in' }))
    await settle()
    expect(screen.queryByRole('heading', { name: 'Agents', level: 2 })).toBeNull()
    await press('Back')
    expect(screen.getByRole('heading', { name: 'Agents', level: 2 })).toBeTruthy()
  })

  it('offers Find and Download for an agent that was not found, and explains Download when none was', async () => {
    h.dm.findOutcomes = [{ outcome: 'connected', agent: agentView({ kind: 'codex', version: '0.46.0' }) }]
    await start()
    expect(screen.getByText(/No agents were found on this computer\. Download installs one/)).toBeTruthy()
    expect(agent('Autonomous').queryByRole('button', { name: 'Download Autonomous' })).toBeNull()
    await press('Download Claude Code')
    expect(h.dm.agentCallsOf('downloadAgent')).toEqual([['claude']])
    await press('Find Codex')
    expect(agent('Codex').getByText('Connected · v0.46.0')).toBeTruthy()
  })
})

describe('First-launch wizard: detection that is slow or refused', () => {
  it('shows progress while looking, lets the person go on, and keeps the answer for when they come back', async () => {
    const hold = h.dm.holdAgent('detectAgents')
    h.dm.detections = [{ kind: 'claude', version: null, source: 'recipe' }]
    await start()
    expect(screen.getByText(/Looking for agents on this computer/).getAttribute('aria-busy')).toBe('true')
    await press('Next')
    hold.resolve()
    await settle()
    await press('Back')
    expect(agent('Claude Code').getByText('Found')).toBeTruthy()
    expect(h.dm.agentCallsOf('detectAgents')).toHaveLength(1)
  })

  it('says in words that the agent is gone, and offers Find and Download instead', async () => {
    h.dm.detections = [{ kind: 'claude', version: '2.1.0', source: 'path' }]
    h.dm.connectRefusal = 'Claude Code is no longer found on this computer.'
    await start()
    await press('Connect Claude Code')
    expect(agent('Claude Code').getByText('Not connected')).toBeTruthy()
    expect(agent('Claude Code').getByText('Claude Code is no longer found on this computer.')).toBeTruthy()
    expect(button('Find Claude Code').disabled).toBe(false)
    expect(button('Download Claude Code').disabled).toBe(false)
  })

  it('shows an agent connected elsewhere meanwhile as connected, and says so', async () => {
    h.dm.detections = [{ kind: 'claude', version: '2.1.0', source: 'path' }]
    h.dm.connectRefusal = 'Claude Code is already connected.'
    await start()
    h.dm.agents = [agentView({ version: '2.0.9' })]
    await press('Connect Claude Code')
    expect(agent('Claude Code').getByText('Already connected')).toBeTruthy()
    expect(agent('Claude Code').getByText('Connected · v2.0.9')).toBeTruthy()
  })

  it('says when the search failed, and looks again', async () => {
    const detect = h.dm.detectAgents.bind(h.dm)
    h.dm.detectAgents = () => Promise.reject(new Error('search broke'))
    await start()
    expect(main().getByRole('alert').textContent).toBe('search broke')
    expect(button('Find Claude Code')).toBeTruthy()
    h.dm.detectAgents = detect
    h.dm.detections = [{ kind: 'claude', version: '2.1.0', source: 'path' }]
    await press('Look again')
    expect(button('Connect Claude Code')).toBeTruthy()
  })
})

describe('First-launch wizard: GitHub', () => {
  it('opens the sign-in dialog, and shows the account once signed in', async () => {
    h.github.signInResult = { ok: true, data: { login: 'octocat', name: null } }
    await start()
    await press('Next')
    expect(screen.getByText(/It is optional/)).toBeTruthy()
    await press('Sign in to GitHub')
    const dialog = within(screen.getByRole('dialog', { name: 'Sign in to GitHub' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Use my GitHub CLI login' }))
    await settle()
    expect(main().getByText('Signed in as @octocat')).toBeTruthy()
    expect(h.dm.firstLaunch.finished).toEqual([])
  })
})

describe('First-launch wizard: first folder', () => {
  it('tracks the chosen folder, records done and lands on its onboarding', async () => {
    h.dm.pickQueue.push({ folder: fresh, added: true })
    const hold = deferred()
    h.dm.firstLaunch.finishHold = hold
    await toFolderStep()
    await press('Choose folder')
    expect(h.dm.firstLaunch.finished).toEqual(['done'])
    expect(wizard()).toBeTruthy()
    hold.resolve()
    await settle()
    expect(wizard()).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: /set up for Dark Mechanicus yet/ })).toBeTruthy()
    expect(h.dm.firstLaunch.finished).toEqual(['done'])
  })

  it('stays on the step when the folder picker is cancelled, and opens one picker at a time', async () => {
    await toFolderStep()
    const pick = deferred()
    const answer = h.dm.pickFolder.bind(h.dm)
    h.dm.pickFolder = async (mode) => {
      await pick.promise
      return answer(mode)
    }
    await press('Choose folder')
    expect(button('Choose folder').disabled).toBe(true)
    await act(async () => pick.resolve())
    await settle()
    expect(screen.getByRole('heading', { name: 'First folder', level: 2 })).toBeTruthy()
    expect(button('Choose folder').disabled).toBe(false)
    expect(h.dm.firstLaunch.finished).toEqual([])
  })
})

describe('First-launch wizard: cloning the first folder', () => {
  it('clones a repository onto its onboarding, and a closed clone dialog stays on the step', async () => {
    h.git.cloneParent = '/home/u'
    h.git.clone = async () => {
      h.dm.folders = [fresh]
      return { ok: true, data: fresh }
    }
    await toFolderStep()
    await press('Clone repository')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    await settle()
    expect(screen.getByRole('heading', { name: 'First folder', level: 2 })).toBeTruthy()
    await press('Clone repository')
    const dialog = within(screen.getByRole('dialog', { name: 'Clone a repository' }))
    fireEvent.click(dialog.getByRole('tab', { name: 'URL' }))
    fireEvent.change(dialog.getByLabelText('Repository URL or owner/repo'), { target: { value: 'octocat/new-service' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Clone' }))
    await settle()
    expect(h.dm.firstLaunch.finished).toEqual(['done'])
    expect(screen.getByRole('heading', { level: 1, name: /set up for Dark Mechanicus yet/ })).toBeTruthy()
  })
})

describe('First-launch wizard: Forge World', () => {
  it('adds an existing Forge World and lands on its page', async () => {
    Object.assign(h.dm, { forge: { status: async () => ({ last: null, error: null }), sync: async () => undefined } })
    h.dm.pickFolder = async (mode) => {
      h.dm.pickModes.push(mode)
      h.dm.folders = [world]
      return { folder: world, added: true }
    }
    await toFolderStep()
    await press('Add existing Forge World')
    expect(h.dm.pickModes).toEqual(['forge-world'])
    expect(h.dm.firstLaunch.finished).toEqual(['done'])
    expect(screen.getByRole('tab', { name: 'Ticket source control' }).getAttribute('aria-selected')).toBe('true')
  })

  it('opens the Forge World clone and create dialogs', async () => {
    Object.assign(h.dm, { forgeSetup: fakeForgeSetup() })
    await toFolderStep()
    await press('Clone a Forge World')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Clone a Forge World' })).getByRole('button', { name: 'Close' }))
    await press('Create a Forge World')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(h.dm.firstLaunch.finished).toEqual([])
  })
})

describe('First-launch wizard: leaving it', () => {
  it('Skip setup records skipped and shows the welcome view', async () => {
    await start()
    await press('Skip setup')
    expect(h.dm.firstLaunch.finished).toEqual(['skipped'])
    expect(wizard()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Track a folder to get started' })).toBeTruthy()
  })

  it('reports a record that cannot be saved, and lets the person out', async () => {
    await start()
    h.dm.firstLaunch.failure = { code: 'internal', message: 'disk full' }
    await press('Skip setup')
    expect(wizard()).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('disk full')
  })

  it('lets the person out when saving the record is rejected', async () => {
    await start()
    h.dm.firstLaunch.finish = () => Promise.reject(new Error('channel closed'))
    await press('Skip setup')
    expect(wizard()).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('channel closed')
  })

  it('moves focus to each step heading, and Escape changes nothing', async () => {
    await start()
    for (const title of ['Agents', 'GitHub', 'First folder']) {
      const heading = screen.getByRole('heading', { name: title, level: 2 })
      expect(document.activeElement).toBe(heading)
      fireEvent.keyDown(heading, { key: 'Escape', code: 'Escape' })
      await settle()
      expect(screen.getByRole('heading', { name: title, level: 2 })).toBe(heading)
      if (title !== 'First folder') await press('Next')
    }
    await press('Back')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'GitHub', level: 2 }))
    expect(h.dm.firstLaunch.finished).toEqual([])
  })
})

describe('First-launch wizard: opened again', () => {
  beforeEach(() => {
    h.dm.folders = [fresh]
    h.dm.firstLaunch.state = 'skipped'
  })

  it('opens over Settings, and skipping leaves the record as it was', async () => {
    await start()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await settle()
    await reopen()
    expect(wizard()).toBeTruthy()
    await press('Skip setup')
    expect(wizard()).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'new-service' })).toBeTruthy()
    expect(h.dm.firstLaunch.finished).toEqual([])
    expect(h.dm.firstLaunch.state).toBe('skipped')
  })

  it('Finish and a folder in the sidebar both leave it, without changing the record', async () => {
    await start()
    await reopen()
    await press('Next')
    await press('Next')
    await press('Finish')
    expect(wizard()).toBeNull()
    await reopen()
    expect(wizard()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'new-service ~/new-service' }))
    await settle()
    expect(wizard()).toBeNull()
    expect(screen.getByRole('tab', { name: 'Source control' }).getAttribute('aria-selected')).toBe('true')
    expect(h.dm.firstLaunch.finished).toEqual([])
  })
})

describe('First-launch wizard: answers still on their way', () => {
  it('shows an agent signed in once Check again says so', async () => {
    h.dm.agents = [agentView()]
    h.dm.agentStatuses.claude = { state: 'unknown', reason: 'The status command did not answer.' }
    await start()
    expect(agent('Claude Code').getByText('The status command did not answer.')).toBeTruthy()
    h.dm.agentStatuses.claude = { state: 'signed_in', reason: 'Ready' }
    fireEvent.click(agent('Claude Code').getByRole('button', { name: 'Check again' }))
    await settle()
    expect(agent('Claude Code').getByText('Signed in')).toBeTruthy()
    expect(agent('Claude Code').queryByRole('button', { name: 'Check again' })).toBeNull()
  })

  it('offers no GitHub sign-in until the account is known', async () => {
    const hold = deferred()
    h.github.getAccount = async () => {
      await hold.promise
      return { ok: true, data: { login: 'octocat', name: null } }
    }
    await start()
    await press('Next')
    expect(main().getByText('Checking the GitHub account…')).toBeTruthy()
    expect(main().queryByRole('button', { name: 'Sign in to GitHub' })).toBeNull()
    hold.resolve()
    await settle()
    expect(main().getByText('Signed in as @octocat')).toBeTruthy()
  })
})

describe('First-launch wizard: answers that come too late', () => {
  it('keeps the newest search when an older one answers after it', async () => {
    const [older, newer] = [h.dm.holdAgent('detectAgents'), h.dm.holdAgent('detectAgents')]
    const { result } = renderHook(() => useAgentDetection())
    act(() => result.current.lookAgain())
    const found = { status: 'ready', found: [{ kind: 'claude', version: '2.1.0', source: 'path' }] }
    h.dm.detections = [{ kind: 'claude', version: '2.1.0', source: 'path' }]
    newer.resolve()
    await settle()
    expect(result.current.detection).toEqual(found)
    h.dm.detections = []
    older.resolve()
    await settle()
    expect(result.current.detection).toEqual(found)
  })

  it.each(['refused', 'rejected'])('reports no error for a record whose read is %s after the window closed', async (outcome) => {
    const hold = deferred()
    const get = vi.spyOn(h.dm.firstLaunch, 'get').mockImplementation(async () => {
      await hold.promise
      if (outcome === 'rejected') throw new Error('channel closed')
      return { ok: false, error: { code: 'internal', message: 'record unreadable' } }
    })
    const errors: unknown[] = []
    const { unmount } = renderHook(() => useFirstLaunch((error) => errors.push(error)))
    unmount()
    hold.resolve()
    await settle()
    expect(get).toHaveBeenCalledOnce()
    expect(errors).toEqual([])
  })
})
