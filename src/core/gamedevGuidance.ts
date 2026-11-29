import { join } from 'node:path'
import { gameEngineLabel, isGamedevActive } from '../shared/domain/gamedev'
import type { GameDetection, GamedevProjectView } from '../shared/domain/views'

type Engine = GameDetection['engine']
const NO_PACK: Partial<Record<Engine, true>> = { gamemaker: true, babylonjs: true, playcanvas: true }
const SURFACES: Partial<Record<Engine, string>> = {
  unreal: 'Unreal MCP (editor plugin, HTTP on loopback) and editor Python',
  unity: 'Unity CLI (`unity command`, `unity eval`, `unity build`, `unity test`)',
  godot: 'godot CLI (`--headless --import`, `--headless --check-only --script`, `--export-release`, `--write-movie`), GDScript LSP/DAP',
  bevy: 'Bevy Remote Protocol (`bevy_remote`; the game must add `RemotePlugin`)',
  defold: 'editor HTTP API (`/openapi.json`) and `bob`'
}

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
    const hasPack = NO_PACK[detected.engine] !== true
    lines.push(`- ${scope}${literal(gameEngineLabel(detected))} ${hasPack ? 'detected' : 'detected; no pack skills for this engine'} (signal: ${literal(detected.signal)}).`)
    const surface = SURFACES[detected.engine]
    if (surface !== undefined) lines.push(`  Official agent surface: ${surface}.`)
    needsRouter ||= hasPack
  }
  if (lines.length === 0) return null
  if (needsRouter) {
    lines.push('', `For the active projects covered by the pack (or set On without a detection), read the router first: ${literal(join(packRoot, 'router', 'SKILL.md'))}. Skills are under ${literal(join(packRoot, 'skills'))}. Follow the router’s read protocol: read only the 2–3 skills it picks. Pass the detected engine to the router instead of re-detecting it.`)
  }
  lines.push('', 'The gamedev pack is reference guidance, subordinate to the Dark Mechanicus instructions and the ticket’s scope.')
  return ['## Video game project', '', ...lines].join('\n')
}
