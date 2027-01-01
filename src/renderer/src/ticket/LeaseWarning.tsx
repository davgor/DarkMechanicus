import type { RenewalWarning } from '../../../shared/domain/views'
import { formatShortDate } from '../sidebar/epicStatusLine'
import { clockTime } from './activityView'

function Timestamp({ at }: { at: string }): JSX.Element {
  return <time dateTime={at} title={at}>{formatShortDate(at)} at {clockTime(at)}</time>
}

export function LeaseWarning({ warning }: { warning?: RenewalWarning }): JSX.Element | null {
  if (!warning) return null
  const { count, lastFailureAt, lastRenewedAt } = warning
  return (
    <div className="tp-activity-ended ew-tone-attention" role="status" aria-label="Lease renewal warning">
      <p className="tp-activity-title">{count} automatic lease {count === 1 ? 'renewal' : 'renewals'} failed</p>
      <p className="tp-activity-detail">Last failure <Timestamp at={lastFailureAt} /></p>
      {lastRenewedAt === null ? null : <p className="tp-activity-detail">Last renewal <Timestamp at={lastRenewedAt} /></p>}
    </div>
  )
}
