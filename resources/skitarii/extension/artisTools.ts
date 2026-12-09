import { windowsCuda } from './artisCuda'
import { artisImageTo3d, generateArtisConcepts, importArtisTurnaround } from './artisImages'
import type { OmpApi, OmpContext } from './index'
import { mailSupport, type MailToolDefinition, type ToolResult } from './messaging'

type ReviewingParty = Parameters<typeof importArtisTurnaround>[2]

export const ARTIS_IMAGE_TOOLS = ['artis_generate_concepts', 'artis_import_turnaround', 'artis_image_to_3d'] as const
export type ArtisToolDefinition = Omit<MailToolDefinition, 'name' | 'execute'> & {
  name: typeof ARTIS_IMAGE_TOOLS[number]
  defaultInactive: true
  execute: (id: string, params: unknown, ...context: [signal?: AbortSignal, onUpdate?: unknown, ctx?: OmpContext]) => Promise<ToolResult>
}

async function respond(work: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await work(), null, 2) }] }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
  }
}

export function attachArtisImageTools(pi: OmpApi, reviewerFor: (ctx: OmpContext) => ReviewingParty | undefined): boolean {
  const support = mailSupport(pi)
  if (!support.ok || !pi.registerTool) return false
  const type = support.type
  const asset = type.String({ description: 'Asset name under ArtStaging (not a path)', maxLength: 64 })
  const tool = (definition: Pick<ArtisToolDefinition, 'name' | 'label' | 'description' | 'parameters'>, work: (
    cwd: string, params: { asset: string; prompts?: unknown; turnaroundRunId?: unknown; backend?: unknown },
    role: ReviewingParty, signal?: AbortSignal
  ) => Promise<unknown>) => pi.registerTool!({
    ...definition,
    approval: 'write',
    loadMode: 'essential',
    defaultInactive: true,
    execute: (_id, value, ...[signal, _update, ctx]) => respond(async () => {
      const role = ctx && reviewerFor(ctx)
      if (!ctx?.cwd || !role) throw new Error('Artis image tools require the studio session or the delegated Artis task')
      const params = value as { asset?: unknown; prompts?: unknown; turnaroundRunId?: unknown; backend?: unknown } | null
      if (typeof params?.asset !== 'string') throw new Error('An Artis asset name is required')
      signal?.throwIfAborted()
      return work(ctx.cwd, { ...params, asset: params.asset }, role, signal)
    })
  } satisfies ArtisToolDefinition)
  tool({
    name: 'artis_generate_concepts', label: 'Generate Artis concept drafts',
    description: 'Generate three local Windows CUDA drafts with the approved pinned inputs. No hosted fallback.',
    parameters: type.Object({ asset, prompts: type.Array(type.String({ minLength: 1, maxLength: 4000 }), { minItems: 3, maxItems: 3 }) }, { additionalProperties: false })
  }, (cwd, { asset, prompts }, _role, signal) => {
    if (!Array.isArray(prompts) || !prompts.every(prompt => typeof prompt === 'string')) throw new Error('Provide three concept prompts')
    return generateArtisConcepts(cwd, asset, prompts, { generator: windowsCuda, signal })
  })
  tool({
    name: 'artis_import_turnaround', label: 'Import reviewed Artis turnaround',
    description: 'Import four fixed PNG views only from this asset’s supplied folder, with an independent review that binds each image to a selected concept.',
    parameters: type.Object({ asset }, { additionalProperties: false })
  }, (cwd, { asset }, role) => importArtisTurnaround(cwd, asset, role))
  tool({
    name: 'artis_image_to_3d', label: 'Build and inspect an authored Blender model',
    description: 'Against a reviewed turnaround, export the asset’s authored model.json to GLB and render it from a fresh offline Blender import. This is not image inference.',
    parameters: type.Object({
      asset, turnaroundRunId: type.String({ maxLength: 36 }), backend: type.Optional(type.String({ maxLength: 32 }))
    }, { additionalProperties: false })
  }, (cwd, { asset, turnaroundRunId, backend }, _role, signal) => {
    if (typeof turnaroundRunId !== 'string' || (backend !== undefined && typeof backend !== 'string')) {
      throw new Error('Provide a reviewed turnaround run ID and optionally a backend name')
    }
    return artisImageTo3d(cwd, asset, turnaroundRunId, { requested: backend, signal })
  })
  return true
}
