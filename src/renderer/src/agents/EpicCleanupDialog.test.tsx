// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EpicCleanupPrompt } from '../../../shared/agents/chatApi'
import { FakeDm } from '../__mocks__/fakeDm'
import { chatRecord } from '../__mocks__/fixtures'
import { settle } from '../__mocks__/settle'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { EPIC_CLEANUP_POLL_MS, useEpicCleanup } from '../app/useEpicCleanup'
import { EpicCleanupDialog } from './EpicCleanupDialog'

const FOLDER = '/home/u/code/alpha'
const PROMPT: EpicCleanupPrompt = {
  folder: FOLDER,
  epicId: 'ep_1',
  epicTitle: 'Checkout redesign',
  chats: [
    { id: 'planner', title: 'Planner · Checkout redesign', role: 'planner' },
    { id: 'magos', title: 'Run 1 orchestrator', role: 'orchestrator' },
    { id: 'board', title: 'Board conversation', role: 'orchestrator' }
  ]
}
const SECOND: EpicCleanupPrompt = { folder: FOLDER, epicId: 'ep_2', epicTitle: 'Search filters', chats: [{ id: 'other', title: 'Search planner', role: 'planner' }] }
const KEEP = { folder: FOLDER, epicId: 'ep_1', action: 'keep', chatIds: [] }

let dm: FakeDm
let scheduler: ManualScheduler

beforeEach(() => {
  dm = new FakeDm()
  scheduler = new ManualScheduler()
  dm.chats.chats = PROMPT.chats.map(chat => chatRecord({ id: chat.id, title: chat.title, role: chat.role, folder: FOLDER }))
  window.dm = dm
})

afterEach(cleanup)

const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}

/** The App's wiring: the queue, and one dialog at a time keyed by its epic. */
function Host({ completed = '' }: { completed?: string }): JSX.Element | null {
  const queue = useEpicCleanup(completed, scheduler, () => {})
  return queue.current === null ? null : (
    <EpicCleanupDialog key={queue.current.epicId} prompt={queue.current} cleanUp={request => window.dm.chats.cleanUpEpic(request)} onDone={queue.done} />
  )
}

async function mount(completed?: string): Promise<RenderResult> {
  const view = render(<Host completed={completed} />)
  await settle()
  return view
}

function chatRows(): string[] {
  return within(screen.getByRole('list', { name: 'Agent chats' })).getAllByRole('listitem').map(row => row.textContent ?? '')
}

describe('EpicCleanupDialog', () => {
  it('lists the epic’s chats by title and role with Archive, Delete and Keep (c1)', async () => {
    dm.chats.cleanups = [PROMPT]
    await mount()
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
    expect(chatRows()).toEqual(['Planner · Checkout redesignPlanner', 'Run 1 orchestratorOrchestrator', 'Board conversationOrchestrator'])
    for (const name of ['Archive', 'Delete…', 'Keep']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('Archive archives every listed chat and closes (c2)', async () => {
    dm.chats.cleanups = [PROMPT]
    await mount()
    press('Archive')
    await settle()
    expect(dm.chats.calls.filter(call => call.method === 'cleanUpEpic').map(call => call.args[0])).toEqual([
      { folder: FOLDER, epicId: 'ep_1', action: 'archive', chatIds: ['planner', 'magos', 'board'] }
    ])
    expect(dm.chats.chats.every(chat => chat.archived === true)).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Delete asks for confirmation first; Back returns without deleting', async () => {
    dm.chats.cleanups = [PROMPT]
    await mount()
    press('Delete…')
    expect(screen.getByRole('dialog', { name: 'Delete these 3 chats?' })).toBeTruthy()
    expect(dm.chats.calls.some(call => call.method === 'cleanUpEpic')).toBe(false)
    press('Back')
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
    // Escape on the confirmation steps back too, never deleting or keeping.
    press('Delete…')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
    expect(dm.chats.calls.some(call => call.method === 'cleanUpEpic')).toBe(false)
  })

  it('shows the chat whose deletion failed with its error, after deleting the rest (c3)', async () => {
    dm.chats.cleanups = [PROMPT]
    dm.chats.cleanupFailures = { magos: 'The chat’s terminal could not be stopped.' }
    await mount()
    press('Delete…')
    press('Delete chats')
    await settle()
    expect(dm.chats.chats.map(chat => chat.id)).toEqual(['magos'])
    expect(screen.getByRole('dialog', { name: 'Some chats could not be deleted' })).toBeTruthy()
    expect(chatRows()).toEqual(['Run 1 orchestratorOrchestratorThe chat’s terminal could not be stopped.'])
    expect(screen.getByRole('alert').textContent).toBe('The chat’s terminal could not be stopped.')
    press('Close')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('EpicCleanupDialog: refusals, Keep and closing', () => {
  it('shows a refused Archive with Close, and Close or Escape ends the prompt (never holds the window)', async () => {
    dm.chats.cleanups = [PROMPT, SECOND]
    dm.chats.failures.cleanUpEpic = { code: 'unauthorized', message: 'That folder is not tracked.' }
    await mount()
    press('Archive')
    await settle()
    expect(screen.getByRole('dialog', { name: 'The chats could not be archived' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('That folder is not tracked.')
    press('Close')
    await settle()
    // The next queued epic is shown: the refused one no longer holds the queue.
    expect(screen.getByText(/Search filters” is complete/)).toBeTruthy()
    press('Delete…')
    press('Delete chats')
    await settle()
    expect(screen.getByRole('dialog', { name: 'The chats could not be deleted' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

})

describe('EpicCleanupDialog: refused Keep and closing', () => {
  it('a refused Keep, or a refused close by Escape, still ends the prompt', async () => {
    dm.chats.cleanups = [PROMPT, SECOND]
    dm.chats.failures.cleanUpEpic = { code: 'unauthorized', message: 'That folder is not tracked.' }
    await mount()
    press('Keep')
    await settle()
    expect(screen.getByText(/Search filters” is complete/)).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Keep, or closing the dialog, keeps every chat and is not asked again (c4)', async () => {
    dm.chats.cleanups = [PROMPT]
    const view = await mount()
    press('Keep')
    await settle()
    expect(dm.chats.calls.filter(call => call.method === 'cleanUpEpic').map(call => call.args[0])).toEqual([KEEP])
    expect(dm.chats.chats).toHaveLength(3)
    expect(screen.queryByRole('dialog')).toBeNull()
    // A reload asks main again; main no longer lists the epic.
    view.unmount()
    await mount()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape on the first step keeps the chats', async () => {
    dm.chats.cleanups = [PROMPT]
    await mount()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await settle()
    expect(dm.chats.calls.filter(call => call.method === 'cleanUpEpic').map(call => call.args[0])).toEqual([KEEP])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names a single chat in the confirmation', async () => {
    dm.chats.cleanups = [SECOND]
    await mount()
    press('Delete…')
    expect(screen.getByRole('dialog', { name: 'Delete this chat?' })).toBeTruthy()
  })
})

/** A promise a test rejects by hand (the web build's lib predates `Promise.withResolvers`). */
function pending(): { promise: Promise<never>; reject(error: Error): void } {
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<never>((_resolve, fail) => { reject = fail })
  return { promise, reject: error => reject(error) }
}

describe('EpicCleanupDialog: failures', () => {
  it('shows a failed archive, an Escape on it closes, and names a worker by its role', async () => {
    dm.chats.cleanups = [{ ...SECOND, chats: [{ id: 'other', title: 'Search worker', role: 'worker' }] }]
    dm.chats.cleanupFailures = { other: 'Its mailbox could not be suspended.' }
    await mount()
    expect(chatRows()).toEqual(['Search workerWorker'])
    press('Archive')
    await settle()
    expect(screen.getByRole('dialog', { name: 'Some chats could not be archived' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores closing while a choice is under way, and shows a thrown error', async () => {
    const { promise, reject } = pending()
    const cleanUp = (): Promise<never> => promise
    const done: string[] = []
    render(<EpicCleanupDialog prompt={PROMPT} cleanUp={cleanUp} onDone={() => done.push('done')} />)
    press('Archive')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(done).toEqual([])
    await act(async () => { reject(new Error('IPC closed')); await promise.catch(() => undefined) })
    expect(screen.getByRole('alert').textContent).toBe('IPC closed')
    expect(done).toEqual([])
    press('Close')
    expect(done).toEqual(['done'])
  })
})

describe('useEpicCleanup', () => {
  it('shows several completed epics one at a time, in order (c5, queued not stacked)', async () => {
    dm.chats.cleanups = [PROMPT, SECOND]
    await mount()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText(/Checkout redesign” is complete/)).toBeTruthy()
    press('Keep')
    await settle()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText(/Search filters” is complete/)).toBeTruthy()
    press('Keep')
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks main again when another epic completes while the app is open, never queuing one twice', async () => {
    const view = await mount('')
    expect(screen.queryByRole('dialog')).toBeNull()
    dm.chats.cleanups = [PROMPT]
    view.rerender(<Host completed="ep_1" />)
    await settle()
    expect(screen.getByRole('dialog')).toBeTruthy()
    // The same epic listed again by a late answer is not queued a second time.
    view.rerender(<Host completed="ep_1 ep_9" />)
    await settle()
    press('Keep')
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(dm.chats.calls.filter(call => call.method === 'epicCleanups')).toHaveLength(3)
  })
})

describe('useEpicCleanup: periodic re-query', () => {
  it('asks main again every minute, so an epic of a collapsed or unselected folder is still asked about', async () => {
    await mount('')
    expect(screen.queryByRole('dialog')).toBeNull()
    dm.chats.cleanups = [PROMPT]
    act(() => scheduler.fireIntervals(EPIC_CLEANUP_POLL_MS))
    await settle()
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
    expect(dm.chats.calls.filter(call => call.method === 'epicCleanups')).toHaveLength(2)
  })
})

describe('useEpicCleanup: failed reads', () => {
  it('reports a failed read and shows nothing', async () => {
    const errors: unknown[] = []
    dm.chats.failures.epicCleanups = { code: 'internal', message: 'boom' }
    function Reporting(): null {
      useEpicCleanup('', scheduler, error => errors.push(error))
      return null
    }
    render(<Reporting />)
    await act(settle)
    expect(errors).toEqual([new Error('boom')])
  })

  it('drops an answer that arrives after unmount, and reports a rejected read', async () => {
    const hold = dm.chats.hold('epicCleanups')
    dm.chats.cleanups = [PROMPT]
    const view = await mount()
    view.unmount()
    hold.resolve()
    await settle()
    const errors: unknown[] = []
    dm.chats.epicCleanups = () => Promise.reject(new Error('bridge gone'))
    function Reporting(): null {
      useEpicCleanup('', scheduler, error => errors.push(error))
      return null
    }
    render(<Reporting />)
    await settle()
    expect(errors).toEqual([new Error('bridge gone')])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('drops a rejection that arrives after unmount', async () => {
    const { promise, reject } = pending()
    const errors: unknown[] = []
    dm.chats.epicCleanups = () => promise
    function Reporting(): null {
      useEpicCleanup('', scheduler, error => errors.push(error))
      return null
    }
    const view = render(<Reporting />)
    view.unmount()
    reject(new Error('late'))
    await settle()
    expect(errors).toEqual([])
  })
})
