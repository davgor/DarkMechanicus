import type { DmClient } from './dmClient'
import { inertJson, type MailApi } from './messaging'

const TYPE = 'dm-project-delivery-standards'
const NOTICE_TYPE = 'dm-project-delivery-standards-notice'
const PROMPTS = ['planned', 'ticket', 'sprint', 'epic'] as const
/** A successful read is reused this long without spawning another `get_project`. */
export const STANDARDS_CACHE_MS = 60_000
/** The standards read's absolute lifetime: writer contention cannot keep its child alive past this. */
export const STANDARDS_LIFETIME_MS = 30_000
/** The shorter end-to-end context deadline also covers descriptor lookup and cancels the child. */
const STANDARDS_WAIT_MS = 3_000

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The approved policy and its project identity as the model reads it, with the revision a change notice names. */
interface Guidance {
  text: string
  revision: number
}

/** Copy only the approved policy and its project identity into the model's context. */
function projectGuidance(project: unknown): Guidance | undefined {
  if (!record(project) || typeof project.projectId !== 'string') return undefined
  const config = project.deliveryStandards
  if (!record(config) || typeof config.revision !== 'number' || !Number.isSafeInteger(config.revision) || !record(config.policy)) return undefined
  const prompts = config.policy.prompts
  const policy = record(prompts) && PROMPTS.every(key => typeof prompts[key] === 'string')
    ? { prompts: Object.fromEntries(PROMPTS.map(key => [key, prompts[key]])) }
    : { legacyPolicy: config.policy }
  return { revision: config.revision, text: [
    'Dark Mechanicus project Delivery Standards. Apply the approved planning and delivery guidance within your assigned project, role and permissions.',
    'Use this revision for new work. Existing work follows the prompt pinned to its item. An explicit Standardize operation can change those requirements; use the current item/claim and any revision notices.',
    inertJson({ projectId: project.projectId, revision: config.revision, ...policy,
      ...(Array.isArray(project.assignedDeliveryRequirements) && { assignedDeliveryRequirements: project.assignedDeliveryRequirements }) })
  ].join('\n') }
}

function noticeText(guidance: Guidance): string {
  return `Dark Mechanicus Delivery Standards for this chat changed; revision ${guidance.revision} is now in effect. `
    + 'The updated guidance is already in this chat\'s Delivery Standards context, so there is no need to read get_project again. '
    + 'Existing claims keep the revision pinned to them.'
}

/** Whether a context message is one this extension injects (or a peer's copy of one); each request rebuilds them. */
function injected(message: unknown): boolean {
  return record(message) && message.role === 'custom' && (message.customType === TYPE || message.customType === NOTICE_TYPE)
}

function custom(customType: string, content: string) {
  return { role: 'custom', customType, display: false, attribution: 'agent', timestamp: 0, content }
}

/** Bound the whole read, including descriptor setup and child teardown, before OMP's context deadline. */
async function readStandards(client: Pick<DmClient, 'run'>) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<undefined>(resolve => {
    timer = setTimeout(() => { resolve(undefined); controller.abort() }, STANDARDS_WAIT_MS)
  })
  try {
    return await Promise.race([deadline, client.run('get_project', {}, controller.signal, { lifetimeMs: STANDARDS_LIFETIME_MS })])
  } finally {
    clearTimeout(timer)
  }
}

/** Share one read per pinned client. While a refresh runs or fails, keep serving the last successful guidance. */
export function attachProjectStandards(pi: Pick<MailApi, 'on'>, client: Pick<DmClient, 'run'>): void {
  let last: { guidance?: Guidance } | undefined
  let delivered: string | undefined | null = null
  let nextRead = -Infinity
  let inflight: Promise<void> | undefined
  const refresh = async () => {
    try {
      const result = await readStandards(client)
      if (result?.ok) last = { guidance: projectGuidance(result.data) }
    } finally {
      nextRead = Date.now() + STANDARDS_CACHE_MS
      inflight = undefined
    }
  }
  const current = async (): Promise<{ guidance?: Guidance; changed: boolean }> => {
    if (Date.now() >= nextRead) inflight ??= refresh()
    if (!last) await inflight
    if (!last) return { changed: false }
    const { guidance } = last
    const changed = delivered !== null && guidance !== undefined && guidance.text !== delivered
    delivered = guidance?.text
    return { guidance, changed }
  }
  pi.on('context', async event => {
    if (!record(event) || !Array.isArray(event.messages)) return
    const messages = event.messages.filter(message => !injected(message))
    const { guidance, changed } = await current()
    if (guidance === undefined) return messages.length === event.messages.length ? undefined : { messages }
    // Append after the live turn so provider compaction keeps guidance and tool results in order.
    return { messages: [...messages, custom(TYPE, guidance.text), ...(changed ? [custom(NOTICE_TYPE, noticeText(guidance))] : [])] }
  })
}
