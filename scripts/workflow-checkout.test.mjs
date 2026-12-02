import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

/**
 * A job that reads file contents from Git (a diff with its hunks, `git show <rev>:<path>`, Fireguard's plan and grading
 * shards) must check out every blob up front. Under `filter: blob:none` git fetches each missing blob lazily from
 * github.com mid-run, so a runner network blip fails the check on a non-product cause: run 46824634865,
 * fireguard-shards 9/18 (fixed in d583fc51; Sprint 6 retro).
 */

const workflowsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows')

/** Every job of every workflow, as `{ workflow, id, job }`. */
function workflowJobs() {
  return readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .flatMap((workflow) => {
      const parsed = parse(readFileSync(join(workflowsDir, workflow), 'utf8'))
      return Object.entries(parsed?.jobs ?? {}).map(([id, job]) => ({ workflow, id, job }))
    })
}

/** The `filter` of each actions/checkout step of a job (undefined when a checkout sets none). */
export function checkoutFilters(job) {
  return (job.steps ?? []).filter((step) => /^actions\/checkout@/.test(step.uses ?? '')).map((step) => step.with?.filter)
}

/**
 * Whether a job's run steps read blob contents: Fireguard planning or grading (everything but `--merge-shards`, which
 * only rev-parses), or a `git diff` / `git show` / `git log -p` that is not limited to names or stats.
 */
export function readsBlobs(job) {
  return (job.steps ?? [])
    .flatMap((step) => String(step.run ?? '').split('\n'))
    .some((line) =>
      (/\bnpm run (?:--silent )?fireguard\b/.test(line) && !line.includes('--merge-shards')) ||
      (/\bgit (?:diff|show|log\b.*\s-p)\b/.test(line) && !/--name-only|--name-status|--stat|--shortstat|--numstat/.test(line)))
}

/** Jobs that read blobs while a checkout uses `filter: blob:none`, as `workflow#job`. */
export function lazyBlobReaders(jobs) {
  return jobs
    .filter(({ job }) => readsBlobs(job) && checkoutFilters(job).includes('blob:none'))
    .map(({ workflow, id }) => `${workflow}#${id}`)
}

describe('workflow checkouts', () => {
  const jobs = workflowJobs()
  const job = (workflow, id) => jobs.find((entry) => entry.workflow === workflow && entry.id === id)?.job

  it('never checks out with filter: blob:none in a job that reads blob contents', () => {
    expect(lazyBlobReaders(jobs)).toEqual([])
  })

  it('recognises the pr-checks.yml Fireguard plan and grading shards as blob readers, and the merge job as not', () => {
    expect(readsBlobs(job('pr-checks.yml', 'fireguard-scope'))).toBe(true)
    expect(readsBlobs(job('pr-checks.yml', 'fireguard-shards'))).toBe(true)
    expect(readsBlobs(job('pr-checks.yml', 'fireguard'))).toBe(false)
    expect(checkoutFilters(job('pr-checks.yml', 'fireguard'))).toEqual(['blob:none'])
  })

  it('flags a grading job that goes back to blob:none, as run 46824634865 had it', () => {
    const shards = job('pr-checks.yml', 'fireguard-shards')
    const lazy = {
      ...shards,
      steps: shards.steps.map((step) =>
        /^actions\/checkout@/.test(step.uses ?? '') ? { ...step, with: { ...step.with, filter: 'blob:none' } } : step)
    }
    expect(lazyBlobReaders([{ workflow: 'pr-checks.yml', id: 'fireguard-shards', job: lazy }])).toEqual(['pr-checks.yml#fireguard-shards'])
  })

  it('treats name-only diffs as reading no blobs, and hunk diffs and git show as reading them', () => {
    const steps = (run) => ({ steps: [{ run }] })
    expect(readsBlobs(steps('git diff --name-only "$BASE" "$HEAD_SHA" | node scripts/release-paths.mjs'))).toBe(false)
    expect(readsBlobs(steps('git log -1 --format=%H --grep=\'^chore: release v\' "$HEAD_SHA"'))).toBe(false)
    expect(readsBlobs(steps('git diff -U0 "$BASE" HEAD'))).toBe(true)
    expect(readsBlobs(steps('git show HEAD:src/file.ts'))).toBe(true)
    expect(readsBlobs(steps('npm run --silent fireguard -- --plan --runner-budget 3'))).toBe(true)
  })
})
