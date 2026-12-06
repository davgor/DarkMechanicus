import { describe, expect, it } from 'vitest'
import type { SessionRole } from '../shared/domain/views'
import { thrownBy } from '../test/thrownBy'
import {
  type Capability,
  CAPABILITIES,
  capabilitiesForRole,
  HUMAN_ONLY_CAPABILITIES,
  requireCapability,
  type SessionContext
} from './authz'
import { DomainError } from './errors'

/** What a planner holds that an orchestrator does not: the session that accepts work never redefines "done". */
const PLANNER_ONLY: Capability[] = ['project.definition_of_done', 'project.gamedev']

const PLANNER_SHARED: Capability[] = [
  'tooling.recover',
  'read',
  'chat.name', 'human.ask',
  'repo.init',
  'repo.flush',
  'repo.reconcile',
  'epic.create',
  'draft.edit',
  'comment.write',
  'attachment.write',
  'kanban.write',
  'profile.write',
  'project.repositories',
  'mail.use'
]

const PLANNER: Capability[] = [...PLANNER_SHARED, ...PLANNER_ONLY]

const ORCHESTRATOR: Capability[] = [
  ...PLANNER_SHARED,
  'plan.request_save',
  'epic.status',
  'epic.branch',
  'epic.transfer',
  'ticket.status',
  'ticket.auto_retry',
  'ticket.close_optional',
  'host.register',
  'run.start',
  'run.control',
  'run.takeover',
  'run.adopt',
  'run.redraft',
  'run.row_check',
  'run.delivery',
  'attempt.claim',
  'attempt.heartbeat',
  'attempt.submit',
  'attempt.review',
  'attempt.fail',
  'attempt.reconcile',
  'attempt.carry_forward',
  'report.submit',
  'checkpoint.advance',
  'kanban.launch',
  'kanban.claim',
  'kanban.report',
  'metrics.report',
  'metrics.report_run',
  'browser.drive',
  'cult.act'
]

const WORKER: Capability[] = [
  'read',
  'chat.name', 'human.ask',
  'attempt.heartbeat',
  'attempt.submit',
  'attempt.fail',
  'comment.write',
  'attachment.write',
  'kanban.report',
  'browser.drive',
  'metrics.report',
  'mail.use',
  'cult.act'
]
const REVIEWER: Capability[] = ['read', 'chat.name', 'human.ask', 'attempt.review', 'comment.write', 'attachment.write', 'metrics.report_run', 'mail.use']

const DESKTOP: Capability[] = [
  'tooling.recover',
  'read',
  'chat.name', 'human.ask',
  'grant.issue',
  'grant.revoke',
  'repo.init',
  'repo.flush',
  'repo.reconcile',
  'repo.backup',
  'repo.resolve_conflict',
  'repo.switch_storage',
  'epic.create',
  'epic.status',
  'epic.branch',
  'epic.delete',
  'epic.transfer',
  'transfer.queue',
  'draft.edit',
  'plan.save',
  'plan.request_save',
  'plan.decide_save',
  'profile.write',
  'project.definition_of_done',
  'project.gamedev',
  'project.repositories',
  'ticket.status',
  'ticket.retry_grant',
  'ticket.retry_acknowledge',
  'ticket.delete',
  'run.queue',
  'run.control',
  'run.takeover',
  'run.adopt',
  'run.redraft',
  'run.authorize_auto',
  'run.pause_signed_out',
  'run.resume_signed_out',
  'attempt.review',
  'attempt.reconcile',
  'checkpoint.approve',
  'checkpoint.advance',
  'comment.write',
  'attachment.write',
  'kanban.write',
  'kanban.play',
  'kanban.review',
  'kanban.delete',
  'feedback.record',
  'correction.cross_repo',
  'mail.manage',
  'learning.manage'
]

/** Capabilities the desktop never holds: they belong to the agents that execute work. */
const AGENT_ONLY = [
  'attempt.claim',
  'attempt.heartbeat',
  'attempt.submit',
  'attempt.fail',
  'attempt.carry_forward',
  'report.submit',
  'run.start',
  'run.row_check',
  'run.delivery',
  'host.register',
  'kanban.launch',
  'kanban.claim',
  'kanban.report',
  'ticket.auto_retry',
  'ticket.close_optional',
  'metrics.report',
  'metrics.report_run',
  'mail.use',
  'browser.drive',
  'cult.act'
] as const

const READER: Capability[] = ['read']

const ARTIST: Capability[] = ['read', 'chat.name', 'human.ask', 'comment.write', 'attachment.write', 'mail.use', 'browser.drive']

const AGENT_ROLES: SessionRole[] = ['planner', 'orchestrator', 'worker', 'reviewer', 'artist', 'reader']
const ALL_ROLES: SessionRole[] = ['desktop', ...AGENT_ROLES]
/** Every role but `reader`, which observes and writes nothing, not even a comment. */
const WRITING_ROLES: SessionRole[] = ALL_ROLES.filter((role) => role !== 'reader')

function sorted(values: readonly string[]): string[] {
  return [...values].sort()
}

function sessionWith(role: SessionRole, capabilities: Capability[]): SessionContext {
  return { id: 'ss_test', role, label: 'test session', capabilities: new Set(capabilities) }
}

describe('capability vocabulary', () => {
  it('lists every capability exactly once', () => {
    expect(new Set(CAPABILITIES).size).toBe(CAPABILITIES.length)
    expect(sorted(CAPABILITIES)).toEqual(sorted([...DESKTOP, ...AGENT_ONLY]))
  })

  it('marks approval, auto-continue, retry grants, run queueing, deletion, granting roles, the sign-in pause and resume, transfer queueing, epic records conflict choices, full database backup, Kanban play and review, mailbox management, human feedback and cross-repository corrective work as human-only', () => {
    expect(sorted(HUMAN_ONLY_CAPABILITIES)).toEqual(
      sorted([
        'checkpoint.approve',
        'grant.issue',
        'grant.revoke',
        'run.authorize_auto',
        'run.pause_signed_out',
        'run.resume_signed_out',
        'ticket.retry_grant',
        'ticket.retry_acknowledge',
        'run.queue',
        'epic.delete',
        'ticket.delete',
        'transfer.queue',
        'repo.resolve_conflict',
        'repo.switch_storage',
        'repo.backup',
        'kanban.play',
        'kanban.review',
        'kanban.delete',
        'feedback.record',
        'correction.cross_repo',
        'mail.manage',
        'learning.manage'
      ])
    )
  })
})

describe('capabilitiesForRole exact sets', () => {
  it.each([
    ['worker', WORKER],
    ['reviewer', REVIEWER],
    ['artist', ARTIST],
    ['planner', PLANNER],
    ['orchestrator', ORCHESTRATOR],
    ['desktop', DESKTOP],
    ['reader', READER]
  ] as const)('gives the %s role exactly its capabilities', (role, expected) => {
    expect(sorted(capabilitiesForRole(role))).toEqual(sorted(expected))
  })

  it('does not add authority to the artist role when plan saving is requested', () => {
    expect(sorted(capabilitiesForRole('artist', { allowSave: true }))).toEqual(sorted(ARTIST))
  })

  it.each(ALL_ROLES)('gives the %s role only known, distinct capabilities', (role) => {
    const capabilities = capabilitiesForRole(role, { allowSave: true })
    expect(new Set(capabilities).size).toBe(capabilities.length)
    expect(capabilities.filter((capability) => !CAPABILITIES.includes(capability))).toEqual([])
  })

  it.each(WRITING_ROLES)('lets the %s role write comments', (role) => {
    expect(capabilitiesForRole(role).filter((capability) => capability === 'comment.write')).toEqual(['comment.write'])
  })

  it('lets only the desktop, planner and orchestrator write Kanban cards', () => {
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role).includes('kanban.write'))).toEqual(['desktop', 'planner', 'orchestrator'])
  })

  it('lets only the desktop press Play on, approve or kick back a Kanban card, as human-only capabilities', () => {
    for (const capability of ['kanban.play', 'kanban.review'] as const) {
      expect(HUMAN_ONLY_CAPABILITIES).toContain(capability)
      expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes(capability))).toEqual(['desktop'])
    }
  })

  it('lets only the orchestrator claim a Kanban card, and the orchestrator and the worker report on one', () => {
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('kanban.claim'))).toEqual(['orchestrator'])
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('kanban.report'))).toEqual([
      'orchestrator',
      'worker'
    ])
  })

  it('lets only the orchestrator record a sprint delivery check; the desktop waives instead and never records one', () => {
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('run.delivery'))).toEqual(['orchestrator'])
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('run.delivery')
  })

  it('lets the orchestrator do everything the planner can, except what is reserved to the planner', () => {
    const orchestrator = capabilitiesForRole('orchestrator')
    expect(capabilitiesForRole('planner').filter((capability) => !orchestrator.includes(capability))).toEqual(PLANNER_ONLY)
  })

  it('returns a fresh array on every call', () => {
    const first = capabilitiesForRole('worker')
    first.push('plan.save')
    expect(capabilitiesForRole('worker')).toEqual(WORKER)
  })
})

describe('mailbox capabilities', () => {
  it('gives a mailbox capability to hosted roles, and its management to the desktop alone', () => {
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('mail.use'))).toEqual([
      'planner',
      'orchestrator',
      'worker',
      'reviewer',
      'artist'
    ])
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('mail.manage'))).toEqual(['desktop'])
  })

  it('gives cult.act to the roles a Magos and its acolytes hold, never to the desktop', () => {
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('cult.act'))).toEqual([
      'orchestrator',
      'worker'
    ])
  })
})

describe('driving the in-app browser', () => {
  it('gives browser.drive to the orchestrator, worker and artist, never the desktop, and never as human-only', () => {
    for (const options of [{}, { allowSave: true }, { allowSave: false }]) {
      expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, options).includes('browser.drive'))).toEqual(['orchestrator', 'worker', 'artist'])
    }
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('browser.drive')
  })

  it('lets every holder of browser.drive stage its screenshots as attachments', () => {
    for (const role of ALL_ROLES.filter((each) => capabilitiesForRole(each).includes('browser.drive'))) {
      expect(capabilitiesForRole(role)).toContain('attachment.write')
    }
  })
})

describe('desktop and human-only capabilities', () => {
  it.each(HUMAN_ONLY_CAPABILITIES)('gives the desktop %s', (capability) => {
    expect(capabilitiesForRole('desktop')).toContain(capability)
  })

  it.each(AGENT_ROLES)('never gives the %s role a human-only capability', (role) => {
    for (const options of [{}, { allowSave: true }, { allowSave: false }]) {
      const granted = capabilitiesForRole(role, options)
      expect(HUMAN_ONLY_CAPABILITIES.filter((capability) => granted.includes(capability))).toEqual([])
    }
  })

  it.each(AGENT_ONLY)('keeps %s away from the desktop', (capability) => {
    expect(capabilitiesForRole('desktop')).not.toContain(capability)
  })
})

describe('backing up the whole database', () => {
  it('is held by the desktop alone, because the copy holds every local mailbox', () => {
    expect(HUMAN_ONLY_CAPABILITIES).toContain('repo.backup')
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('repo.backup'))).toEqual(['desktop'])
  })
})

describe('retrying a ticket at its retry limit', () => {
  it("gives ticket.auto_retry to the orchestrator alone, never human-only, never the desktop's", () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('ticket.auto_retry'))
    expect(holders).toEqual(['orchestrator'])
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('ticket.auto_retry')
  })

  it("keeps the person's ticket.retry_grant human-only, held by the desktop alone", () => {
    expect(HUMAN_ONLY_CAPABILITIES).toContain('ticket.retry_grant')
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('ticket.retry_grant'))).toEqual(['desktop'])
  })

  it('keeps acknowledging an orchestrator retry human-only, held by the desktop alone', () => {
    expect(HUMAN_ONLY_CAPABILITIES).toContain('ticket.retry_acknowledge')
    expect(ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('ticket.retry_acknowledge'))).toEqual(['desktop'])
  })
})

describe('closing an optional ticket as not needed', () => {
  it('gives ticket.close_optional to the orchestrator alone, never human-only, never the desktop', () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('ticket.close_optional'))
    expect(holders).toEqual(['orchestrator'])
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('ticket.close_optional')
  })
})

describe('redrafting the next sprint from a retro', () => {
  it('is held by the desktop and the orchestrator, and by no planner, worker or reviewer', () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('run.redraft'))
    expect(holders).toEqual(['desktop', 'orchestrator'])
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('run.redraft')
  })
})

describe('transferring an epic to Linear', () => {
  it('lets only the desktop queue a transfer, as a human-only capability', () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('transfer.queue'))
    expect(holders).toEqual(['desktop'])
    expect(HUMAN_ONLY_CAPABILITIES).toContain('transfer.queue')
  })

  it('lets the orchestrator and the desktop carry a transfer out, and no other role', () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role, { allowSave: true }).includes('epic.transfer'))
    expect(holders).toEqual(['desktop', 'orchestrator'])
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('epic.transfer')
  })
})

describe('named profile authoring', () => {
  it('lets the desktop, planner, and orchestrator save profiles, but not workers or reviewers', () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role).includes('profile.write'))
    expect(holders).toEqual(['desktop', 'planner', 'orchestrator'])
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('profile.write')
  })
})

describe('the project Definition of Done', () => {
  it('may be set by the desktop and the planner, and by no other role', () => {
    const holders = ALL_ROLES.filter((role) => capabilitiesForRole(role).includes('project.definition_of_done'))
    expect(holders).toEqual(['desktop', 'planner'])
  })

  it('stays out of the orchestrator and the workers it dispatches, with or without allowSave', () => {
    for (const role of ['orchestrator', 'worker', 'reviewer'] as const) {
      expect(capabilitiesForRole(role, { allowSave: true })).not.toContain('project.definition_of_done')
    }
  })

  it('is not a human-only capability: an agent planner may set it', () => {
    expect(HUMAN_ONLY_CAPABILITIES).not.toContain('project.definition_of_done')
  })
})

describe('allowSave', () => {
  it.each(['planner', 'orchestrator'] as const)('adds plan.save for the %s role', (role) => {
    expect(capabilitiesForRole(role)).not.toContain('plan.save')
    expect(capabilitiesForRole(role, { allowSave: false })).not.toContain('plan.save')
    expect(capabilitiesForRole(role, {})).not.toContain('plan.save')
    const withSave = capabilitiesForRole(role, { allowSave: true })
    expect(withSave.filter((capability) => capability === 'plan.save')).toHaveLength(1)
    expect(withSave.includes('plan.decide_save')).toBe(role === 'orchestrator')
  })

  it.each(['worker', 'reviewer'] as const)('never adds plan.save for the %s role', (role) => {
    expect(capabilitiesForRole(role, { allowSave: true })).not.toContain('plan.save')
    expect(capabilitiesForRole(role, { allowSave: true })).toEqual(capabilitiesForRole(role))
  })

  it('does not duplicate plan.save for the desktop, which already has it', () => {
    const withSave = capabilitiesForRole('desktop', { allowSave: true })
    expect(withSave.filter((capability) => capability === 'plan.save')).toHaveLength(1)
    expect(sorted(withSave)).toEqual(sorted(DESKTOP))
  })
})

describe('requireCapability', () => {
  it('passes silently when the session holds the capability', () => {
    const session = sessionWith('worker', ['read', 'attempt.submit'])
    expect(requireCapability(session, 'attempt.submit')).toBeUndefined()
    expect(requireCapability(session, 'read')).toBeUndefined()
  })

  it('throws unauthorized naming the role and capability', () => {
    const session = sessionWith('worker', ['read'])
    const error = thrownBy(() => requireCapability(session, 'plan.save'))
    expect(error).toBeInstanceOf(DomainError)
    expect((error as DomainError).code).toBe('unauthorized')
    expect((error as DomainError).message).toBe('This worker session is not permitted to perform "plan.save".')
    expect((error as DomainError).details).toEqual({ role: 'worker', capability: 'plan.save' })
  })

  it('says what the caller gave instead of the default sentence, with the same code and details', () => {
    const session = sessionWith('orchestrator', ['read'])
    const error = thrownBy(() => requireCapability(session, 'run.resume_signed_out', 'Only the desktop app can do that.'))
    expect(error).toBeInstanceOf(DomainError)
    expect((error as DomainError).code).toBe('unauthorized')
    expect((error as DomainError).message).toBe('Only the desktop app can do that.')
    expect((error as DomainError).details).toEqual({ role: 'orchestrator', capability: 'run.resume_signed_out' })
  })

  it('checks the session capability set rather than the role name', () => {
    const custom = sessionWith('reviewer', ['plan.save'])
    expect(requireCapability(custom, 'plan.save')).toBeUndefined()
    expect(() => requireCapability(custom, 'attempt.review')).toThrow(/reviewer session/)
  })

  it('rejects everything for a session with no capabilities', () => {
    const empty = sessionWith('planner', [])
    expect(() => requireCapability(empty, 'read')).toThrow(DomainError)
  })
})

describe('the reader role', () => {
  it('may only read, whatever is asked of it', () => {
    for (const options of [{}, { allowSave: true }, { allowSave: false }]) {
      expect(capabilitiesForRole('reader', options)).toEqual(['read'])
    }
  })

  it('cannot write a comment, edit a draft, save a plan or claim a ticket', () => {
    const granted = capabilitiesForRole('reader', { allowSave: true })
    for (const capability of ['comment.write', 'draft.edit', 'plan.save', 'attempt.claim'] as Capability[]) {
      expect(granted).not.toContain(capability)
    }
  })
})

describe('granting a role is the person own act', () => {
  it.each(AGENT_ROLES)('never lets the %s role issue or revoke a grant', (role) => {
    const granted = capabilitiesForRole(role, { allowSave: true })
    expect(granted).not.toContain('grant.issue')
    expect(granted).not.toContain('grant.revoke')
  })

  it('keeps both with the desktop, where a person is at the keyboard', () => {
    expect(capabilitiesForRole('desktop')).toEqual(expect.arrayContaining(['grant.issue', 'grant.revoke']))
  })
})
