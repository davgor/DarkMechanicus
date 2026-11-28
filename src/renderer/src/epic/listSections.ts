/** Pure view model for the list view: tickets grouped by sprint. */
import type { TicketContent, TicketPriority } from '../../../shared/domain/bundle'
import { WORK_STATUS_LABELS } from '../../../shared/domain/status'
import { badgeResolver, type GraphInput, type TicketBadge } from '../graph/graphModel'
import { workingAttempts } from '../graph/workingAttempts'

export interface ListRow {
  id: string
  key: string
  title: string
  /** Lifecycle status ("—" for tickets that exist only in the draft). */
  status: string
  badge: TicketBadge
  priority: string
  tags: string[]
  optional: boolean
  /** The attempt being worked on (claimed or running) in the Saved view of a run; null for any other ticket. */
  working: string | null
}

export interface ListSection {
  sprintId: string
  heading: string
  goal: string
  rows: ListRow[]
  /** How many of the sprint's tickets are optional; the heading shows the count when there are any. */
  optionalCount: number
}

const PRIORITY_LABELS: Record<TicketPriority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  critical: 'Critical'
}

export function listSections(input: GraphInput): ListSection[] {
  const badge = badgeResolver(input)
  const working = input.mode === 'saved' ? workingAttempts(input.run) : new Map<string, string>()
  const tickets = new Map(input.plan.bundle.tickets.map((item) => [item.id, item]))
  const rowOf = (item: TicketContent): ListRow => {
    const status = input.statuses.get(item.id)
    return {
      id: item.id,
      key: item.key,
      title: item.title,
      status: status ? WORK_STATUS_LABELS[status] : '—',
      badge: badge(item.id),
      priority: PRIORITY_LABELS[item.priority],
      tags: item.tags,
      optional: item.optional,
      working: working.get(item.id) ?? null
    }
  }
  return [...input.plan.bundle.sprints]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((sprint) => {
      const rows = sprint.ticketIds.flatMap((id) => {
        const item = tickets.get(id)
        return item ? [rowOf(item)] : []
      })
      return {
        sprintId: sprint.id,
        heading: `SPRINT ${sprint.ordinal}`,
        goal: sprint.goal.trim() === '' ? 'No goal yet' : sprint.goal,
        rows,
        optionalCount: rows.filter((row) => row.optional).length
      }
    })
}
