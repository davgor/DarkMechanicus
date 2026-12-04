import { describe, expect, it } from 'vitest'
import { cultInputSchema, memberInputSchema, RESUME_REQUIRED } from './cult'

const issuesOf = (input: Record<string, unknown>): { path: PropertyKey[]; message: string }[] => {
  const parsed = memberInputSchema.safeParse(input)
  return parsed.success ? [] : parsed.error.issues.map(({ path, message }) => ({ path, message }))
}

describe('memberInputSchema', () => {
  it('accepts a Magos with no slot and an acolyte holding one slot', () => {
    expect(issuesOf({ chatId: 'chat_magos', role: 'magos' })).toEqual([])
    expect(issuesOf({ chatId: 'chat_a', role: 'acolyte', slotId: 'ui_ux' })).toEqual([])
  })

  it('refuses a Magos holding a slot or a run worker type', () => {
    const refusal = [{ path: ['role'], message: 'The Magos holds no slot or worker type.' }]
    expect(issuesOf({ chatId: 'chat_magos', role: 'magos', slotId: 'ui_ux' })).toEqual(refusal)
    expect(issuesOf({ chatId: 'chat_magos', role: 'magos', runWorkerTypeId: 'dyn_1' })).toEqual(refusal)
  })

  it('refuses an acolyte holding both a slot and a run worker type', () => {
    expect(issuesOf({ chatId: 'chat_a', role: 'acolyte', slotId: 'ui_ux', runWorkerTypeId: 'dyn_1' })).toEqual([
      { path: ['runWorkerTypeId'], message: 'A member holds a slot or a run worker type, not both.' }
    ])
  })
})

const JOB_HUNT = {
  name: 'Hunt',
  charter: 'Salary floor 90k; remote; staff engineer.',
  scope: 'sanctum',
  folderPath: null,
  archetype: 'job_hunt',
  magosName: 'Magos',
  magosModelId: null,
  defaultTimeLimitMs: 3_600_000
} as const
const resumeIssues = (input: Record<string, unknown>): unknown[] =>
  cultInputSchema.safeParse(input).error?.issues.filter((issue) => issue.code === 'custom' && issue.params?.code === 'resume_required') ?? []

describe('cultInputSchema: a Job hunt cult needs its resume (resume_required)', () => {
  it('refuses a Job hunt cult with no documents or an empty list', () => {
    expect(resumeIssues(JOB_HUNT)).toEqual([expect.objectContaining({ path: ['documents'], message: RESUME_REQUIRED })])
    expect(resumeIssues({ ...JOB_HUNT, documents: [] })).toHaveLength(1)
  })

  it('accepts one with a document, in either scope, at the default cap of six', () => {
    const documents = ['cd_01j00000000000000000000000']
    expect(cultInputSchema.parse({ ...JOB_HUNT, documents }).defaultCap).toBe(6)
    expect(cultInputSchema.safeParse({ ...JOB_HUNT, scope: 'folder', folderPath: '/repos/me', documents }).success).toBe(true)
  })

  it('asks no other archetype for documents', () => {
    expect(cultInputSchema.safeParse({ ...JOB_HUNT, archetype: 'general' }).success).toBe(true)
  })
})
