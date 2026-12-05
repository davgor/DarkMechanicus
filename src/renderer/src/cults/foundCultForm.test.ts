import { describe, expect, it } from 'vitest'
import { cultView } from '../__mocks__/fakeCults'
import { agentView } from '../__mocks__/fixtures'
import { JOB_HUNT_CHARTER_TEMPLATE } from '../../../shared/cults/archetypes'
import { checkDraft, chooseArchetype, chooseHost, cultHosts, draftOf, insertTemplate, moveSlot, newDraft, offersTemplate, type FoundCultDraft } from './foundCultForm'

const ready = (patch: Partial<FoundCultDraft> = {}): FoundCultDraft => ({ ...newDraft('Magos Cawl', null), name: 'Shrine Builders', charter: 'Build it.', ...patch })

describe('moveSlot', () => {
  it('moves a slot within the roster, and returns an equal copy for a move off either end', () => {
    const slots = chooseArchetype(ready(), 'delivery').slots
    const ids = slots.map((slot) => slot.id)
    expect(moveSlot(slots, 0, 1).map((slot) => slot.id)).toEqual([ids[1], ids[0], ...ids.slice(2)])
    for (const [index, step] of [[0, -1], [slots.length - 1, 1]] as const) {
      const moved = moveSlot(slots, index, step)
      expect(moved).toEqual(slots)
      expect(moved).not.toBe(slots)
    }
  })
})

describe('checkDraft refusals', () => {
  it('asks for Unlimited when the time limit is typed as an unlimited word', () => {
    const check = checkDraft(ready({ timeLimit: 'no limit' }))
    expect(check.errors.timeLimit).toBe('Tick Unlimited for a run with no time limit.')
    expect(check.input).toBeNull()
    expect(checkDraft(ready({ timeLimit: 'no limit', unlimited: true })).input).toMatchObject({ defaultTimeLimitMs: null })
  })

  it('refuses a blank Magos name', () => {
    const check = checkDraft(ready({ magosName: '   ' }))
    expect(check.errors).toEqual({ magosName: 'Name the Magos.' })
    expect(check.input).toBeNull()
  })

  it('saves the parsed timings once nothing is refused', () => {
    expect(checkDraft(ready({ acolyteGrace: '45s', magosWindow: '10m' })).input).toMatchObject({ acolyteGraceMs: 45_000, magosWindowMs: 600_000 })
  })
})

describe('checkDraft documents and portfolio folders', () => {
  const kept = { id: 'cd_01m8kept0000000000000000000', name: 'resume.pdf', mime: 'application/pdf' as const, bytes: 1024 }

  it('starts a new cult with none, and sends them through the definition in order', () => {
    expect(checkDraft(ready()).input).toMatchObject({ documents: [], portfolioFolders: [] })
    const second = { ...kept, id: 'cd_01m8second000000000000000' }
    expect(checkDraft(ready({ documents: [kept, second], portfolioFolders: ['/b', '/a'] })).input)
      .toMatchObject({ documents: [kept.id, second.id], portfolioFolders: ['/b', '/a'] })
  })

  it('loads an edited cult’s documents and folders as copies, and omits a removed document', () => {
    const cult = cultView({ documents: [kept], portfolioFolders: ['/home/u/work'] })
    const draft = draftOf(cult)
    expect(draft.documents).toEqual([kept])
    expect(draft.documents[0]).not.toBe(cult.documents[0])
    expect(draft.portfolioFolders).not.toBe(cult.portfolioFolders)
    expect(checkDraft({ ...draft, documents: [] }).input).toMatchObject({ documents: [], portfolioFolders: ['/home/u/work'] })
  })
})

describe('Job hunt drafts', () => {
  const resume = { id: 'cd_01m8resume00000000000000000', name: 'resume.pdf', mime: 'application/pdf' as const, bytes: 1024 }

  it('fills an empty charter with the template and starts with No folder', () => {
    const draft = chooseArchetype({ ...newDraft('Magos Cawl', '/home/u/code/alpha'), charter: '  ' }, 'job_hunt')
    expect(draft.charter).toBe(JOB_HUNT_CHARTER_TEMPLATE)
    expect(draft.folderPath).toBeNull()
    expect(offersTemplate(draft)).toBe(false)
  })

  it('never overwrites a written charter, and offers Insert template instead', () => {
    const draft = chooseArchetype(ready(), 'job_hunt')
    expect(draft.charter).toBe('Build it.')
    expect(offersTemplate(draft)).toBe(true)
    expect(insertTemplate(draft.charter)).toBe(`Build it.\n\n${JOB_HUNT_CHARTER_TEMPLATE}`)
    expect(offersTemplate({ ...draft, charter: insertTemplate(draft.charter) })).toBe(false)
    expect(offersTemplate(chooseArchetype(draft, 'general'))).toBe(false)
  })

  it('refuses Save without a resume, and accepts one with it', () => {
    const draft = chooseArchetype(ready(), 'job_hunt')
    const refused = checkDraft(draft)
    expect(refused.input).toBeNull()
    expect(refused.errors.documents).toBe('Add your resume (PDF, DOCX, TXT or Markdown).')
    expect(checkDraft({ ...draft, documents: [resume] }).input).toMatchObject({ archetype: 'job_hunt', scope: 'sanctum', documents: [resume.id] })
  })
})

describe('the cult host', () => {
  const signedIn = { state: 'signed_in' as const, reason: '' }
  const omp = agentView({ id: 'omp', kind: 'omp' })
  const antigravity = agentView({ id: 'antigravity', kind: 'antigravity' })

  it('is Skitarii in a fresh draft, goes into the definition, and is the cult\'s own when editing', () => {
    expect(newDraft('Magos Cawl', null).agent).toBe('omp')
    expect(checkDraft(ready({ agent: 'antigravity' })).input).toMatchObject({ agent: 'antigravity' })
    expect(draftOf(cultView({ agent: 'antigravity' })).agent).toBe('antigravity')
  })

  it('offers only connected, signed-in Skitarii and Antigravity, Skitarii first', () => {
    expect(cultHosts([antigravity, omp], { omp: signedIn, antigravity: signedIn })).toEqual(['omp', 'antigravity'])
    expect(cultHosts([omp, antigravity], { omp: signedIn, antigravity: { state: 'signed_out', reason: '' } })).toEqual(['omp'])
    expect(cultHosts([omp], { omp: signedIn, antigravity: signedIn })).toEqual(['omp'])
    expect(cultHosts([agentView({ id: 'codex', kind: 'codex' })], { codex: signedIn })).toEqual([])
  })

  it('drops the model chosen for the other host, and changes nothing for the same one', () => {
    const draft = ready({ magosModelId: 'anthropic/claude-haiku' })
    expect(chooseHost(draft, 'antigravity')).toEqual({ agent: 'antigravity', magosModelId: null })
    expect(chooseHost(draft, 'omp')).toEqual({})
  })
})
