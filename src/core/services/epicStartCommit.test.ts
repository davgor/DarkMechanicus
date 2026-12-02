/**
 * `set_epic_branch` checks the start commit in the repository increment verification asks (DM-1179): a start commit git
 * does not have is refused, a short one is stored in full, and one a run already recorded can be corrected mid-run.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { EpicBranch, PlanBundle } from '../../shared/domain/bundle'
import type { RunState } from '../../shared/domain/status'
import { captureError } from '../../test/authoring'
import { makeBundle, tid } from '../../test/bundles'
import { seedAttempt, seedRun, type SeededRun } from '../../test/checkpointSeed'
import { lastEventPayload } from '../../test/execution'
import { createGitRepo, type GitRepo } from '../../test/gitRepo'
import { createStubGit } from '../../test/repoEnv'
import { createTestCtx, type TestCtx } from '../../test/testContext'
import { createGitAdapter } from '../repo/git'
import { getEpic, setEpicBranch } from './epics'
import { incrementContextOf } from './increments'
import { verifyIncrement } from './incrementVerify'

const EPIC = 'epic/x'
/** The incident's recorded start commit: valid hex that names no commit in the repository. */
const UNKNOWN = 'ab3390114'
const NOW = '2026-03-01T10:00:00.000Z'

/** Sprint 1 = {DM-1, DM-2}; DM-2 is the acceptance node. */
function plan(): PlanBundle {
  const bundle = makeBundle([[1, 2]])
  bundle.tickets = bundle.tickets.map((ticket) => (ticket.id === tid(2) ? { ...ticket, kind: 'acceptance' as const } : ticket))
  return bundle
}

let repos: GitRepo[] = []
afterEach(() => {
  for (const repo of repos) repo.cleanup()
  repos = []
})

/** A repository whose epic branch starts at `start` and has one squashed sprint commit after it. */
function sceneRepo(): { repo: GitRepo; start: string; squashed: string } {
  const repo = createGitRepo()
  repos.push(repo)
  const start = repo.commit('history')
  repo.branch(EPIC)
  repo.branch('w1')
  repo.commit('work')
  repo.switchTo(EPIC)
  return { repo, start, squashed: repo.squash('w1', 'sprint 1') }
}

function singleCtx(repo: GitRepo): TestCtx {
  return createTestCtx({ gitFor: () => createGitAdapter(repo.root) })
}

function branch(startCommit: string | null, patch: Partial<EpicBranch> = {}): EpicBranch {
  return { repository: null, name: EPIC, startCommit, ...patch }
}

function storedBranch(ctx: TestCtx, epicId: string): EpicBranch | null {
  return JSON.parse(ctx.db.get<{ branch_json: string }>('SELECT branch_json FROM epics WHERE id = ?', epicId)?.branch_json ?? 'null')
}

/** The `After the base commit` check of the acceptance node's increment `commit`, verified in `git` (in `repo` of a folder). */
async function baseCheck(ctx: TestCtx, node: string, named: { git: GitRepo; commit: string; repo?: string }) {
  const context = incrementContextOf(ctx, node, named.repo ?? null)
  if (context === null) throw new Error('not an acceptance node')
  const verdict = await verifyIncrement(createGitAdapter(named.git.root), context, { branch: EPIC, commit: named.commit }, NOW)
  return verdict.checks.find((check) => check.name === 'After the base commit')
}

function runOf(ctx: TestCtx, state: RunState, start: string): SeededRun {
  return seedRun(ctx, { bundle: plan(), state, branch: branch(start) })
}

describe('set_epic_branch checks the start commit before storing it', () => {
  it('refuses a hex start commit that names no commit in the repository, storing nothing', () => {
    const { repo } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = seedRun(ctx, { bundle: plan(), state: 'completed' })
    const error = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(UNKNOWN) }))
    expect(error).toMatchObject({ code: 'start_commit_not_found', details: { startCommit: UNKNOWN, repository: null } })
    expect(storedBranch(ctx, run.epicId)).toBeNull()
  })

  it('refuses a hex prefix that names a tree, not a commit', () => {
    const { repo } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = seedRun(ctx, { bundle: plan(), state: 'completed' })
    const tree = repo.git('rev-parse', `${EPIC}^{tree}`).slice(0, 9)
    expect(captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(tree) })).code).toBe('start_commit_not_found')
  })

  it('stores the full commit id for a valid short prefix, and says git verified it', () => {
    const { repo, start } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = seedRun(ctx, { bundle: plan(), state: 'completed' })
    expect(setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start.slice(0, 7)) }).branch).toEqual(branch(start))
    expect(lastEventPayload(ctx, 'epic.branch_set')).toEqual({ branch: branch(start), startCommitVerified: true })
  })

  it('keeps the start commit as given, marked unverified, when git cannot be asked', () => {
    const failing = createTestCtx({ gitFor: () => createStubGit() })
    const run = seedRun(failing, { bundle: plan(), state: 'completed' })
    expect(setEpicBranch(failing, { epicId: run.epicId, branch: branch(UNKNOWN) }).branch).toEqual(branch(UNKNOWN))
    expect(lastEventPayload(failing, 'epic.branch_set')).toEqual({ branch: branch(UNKNOWN), startCommitVerified: false })
    const unmapped = createTestCtx()
    const other = seedRun(unmapped, { bundle: plan(), state: 'completed' })
    expect(setEpicBranch(unmapped, { epicId: other.epicId, branch: branch(UNKNOWN) }).branch).toEqual(branch(UNKNOWN))
  })
})

describe('set_epic_branch corrects an unresolvable start commit while a run is active (DM-1179)', () => {
  it('lets a paused run correct the start commit, and the acceptance node then passes After the base commit', async () => {
    const { repo, start, squashed } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = runOf(ctx, 'paused', UNKNOWN)
    const node = seedAttempt(ctx, run, { ticket: 2, state: 'running' })
    expect(await baseCheck(ctx, node, { git: repo, commit: squashed })).toMatchObject({
      status: 'failed',
      detail: "The epic's start commit ab33901 was not found in the repository."
    })
    const view = setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start.slice(0, 9)) })
    expect(view.branch).toEqual(branch(start))
    expect(lastEventPayload(ctx, 'epic.branch_set')).toEqual({ branch: branch(start), startCommitVerified: true, correctedStartCommit: UNKNOWN })
    expect(await baseCheck(ctx, node, { git: repo, commit: squashed })).toMatchObject({ status: 'passed' })
    // Repeating the correction is the existing same-binding no-op.
    const events = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM events')?.n
    expect(setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start) }).revision).toBe(view.revision)
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM events')?.n).toBe(events)
  })

  it.each(['queued', 'running', 'awaiting_checkpoint'] as const)('corrects it during a %s run too', (state) => {
    const { repo, start } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = runOf(ctx, state, UNKNOWN)
    expect(setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start) }).branch).toEqual(branch(start))
  })

  it('refuses a different branch name, a different repository, or a recorded start commit that resolves', () => {
    const { repo, start, squashed } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = runOf(ctx, 'paused', UNKNOWN)
    const renamed = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start, { name: 'epic/other' }) }))
    expect(renamed).toMatchObject({ code: 'active_run_exists', details: { runId: run.runId } })
    const moved = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start, { repository: 'elsewhere' }) }))
    expect(moved.code).toBe('active_run_exists')
    expect(storedBranch(ctx, run.epicId)).toEqual(branch(UNKNOWN))
    const resolvable = runOf(ctx, 'paused', start)
    expect(captureError(() => setEpicBranch(ctx, { epicId: resolvable.epicId, branch: branch(squashed) })).code).toBe('active_run_exists')
    expect(storedBranch(ctx, resolvable.epicId)).toEqual(branch(start))
  })

  it('refuses the correction when git cannot confirm the new start commit', () => {
    const ctx = createTestCtx({ gitFor: () => createStubGit() })
    const run = runOf(ctx, 'paused', UNKNOWN)
    expect(captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch('c'.repeat(40)) })).code).toBe('active_run_exists')
  })

  it('refuses a correction to a start commit the repository does not have either', () => {
    const { repo } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = runOf(ctx, 'paused', UNKNOWN)
    expect(captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch('deadbeef') })).code).toBe('start_commit_not_found')
  })
})

describe('set_epic_branch mid-run: normalizing a short start commit, and stale revisions', () => {
  it('treats an identical repeat of a short recorded start commit as a no-op mid-run', () => {
    const { repo, start } = sceneRepo()
    const ctx = singleCtx(repo)
    const short = start.slice(0, 7)
    const run = runOf(ctx, 'paused', short)
    const revision = getEpic(ctx, { epicId: run.epicId }).revision
    expect(setEpicBranch(ctx, { epicId: run.epicId, branch: branch(short) })).toMatchObject({ branch: branch(short), revision })
  })

  it('stores the full id of a short recorded start commit mid-run when given that same commit', () => {
    const { repo, start, squashed } = sceneRepo()
    const ctx = singleCtx(repo)
    const short = start.slice(0, 7)
    const run = runOf(ctx, 'paused', short)
    expect(setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start) }).branch).toEqual(branch(start))
    expect(storedBranch(ctx, run.epicId)).toEqual(branch(start))
    expect(lastEventPayload(ctx, 'epic.branch_set')).toEqual({ branch: branch(start), startCommitVerified: true, correctedStartCommit: short })
    // Normalizing is not moving: a short id of another commit is still refused.
    expect(captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(squashed.slice(0, 7)) })).code).toBe('active_run_exists')
  })

  it('refuses a move through a ref named like the short recorded start commit, leaving it unchanged', () => {
    const { repo, start, squashed } = sceneRepo()
    const ctx = singleCtx(repo)
    const short = start.slice(0, 9)
    // git prefers a ref over an abbreviated object id, so the recorded short id now resolves to another commit.
    repo.git('tag', short, squashed)
    const run = runOf(ctx, 'paused', short)
    expect(captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(squashed) })).code).toBe('active_run_exists')
    expect(storedBranch(ctx, run.epicId)).toEqual(branch(short))
  })

  it('refuses a correction made against a stale epic revision with conflict', () => {
    const { repo, start } = sceneRepo()
    const ctx = singleCtx(repo)
    const run = runOf(ctx, 'paused', UNKNOWN)
    const current = getEpic(ctx, { epicId: run.epicId }).revision
    const stale = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start), expectedRevision: current - 1 }))
    expect(stale).toMatchObject({ code: 'conflict', details: { currentRevision: current } })
    expect(storedBranch(ctx, run.epicId)).toEqual(branch(UNKNOWN))
  })
})

/** A folder with repository alpha whose bound epic branch recorded `start`; the run is paused. */
function folder(start: string) {
  const scene = sceneRepo()
  const ctx = createTestCtx({
    repositories: ['alpha'],
    gitFor: (repo) => {
      if (repo !== 'alpha') throw new Error(`No repository ${String(repo)}`)
      return createGitAdapter(scene.repo.root)
    }
  })
  const own = branch(null)
  const run = seedRun(ctx, { bundle: plan(), state: 'paused', branch: own })
  ctx.db.run('UPDATE epics SET repository_branches_json = ? WHERE id = ?', JSON.stringify([branch(start, { repository: 'alpha' })]), run.epicId)
  return { ...scene, ctx, run, own }
}

function alphaBinding(ctx: TestCtx, epicId: string): EpicBranch | undefined {
  return getEpic(ctx, { epicId }).repositoryBranches?.find((entry) => entry.repository === 'alpha')
}

describe('set_epic_branch in a folder of repositories', () => {
  it("checks the start commit in the named repository and refuses one it does not have", () => {
    const { ctx, run } = folder(UNKNOWN)
    const error = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch('deadbeef', { repository: 'alpha' }) }))
    expect(error).toMatchObject({ code: 'start_commit_not_found', details: { repository: 'alpha' } })
  })

  it("corrects a repository's unresolvable start commit mid-run, and that repository's increment then passes", async () => {
    const { ctx, run, own, repo, start, squashed } = folder(UNKNOWN)
    const node = seedAttempt(ctx, run, { ticket: 2, state: 'running' })
    expect((await baseCheck(ctx, node, { git: repo, commit: squashed, repo: 'alpha' }))?.status).toBe('failed')
    setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start.slice(0, 8), { repository: 'alpha' }) })
    expect(alphaBinding(ctx, run.epicId)).toEqual(branch(start, { repository: 'alpha' }))
    expect(storedBranch(ctx, run.epicId)).toEqual(own)
    expect(lastEventPayload(ctx, 'epic.branch_set')).toEqual({
      repositoryBranches: [branch(start, { repository: 'alpha' })],
      startCommitVerified: true,
      correctedStartCommit: UNKNOWN
    })
    expect((await baseCheck(ctx, node, { git: repo, commit: squashed, repo: 'alpha' }))?.status).toBe('passed')
  })
})

describe("set_epic_branch in a folder of repositories: bindings keep the epic's branch name", () => {
  it("refuses to move a repository's resolvable start commit mid-run, and a binding naming another branch than the epic's", () => {
    const { ctx, run, start, squashed } = folder('0'.repeat(7))
    ctx.db.run('UPDATE epics SET repository_branches_json = ? WHERE id = ?', JSON.stringify([branch(start, { repository: 'alpha' })]), run.epicId)
    expect(captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(squashed, { repository: 'alpha' }) })).code).toBe('active_run_exists')
    const renamed = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start, { repository: 'alpha', name: 'epic/y' }) }))
    expect(renamed).toMatchObject({ code: 'invalid_input', details: { repository: 'alpha', branch: EPIC } })
    expect(alphaBinding(ctx, run.epicId)).toEqual(branch(start, { repository: 'alpha' }))
  })

  it("realigns a stale repository binding to the epic's own branch, and accepts keeping the entry's current name", () => {
    const { ctx, run, start, squashed } = folder('0'.repeat(7))
    const stale = branch(start, { repository: 'alpha', name: 'epic/old' })
    ctx.db.run('UPDATE epics SET repository_branches_json = ? WHERE id = ?', JSON.stringify([stale]), run.epicId)
    ctx.db.run("UPDATE runs SET state = 'canceled' WHERE id = ?", run.runId)
    expect(setEpicBranch(ctx, { epicId: run.epicId, branch: branch(squashed, { repository: 'alpha', name: 'epic/old' }) }).repositoryBranches).toEqual([
      branch(squashed, { repository: 'alpha', name: 'epic/old' })
    ])
    const other = captureError(() => setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start, { repository: 'alpha', name: 'epic/y' }) }))
    expect(other).toMatchObject({ code: 'invalid_input', details: { repository: 'alpha', branch: EPIC } })
    setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start, { repository: 'alpha' }) })
    expect(alphaBinding(ctx, run.epicId)).toEqual(branch(start, { repository: 'alpha' }))
  })

  it("corrects a stale-named entry's unresolvable start commit mid-run under the entry's own name", () => {
    const { ctx, run, start } = folder(UNKNOWN)
    ctx.db.run('UPDATE epics SET repository_branches_json = ? WHERE id = ?', JSON.stringify([branch(UNKNOWN, { repository: 'alpha', name: 'epic/old' })]), run.epicId)
    setEpicBranch(ctx, { epicId: run.epicId, branch: branch(start, { repository: 'alpha', name: 'epic/old' }) })
    expect(alphaBinding(ctx, run.epicId)).toEqual(branch(start, { repository: 'alpha', name: 'epic/old' }))
  })
})
