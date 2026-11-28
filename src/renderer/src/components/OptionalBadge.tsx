import { classNames } from './classNames'
import { Icon } from './Icon'
import './optionalBadge.css'

/** Hover text shared by every optional marker: what an optional ticket is for. */
export const OPTIONAL_HINT = 'Optional: an alternative route to a completion another ticket also reaches; the sprint can pass without it.'

/**
 * The one marker of an optional ticket, everywhere tickets show: the route-fork icon plus the word, so neither color
 * nor the icon carries the meaning alone. `compact` is the small uppercase pill of a graph card.
 */
export function OptionalBadge(props: { compact?: boolean; className?: string }): JSX.Element {
  return (
    <span
      className={classNames('optional-badge', props.compact === true ? 'is-compact' : undefined, props.className)}
      role="img"
      aria-label="Optional ticket"
      title={OPTIONAL_HINT}
    >
      <Icon name="optional" size={props.compact === true ? 10 : 12} strokeWidth={1.8} />
      <span>Optional</span>
    </span>
  )
}

/** A sprint header's count of its optional tickets; nothing when it has none. */
export function OptionalCount(props: { count: number; className?: string }): JSX.Element | null {
  if (props.count === 0) {
    return null
  }
  const label = props.count === 1 ? '1 optional ticket' : `${props.count} optional tickets`
  return (
    <span className={classNames('optional-badge', props.className)} role="img" aria-label={label} title={OPTIONAL_HINT}>
      <Icon name="optional" size={12} strokeWidth={1.8} />
      <span>{`${props.count} optional`}</span>
    </span>
  )
}
