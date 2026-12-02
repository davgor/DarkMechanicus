// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CultJobBoardEntry, CultJobExportView } from '../../../shared/cults/cultApi'
import { FakeCults } from '../__mocks__/fakeCults'
import { FakeDm } from '../__mocks__/fakeDm'
import { exportBoardFixture, jobBoardFixture } from '../__mocks__/fakeJobs'
import { folderView } from '../__mocks__/fixtures'
import { settle } from '../__mocks__/settle'
import { JobBoard } from './JobBoard'

const WARNING = "Resumes are written into this folder's Git repository and pushed with it. Use a private or database-mode folder for personal data."
const REPO = folderView({ path: '/code/repo', name: 'repo', storageMode: 'repo' })
const DB = folderView({ path: '/code/db', name: 'db', storageMode: 'db' })

let cults: FakeCults
let dm: FakeDm

beforeEach(() => {
  dm = new FakeDm()
  cults = new FakeCults()
  dm.cults = cults
  dm.folders = [DB, REPO]
  window.dm = dm
})

afterEach(cleanup)

const exportView = (jobIds: string[], patch: Partial<CultJobExportView> = {}): CultJobExportView => ({
  id: 'ex_1', runId: 'run_1', folderPath: DB.path, epicId: 'ep_old', jobIds, createdAt: '2026-11-27T12:00:00.000Z', savedAt: '2026-11-27T12:01:00.000Z', ...patch
})

async function showBoard(board: CultJobBoardEntry[], onOpenEpic = vi.fn()): Promise<typeof onOpenEpic> {
  cults.boards = { run_1: board }
  render(<JobBoard runId="run_1" jobs={board} onOpenEpic={onOpenEpic} />)
  await settle()
  return onOpenEpic
}

const exportButton = (): HTMLButtonElement => screen.getByRole('button', { name: 'Export to epic' })

async function openDialog(): Promise<HTMLElement> {
  fireEvent.click(exportButton())
  await settle()
  return screen.getByRole('dialog')
}

const checkedJobs = (dialog: HTMLElement): string[] =>
  within(dialog).getAllByRole('checkbox').filter((box) => (box as HTMLInputElement).checked).map((box) => box.closest('label')?.textContent ?? '')

describe('Export to epic button (c1)', () => {
  it('is disabled when every ready job is exported and on a board with none, enabled otherwise', async () => {
    cults.exportsByRun = { run_1: [exportView(['cj_1'])] }
    await showBoard(jobBoardFixture())
    expect(exportButton().disabled).toBe(true)
    cleanup()
    cults.exportsByRun = {}
    await showBoard(jobBoardFixture())
    expect(exportButton().disabled).toBe(false)
  })

  it('counts an unsaved export as not exported, and a read-only board offers no export', async () => {
    cults.exportsByRun = { run_1: [exportView(['cj_1'], { savedAt: null })] }
    await showBoard(jobBoardFixture())
    expect(exportButton().disabled).toBe(false)
    cleanup()
    render(<JobBoard runId="run_1" jobs={jobBoardFixture()} readOnly />)
    await settle()
    expect(screen.queryByRole('button', { name: 'Export to epic' })).toBeNull()
  })

  it('lists the ready, unexported jobs, all checked, with the first folder chosen', async () => {
    cults.exportsByRun = { run_1: [exportView(['cj_8'])] }
    await showBoard(exportBoardFixture())
    expect(screen.getByText('Exported → ep_old')).toBeTruthy()
    const dialog = await openDialog()
    expect(checkedJobs(dialog)).toEqual(['Staff Engineer at Acme', 'Senior TypeScript Engineer at Stark Industries'])
    expect((within(dialog).getByRole('combobox') as HTMLSelectElement).value).toBe(DB.path)
  })
})

describe('PII warning (c2)', () => {
  it('shows for a repo-mode folder and not for a db-mode one, without blocking the export', async () => {
    await showBoard(exportBoardFixture())
    const dialog = await openDialog()
    expect(within(dialog).queryByText(WARNING)).toBeNull()
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: REPO.path } })
    expect(within(dialog).getByText(WARNING)).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: DB.path } })
    expect(within(dialog).queryByText(WARNING)).toBeNull()
  })

  it('asks for a tracked folder when none is tracked', async () => {
    dm.folders = []
    await showBoard(exportBoardFixture())
    const dialog = await openDialog()
    expect(within(dialog).getByText('Track a folder to export jobs into.')).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

async function exportChecked(dialog: HTMLElement): Promise<void> {
  fireEvent.click(within(dialog).getByRole('button', { name: 'Export' }))
  await settle()
}

describe('Export outcome (c3)', () => {
  it('exports the checked jobs with the title, then Open epic navigates there and the jobs show the badge', async () => {
    cults.exportAnswers = [{ ok: true, data: exportView(['cj_1', 'cj_9'], { id: 'ex_2', epicId: 'ep_new' }) }]
    const onOpenEpic = await showBoard(exportBoardFixture())
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByLabelText('Desktop Platform Lead at Wayne Enterprises'))
    fireEvent.change(within(dialog).getByLabelText('Epic title'), { target: { value: ' Applications ' } })
    await exportChecked(dialog)
    expect(cults.exportCalls).toEqual([{ runId: 'run_1', folderPath: DB.path, jobIds: ['cj_1', 'cj_9'], title: 'Applications' }])
    expect(screen.getByRole('status').textContent).toBe('2 jobs exported to epic ep_new.')
    fireEvent.click(screen.getByRole('button', { name: 'Open epic' }))
    expect(onOpenEpic).toHaveBeenCalledWith(DB.path, 'ep_new')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getAllByText('Exported → ep_new')).toHaveLength(2)
    expect(exportButton().disabled).toBe(false)
  })

  it('shows the error with an Open epic link when the failure names an epic, and without one otherwise', async () => {
    cults.exportAnswers = [
      { ok: false, error: { code: 'internal', message: 'The plan could not be saved.', details: { epicId: 'ep_half' } } },
      { ok: false, error: { code: 'not_found', message: 'The folder is not tracked.' } }
    ]
    const onOpenEpic = await showBoard(exportBoardFixture())
    const dialog = await openDialog()
    await exportChecked(dialog)
    expect(within(dialog).getByRole('alert').textContent).toContain('The plan could not be saved.')
    expect(cults.exportCalls[0]).not.toHaveProperty('title')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open epic' }))
    expect(onOpenEpic).toHaveBeenCalledWith(DB.path, 'ep_half')
    const again = await openDialog()
    await exportChecked(again)
    expect(within(again).getByRole('alert').textContent).toBe('The folder is not tracked.')
    expect(within(again).queryByRole('button', { name: 'Open epic' })).toBeNull()
  })
})

describe('Export dialog edges', () => {
  it('reports one job in the singular, and Close leaves the board', async () => {
    cults.exportAnswers = [{ ok: true, data: exportView(['cj_1'], { epicId: 'ep_one' }) }]
    await showBoard(jobBoardFixture())
    await exportChecked(await openDialog())
    expect(screen.getByRole('status').textContent).toBe('1 job exported to epic ep_one.')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('disables Export with every job unchecked, and Cancel closes', async () => {
    await showBoard(jobBoardFixture())
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    expect((within(dialog).getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement)
    expect(cults.exportCalls).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('treats a failed folder list as no tracked folder', async () => {
    dm.listFolders = () => Promise.reject(new Error('gone'))
    await showBoard(jobBoardFixture())
    expect(within(await openDialog()).getByText('Track a folder to export jobs into.')).toBeTruthy()
  })
})
