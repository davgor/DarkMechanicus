import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { detectGameEngine } from '../../core/repo/gameDetection'
import { nodeFs } from '../../core/repo/nodeFs'
import { isGamedevActive } from '../../shared/domain/gamedev'
import type { GamedevSetting, ProjectView } from '../../shared/domain/views'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { createChatGamedevGuidance } from '../gamedev/chatGamedevGuidance'
import { CUSTOM_AGENT, claudeSessionFile, eventually, gate, settle, startTerminal, terminalRig, type TerminalRig } from './__mocks__/terminalSessionsRig'
import * as terminalFiles from './terminalFiles'

const SECTION = '## Video game project'
const CUSTOM_WITH_INSTRUCTIONS = { ...CUSTOM_AGENT, args: ['--prompt-file', '{instructions}'] }
const kinds = ['claude', 'codex', 'cursor', 'omp', 'autonomous', 'custom'] as const
let rig: TerminalRig
let setting: GamedevSetting
let pack: string
let router: string
const warn = vi.fn()
const gamedevFor = vi.fn<(folder: string) => Promise<string | undefined>>()
const getProject = vi.fn(async (folder: string): Promise<Pick<ProjectView, 'gamedev' | 'repositories'>> => {
  const detected = detectGameEngine(nodeFs, folder)
  return { gamedev: { setting, detected, active: isGamedevActive(setting, detected) }, repositories: null }
})

beforeEach(() => {
  setting = 'auto'
  warn.mockClear()
  getProject.mockClear()
  rig = terminalRig({
    agents: kinds.map(kind => kind === 'custom' ? CUSTOM_WITH_INSTRUCTIONS : builtInAgent(kind)),
    deps: ({ root }) => {
      pack = join(root, 'pack')
      router = join(pack, 'router', 'SKILL.md')
      gamedevFor.mockReset().mockImplementation(createChatGamedevGuidance({ packRoot: pack, getProject, warn }))
      return { gamedevFor }
    }
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  rig.cleanup()
})

function unity() {
  mkdirSync(join(rig.repo, 'Assets'))
  mkdirSync(join(rig.repo, 'ProjectSettings'))
  writeFileSync(join(rig.repo, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.2f1\n')
}

function installPack() {
  mkdirSync(join(pack, 'router'), { recursive: true })
  writeFileSync(router, '# Fixture router\n')
}

function instructions(id: string) {
  return readFileSync(terminalFiles.terminalFilePaths(rig.userData, id, 'darwin').instructions, 'utf8')
}

it.each(kinds)('writes one Unity guidance section in a %s terminal chat', async (kind) => {
  unity()
  installPack()
  const chat = rig.newChat(kind === 'custom' ? CUSTOM_AGENT.id : kind)
  const { pty } = await startTerminal(rig, chat)
  const text = instructions(chat.id)

  expect(text.match(/^## Video game project$/gm)).toHaveLength(1)
  expect(text).toContain('Unity 6000.3.2f1')
  expect(text).toContain('Official agent surface: Unity CLI')
  expect(text).toContain(router)
  if (kind === 'autonomous') expect(pty.spec.args).toContain(text)
  if (kind === 'custom' || kind === 'claude' || kind === 'omp') {
    expect(pty.spec.args).toContain(terminalFiles.terminalFilePaths(rig.userData, chat.id, 'darwin').instructions)
  }
  if (kind === 'codex' || kind === 'cursor') {
    pty.emitData('\x1b[?2004hready')
    await settle()
    rig.clock.advance(1_000)
    rig.clock.advance(500)
    expect(pty.written).toEqual([`\x1b[200~${text.replaceAll('\n', '\r')}\x1b[201~`, '\r'])
  }
  expect(getProject.mock.calls).toEqual([[rig.repo]])
  expect(warn).not.toHaveBeenCalled()
})

it('rewrites the instructions from the current Off override when actually resuming a Claude session', async () => {
  unity()
  installPack()
  const chat = rig.newChat()
  const { pty } = await startTerminal(rig, chat)
  expect(instructions(chat.id)).toContain(SECTION)
  claudeSessionFile(rig, rig.store.getChat(chat)!.sessionId!, true)
  pty.exit()
  await eventually(() => !rig.sessions.isLive(chat), 'the first terminal retires')

  setting = 'off'
  const resumed = await startTerminal(rig, chat)
  expect(resumed.pty.spec.args).toContain('--resume')
  expect(instructions(chat.id)).not.toContain(SECTION)
  expect(getProject.mock.calls).toEqual([[rig.repo], [rig.repo]])
})

it('does not let a cancelled lookup overwrite a replacement terminal’s current instructions', async () => {
  unity()
  installPack()
  const chat = rig.newChat()
  const writer = vi.spyOn(terminalFiles, 'writeTerminalFiles')
  const reading = gate<void>(), original = gate<Pick<ProjectView, 'gamedev' | 'repositories'>>()
  getProject.mockImplementationOnce(() => { reading.open(); return original.promise })
  const starting = rig.sessions.start(chat, { kickoff: 'Cancelled startup' })
  await reading.promise
  const lateGuidance = gamedevFor.mock.results[0].value
  await rig.sessions.endAgent(chat.agent)
  expect(await starting).toMatchObject({ state: 'failed' })
  expect(rig.grantsAsked).toBe(0)
  expect(rig.host.spawns).toEqual([])
  expect(writer).not.toHaveBeenCalled()

  setting = 'off'
  const replacement = await startTerminal(rig, chat)
  const current = instructions(chat.id)
  original.open({ gamedev: { setting: 'auto', detected: detectGameEngine(nodeFs, rig.repo), active: true }, repositories: null })
  expect(await lateGuidance).toContain(SECTION)
  // Drain the cancelled start's promise continuations before checking the writer.
  await nextTurn()
  expect(writer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatId: chat.id, gamedev: undefined }))
  expect(current).not.toContain(SECTION)
  expect(instructions(chat.id)).toBe(current)
  expect(rig.grantsAsked).toBe(1)
  expect(rig.host.spawns).toHaveLength(1)
  expect(replacement.pty.spec.args).not.toContain('Cancelled startup')
  replacement.pty.exit()
  await rig.sessions.dispose()
  expect(rig.revoked).toEqual(['gr_1'])
})

it('omits guidance for a non-game folder and a project-less chat even when its reached folder has an active game', async () => {
  installPack()
  const nonGame = rig.newChat()
  await startTerminal(rig, nonGame)
  expect(instructions(nonGame.id)).not.toContain(SECTION)

  unity()
  const projectless = rig.newProjectless()
  await startTerminal(rig, projectless)
  expect(instructions(projectless.id)).not.toContain(SECTION)
  expect(getProject.mock.calls).toEqual([[rig.repo]])
})

it('warns once when the pack is missing, still starts chats, and picks up a pack installed afterward', async () => {
  unity()
  for (const chat of [rig.newChat(), rig.newChat()]) {
    await startTerminal(rig, chat)
    expect(instructions(chat.id)).not.toContain(SECTION)
  }
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(pack))

  installPack()
  const chat = rig.newChat()
  await startTerminal(rig, chat)
  expect(instructions(chat.id)).toContain(router)
})

it('uses the active present repositories in a folder of repositories, not the folder default', async () => {
  installPack()
  const unity = { engine: 'unity', version: '6000.3.2f1', confidence: 'high', signal: 'ProjectSettings/ProjectVersion.txt' } as const
  const enabled = { setting: 'auto', active: true, detected: unity } as const
  getProject.mockResolvedValueOnce({
    gamedev: { setting: 'off', detected: null, active: false },
    repositories: [
      { name: 'active-game', missing: false, gamedev: enabled },
      { name: 'missing-game', missing: true, gamedev: enabled },
      { name: 'disabled-game', missing: false, gamedev: { ...enabled, setting: 'off', active: false } }
    ]
  })
  const chat = rig.newChat()
  await startTerminal(rig, chat)
  const text = instructions(chat.id)
  expect(text).toContain('Repository `active-game`')
  expect(text).not.toMatch(/missing-game|disabled-game/)
  expect(text.match(/^## Video game project$/gm)).toHaveLength(1)
})

it.each([new Error('Project is not initialized'), 'Project is not initialized'])('still starts when the workspace lookup rejects with %s', async (error) => {
  getProject.mockRejectedValueOnce(error)
  const chat = rig.newChat()
  await startTerminal(rig, chat)
  expect(instructions(chat.id)).not.toContain(SECTION)
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Project is not initialized'))
})
