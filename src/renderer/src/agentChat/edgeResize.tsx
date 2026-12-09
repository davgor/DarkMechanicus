import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { usePersistentState } from '../app/usePersistentState'
import './edgeResize.css'

type Axis = 'height' | 'width'

/** A person-set box size; null on an axis leaves that axis to the layout (the box fills or takes its CSS size). */
interface EdgeSize {
  height: number | null
  width: number | null
}

/** What one resizable box allows; each kind of box (the composer, the transcript) has one, shared by every GUI chat. */
export interface EdgeResizeSpec {
  /** The localStorage key its size is remembered under. */
  key: string
  /** The size before the person sets one, and what a double-click on a handle restores. */
  defaults: EdgeSize
  min: Record<Axis, number>
  /** The largest the axis may be for the box's current layout; Infinity when it is not laid out. */
  max: Record<Axis, (box: HTMLElement) => number>
  /**
   * What the height applies to: the box itself, which then stops filling its column (flex `0 1 auto`: it still gives
   * way when the window is too small), or an inner element (the composer's text area).
   */
  heightOn: 'box' | 'inner'
  /** A centred box grows on both sides, so a width drag changes it by twice the travel and its edge follows the pointer. */
  centred: boolean
  /** The handles' accessible names, such as `Resize message height`. */
  labels: Record<Axis, string>
}

/** One arrow-key press on a handle. */
export const KEY_STEP = 16

interface EdgeResize<Box extends HTMLElement, Inner extends HTMLElement> {
  spec: EdgeResizeSpec
  /** The box: its bottom and right edges hold the handles. */
  box: RefObject<Box>
  /** The element the height applies to when `spec.heightOn` is `inner`. */
  inner: RefObject<Inner>
  size: EdgeSize
  /** Inline styles for the box and the inner element; undefined where nothing is set. */
  boxStyle: CSSProperties | undefined
  innerStyle: CSSProperties | undefined
  /** Sets an axis, clamped to the spec; null hands it back to the layout. */
  set(axis: Axis, value: number | null): void
}

const AXES = {
  height: { pointer: 'clientY', grow: 'ArrowDown', shrink: 'ArrowUp', orientation: 'horizontal' },
  width: { pointer: 'clientX', grow: 'ArrowRight', shrink: 'ArrowLeft', orientation: 'vertical' }
} as const

function isSide(value: unknown, min: number): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= min)
}

function styles({ heightOn }: EdgeResizeSpec, { height, width }: EdgeSize): Pick<EdgeResize<HTMLElement, HTMLElement>, 'boxStyle' | 'innerStyle'> {
  const boxHeight = heightOn === 'box' && height !== null ? { height, flex: '0 1 auto' } : null
  const boxStyle = width === null && boxHeight === null ? undefined : { ...boxHeight, width: width ?? undefined }
  return { boxStyle, innerStyle: heightOn === 'inner' && height !== null ? { height } : undefined }
}

/** The person's size for one kind of box, clamped to the spec and remembered in localStorage. */
export function useEdgeResize<Box extends HTMLElement, Inner extends HTMLElement = Box>(spec: EdgeResizeSpec): EdgeResize<Box, Inner> {
  const box = useRef<Box>(null)
  const inner = useRef<Inner>(null)
  const [size, setSize] = usePersistentState(spec.key, spec.defaults, (value: unknown): value is EdgeSize => {
    if (typeof value !== 'object' || value === null) return false
    const { height, width } = value as Record<string, unknown>
    return isSide(height, spec.min.height) && isSide(width, spec.min.width)
  })
  function set(axis: Axis, value: number | null): void {
    const max = box.current === null ? Number.POSITIVE_INFINITY : spec.max[axis](box.current)
    const next = value === null ? null : Math.round(Math.max(spec.min[axis], Math.min(max, value)))
    setSize((current) => ({ ...current, [axis]: next }))
  }
  return { spec, box, inner, size, set, ...styles(spec, size) }
}

/** The box's two edge handles: the bottom one for its height, the right one for its width. The box must be positioned. */
export function EdgeResizeHandles<Box extends HTMLElement, Inner extends HTMLElement>({ resize }: { resize: EdgeResize<Box, Inner> }): JSX.Element {
  return <><EdgeHandle axis="height" resize={resize} /><EdgeHandle axis="width" resize={resize} /></>
}

/** Two presses on one handle this close in time (ms) and place (px) are a double-click. */
const DOUBLE_PRESS_MS = 500
const DOUBLE_PRESS_PX = 4

/**
 * Whether this press repeats `last` closely enough to be a double-click. The handle detects it from its own presses: it
 * cancels `pointerdown`'s default (no text selection mid-drag), and Chromium then counts no clicks and fires no
 * `dblclick` for it.
 */
function secondPress(last: { at: number; x: number; y: number } | null, at: number, event: PointerEvent): boolean {
  return last !== null && at - last.at <= DOUBLE_PRESS_MS
    && Math.abs(event.clientX - last.x) <= DOUBLE_PRESS_PX && Math.abs(event.clientY - last.y) <= DOUBLE_PRESS_PX
}

/**
 * An edge handle. A drag measures where the box is now (an unset axis has no number of its own) and sets the axis to
 * that plus the pointer's travel; arrow keys step it; a double-click restores the spec's default.
 */
function EdgeHandle<Box extends HTMLElement, Inner extends HTMLElement>({ axis, resize }: { axis: Axis; resize: EdgeResize<Box, Inner> }): JSX.Element {
  const { spec, box, inner, size } = resize
  const { pointer, grow, shrink, orientation } = AXES[axis]
  const drag = useRef<{ pointer: number; from: number; start: number; moved: boolean } | null>(null)
  const lastPress = useRef<{ at: number; x: number; y: number } | null>(null)
  const scale = axis === 'width' && spec.centred ? 2 : 1
  const measured = (): number => {
    const target = axis === 'height' && spec.heightOn === 'inner' ? inner.current : box.current
    return target?.getBoundingClientRect()[axis] || (size[axis] ?? spec.min[axis])
  }
  function down(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    const at = performance.now()
    if (secondPress(lastPress.current, at, event)) {
      lastPress.current = null
      resize.set(axis, spec.defaults[axis])
      return
    }
    lastPress.current = { at, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointer: event.pointerId, from: event[pointer], start: measured(), moved: false }
  }
  /** Follows the pointer once it has left its press point: a click (no travel) leaves an unset axis to the layout. */
  function move(event: PointerEvent<HTMLDivElement>): void {
    const active = drag.current
    if (active === null || active.pointer !== event.pointerId || (!active.moved && event[pointer] === active.from)) return
    active.moved = true
    resize.set(axis, active.start + scale * (event[pointer] - active.from))
  }
  /** Ends the drag; a release lands at its own point too, as Chromium can coalesce the last move into it. */
  function up(event: PointerEvent<HTMLDivElement>): void {
    if (drag.current?.pointer !== event.pointerId) return
    if (event.type === 'pointerup') move(event)
    drag.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }
  function key(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== grow && event.key !== shrink) return
    event.preventDefault()
    resize.set(axis, (size[axis] ?? measured()) + (event.key === grow ? KEY_STEP : -KEY_STEP))
  }
  return (
    <div className={`edge-resize edge-resize-${axis}`} role="separator" tabIndex={0} aria-orientation={orientation}
      aria-label={spec.labels[axis]} aria-valuenow={size[axis] ?? undefined} aria-valuemin={spec.min[axis]}
      title={`Drag to change the ${axis} · double-click to reset`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key} />
  )
}
