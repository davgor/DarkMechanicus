/**
 * Cult archetypes, worker types and roster validation: the pure taxonomy every cult layer consumes.
 * Worker types are professional perspectives, deliberately separate from the dispatch `WORK_TYPES`.
 * No database, Electron or renderer imports.
 */

export const CULT_ARCHETYPES = [
  'general',
  'plan_forge',
  'delivery',
  'audit_red_team',
  'research_creative',
  'custom',
  'job_hunt'
] as const
export type CultArchetype = (typeof CULT_ARCHETYPES)[number]

export const STANDARD_WORKER_TYPES = [
  'ui_ux',
  'implementation_engineering',
  'delivery_scrum',
  'security',
  'quality',
  'architecture_team_lead'
] as const
type StandardWorkerType = (typeof STANDARD_WORKER_TYPES)[number]

/** A user-defined slot perspective; its label and mission carry the meaning. */
export const CUSTOM_WORKER_TYPE = 'custom'
export type WorkerType = StandardWorkerType | typeof CUSTOM_WORKER_TYPE

interface WorkerTypeInfo {
  displayName: string
  description: string
  /** What this perspective must check before work it touches may conclude. */
  reviewContract: string
}

export const WORKER_TYPE_INFO: Readonly<Record<WorkerType, WorkerTypeInfo>> = {
  ui_ux: {
    displayName: 'UI/UX',
    description: 'Journeys, information architecture, interaction, accessibility and visual evidence.',
    reviewContract: 'Reviews journeys, information architecture, interaction, accessibility and visual evidence.'
  },
  implementation_engineering: {
    displayName: 'Implementation engineering',
    description: 'Source architecture, interfaces, dependencies, feasibility and implementation risks.',
    reviewContract: 'Reviews source architecture, interfaces, dependencies, feasibility and implementation risks.'
  },
  delivery_scrum: {
    displayName: 'Delivery/Scrum',
    description: 'Scope, ticket boundaries, graph, sequencing, resource risk and likelihood of success.',
    reviewContract: 'Reviews scope, ticket boundaries, graph, sequencing, resource risk and likelihood of success.'
  },
  security: {
    displayName: 'Security',
    description: 'Authority, trust boundaries, privacy, abuse cases, unsafe defaults and mitigations.',
    reviewContract: 'Reviews authority, trust boundaries, privacy, abuse cases, unsafe defaults and mitigations.'
  },
  quality: {
    displayName: 'Quality',
    description: 'Acceptance, deterministic tests, end-to-end proof, failure cases and release evidence.',
    reviewContract: 'Reviews acceptance, deterministic tests, end-to-end proof, failure cases and release evidence.'
  },
  architecture_team_lead: {
    displayName: 'Architecture/team lead',
    description: 'Boundaries, integration, tradeoffs, maintainability and conflicts between recommendations.',
    reviewContract: 'Reviews boundaries, integration, tradeoffs, maintainability and conflicts between recommendations.'
  },
  custom: {
    displayName: 'Custom',
    description: 'A person-defined worker slot described by its label and mission.',
    reviewContract: 'Reviews the work against the mission the person wrote for this slot.'
  }
}

/** One ordered seat in a cult roster. */
export interface RosterSlot {
  /** Stable within the roster; persistence keys on it. */
  id: string
  workerType: WorkerType
  label: string
  mission: string
  /** Required slots count toward the acolyte cap's minimum coverage. */
  required: boolean
}

type PresetKind = 'none' | 'fixed' | 'editable_defaults' | 'supplied'

interface ArchetypeInfo {
  displayName: string
  description: string
  reviewContract: string
  presetKind: PresetKind
  /** Ordered default slots; empty for General and Custom. */
  preset: readonly RosterSlot[]
}

/** A standard-type slot whose mission is its perspective's review contract plus an optional charter note. */
const standardSlot = (workerType: StandardWorkerType, charter = ''): RosterSlot =>
  Object.freeze({
    id: workerType,
    workerType,
    label: WORKER_TYPE_INFO[workerType].displayName,
    mission: `${WORKER_TYPE_INFO[workerType].reviewContract}${charter}`,
    required: true
  })

const ANALYSIS_ONLY = ' Analysis only: report findings and do not implement changes.'

/** A Job hunt seat: a custom role whose label and mission carry the meaning (the full role text is in the run rules). */
const jobHuntSlot = (id: string, label: string, mission: string, required = true): RosterSlot =>
  Object.freeze({ id, workerType: CUSTOM_WORKER_TYPE, label, mission, required })

export const ARCHETYPE_INFO: Readonly<Record<CultArchetype, ArchetypeInfo>> = {
  general: {
    displayName: 'General',
    description: 'A free-form swarm for any charter.',
    reviewContract: 'No required worker types; the Magos chooses who reviews.',
    presetKind: 'none',
    preset: Object.freeze([])
  },
  plan_forge: {
    displayName: 'Plan Forge',
    description: 'Build or review one specific Dark Mechanicus epic plan.',
    reviewContract:
      'Six required, distinct specialists review the plan: UI/UX, implementation engineering, delivery/Scrum, security, quality and architecture/team lead.',
    presetKind: 'fixed',
    preset: Object.freeze(STANDARD_WORKER_TYPES.map((t) => standardSlot(t)))
  },
  delivery: {
    displayName: 'Delivery',
    description: 'Deliver a bounded implementation charter.',
    reviewContract:
      'Architecture/team lead, implementation engineering, quality and delivery/Scrum review the delivery.',
    presetKind: 'editable_defaults',
    preset: Object.freeze([
      standardSlot('architecture_team_lead'),
      standardSlot('implementation_engineering'),
      standardSlot('quality'),
      standardSlot('delivery_scrum')
    ])
  },
  audit_red_team: {
    displayName: 'Audit / Red Team',
    description: 'Challenge a product, plan or change without implementing it.',
    reviewContract:
      'Security, quality, architecture/team lead and implementation engineering review the target; analysis-only charter.',
    presetKind: 'editable_defaults',
    preset: Object.freeze([
      standardSlot('security', ANALYSIS_ONLY),
      standardSlot('quality', ANALYSIS_ONLY),
      standardSlot('architecture_team_lead', ANALYSIS_ONLY),
      standardSlot('implementation_engineering', ANALYSIS_ONLY)
    ])
  },
  research_creative: {
    displayName: 'Research / Creative',
    description: 'Explore, prototype or create an artifact such as the Gerry Shrine.',
    reviewContract: 'UI/UX, implementation engineering and quality review the artifact.',
    presetKind: 'editable_defaults',
    preset: Object.freeze([standardSlot('ui_ux'), standardSlot('implementation_engineering'), standardSlot('quality')])
  },
  custom: {
    displayName: 'Custom',
    description: 'Use a person-defined council.',
    reviewContract: 'The person names required worker slots and their missions; each reviews against its mission.',
    presetKind: 'supplied',
    preset: Object.freeze([])
  },
  job_hunt: {
    displayName: 'Job hunt',
    description: 'Find, vet and target jobs for the person from their founding resume and portfolio.',
    reviewContract:
      'Two recruiters vet every job the Job hunter finds; a Fact Checker verifies each targeted resume against the founding documents.',
    presetKind: 'fixed',
    preset: Object.freeze([
      jobHuntSlot('job_hunter', 'Job hunter', 'Find jobs that match the charter and record each with its evidence.'),
      jobHuntSlot('disgruntled_recruiter', 'Disgruntled Recruiter', 'Challenge every job and reject the ones that do not fit.'),
      jobHuntSlot('outsourcing_recruiter', 'Outsourcing recruiter', 'Target the resume to each kept job.'),
      jobHuntSlot('fact_checker', 'Fact Checker (on demand)', 'Verify each targeted resume against the founding documents.', false)
    ])
  }
}

/** The charter a Job hunt cult starts from: the search the Job hunter works to. */
export const JOB_HUNT_CHARTER_TEMPLATE = [
  '## Job search',
  '',
  '- Target salary (minimum and currency): ',
  '- Location and remote rules: ',
  '- Roles and titles: ',
  '- Seniority: ',
  '- Industries to prefer or avoid: ',
  '- Exclusions (companies, sponsorship, travel): ',
  '- Target number of ready jobs: ',
  '- Job links or files to consider: ',
  '- Portfolio notes: '
].join('\n')

interface MaterializeRosterInput {
  /** Replaces the defaults for Delivery, Audit and Research; the whole roster for Custom. Ignored by Plan Forge, Job hunt and General. */
  slots?: readonly RosterSlot[]
}

/** Freezes a deep copy so a run's roster can never change after creation. */
const freezeRoster = (slots: readonly RosterSlot[]): readonly RosterSlot[] =>
  Object.freeze(slots.map((slot) => Object.freeze({ ...slot })))

/** The roster a run starts with. Pure; the result is deeply frozen. Validate it with `validateRoster`. */
export function materializeRoster(archetype: CultArchetype, input: MaterializeRosterInput = {}): readonly RosterSlot[] {
  const info = ARCHETYPE_INFO[archetype]
  switch (info.presetKind) {
    case 'none':
    case 'fixed':
      return freezeRoster(info.preset)
    case 'editable_defaults':
      return freezeRoster(input.slots ?? info.preset)
    case 'supplied':
      return freezeRoster(input.slots ?? [])
  }
}

interface RosterIssue {
  code:
    | 'blank_id'
    | 'duplicate_id'
    | 'blank_label'
    | 'duplicate_label'
    | 'blank_mission'
    | 'duplicate_mission'
    | 'unknown_worker_type'
    | 'plan_forge_quorum'
    | 'general_has_slots'
    | 'cap_below_required'
  message: string
  slotId?: string
}

interface ValidateRosterInput {
  archetype: CultArchetype
  slots: readonly RosterSlot[]
  /** Maximum concurrent acolytes for the run. */
  cap: number
}

const norm = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase()

const isWorkerType = (value: string): value is WorkerType =>
  value === CUSTOM_WORKER_TYPE || (STANDARD_WORKER_TYPES as readonly string[]).includes(value)

/** Reports blank and duplicate (whitespace/case-insensitive) values of one slot field. */
function checkUnique(slots: readonly RosterSlot[], field: 'id' | 'label' | 'mission', issues: RosterIssue[]): void {
  const seen = new Set<string>()
  for (const slot of slots) {
    const value = norm(slot[field])
    if (!value)
      issues.push({
        code: `blank_${field}`,
        message: `Slot ${field} must not be blank.`,
        slotId: slot.id
      })
    else if (seen.has(value))
      issues.push({
        code: `duplicate_${field}`,
        message: `Slot ${field} "${slot[field].trim()}" is used twice.`,
        slotId: slot.id
      })
    else seen.add(value)
  }
}

/**
 * Checks a roster against its archetype. Run-scoped dynamic types live outside the roster and are
 * additive, so they neither satisfy nor disturb the Plan Forge six.
 */
export function validateRoster({ archetype, slots, cap }: ValidateRosterInput): RosterIssue[] {
  const issues: RosterIssue[] = []
  checkUnique(slots, 'id', issues)
  checkUnique(slots, 'label', issues)
  checkUnique(slots, 'mission', issues)

  for (const slot of slots) {
    if (!isWorkerType(slot.workerType))
      issues.push({
        code: 'unknown_worker_type',
        message: `Unknown worker type "${slot.workerType}".`,
        slotId: slot.id
      })
  }

  if (archetype === 'general' && slots.length > 0)
    issues.push({
      code: 'general_has_slots',
      message: 'General cults have no preset slots.'
    })

  if (archetype === 'plan_forge') {
    const base = ARCHETYPE_INFO.plan_forge.preset
    const intact =
      slots.length === base.length &&
      base.every((b, i) => {
        const s = slots[i]
        return s.id === b.id && s.workerType === b.workerType && s.required
      })
    if (!intact)
      issues.push({
        code: 'plan_forge_quorum',
        message: 'Plan Forge requires exactly its six distinct standard slots, in order and required.'
      })
  }

  const required = slots.filter((s) => s.required).length
  if (!Number.isInteger(cap) || cap < required)
    issues.push({
      code: 'cap_below_required',
      message: `Cap ${cap} is below the ${required} required slots.`
    })

  return issues
}

// ---- Run-scoped dynamic worker types (revision 5) ----

export const MAX_DYNAMIC_WORKER_TYPES = 24
export const DYNAMIC_TYPE_LIMITS = {
  displayName: 80,
  description: 500,
  mission: 2000,
  rationale: 1000
} as const

/** What a member proposes; inert text only. */
export interface DynamicWorkerTypeInput {
  displayName: string
  description: string
  /** Mission and review contract for acolytes of this type. */
  mission: string
  rationale: string
  requiredForConclusion: boolean
}

export interface RunWorkerType {
  /** App-generated, stable within the run; never a built-in id. */
  id: string
  displayName: string
  description: string
  mission: string
  rationale: string
  requiredForConclusion: boolean
  creatorMemberId: string
  createdAt: string
  updatedAt: string
  retiredAt: string | null
}

interface DynamicTypeContext {
  existing: readonly RunWorkerType[]
  creatorMemberId: string
  /** ISO timestamp. */
  now: string
}

/** Why a proposed or retired type is refused: the typed cult error code and its reason. */
type DynamicTypeRefusal =
  | 'invalid_input'
  | 'invalid_state'
  | 'worker_type_name_taken'
  | 'worker_type_limit'
  | 'worker_type_required'
  | 'worker_type_assigned'
type DynamicTypeResult = { ok: true; type: RunWorkerType } | { ok: false; code: DynamicTypeRefusal; error: string }

const BUILT_IN_IDS: ReadonlySet<string> = new Set<string>([...STANDARD_WORKER_TYPES, CUSTOM_WORKER_TYPE])
const BUILT_IN_NAMES: ReadonlySet<string> = new Set(
  Object.values(WORKER_TYPE_INFO).map((info) => norm(info.displayName))
)

/** Trims and bounds the inert text fields; returns the refusal reason as a string. */
function normalizeDynamicFields(
  input: DynamicWorkerTypeInput
): Record<keyof typeof DYNAMIC_TYPE_LIMITS, string> | string {
  const fields = {
    displayName: input.displayName.trim().replace(/\s+/g, ' '),
    description: input.description.trim(),
    mission: input.mission.trim(),
    rationale: input.rationale.trim()
  }
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    if (!fields[key]) return `${key} must not be blank.`
    if (fields[key].length > DYNAMIC_TYPE_LIMITS[key]) return `${key} exceeds ${DYNAMIC_TYPE_LIMITS[key]} characters.`
  }
  return fields
}

/** Validates a proposed type and returns it with a run-local id (`dyn_<n>`), or the reason it is refused. */
export function createRunWorkerType(input: DynamicWorkerTypeInput, ctx: DynamicTypeContext): DynamicTypeResult {
  if (ctx.existing.length >= MAX_DYNAMIC_WORKER_TYPES)
    return {
      ok: false,
      code: 'worker_type_limit',
      error: `A run may create at most ${MAX_DYNAMIC_WORKER_TYPES} worker types.`
    }
  const fields = normalizeDynamicFields(input)
  if (typeof fields === 'string') return { ok: false, code: 'invalid_input', error: fields }
  const name = norm(fields.displayName)
  if (BUILT_IN_NAMES.has(name) || BUILT_IN_IDS.has(name.replace(/[\s/-]+/g, '_')))
    return {
      ok: false,
      code: 'worker_type_name_taken',
      error: `"${fields.displayName}" collides with a built-in worker type.`
    }
  if (ctx.existing.some((t) => norm(t.displayName) === name))
    return {
      ok: false,
      code: 'worker_type_name_taken',
      error: `"${fields.displayName}" already exists in this run.`
    }
  if (!ctx.creatorMemberId.trim()) return { ok: false, code: 'invalid_input', error: 'creatorMemberId must not be blank.' }
  return {
    ok: true,
    type: Object.freeze({
      id: `dyn_${ctx.existing.length + 1}`,
      ...fields,
      requiredForConclusion: input.requiredForConclusion,
      creatorMemberId: ctx.creatorMemberId,
      createdAt: ctx.now,
      updatedAt: ctx.now,
      retiredAt: null
    })
  }
}

/** Required types are immutable; optional types retire only while no acolyte holds them. */
export function retireRunWorkerType(type: RunWorkerType, assignedCount: number, now: string): DynamicTypeResult {
  if (type.requiredForConclusion) return { ok: false, code: 'worker_type_required', error: 'A required worker type cannot be retired.' }
  if (assignedCount > 0) return { ok: false, code: 'worker_type_assigned', error: 'A worker type cannot retire while assigned.' }
  if (type.retiredAt) return { ok: false, code: 'invalid_state', error: 'Worker type is already retired.' }
  return {
    ok: true,
    type: Object.freeze({ ...type, retiredAt: now, updatedAt: now })
  }
}
