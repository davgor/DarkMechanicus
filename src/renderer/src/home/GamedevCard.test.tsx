// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { GameDetection, GamedevSetting, ProjectView } from '../../../shared/domain/views'
import { FakeDm } from '../__mocks__/fakeDm'
import { folderView } from '../__mocks__/fixtures'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { ToastProvider } from '../app/toasts'
import { projectView, repositoryView } from '../epic/__mocks__/fixtures'
import { GamedevCard } from './GamedevCard'

const folder = folderView({ path: '/games' })
const unity: GameDetection = {
  engine: 'unity', version: '6000.3.2f1', signal: 'ProjectSettings/ProjectVersion.txt', confidence: 'high'
}
let dm: FakeDm

beforeEach(() => {
  dm = new FakeDm()
  dm.gamedevPackVersion = 'v2.0.0'
  window.dm = dm
})
afterEach(cleanup)

function Fixture({ initial }: { initial: ProjectView }): JSX.Element {
  const [project, setProject] = useState(initial)
  return <GamedevCard folder={folder} project={{ status: 'ready', value: project }} onSaved={setProject} />
}

function renderCard(project: ProjectView): void {
  render(
    <ToastProvider scheduler={new ManualScheduler()}>
      <Fixture initial={project} />
    </ToastProvider>
  )
}

function expectSelected(group: HTMLElement, setting: GamedevSetting): void {
  expect(within(group).getByRole('radio', { checked: true }).getAttribute('value')).toBe(setting)
}

it('shows the Unity version, signal, surface and connection, and the pinned pack version', async () => {
  renderCard(projectView({ gamedev: { setting: 'auto', detected: unity, active: true } }))
  expect(screen.getByText('Video game: Unity 6000.3.2f1 (ProjectSettings/ProjectVersion.txt)')).toBeTruthy()
  expect(screen.getByText('Agent surface: Unity CLI')).toBeTruthy()
  expect(screen.getByText('Connection available: Unity CLI')).toBeTruthy()
  expect(await screen.findByText('gamedev skills v2.0.0')).toBeTruthy()
  expectSelected(screen.getByRole('group'), 'auto')
})

it('uses only the stored setting returned by the command for Auto, On and Off', async () => {
  let project = projectView({ gamedev: { setting: 'auto', detected: unity, active: true } })
  dm.handlers.setGamedevSkills = (input) => {
    const { setting } = input as { setting: GamedevSetting }
    project = { ...project, gamedev: { ...project.gamedev, setting, active: setting !== 'off' } }
    return project
  }
  renderCard(project)
  const group = screen.getByRole('group')
  for (const [label, setting] of [['Off', 'off'], ['On', 'on'], ['Auto', 'auto']] as const) {
    fireEvent.click(within(group).getByRole('radio', { name: label }))
    await settle()
    expect(dm.callsOf('setGamedevSkills').at(-1)).toMatchObject({ folder: folder.path, input: { setting } })
    expectSelected(group, setting)
  }
})

it('shows each repository, its surface and confidence, and saves only the selected repository', async () => {
  const detected = (engine: GameDetection['engine'], version: string | null, signal: string, confidence: GameDetection['confidence'] = 'high') =>
    ({ gamedev: { setting: 'auto' as const, detected: { engine, version, signal, confidence }, active: true } })
  const repositories = [
    repositoryView('A', detected('threejs', null, 'three.js dependency', 'low')),
    repositoryView('B', detected('godot', '4.7', 'project.godot')),
    repositoryView('C'),
    repositoryView('D', detected('unreal', '5.8', 'Game.uproject')),
    repositoryView('E', detected('gamemaker', null, 'Game.yyp'))
  ]
  renderCard(projectView({ repositories }))
  const [a, b, c, d, e] = screen.getAllByRole('listitem')
  expect(within(a).getByText('Video game: three.js (three.js dependency)')).toBeTruthy()
  expect(within(a).getByText('Low confidence: three.js dependency; set Off if this is not a game.')).toBeTruthy()
  expect(within(b).getByText('Video game: Godot 4.7 (project.godot)')).toBeTruthy()
  expect(within(b).getByText('Agent surface: godot CLI')).toBeTruthy()
  expect(within(c).getByText('Not detected')).toBeTruthy()
  expect(within(d).getByText('Video game: Unreal 5.8 (Game.uproject)')).toBeTruthy()
  expect(within(d).getByText('Agent surface: Unreal MCP')).toBeTruthy()
  expect(within(e).getByText('No pack skills for this engine.')).toBeTruthy()
  expect(screen.getAllByText(/^Connection available:/)).toEqual([within(d).getByText('Connection available: Unreal MCP')])
  dm.responses.setGamedevSkills = projectView({ repositories: repositories.map((repo) => repo.name === 'B'
    ? { ...repo, gamedev: { ...repo.gamedev, setting: 'off', active: false } }
    : repo) })
  fireEvent.click(within(b).getByRole('radio', { name: 'Off' }))
  await settle()
  expect(dm.callsOf('setGamedevSkills').at(-1)).toMatchObject({ folder: folder.path, input: { repo: 'B', setting: 'off' } })
  expectSelected(a, 'auto')
  expectSelected(b, 'off')
})

it('keeps the stored mode when saving fails and reports the failure', async () => {
  renderCard(projectView())
  dm.failures.setGamedevSkills = { code: 'conflict', message: 'The settings could not be saved.' }
  const group = screen.getByRole('group')
  fireEvent.click(within(group).getByRole('radio', { name: 'On' }))
  await settle()
  expectSelected(group, 'auto')
  expect(screen.getByText('The settings could not be saved.')).toBeTruthy()
})
