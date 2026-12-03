/**
 * Changes to the tracked project record, `.darkmechanicus/project.json`. It is written the way the rest of the
 * app writes records (sorted keys, two-space indent, one trailing newline, atomic replace), and only here
 * and at initialization, so a person's own edits to it stay the single source of the project's configuration.
 */
import type { z } from 'zod'
import type { GamedevSetting } from '../../shared/domain/views'
import { prettyJson } from '../canonical'
import { fail } from '../errors'
import { definitionOfDoneChecks, parseInput } from '../schemas'
import { writeFileSafely } from './finalizer'
import { detectRepositories, readProject } from './initialize'
import { displayPath } from './paths'
import { type ProjectRecord, projectRecord, type RepositoryEntry } from './portable'
import type { FsAdapter, RepoLayout } from './types'

interface ProjectEnv {
  layout: RepoLayout
  fs: FsAdapter
}

/**
 * Replaces a Definition of Done in `project.json` with `checks` and returns the record it wrote. In a single
 * repository that is the project's list, and `repo` is refused; in a folder of repositories it is the list of
 * repository `repo`, which is then required (the folder has no list of its own). An empty list removes the key,
 * so a project or repository that clears its Definition of Done reads as one that never had it. Invalid checks
 * (a blank name or command, names that repeat ignoring case, too many) and an unknown `repo` are refused with
 * `invalid_input` before anything is written.
 */
export function writeDefinitionOfDone(
  env: ProjectEnv,
  checks: z.input<typeof definitionOfDoneChecks>,
  repo?: string
): ProjectRecord {
  const valid = parseInput(definitionOfDoneChecks, checks, 'Definition of Done')
  return writeProjectScope(env, { definitionOfDone: valid.length === 0 ? undefined : valid }, 'Definition of Done', repo)
}

/** Store only explicit overrides; putting a scope back in Auto removes its key from the serialized record. */
export function writeGamedevSkills(env: ProjectEnv, setting: GamedevSetting, repo?: string): void {
  writeProjectScope(env, { gamedevSkills: setting === 'auto' ? undefined : setting }, 'gamedev skills', repo)
}

function writeProjectScope(
  env: ProjectEnv,
  patch: Pick<RepositoryEntry, 'definitionOfDone' | 'gamedevSkills'>,
  settingName: string,
  repo: string | undefined
): ProjectRecord {
  const project = readProject(env.layout, env.fs)
  if (project === null) {
    fail('not_initialized', `${displayPath(env.layout, env.layout.projectFile)} does not exist. Initialize the repository first.`)
  }
  let next: ProjectRecord
  if (project.repositories === undefined) {
    if (repo !== undefined) {
      fail('invalid_input', `${env.layout.root} is a single repository, not a folder of repositories: set its ${settingName} without repo.`, { repo })
    }
    next = { ...project, ...patch }
  } else {
    if (repo === undefined) {
      fail('invalid_input', `This project is a folder of repositories, which has no ${settingName} of its own: name the repository (repo) to update.`)
    }
    if (!project.repositories.some((entry) => entry.name === repo)) {
      fail('invalid_input', `This folder of repositories has no repository ${JSON.stringify(repo)}.`, { repo })
    }
    next = { ...project, repositories: project.repositories.map((entry) => entry.name === repo ? { ...entry, ...patch } : entry) }
  }
  const validated = projectRecord.parse(next)
  writeFileSafely(env, env.layout.projectFile, prettyJson(validated))
  return validated
}

/** What a rescan changed: the names it appended and the names it found missing, plus the record it wrote. */
interface RepositoryRescan {
  project: ProjectRecord
  added: string[]
  missing: string[]
}

/**
 * Re-detects the child repositories of a folder of repositories and rewrites `repositories` in `project.json`:
 * new folders are appended, recorded ones that are gone get `missing: true`, and returning ones lose it. No
 * entry is ever removed. A single-repository project (no `repositories` key) is refused with `invalid_input`.
 */
export function rescanRepositories(env: ProjectEnv): RepositoryRescan {
  const project = readProject(env.layout, env.fs)
  if (project === null) {
    fail('not_initialized', `${displayPath(env.layout, env.layout.projectFile)} does not exist. Initialize the repository first.`)
  }
  const recorded = project.repositories
  if (recorded === undefined) {
    fail('invalid_input', `${env.layout.root} is a single repository, not a folder of repositories: there is nothing to rescan.`)
  }
  const found = new Set(detectRepositories(env.layout.root, env.fs))
  // Keep repository configuration through a rescan; only `missing` changes.
  const kept = recorded.map((entry) => ({ ...entry, missing: found.has(entry.name) ? undefined : (true as const) }))
  const known = new Set(recorded.map((entry) => entry.name))
  const added = [...found].filter((name) => !known.has(name))
  const next = projectRecord.parse({ ...project, repositories: [...kept, ...added.map((name) => ({ name }))] })
  writeFileSafely(env, env.layout.projectFile, prettyJson(next))
  return { project: next, added, missing: kept.filter((entry) => entry.missing === true).map((entry) => entry.name) }
}
