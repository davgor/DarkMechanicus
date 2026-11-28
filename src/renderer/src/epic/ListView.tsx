import { useMemo } from 'react'
import { OptionalBadge, OptionalCount } from '../components/OptionalBadge'
import { PageControls, usePage } from '../components/PageControls'
import { WorkingHourglass } from '../graph/WorkingHourglass'
import type { ListRow, ListSection } from './listSections'
import { StateLabel } from './StatePill'

interface ListViewProps {
  sections: ListSection[]
  selectedTicketId: string | null
  onSelect(ticketId: string): void
  /** The hourglass of a ticket being worked on was clicked: open the live activity of that attempt. */
  onOpenActivity(ticketId: string, attemptId: string): void
}

interface RowProps {
  row: ListRow
  selected: boolean
  onSelect(ticketId: string): void
  onOpenActivity(ticketId: string, attemptId: string): void
}

function Row(props: RowProps): JSX.Element {
  const { row, onOpenActivity } = props
  const attemptId = row.working
  return (
    <tr className={props.selected ? 'is-selected' : undefined}>
      <td className="ew-mono">
        <button type="button" className="ew-link" onClick={() => props.onSelect(row.id)}>
          {row.key}
        </button>
      </td>
      <td>
        {row.title}
        {row.optional ? <OptionalBadge className="ew-list-optional" /> : null}
      </td>
      <td>{row.status}</td>
      <td>
        <span className="ew-list-state">
          <StateLabel tone={row.badge.tone} label={row.badge.label} />
          {attemptId === null ? null : <WorkingHourglass ticketKey={row.key} onOpen={() => onOpenActivity(row.id, attemptId)} />}
        </span>
      </td>
      <td>{row.priority}</td>
      <td>
        {row.tags.map((tag) => (
          <span key={tag} className="ew-chip">
            {tag}
          </span>
        ))}
      </td>
    </tr>
  )
}

const TICKETS_PER_PAGE = 40

function sectionOffsets(input: ListSection[], selectedId: string | null) {
  let total = 0
  let selected = -1
  const sections = input.map(section => {
    const offset = total
    total += section.rows.length
    if (selected === -1 && selectedId !== null) {
      const index = section.rows.findIndex(row => row.id === selectedId)
      if (index !== -1) selected = offset + index
    }
    return { section, offset }
  })
  return { sections, total, selected }
}

/** Supporting table view of the plan, grouped by sprint. */
export function ListView(props: ListViewProps): JSX.Element {
  const groups = useMemo(() => sectionOffsets(props.sections, props.selectedTicketId), [props.sections, props.selectedTicketId])
  const page = usePage(groups.total, TICKETS_PER_PAGE, groups.selected)
  const paged = groups.total > TICKETS_PER_PAGE
  return (
    <div className="ew-list" aria-label="Plan list">
      <PageControls page={page} label="plan tickets" />
      {groups.sections.filter(({ section, offset }) =>
        !paged || section.rows.length > 0 && offset < page.end && offset + section.rows.length > page.start
      ).map(({ section, offset }) => (
        <section key={section.sprintId} className="ew-list-section" aria-label={section.heading}>
          <h2 className="ew-list-heading">
            <span className="ew-eyebrow">{section.heading}</span>
            <span>{section.goal}</span>
            <OptionalCount count={section.optionalCount} />
          </h2>
          <table className="ew-table">
            <thead>
              <tr>
                <th scope="col">Key</th>
                <th scope="col">Title</th>
                <th scope="col">Status</th>
                <th scope="col">Execution</th>
                <th scope="col">Priority</th>
                <th scope="col">Tags</th>
              </tr>
            </thead>
            <tbody>
              {section.rows.slice(Math.max(0, page.start - offset), page.end - offset).map((row) => (
                <Row
                  key={row.id}
                  row={row}
                  selected={row.id === props.selectedTicketId}
                  onSelect={props.onSelect}
                  onOpenActivity={props.onOpenActivity}
                />
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  )
}
