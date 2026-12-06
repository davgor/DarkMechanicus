// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { chatRecord } from '../__mocks__/fixtures'
import { ChatHeader } from './ChatHeader'

afterEach(() => cleanup())

const chat = chatRecord({ id: 'c', title: 'Fix the build', agent: 'claude' })
const header = (terminalTitle?: string): JSX.Element => <ChatHeader chat={chat} agentName="Claude Code" fact="Running" terminalTitle={terminalTitle} />

describe('ChatHeader terminal title', () => {
  it('renders the terminal title beside the chat title, not instead of it', () => {
    render(header('Skitarii · work'))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Fix the build')
    const line = screen.getByTestId('chat-terminal-title')
    expect(line.textContent).toBe('Skitarii · work')
    expect(line.closest('header')).toBe(screen.getByRole('banner'))
    expect(screen.getByRole('heading', { level: 1 }).contains(line)).toBe(false)
  })

  it.each([undefined, ''])('renders no title line for %j', (title) => {
    render(header(title))
    expect(screen.queryByTestId('chat-terminal-title')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Fix the build')
  })
})

describe('ChatHeader GUI switch', () => {
  const target = { folder: '/home/u/code/alpha', agentKind: 'claude' as const }
  const forgeSetup = { intentId: '00000000-0000-4000-8000-000000000001', mode: 'onboarding' as const, stepId: '00000000-0000-4000-8000-000000000002' }
  const gui = (): HTMLElement | null => screen.queryByRole('button', { name: 'GUI' })

  it.each([
    ['Forge setup', chatRecord({ id: 'f', title: 'Set up', forgeSetup })],
    ['Forge World merge resolver', chatRecord({ id: 'm', title: 'Resolve Forge World merge', forgeResolver: '/home/u/code/world' })]
  ])('renders no GUI switch for a %s chat', (_kind, terminalOnly) => {
    render(<ChatHeader chat={terminalOnly} agentName="Claude Code" fact="Running" surfaceTarget={target} />)
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(gui()).toBeNull()
  })

  it('keeps the GUI switch for a chat that can switch', () => {
    render(<ChatHeader chat={chat} agentName="Claude Code" fact="Running" surfaceTarget={target} />)
    expect(gui()).not.toBeNull()
  })

  it.each(['claude', 'omp'] as const)('offers the GUI switch for a %s tooling repair (Techmarine) chat', (agentKind) => {
    render(<ChatHeader chat={chatRecord({ id: 'r', title: 'Techmarine: get_ticket', role: 'orchestrator', agent: agentKind, repairIncidentId: 'ti_1' })}
      agentName="Agent" fact="Running" surfaceTarget={{ ...target, agentKind }} />)
    expect(gui()).not.toBeNull()
  })

  it('renders no GUI switch for a tooling repair chat whose agent has no GUI protocol', () => {
    render(<ChatHeader chat={chatRecord({ id: 'r', title: 'Repair', agent: 'codex', repairIncidentId: 'ti_1' })}
      agentName="Codex" fact="Running" surfaceTarget={{ ...target, agentKind: 'codex' }} />)
    expect(gui()).toBeNull()
  })
})

describe('ChatHeader role chip', () => {
  const chip = (): HTMLElement => screen.getByRole('list', { name: 'Chat details' }).querySelector<HTMLElement>('.chat-chip')!

  it('shows the studio’s Artis portrait and never labels it as a generic planner or repair chat', () => {
    render(<ChatHeader chat={chatRecord({ id: 'studio', title: 'Brass lantern', role: 'artist' })} agentName="Claude Code" fact="Running" />)
    expect(chip().textContent).toBe('Artis')
    expect(chip().dataset.role).toBe('Artis')
    expect(within(chip()).getByRole('img', { name: /^Artis: .*wireframe sphere/ })).toBeTruthy()
  })

  it('reads Techmarine, with its icon and role colour hook, for a tooling repair chat', () => {
    render(<ChatHeader chat={chatRecord({ id: 'r', title: 'Techmarine: get_ticket', role: 'orchestrator', repairIncidentId: 'ti_1' })} agentName="Skitarii" fact="Running" />)
    expect(chip().textContent).toBe('Techmarine')
    expect(chip().dataset.role).toBe('Techmarine')
    expect(chip().querySelector('svg.role-art')?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByText('Orchestrator')).toBeNull()
  })

  it.each([
    ['orchestrator', 'run-1', 'Orchestrator'],
    ['orchestrator', undefined, 'Orchestrator'],
    ['planner', undefined, 'Planner'],
    ['worker', undefined, 'Worker'],
    ['reviewer', undefined, 'Reviewer']
  ] as const)('keeps the %s role label without a studio or repair portrait (run %s)', (role, runId, label) => {
    render(<ChatHeader chat={chatRecord({ id: 'o', role, ...(runId === undefined ? {} : { runId }) })} agentName="Skitarii" fact="Running" />)
    expect(chip().textContent).toBe(label)
    expect(chip().dataset.role).toBeUndefined()
    expect(chip().querySelector('svg')).toBeNull()
  })
})
