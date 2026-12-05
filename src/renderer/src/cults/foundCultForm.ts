/**
 * The Found-a-cult form as plain data: its defaults, what choosing an archetype does to it, and the checks that turn it
 * into a cult definition. Pure, so the dialog only renders it and the bounds are tested without a DOM.
 */
import {
  ARCHETYPE_INFO,
  CUSTOM_WORKER_TYPE,
  JOB_HUNT_CHARTER_TEMPLATE,
  validateRoster,
  type CultArchetype,
  type RosterSlot,
  type WorkerType
} from '../../../shared/cults/archetypes'
import type { CultDefinitionInput } from '../../../shared/cults/cultApi'
import type { CultAgent, CultDocumentView, CultView } from '../../../shared/cults/cult'
import type { AgentAuthStatus, AgentId, AgentView } from '../../../shared/desktop/api'
import { formatDuration, parseDuration, parseTimeLimit } from '../../../shared/cults/duration'
import {
  DEFAULT_ACOLYTE_GRACE_MS,
  DEFAULT_CAP,
  DEFAULT_MAGOS_WINDOW_MS,
  backstopMs,
  capIssue,
  shutdownTimingIssue
} from '../../../shared/cults/runState'

/** The hosts, in the order the choice lists them. */
const CULT_HOSTS: readonly CultAgent[] = ['omp', 'antigravity']

/** The default time limit a new cult offers. */
const DEFAULT_TIME_LIMIT = '30m'
/** A Plan Forge needs its six specialists at once. */
const PLAN_FORGE_MIN_CAP = 6

export interface FoundCultDraft {
  archetype: CultArchetype
  name: string
  charter: string
  /** A tracked folder, or null for a project-less cult (its own sanctum). */
  folderPath: string | null
  /** A Plan Forge's target epic in its folder. */
  targetEpicId: string | null
  magosName: string
  magosModelId: string | null
  /** The host the members run on; chosen when founding, never changed afterwards. */
  agent: CultAgent
  /** As typed: a duration such as `30m`, `90hr` or `1d 6h`. */
  timeLimit: string
  unlimited: boolean
  cap: string
  acolyteGrace: string
  magosWindow: string
  slots: RosterSlot[]
  /** The founding documents the cult keeps or main just staged, in order. */
  documents: CultDocumentView[]
  /** Read-only portfolio folders (realpaths), in order. */
  portfolioFolders: string[]
}

type DraftField =
  | 'name'
  | 'charter'
  | 'folder'
  | 'target'
  | 'documents'
  | 'magosName'
  | 'timeLimit'
  | 'cap'
  | 'acolyteGrace'
  | 'magosWindow'

/** Why a Job hunt cult without a founding document is refused. */
const RESUME_MISSING = 'Add your resume (PDF, DOCX, TXT or Markdown).'

export interface DraftCheck {
  /** The definition to save, or null while any field is refused. */
  input: CultDefinitionInput | null
  errors: Partial<Record<DraftField, string>>
  /** Why the roster is refused, one line per issue. */
  rosterIssues: string[]
  /** The derived kill backstop after shutdown starts, while both timings are valid. */
  backstopMs: number | null
}

const copySlots = (slots: readonly RosterSlot[]): RosterSlot[] => slots.map((slot) => ({ ...slot }))

/** A fresh form: General on `agent` (Skitarii by default), 30m, cap 6 and the default timings. */
export function newDraft(magosName: string, folderPath: string | null, agent: CultAgent = 'omp'): FoundCultDraft {
  return {
    archetype: 'general',
    name: '',
    charter: '',
    folderPath,
    targetEpicId: null,
    magosName,
    magosModelId: null,
    agent,
    timeLimit: DEFAULT_TIME_LIMIT,
    unlimited: false,
    cap: String(DEFAULT_CAP),
    acolyteGrace: formatDuration(DEFAULT_ACOLYTE_GRACE_MS),
    magosWindow: formatDuration(DEFAULT_MAGOS_WINDOW_MS),
    slots: [],
    documents: [],
    portfolioFolders: []
  }
}

/** The form for editing a saved cult. */
export function draftOf(cult: CultView): FoundCultDraft {
  return {
    archetype: cult.archetype,
    name: cult.name,
    charter: cult.charter,
    folderPath: cult.folderPath,
    targetEpicId: cult.targetEpicId,
    magosName: cult.magosName,
    magosModelId: cult.magosModelId,
    agent: cult.agent,
    timeLimit: cult.defaultTimeLimitMs === null ? DEFAULT_TIME_LIMIT : formatDuration(cult.defaultTimeLimitMs),
    unlimited: cult.defaultTimeLimitMs === null,
    cap: String(cult.defaultCap),
    acolyteGrace: formatDuration(cult.acolyteGraceMs),
    magosWindow: formatDuration(cult.magosWindowMs),
    slots: copySlots(cult.slots),
    documents: cult.documents.map((document) => ({ ...document })),
    portfolioFolders: [...cult.portfolioFolders]
  }
}

/**
 * Switching archetype loads its preset roster; a Plan Forge raises the cap to six. A Job hunt starts with No folder and
 * fills an empty charter with its template; a written charter is kept.
 */
export function chooseArchetype(draft: FoundCultDraft, archetype: CultArchetype): FoundCultDraft {
  const cap = Number(draft.cap)
  const raise = archetype === 'plan_forge' && (!Number.isInteger(cap) || cap < PLAN_FORGE_MIN_CAP)
  const jobHunt = archetype === 'job_hunt'
  return {
    ...draft,
    archetype,
    charter: jobHunt && !draft.charter.trim() ? JOB_HUNT_CHARTER_TEMPLATE : draft.charter,
    folderPath: jobHunt ? null : draft.folderPath,
    targetEpicId: archetype === 'plan_forge' ? draft.targetEpicId : null,
    slots: copySlots(ARCHETYPE_INFO[archetype].preset),
    cap: raise ? String(PLAN_FORGE_MIN_CAP) : draft.cap
  }
}

/** Whether a Job hunt draft may offer Insert template: its charter is written but does not hold the template. */
export function offersTemplate(draft: FoundCultDraft): boolean {
  return draft.archetype === 'job_hunt' && draft.charter.trim() !== '' && !draft.charter.includes(JOB_HUNT_CHARTER_TEMPLATE)
}

/** Appends the Job hunt template beneath the written charter. */
export function insertTemplate(charter: string): string {
  return `${charter.trimEnd()}\n\n${JOB_HUNT_CHARTER_TEMPLATE}`
}

/** Whether the person may edit slot text (Delivery, Audit, Research, Custom) and reshape the roster (Custom). */
export function rosterEditing(archetype: CultArchetype): { text: boolean; shape: boolean } {
  const kind = ARCHETYPE_INFO[archetype].presetKind
  return { text: kind === 'editable_defaults' || kind === 'supplied', shape: kind === 'supplied' }
}

/** A blank Custom slot with an id not yet in the roster. */
export function blankSlot(slots: readonly RosterSlot[], workerType: WorkerType = CUSTOM_WORKER_TYPE): RosterSlot {
  const taken = new Set(slots.map((slot) => slot.id))
  let n = slots.length + 1
  while (taken.has(`slot_${n}`)) n += 1
  return { id: `slot_${n}`, workerType, label: '', mission: '', required: true }
}

/** Moves the slot at `index` by `step` (−1 up, +1 down); out-of-range moves change nothing. */
export function moveSlot(slots: readonly RosterSlot[], index: number, step: -1 | 1): RosterSlot[] {
  const target = index + step
  if (target < 0 || target >= slots.length) return [...slots]
  const next = [...slots]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

type TimingResult = { ms: number | null; error?: string }

function timing(text: string): TimingResult {
  const parsed = parseDuration(text)
  if (!parsed.ok) return { ms: null, error: parsed.error }
  const issue = shutdownTimingIssue(parsed.ms)
  return issue === null ? { ms: parsed.ms } : { ms: null, error: issue }
}

function timeLimitOf(draft: FoundCultDraft): TimingResult {
  if (draft.unlimited) return { ms: null }
  const parsed = parseTimeLimit(draft.timeLimit)
  if (!parsed.ok) return { ms: null, error: parsed.error }
  return parsed.ms === null ? { ms: null, error: 'Tick Unlimited for a run with no time limit.' } : { ms: parsed.ms }
}

function capOf(draft: FoundCultDraft): { cap: number; error?: string } {
  const cap = /^\s*\d+\s*$/.test(draft.cap) ? Number(draft.cap) : Number.NaN
  const issue = capIssue(cap)
  if (issue !== null) return { cap, error: issue }
  if (draft.archetype === 'plan_forge' && cap < PLAN_FORGE_MIN_CAP)
    return { cap, error: `A Plan Forge needs a cap of at least ${PLAN_FORGE_MIN_CAP}.` }
  return { cap }
}

function placeErrors(draft: FoundCultDraft): Partial<Record<DraftField, string>> {
  const errors: Partial<Record<DraftField, string>> = {}
  if (!draft.name.trim()) errors.name = 'Name the cult.'
  if (!draft.charter.trim()) errors.charter = 'Write the charter the Magos works to.'
  if (!draft.magosName.trim()) errors.magosName = 'Name the Magos.'
  if (draft.archetype === 'plan_forge' && draft.folderPath === null) errors.folder = 'A Plan Forge works in a tracked folder.'
  if (draft.archetype === 'plan_forge' && draft.targetEpicId === null) errors.target = 'Choose the plan this Plan Forge works on.'
  if (draft.archetype === 'job_hunt' && draft.documents.length === 0) errors.documents = RESUME_MISSING
  return errors
}

interface Parsed {
  limit: TimingResult
  cap: { cap: number; error?: string }
  grace: TimingResult
  window: TimingResult
}

function parseAll(draft: FoundCultDraft): Parsed {
  return { limit: timeLimitOf(draft), cap: capOf(draft), grace: timing(draft.acolyteGrace), window: timing(draft.magosWindow) }
}

function fieldErrors(draft: FoundCultDraft, parsed: Parsed): Partial<Record<DraftField, string>> {
  const errors = placeErrors(draft)
  if (parsed.limit.error) errors.timeLimit = parsed.limit.error
  if (parsed.cap.error) errors.cap = parsed.cap.error
  if (parsed.grace.error) errors.acolyteGrace = parsed.grace.error
  if (parsed.window.error) errors.magosWindow = parsed.window.error
  return errors
}

function definitionOf(draft: FoundCultDraft, parsed: Parsed): CultDefinitionInput {
  const place =
    draft.folderPath === null
      ? { scope: 'sanctum' as const, folderPath: null }
      : { scope: 'folder' as const, folderPath: draft.folderPath }
  const sendsSlots = rosterEditing(draft.archetype).text
  return {
    ...place,
    name: draft.name.trim(),
    charter: draft.charter.trim(),
    archetype: draft.archetype,
    targetEpicId: draft.archetype === 'plan_forge' ? draft.targetEpicId : null,
    magosName: draft.magosName.trim(),
    magosModelId: draft.magosModelId,
    agent: draft.agent,
    defaultTimeLimitMs: parsed.limit.ms,
    defaultCap: parsed.cap.cap,
    // Only called with no field errors, and `timing` gives a null ms only together with an error.
    acolyteGraceMs: parsed.grace.ms!,
    magosWindowMs: parsed.window.ms!,
    ...(sendsSlots ? { slots: draft.slots.map((slot) => ({ ...slot, label: slot.label.trim(), mission: slot.mission.trim() })) } : {}),
    documents: draft.documents.map((document) => document.id),
    portfolioFolders: [...draft.portfolioFolders]
  }
}

/** Checks every field against its bounds; the definition is present only when nothing is refused. */
export function checkDraft(draft: FoundCultDraft): DraftCheck {
  const parsed = parseAll(draft)
  const errors = fieldErrors(draft, parsed)
  const cap = Number.isInteger(parsed.cap.cap) ? parsed.cap.cap : 0
  const roster = validateRoster({ archetype: draft.archetype, slots: draft.slots, cap })
  const rosterIssues = roster.filter((issue) => issue.code !== 'cap_below_required' || !errors.cap).map((issue) => issue.message)
  const backstop = parsed.grace.ms !== null && parsed.window.ms !== null ? backstopMs(parsed.grace.ms, parsed.window.ms) : null
  const valid = Object.keys(errors).length === 0 && rosterIssues.length === 0
  return { input: valid ? definitionOf(draft, parsed) : null, errors, rosterIssues, backstopMs: backstop }
}

/** The hosts a new cult may be founded on: the connected agents of those kinds whose own CLI says it is signed in, Skitarii first. */
export function cultHosts(agents: readonly AgentView[], statuses: Readonly<Partial<Record<AgentId, AgentAuthStatus>>>): CultAgent[] {
  const ready = (kind: CultAgent): boolean => agents.some((agent) => agent.kind === kind && statuses[agent.id]?.state === 'signed_in')
  return CULT_HOSTS.filter(ready)
}

/** Choosing a host: the model chosen for the other one is no model of this one. */
export function chooseHost(draft: FoundCultDraft, agent: CultAgent): Partial<FoundCultDraft> {
  return agent === draft.agent ? {} : { agent, magosModelId: null }
}
