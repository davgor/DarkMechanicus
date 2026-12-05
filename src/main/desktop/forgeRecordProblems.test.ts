import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { scratchDir } from '../../test/gitScratch'
import { judgeProblems, knownProblemsWarning, problemKey, readAcceptedProblems, recordProblems, writeAcceptedProblems } from './forgeRecordProblems'

it('names every kind of reconcile problem by its record, with the importer\'s reason', () => {
  const problems = recordProblems({
    imported: [], unchanged: [], branchChanged: false, pausedRuns: [],
    rejected: [{ path: '.darkmechanicus/attachments/ab.md', message: 'Hash does not match' }],
    conflicts: [{ epicId: 'ep_1', message: 'Epic changed here and in the repository' }],
    profileConflicts: [{ name: 'reviewer', message: 'Profile file changed during a save' }],
    kanbanConflicts: [{ cardId: 'kc_1', message: 'Card changed here and in the repository' }]
  })
  expect(knownProblemsWarning([{ folder: 'Tickets', problems }, { folder: 'Empty', problems: [] }])).toBe([
    'Synced with ticket records that still need reconciliation:',
    'Tickets: .darkmechanicus/attachments/ab.md: Hash does not match',
    'Tickets: .darkmechanicus/epics/ep_1: Epic changed here and in the repository',
    'Tickets: .darkmechanicus/profiles/reviewer.json: Profile file changed during a save',
    'Tickets: .darkmechanicus/kanban/kc_1/card.json: Card changed here and in the repository'
  ].join('\n'))
  expect(knownProblemsWarning([{ folder: 'Empty', problems: [] }])).toBeNull()
})

it('treats a reason that changed for the same record as a new problem and keeps other members\' accepted entries', () => {
  const before = { path: 'a.json', message: 'Invalid JSON' }
  const after = { path: 'a.json', message: 'Unknown key' }
  const accepted = new Map([['Tickets', new Set([problemKey(before)])], ['Other', new Set(['kept'])]])
  const { next, introduced, known } = judgeProblems(accepted, [{ folder: 'Tickets', problems: [after] }], false)
  expect(introduced).toEqual([{ folder: 'Tickets', problems: [after] }])
  expect(known).toEqual([{ folder: 'Tickets', problems: [] }])
  expect(next).toEqual(new Map([['Tickets', new Set()], ['Other', new Set(['kept'])]]))
  expect(judgeProblems(accepted, [{ folder: 'Incoming', problems: [before] }], false).introduced)
    .toEqual([{ folder: 'Incoming', problems: [before] }])
})

it('reads back the accepted problems it wrote, and nothing from a file of another shape', () => {
  const scratch = scratchDir('forge-accepted-')
  try {
    const accepted = new Map([['Tickets', new Set([problemKey({ path: 'a.json', message: 'Invalid JSON' })])]])
    writeAcceptedProblems(scratch.path, accepted)
    expect(readAcceptedProblems(scratch.path)).toEqual(accepted)
    writeFileSync(join(scratch.path, 'darkmechanicus', 'forge-accepted-problems.json'), JSON.stringify({ format: 'other', members: { Tickets: ['x'] } }))
    expect(readAcceptedProblems(scratch.path)).toEqual(new Map())
  } finally { scratch.cleanup() }
})
