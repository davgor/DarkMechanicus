import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { usePersistentState } from '../app/usePersistentState'

/**
 * The person's size for every GUI chat composer: the text area's height and the card's width (null: the reading
 * column's full width). It stays put while text is typed and sent; only the edge handles change it.
 */
interface ComposerSize {
  height: number
  width: number | null
}

export const COMPOSER_SIZE_KEY = 'dm.chatComposer.size'
/**
 * Three lines of the border-box text area: 21 px lines (the body's 14 px text, which the composer inherits, at its
 * line-height of 1.5) plus its 8 px of padding.
 */
export const DEFAULT_HEIGHT = 71
/** One whole line plus the padding, so no line is ever cut off. */
export const MIN_HEIGHT = 29
export const MIN_WIDTH = 280
/** The text area grows to at most this share of the chat pane. */
const MAX_PANE_SHARE = 0.6
/** The reading column's widest card (chatComposer.css). */
const COLUMN_PX = 760
/** The card's side margins together (chatComposer.css `calc(100% - 32px)`). */
const GUTTER_PX = 32
/** One arrow-key press. */
export const KEY_STEP = 16

const DEFAULT_SIZE: ComposerSize = { height: DEFAULT_HEIGHT, width: null }

function isComposerSize(value: unknown): value is ComposerSize {
  if (typeof value !== 'object' || value === null) return false
  const { height, width } = value as Record<string, unknown>
  return typeof height === 'number' && Number.isFinite(height) && height >= MIN_HEIGHT
    && (width === null || (typeof width === 'number' && Number.isFinite(width) && width >= MIN_WIDTH))
}

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, value)))
}

/** The tallest the text area may be: a share of the chat pane, or unbounded when the pane is not laid out. */
function maxHeight(card: HTMLElement | null): number {
  const pane = card?.closest<HTMLElement>('.agent-chat') ?? card?.parentElement ?? null
  const height = pane?.clientHeight ?? 0
  return height > 0 ? Math.max(MIN_HEIGHT, height * MAX_PANE_SHARE) : Number.POSITIVE_INFINITY
}

/** The widest the card may be: the reading column inside its container, or unbounded when it is not laid out. */
function maxWidth(card: HTMLElement | null): number {
  const column = card?.parentElement?.clientWidth ?? 0
  return column > 0 ? Math.max(MIN_WIDTH, Math.min(COLUMN_PX, column - GUTTER_PX)) : Number.POSITIVE_INFINITY
}

interface ComposerResize {
  /** The composer card, whose width the right edge drags. */
  card: RefObject<HTMLFormElement>
  /** The text area, whose height the bottom edge drags. */
  area: RefObject<HTMLTextAreaElement>
  size: ComposerSize
  setHeight(height: number): void
  setWidth(width: number | null): void
}

export function useComposerSize(): ComposerResize {
  const card = useRef<HTMLFormElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const [size, setSize] = usePersistentState(COMPOSER_SIZE_KEY, DEFAULT_SIZE, isComposerSize)
  return {
    card,
    area,
    size,
    setHeight: (height) => setSize((current) => ({ ...current, height: clamp(height, MIN_HEIGHT, maxHeight(card.current)) })),
    setWidth: (width) => setSize((current) => ({
      ...current, width: width === null ? null : clamp(width, MIN_WIDTH, maxWidth(card.current))
    }))
  }
}

/** The card's two edge handles: the bottom one for the text area's height, the right one for the card's width. */
export function ComposerResizeHandles({ resize }: { resize: ComposerResize }): JSX.Element {
  return <><ResizeHandle axis="height" resize={resize} /><ResizeHandle axis="width" resize={resize} /></>
}

/**
 * An edge handle: the bottom edge drags the text area's height, the right edge the card's width. The card is
 * centred, so a width drag widens it by twice the pointer's travel and the right edge follows the pointer. Arrow
 * keys step it; a double-click restores the default.
 */
function ResizeHandle({ axis, resize }: { axis: 'height' | 'width'; resize: ComposerResize }): JSX.Element {
  const { card, area } = resize
  const drag = useRef<{ pointer: number; from: number; start: number } | null>(null)
  const vertical = axis === 'height'
  const current = (): number => vertical
    ? resize.size.height
    : resize.size.width ?? card.current?.getBoundingClientRect().width ?? MIN_WIDTH
  const apply = (value: number): void => { if (vertical) resize.setHeight(value); else resize.setWidth(value) }
  function down(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const start = vertical ? area.current?.getBoundingClientRect().height || resize.size.height : current()
    drag.current = { pointer: event.pointerId, from: vertical ? event.clientY : event.clientX, start }
  }
  function move(event: PointerEvent<HTMLDivElement>): void {
    const active = drag.current
    if (active === null || active.pointer !== event.pointerId) return
    const travel = (vertical ? event.clientY : event.clientX) - active.from
    apply(active.start + (vertical ? travel : 2 * travel))
  }
  /** Ends the drag; a release lands at its own point too, as Chromium can coalesce the last move into it. */
  function up(event: PointerEvent<HTMLDivElement>): void {
    if (drag.current?.pointer !== event.pointerId) return
    if (event.type === 'pointerup') move(event)
    drag.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }
  function key(event: KeyboardEvent<HTMLDivElement>): void {
    const grow = vertical ? 'ArrowDown' : 'ArrowRight'
    const shrink = vertical ? 'ArrowUp' : 'ArrowLeft'
    if (event.key !== grow && event.key !== shrink) return
    event.preventDefault()
    apply(current() + (event.key === grow ? KEY_STEP : -KEY_STEP))
  }
  const value = vertical ? resize.size.height : resize.size.width
  return (
    <div className={`chat-composer-resize chat-composer-resize-${axis}`} role="separator" tabIndex={0}
      aria-orientation={vertical ? 'horizontal' : 'vertical'} aria-label={vertical ? 'Resize message height' : 'Resize message width'}
      aria-valuenow={value ?? undefined} aria-valuemin={vertical ? MIN_HEIGHT : MIN_WIDTH}
      title={vertical ? 'Drag to change the height · double-click to reset' : 'Drag to change the width · double-click to reset'}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
      onDoubleClick={vertical ? () => resize.setHeight(DEFAULT_HEIGHT) : () => resize.setWidth(null)} />
  )
}
