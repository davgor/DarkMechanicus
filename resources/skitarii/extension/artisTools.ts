import { windowsCuda } from './artisCuda'
import { generateArtisConcepts, importArtisTurnaround } from './artisImages'
import type { OmpApi, OmpContext } from './index'
import { mailSupport, type MailToolDefinition, type ToolResult } from './messaging'

export const ARTIS_IMAGE_TOOLS = ['artis_generate_concepts', 'artis_import_turnaround'] as const
export type ArtisToolDefinition = Omit<MailToolDefinition, 'name' | 'execute'> & {
  name: typeof ARTIS_IMAGE_TOOLS[number]
  execute: (id: string, params: unknown, signal?: AbortSignal, onUpdate?: unknown, ctx?: OmpContext) => Promise<ToolResult>
}

async function respond(work: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await work(), null, 2) }] }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
  }
}

export function attachArtisImageTools(pi: OmpApi): boolean {
  const support = mailSupport(pi)
  if (!support.ok || !pi.registerTool) return false
  const type = support.type
  const asset = type.String({ description: 'Asset name under ArtStaging (not a path)', maxLength: 64 })
  const tool = (definition: Pick<ArtisToolDefinition, 'name' | 'label' | 'description' | 'parameters'>, work: (
    cwd: string, params: { asset: string; prompts?: unknown }, role: 'magos' | 'person', signal?: AbortSignal
  ) => Promise<unknown>) => pi.registerTool!({
    ...definition,
    approval: 'write',
    loadMode: 'essential',
    execute: (_id, value, signal, _update, ctx) => respond(async () => {
      if (!ctx?.cwd || (ctx.agent?.kind === 'sub' && ctx.agent.name !== 'skitarii-artis')) {
        throw new Error('Artis image tools require the studio session or the delegated Artis task')
      }
      const params = value as { asset?: unknown; prompts?: unknown } | null
      if (typeof params?.asset !== 'string') throw new Error('An Artis asset name is required')
      signal?.throwIfAborted()
      return work(ctx.cwd, { ...params, asset: params.asset }, ctx.agent?.kind === 'sub' ? 'magos' : 'person', signal)
    })
  } satisfies ArtisToolDefinition)
  tool({
    name: 'artis_generate_concepts', label: 'Generate Artis concept drafts',
    description: 'Generate three local Windows CUDA drafts with the approved pinned inputs. No hosted fallback.',
    parameters: type.Object({ asset, prompts: type.Array(type.String({ minLength: 1, maxLength: 4000 }), { minItems: 3, maxItems: 3 }) }, { additionalProperties: false })
  }, (cwd, { asset, prompts }, _role, signal) => {
    if (!Array.isArray(prompts) || !prompts.every(prompt => typeof prompt === 'string')) throw new Error('Provide three concept prompts')
    return generateArtisConcepts(cwd, asset, prompts, windowsCuda, signal)
  })
  tool({
    name: 'artis_import_turnaround', label: 'Import reviewed Artis turnaround',
    description: 'Import four fixed PNG views only from this asset’s supplied folder, with an independent review that binds each image to a selected concept.',
    parameters: type.Object({ asset }, { additionalProperties: false })
  }, (cwd, { asset }, role) => importArtisTurnaround(cwd, asset, role))
  return true
}
