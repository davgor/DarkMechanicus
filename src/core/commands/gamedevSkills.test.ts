import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createHarness, type Harness } from '../../test/workspaceHarness'
import { prettyJson } from '../canonical'
import { resolveLayout } from '../repo/layout'
import { dbProjectDir } from '../repo/storageMode'

let harness: Harness
const auto = { setting: 'auto', detected: null, active: false }
const godot = { engine: 'godot', version: '4.7', signal: 'project.godot', confidence: 'high' }

beforeEach(() => {
  harness = createHarness()
})

afterEach(() => {
  harness.cleanup()
})

function projectText(multiRepo = false) {
  const path = multiRepo
    ? join(dbProjectDir(harness.root, harness.homeDir), 'project.json')
    : resolveLayout(harness.root).projectFile
  return readFileSync(path, 'utf8')
}

function putGodot(root: string) {
  writeFileSync(join(root, 'project.godot'), 'config/features=PackedStringArray("4.7", "Forward Plus")\n')
}

async function folder() {
  for (const name of ['alpha', 'beta']) mkdirSync(join(harness.root, name, '.git'), { recursive: true })
  await harness.open('desktop').initializeRepository({ layout: 'multi_repo' })
}

it('overrides Auto in a single repository and removes the key when restored', async () => {
  const planner = harness.open('planner')
  const reader = harness.open('reader')
  expect((await planner.getCapabilities()).capabilities).toContain('project.gamedev')
  expect((await reader.getCapabilities()).capabilities).not.toContain('project.gamedev')
  await harness.open('desktop').initializeRepository({ name: 'single' })
  const original = projectText()
  expect((await reader.getProject()).gamedev).toEqual(auto)

  expect((await planner.setGamedevSkills({ setting: 'on' })).gamedev).toEqual({ setting: 'on', detected: null, active: true })
  expect(projectText()).toBe(prettyJson({ ...JSON.parse(original), gamedevSkills: 'on' }))
  putGodot(harness.root)
  expect((await reader.getProject()).gamedev).toEqual({ setting: 'on', detected: godot, active: true })
  expect((await planner.setGamedevSkills({ setting: 'off' })).gamedev).toEqual({ setting: 'off', detected: godot, active: false })
  expect(projectText()).toBe(prettyJson({ ...JSON.parse(original), gamedevSkills: 'off' }))
  expect((await planner.setGamedevSkills({ setting: 'auto' })).gamedev).toEqual({ setting: 'auto', detected: godot, active: true })
  expect(projectText()).toBe(original)
  rmSync(join(harness.root, 'project.godot'))
  expect((await reader.getProject()).gamedev).toEqual(auto)

  const changed = (await planner.listEvents({})).events.filter((event) => event.kind === 'project.gamedev_skills_set')
  expect(changed.map((event) => event.payload)).toEqual([{ setting: 'on' }, { setting: 'off' }, { setting: 'auto' }])
})

it('isolates detection and override by repository, with no folder-level detection', async () => {
  await folder()
  const original = projectText(true)
  const desktop = harness.open('desktop')
  const reader = harness.open('reader')
  putGodot(join(harness.root, 'alpha'))
  expect((await reader.getProject()).gamedev).toEqual(auto)
  expect((await reader.getProject()).repositories?.map(({ gamedev }) => gamedev)).toEqual([{ setting: 'auto', detected: godot, active: true }, auto])
  await desktop.setGamedevSkills({ setting: 'on', repo: 'beta' })
  const view = await desktop.setGamedevSkills({ setting: 'off', repo: 'alpha' })
  expect(view.repositories?.map(({ gamedev }) => gamedev)).toEqual([
    { setting: 'off', detected: godot, active: false },
    { setting: 'on', detected: null, active: true }
  ])
  expect(projectText(true)).toBe(prettyJson({ ...JSON.parse(original), repositories: [{ name: 'alpha', gamedevSkills: 'off' }, { name: 'beta', gamedevSkills: 'on' }] }))
  const restored = await desktop.setGamedevSkills({ setting: 'auto', repo: 'alpha' })
  expect(restored.repositories?.map(({ gamedev }) => gamedev.setting)).toEqual(['auto', 'on'])
  const rescanned = await desktop.rescanRepositories()
  expect(rescanned).toEqual(restored.repositories)
  await desktop.setGamedevSkills({ setting: 'auto', repo: 'beta' })
  expect(projectText(true)).toBe(original)
})

it('refuses unknown or absent repo names for folders and a worker without the capability', async () => {
  await folder()
  const original = projectText(true)
  const planner = harness.open('planner')
  await expect(planner.setGamedevSkills({ setting: 'off' })).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(planner.setGamedevSkills({ setting: 'off', repo: 'unknown' })).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(harness.open('worker').setGamedevSkills({ setting: 'off', repo: 'alpha' })).rejects.toMatchObject({ code: 'unauthorized' })
  expect(projectText(true)).toBe(original)
})

it('refuses a named repo in a single-repository project', async () => {
  await harness.open('desktop').initializeRepository({ name: 'single' })
  await expect(harness.open('planner').setGamedevSkills({ setting: 'on', repo: 'alpha' })).rejects.toMatchObject({ code: 'invalid_input' })
})

it('keeps the override when a child goes missing and resumes detection when it returns', async () => {
  await folder()
  const planner = harness.open('planner')
  const reader = harness.open('reader')
  const context = reader.ctx()
  const root = join(harness.root, 'alpha')
  putGodot(root)
  await planner.setGamedevSkills({ setting: 'on', repo: 'alpha' })
  expect(context.gamedev('alpha')).toEqual({ setting: 'on', detected: godot, active: true })
  expect(context.gamedev('unknown')).toEqual(auto)
  expect(context.gamedev(null)).toEqual(auto)

  rmSync(root, { recursive: true })
  await planner.rescanRepositories()
  const missing = { setting: 'on', detected: null, active: true }
  expect((await reader.getProject()).repositories).toEqual([
    { name: 'alpha', missing: true, gamedev: missing },
    { name: 'beta', missing: false, gamedev: auto }
  ])
  expect(context.gamedev('alpha')).toEqual(missing)

  mkdirSync(join(root, '.git'), { recursive: true })
  putGodot(root)
  await planner.rescanRepositories()
  expect(context.gamedev('alpha')).toEqual({ setting: 'on', detected: godot, active: true })
})

it('refuses a read or write after the active project record is removed', async () => {
  await harness.open('desktop').initializeRepository({ name: 'single' })
  const planner = harness.open('planner')
  const context = planner.ctx()
  const { projectFile } = resolveLayout(harness.root)
  await planner.setGamedevSkills({ setting: 'on' })
  expect(context.gamedev(null)).toEqual({ setting: 'on', detected: null, active: true })

  rmSync(projectFile)
  await expect(planner.getProject()).rejects.toMatchObject({ code: 'not_initialized' })
  await expect(planner.setGamedevSkills({ setting: 'off' })).rejects.toMatchObject({ code: 'not_initialized' })
  await expect(planner.rescanRepositories()).rejects.toMatchObject({ code: 'not_initialized' })
  expect(context.gamedev(null)).toEqual(auto)
  expect(context.gamedev('unknown')).toEqual(auto)
  const { events } = await planner.listEvents({})
  expect(events.filter((event) => event.kind === 'project.gamedev_skills_set').map((event) => event.payload)).toEqual([
    { setting: 'on' }
  ])
})
