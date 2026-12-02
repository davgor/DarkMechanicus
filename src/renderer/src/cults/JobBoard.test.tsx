// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CultJobBoardEntry } from '../../../shared/cults/cultApi'
import type { CommandResult } from '../../../shared/desktop/api'
import { FakeCults } from '../__mocks__/fakeCults'
import { FakeDm } from '../__mocks__/fakeDm'
import { jobBoardFixture } from '../__mocks__/fakeJobs'
import { settle } from '../__mocks__/settle'
import { JobBoard, JobsTabLabel } from './JobBoard'

let cults: FakeCults
let dm: FakeDm

beforeEach(() => {
  dm = new FakeDm()
  cults = new FakeCults()
  dm.cults = cults
  window.dm = dm
})

afterEach(cleanup)

async function showBoard(board: CultJobBoardEntry[] = jobBoardFixture(), props: { readOnly?: boolean } = {}): Promise<{ rerender(jobs: CultJobBoardEntry[]): Promise<void> }> {
  cults.boards = { run_1: board }
  const view = render(<JobBoard runId="run_1" jobs={board} {...props} />)
  await settle()
  return {
    rerender: async (jobs) => {
      view.rerender(<JobBoard runId="run_1" jobs={jobs} {...props} />)
      await settle()
    }
  }
}

const group = (name: string) => within(screen.getByRole('region', { name }))
const titlesIn = (name: string): string[] => [...screen.getByRole('region', { name }).querySelectorAll('.cult-job-title')].map((title) => title.textContent ?? '')
const rowOf = (title: string): HTMLElement => screen.getByText(title).closest('li') as HTMLElement

describe('JobBoard grouping (c1)', () => {
  it('groups one job in each state as Ready, In progress, Rejected and Withdrawn, with each group’s count', async () => {
    await showBoard()
    expect(cults.jobsCalls).toEqual(['run_1'])
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Ready', 'In progress', 'Rejected', 'Withdrawn'])
    expect(titlesIn('Ready')).toEqual(['Staff Engineer at Acme'])
    expect(titlesIn('In progress')).toEqual(['Desktop Engineer at Globex', 'Tools Engineer at Umbrella', 'Platform Engineer at Hooli', 'Senior Engineer at Initech'])
    expect(titlesIn('Rejected')).toEqual(['Principal Engineer at Soylent'])
    expect(titlesIn('Withdrawn')).toEqual(['Staff Engineer at Vandelay'])
    expect(['Ready', 'In progress', 'Rejected', 'Withdrawn'].map((name) => group(name).getByRole('heading').textContent)).toEqual(['Ready 1', 'In progress 4', 'Rejected 1', 'Withdrawn 1'])
    expect(within(rowOf('Senior Engineer at Initech')).getByText('Fact check refuted')).toBeTruthy()
  })

  it('shows each rejected job with its recruiter’s reason and each withdrawn job with its reason', async () => {
    await showBoard()
    expect(group('Rejected').getByText('Onsite five days a week in New York; the charter asks for remote.')).toBeTruthy()
    expect(group('Rejected').getByText('Recruiter:')).toBeTruthy()
    expect(group('Withdrawn').getByText('The posting was taken down.')).toBeTruthy()
    expect(group('Ready').queryByText('Recruiter:')).toBeNull()
  })

  it('lists each row’s location, remote kind, salary and source, and opens the link through the external-link path', async () => {
    await showBoard()
    const row = within(rowOf('Staff Engineer at Acme'))
    expect(row.getByText('Remote (US) · Remote')).toBeTruthy()
    expect(row.getByText('$180k-$220k')).toBeTruthy()
    expect(row.getByText('Acme careers page')).toBeTruthy()
    fireEvent.click(row.getByRole('link', { name: 'Open posting' }))
    expect(dm.opened).toEqual(['https://jobs.example/acme/1'])
    expect(within(rowOf('Platform Engineer at Hooli')).queryByText('$180k-$220k')).toBeNull()
  })

  it('says None for an empty group and shows a refused board as an alert', async () => {
    await showBoard([])
    expect(group('Ready').getByText('None.')).toBeTruthy()
    cleanup()
    cults.jobs = () => Promise.resolve({ ok: false, error: { code: 'not_found', message: 'No cult run run_1.' } })
    render(<JobBoard runId="run_1" jobs={[]} />)
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('No cult run run_1.')
  })
})

describe('JobBoard expanded details (c2)', () => {
  it('expands a ready job to its rationale, evidence, verdicts, fact-check findings, change summary and Markdown resume', async () => {
    await showBoard()
    const row = rowOf('Staff Engineer at Acme')
    const toggle = within(row).getByRole('button', { name: 'Show details' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const details = within(row)
    expect(details.getByText('Remote, over the salary floor, Electron platform work.')).toBeTruthy()
    expect(details.getByText('The posting names Electron, TypeScript and a $180k-$220k band.')).toBeTruthy()
    expect(details.getByText('Kept: Remote and over the floor; the team ships desktop software.')).toBeTruthy()
    expect(details.getByText('Verified: Every claim matches the founding resume.')).toBeTruthy()
    expect(details.getByText('Led with the Electron platform work and the plugin runtime.')).toBeTruthy()
    const resume = within(details.getByRole('region', { name: 'Resume revision 1' }))
    expect(resume.getByRole('heading', { name: 'David Gorden' })).toBeTruthy()
    expect(resume.getByText('ten years').tagName).toBe('STRONG')
    fireEvent.click(resume.getByRole('link', { name: 'plugin runtime' }))
    expect(dm.opened).toEqual(['https://example.com/plugins'])
    fireEvent.click(toggle)
    expect(within(row).queryByRole('region', { name: 'Resume revision 1' })).toBeNull()
  })

  it('renders raw HTML in a resume as literal text: no script or markup element', async () => {
    const hostile = 'Hello <script>alert(1)</script> <img src=x onerror="alert(2)"> <b>bold</b>'
    await showBoard(jobBoardFixture(hostile))
    const row = rowOf('Staff Engineer at Acme')
    fireEvent.click(within(row).getByRole('button', { name: 'Show details' }))
    const resume = within(row).getByRole('region', { name: 'Resume revision 1' })
    expect(resume.textContent).toContain('<script>alert(1)</script>')
    expect(resume.textContent).toContain('<b>bold</b>')
    expect(document.querySelector('script, img, b')).toBeNull()
  })
})

describe('JobBoard details of jobs not yet ready (c2)', () => {
  it('says what is missing: no verdict, no fact check, no resume, or a stored copy that could not be read', async () => {
    const board = jobBoardFixture(null)
    await showBoard(board)
    const candidate = rowOf('Desktop Engineer at Globex')
    fireEvent.click(within(candidate).getByRole('button', { name: 'Show details' }))
    expect(within(candidate).getByText('No verdict yet.')).toBeTruthy()
    expect(within(candidate).getByText('Not checked yet.')).toBeTruthy()
    expect(within(candidate).getByText('No targeted resume yet.')).toBeTruthy()
    const ready = rowOf('Staff Engineer at Acme')
    fireEvent.click(within(ready).getByRole('button', { name: 'Show details' }))
    expect(within(ready).getByText('The stored resume could not be read.')).toBeTruthy()
    const rejected = rowOf('Principal Engineer at Soylent')
    fireEvent.click(within(rejected).getByRole('button', { name: 'Show details' }))
    expect(within(rejected).getByText('Rejected: Onsite five days a week in New York; the charter asks for remote.')).toBeTruthy()
  })

  it('shows a refuted fact check with its findings', async () => {
    await showBoard()
    const refuted = rowOf('Senior Engineer at Initech')
    fireEvent.click(within(refuted).getByRole('button', { name: 'Show details' }))
    expect(within(refuted).getByText('Refuted: Claims Kubernetes leadership the founding resume never mentions.')).toBeTruthy()
    expect(within(refuted).getByRole('heading', { name: 'Initech resume' })).toBeTruthy()
  })
})

describe('JobBoard failed calls', () => {
  it('shows a failed call as an alert, by its message or its text', async () => {
    for (const [failure, message] of [[new Error('The bridge is gone.'), 'The bridge is gone.'], ['offline', 'offline']] as const) {
      cults.jobs = () => Promise.reject(failure)
      render(<JobBoard runId="run_1" jobs={[]} />)
      await settle()
      expect(screen.getByRole('alert').textContent).toBe(message)
      cleanup()
    }
  })

  it('drops a reply that arrives after the board closed', async () => {
    let reply: (value: CommandResult<CultJobBoardEntry[]>) => void = () => undefined
    cults.jobs = () => new Promise((resolve) => {
      reply = resolve
    })
    const view = render(<JobBoard runId="run_1" jobs={[]} />)
    expect(screen.getByRole('status').textContent).toBe('Loading the job board…')
    view.unmount()
    reply({ ok: true, data: jobBoardFixture() })
    await settle()
    expect(document.querySelector('.cult-jobs')).toBeNull()
  })
})

describe('JobBoard refresh and tab label', () => {
  it('loads again when the run’s jobs change, and a read-only board never does', async () => {
    const board = jobBoardFixture()
    const live = await showBoard(board)
    await live.rerender([...board])
    expect(cults.jobsCalls).toEqual(['run_1'])
    await live.rerender(board.slice(1))
    expect(cults.jobsCalls).toEqual(['run_1', 'run_1'])
    cleanup()
    cults.jobsCalls = []
    const past = await showBoard(board, { readOnly: true })
    await past.rerender(board.slice(1))
    expect(cults.jobsCalls).toEqual(['run_1'])
    expect(document.querySelector('[data-slot="past-jobs"]')).toBeTruthy()
  })

  it('labels the Jobs tab with each group’s count, read out as words', () => {
    render(<JobsTabLabel jobs={jobBoardFixture()} />)
    const counts = screen.getByLabelText('1 ready, 4 in progress, 1 rejected, 1 withdrawn')
    expect([...counts.children].map((badge) => [badge.getAttribute('title'), badge.textContent])).toEqual([['Ready', '1'], ['In progress', '4'], ['Rejected', '1'], ['Withdrawn', '1']])
  })
})
