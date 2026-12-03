import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gamedevGuidance } from '../../core/gamedevGuidance'
import type { ProjectView } from '../../shared/domain/views'

type ProjectGamedev = Pick<ProjectView, 'gamedev' | 'repositories'>

interface Options {
  packRoot: string
  getProject(folder: string): Promise<ProjectGamedev>
  warn(message: string): void
}

/** Shared by terminal and GUI owners: each folder launch gets the current workspace view. */
export function createChatGamedevGuidance({ packRoot, getProject, warn }: Options): (folder: string) => Promise<string | undefined> {
  const router = join(packRoot, 'router', 'SKILL.md')
  let warned = false
  return async folder => {
    let project: ProjectGamedev
    try {
      project = await getProject(folder)
    } catch (error) {
      warn(`Could not read gamedev state for ${folder}; omitting chat gamedev guidance: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
    const { gamedev, repositories } = project
    const entries = repositories === null
      ? [{ ...gamedev, repo: null }]
      : repositories.flatMap(repo => repo.missing ? [] : [{ ...repo.gamedev, repo: repo.name }])
    const text = gamedevGuidance({ packRoot, entries })
    if (text === null) return undefined
    if (await stat(router).then(info => info.isFile(), () => false)) return text
    if (!warned) {
      warned = true
      warn(`Gamedev skills pack unavailable at ${packRoot}; omitting chat gamedev guidance.`)
    }
    return undefined
  }
}
