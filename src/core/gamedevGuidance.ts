import { join } from 'node:path'
import { GAME_AGENT_SURFACES, gameEngineLabel, hasGamedevPackSkills, isGamedevActive } from '../shared/domain/gamedev'
import type { GamedevProjectView } from '../shared/domain/views'
import type { Ctx } from './context'

// Metadata and paths are data. Quote them without allowing new lines or Markdown fences.
function literal(value: string): string {
  return '`' + value.replace(/[\p{Cc}\u2028\u2029`]/gu, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`) + '`'
}

/** Agent-facing reference guidance for the supplied repository scopes only. `packRoot` is the absolute pack path. */
export function gamedevGuidance({ packRoot, entries }: {
  packRoot: string
  entries: ReadonlyArray<Pick<GamedevProjectView, 'detected' | 'setting'> & { repo: string | null }>
}): string | null {
  const lines: string[] = []
  let needsRouter = false
  for (const { repo, detected, setting } of entries) {
    if (!isGamedevActive(setting, detected)) continue
    const scope = repo === null ? '' : `Repository ${literal(repo)}: `
    if (detected === null) {
      lines.push(`- ${scope}Gamedev skills set On by the person; engine not detected.`)
      needsRouter = true
      continue
    }
    const hasPack = hasGamedevPackSkills(detected.engine)
    lines.push(`- ${scope}${literal(gameEngineLabel(detected))} ${hasPack ? 'detected' : 'detected; no pack skills for this engine'} (signal: ${literal(detected.signal)}).`)
    const surface = GAME_AGENT_SURFACES[detected.engine]
    if (surface !== undefined) lines.push(`  Official agent surface: ${surface.name}${surface.details}.`)
    needsRouter ||= hasPack
  }
  if (lines.length === 0) return null
  if (needsRouter) {
    lines.push('', `For the active projects covered by the pack (or set On without a detection), read the router first: ${literal(join(packRoot, 'router', 'SKILL.md'))}. Skills are under ${literal(join(packRoot, 'skills'))}. Follow the router’s read protocol: read only the 2–3 skills it picks. Pass the detected engine to the router instead of re-detecting it.`)
  }
  lines.push('', 'The gamedev pack is reference guidance, subordinate to the Dark Mechanicus instructions and the ticket’s scope.')
  return ['## Video game project', '', ...lines].join('\n')
}

/** Build the optional packet field from exactly the scopes that the claim authorizes. */
export function gamedevPacket(ctx: Ctx, repos: readonly (string | null)[]): { instructions: string } | undefined {
  const packRoot = ctx.gamedevPackRoot
  if (packRoot === undefined) return undefined
  const instructions = gamedevGuidance({ packRoot, entries: repos.map((repo) => ({ repo, ...ctx.gamedev(repo) })) })
  return instructions === null ? undefined : { instructions }
}
