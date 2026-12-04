import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFS from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openWorkspace, type Workspace } from '../core/workspace'
import { createHarness, TEST_STORAGE } from '../test/workspaceHarness'

const stdin = vi.hoisted(() => ({ text: undefined as string | undefined }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFS>()
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) =>
      args[0] === 0 && stdin.text !== undefined ? stdin.text : fs.readFileSync(...args)
  }
})

/** What the real process saw while `main` ran as the `cli.js` entry point. */
interface EntryRun {
  stdout: string
  stderr: string
  exits: (number | string | null | undefined)[]
}

const savedArgv = process.argv

afterEach(() => {
  process.argv = savedArgv
  stdin.text = undefined
  vi.restoreAllMocks()
})

/** Loads `main` fresh as though Node had started `out/main/cli.js` with `args`, and waits for its exit. */
async function runAsEntry(args: string[], script = join('/install', 'out', 'main', 'cli.js')): Promise<EntryRun> {
  const run: EntryRun = { stdout: '', stderr: '', exits: [] }
  let finished: () => void = () => undefined
  // Promise.withResolvers is outside the TypeScript lib this repo targets.
  const exited = new Promise<void>((resolve) => {
    finished = resolve
  })
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    run.stdout += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    run.stderr += String(chunk)
    return true
  })
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    run.exits.push(code)
    finished()
    return undefined as never
  })
  process.argv = [process.execPath, script, ...args]
  vi.resetModules()
  // The entry check runs at module load, so the module must be loaded again after argv is set.
  await import('./main')
  await exited
  return run
}

describe('dm as the cli.js entry point', () => {
  it('runs with the process arguments and prints to the real stdout', async () => {
    const run = await runAsEntry(['--help'])
    expect(run.stdout).toContain('Usage: dm')
    expect(run.exits).toEqual([0])
  })

  it('writes refusals to the real stderr', async () => {
    const run = await runAsEntry(['--describe', 'frobnicate'])
    expect(run.stderr).toBe('dm: unknown command "frobnicate". Use --list to see them all.\n')
    expect(run.exits).toEqual([2])
  })

  it('reads the token file from disk and opens the named repository', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dm-cli-entry-'))
    try {
      const tokenFile = join(dir, 'token')
      writeFileSync(tokenFile, 'dmg_not_a_real_grant\n')
      const run = await runAsEntry(['--repo', join(dir, 'missing-repo'), '--token-file', tokenFile, 'call', 'list_epics'])
      expect(JSON.parse(run.stdout)).toMatchObject({ ok: false })
      expect(run.exits).toEqual([1])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('dm in the packaged layout', () => {
  it('claims a real card with the router outside the packaged script', async () => {
    const h = createHarness()
    let desktop: Workspace | undefined
    try {
      vi.stubEnv('DARKMECHANICUS_HOME', h.homeDir)
      // Issue the grant against the wall clock the real CLI will use to check its expiry.
      desktop = openWorkspace({
        repoRoot: h.root, role: 'desktop', label: 'Fixture desktop', transport: 'in_process', mode: 'db', homeDir: h.homeDir, ...TEST_STORAGE
      })
      await desktop.initializeRepository({ name: 'Packaged Godot fixture' })
      writeFileSync(join(h.root, 'project.godot'), 'config/features=PackedStringArray("4.7", "Forward Plus")\n')
      const card = await desktop.createKanbanCard({ title: 'Package a Godot export' })
      await desktop.playKanbanCard({ cardId: card.id })
      const grant = await desktop.issueGrant({ role: 'orchestrator', label: 'Packaged CLI fixture' })
      const tokenFile = join(h.homeDir, 'token')
      stdin.text = `\uFEFF${JSON.stringify({ cardId: card.id })}`
      writeFileSync(tokenFile, `${grant.token}\n`)
      const resources = join(h.homeDir, 'Resources')
      const script = join(resources, 'app.asar', 'out', 'main', 'cli.js')
      const run = await runAsEntry(['--repo', h.root, '--token-file', tokenFile, 'call', 'claim_kanban_card', '-'], script)
      expect(run.exits, run.stdout || run.stderr).toEqual([0])
      expect(run.stderr).toBe('')
      const claim = JSON.parse(run.stdout)
      expect(claim).toMatchObject({ ok: true, data: { cardId: card.id } })
      expect(claim.data.gamedev.instructions).toContain('Official agent surface: godot CLI')
      expect(claim.data.gamedev.instructions).toContain(join(resources, 'gamedev-skills', 'router', 'SKILL.md'))
      expect((await desktop.getKanbanCard({ cardId: card.id })).openAttempt).toEqual({ number: 1, state: 'claimed' })
    } finally {
      vi.unstubAllEnvs()
      desktop?.close()
      h.cleanup()
    }
  })
})
