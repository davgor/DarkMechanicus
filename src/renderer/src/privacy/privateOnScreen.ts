/**
 * Hides private details in everything the window draws, while private-details mode is on. Each detail sits under a bar,
 * a CSS Custom Highlight over its words (`private.css`), so the page itself does not change: copying, selecting and
 * assistive technology keep the words. A `MutationObserver` reads what changed again before the next frame is drawn.
 *
 * Text is read by block (`blockOf`), so a detail drawn in several inline elements is found whole, and a change costs one
 * block however long the page is. Terminals draw their own covers and are left out.
 *
 * What fails stays covered: a block that cannot be read is covered whole, and when no bar can be drawn, or a change cannot
 * be read at all, the whole window is hidden (`hideWindow`).
 *
 * A click that starts and ends on a bar shows its words everywhere, and does nothing else; Esc hides all shown words
 * first, and reaches a dialog only when there were none.
 */
import { onFieldEvent, readAttributes, readOwnAttributes, READ_ATTRIBUTES } from './privateAttributes'
import { addRevealed, clearRevealed, findCovered, isCovered, privateState, setState, type PrivateMode } from './privateState'
import { hideTip, showTip } from './privateTip'
import { findInParts, partAt, type ScreenDetailKind } from './screenDetails'
import './private.css'

const HIGHLIGHT = 'dm-private'
/** Never read as text: code, what fields and lists draw (`privateAttributes.ts`), terminals and the mode's own words. */
const SKIP = 'script,style,noscript,template,textarea,input,select,datalist,.xterm,[data-private-own]'
/** Elements that do not end the text around them. */
const INLINE = new Set(('a abbr b bdi bdo cite code del dfn em font i ins kbd label mark q s samp small span strong sub sup '
  + 'time tspan u var wbr').split(' '))

interface Hidden {
  text: string
  kind: ScreenDetailKind
  range: StaticRange
}

/** The blocks that hold details, and the details of each in order. */
const blocks = new Map<Element, Hidden[]>()
/** The one highlight, kept and changed in place; undefined where the engine has none (jsdom). */
let bars: Highlight | undefined
let observer: MutationObserver | null = null
/** The words the press in progress went down on, and came up on. */
let pressed: string | null = null

/** The element whose text `element` is part of: itself, or the nearest one around it that is not inline. */
function blockOf(element: Element): Element {
  let block = element
  while (INLINE.has(block.localName) && block.parentElement !== null) block = block.parentElement
  return block
}

/** The runs of text `block` draws, each without a break inside; text of the blocks in it is theirs. */
function runsOf(block: Element): Text[][] {
  const runs: Text[][] = []
  let run: Text[] = []
  const end = (): void => {
    if (run.length > 0) runs.push(run)
    run = []
  }
  const read = (parent: Node): void => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      if (child instanceof Text) {
        if (child.data !== '') run.push(child)
      } else if (child instanceof Element) {
        if (INLINE.has(child.localName) && !child.matches(SKIP)) read(child)
        else end()
      }
    }
  }
  read(block)
  end()
  return runs
}

/** Whether the layout sets two text nodes apart, as a flex row does with its `<span>`s. */
function laidOutApart(left: Text, right: Text): boolean {
  const ends = [[left, right], [right, left]] as const
  return ends.some(([from, to]) => {
    for (let element = from.parentElement; element !== null && !element.contains(to); element = element.parentElement) {
      if (getComputedStyle(element).display !== 'inline') return true
    }
    return false
  })
}

function detailsIn(run: readonly Text[]): Hidden[] {
  const parts = run.map((node) => node.data)
  const finds = findInParts(parts, findCovered, (left, right) => laidOutApart(run[left]!, run[right]!))
  if (finds.length === 0) return []
  const text = parts.join('')
  const starts: number[] = []
  let length = 0
  for (const part of parts) {
    starts.push(length)
    length += part.length
  }
  return finds.map(({ start, end, kind }) => {
    const first = partAt(starts, start)
    const last = partAt(starts, end - 1)
    const range = new StaticRange({
      startContainer: run[first]!, startOffset: start - starts[first]!, endContainer: run[last]!, endOffset: end - starts[last]!
    })
    return { text: text.slice(start, end), kind, range }
  })
}

function forget(block: Element): void {
  for (const { range } of blocks.get(block) ?? []) bars?.delete(range)
  blocks.delete(block)
}

function draw(details: readonly Hidden[]): void {
  for (const { text, kind, range } of details) {
    if (isCovered(text, kind)) bars?.add(range)
    else bars?.delete(range)
  }
}

/** All the text of `block`, for when its details cannot be told. */
function wholeBlock(block: Element): Hidden[] {
  return runsOf(block).map((run) => ({
    text: run.map((node) => node.data).join(''),
    kind: 'unread',
    range: new StaticRange({ startContainer: run[0]!, startOffset: 0, endContainer: run.at(-1)!, endOffset: run.at(-1)!.length })
  }))
}

function readBlock(block: Element): void {
  let details: Hidden[]
  try {
    details = runsOf(block).flatMap(detailsIn)
  } catch {
    details = wholeBlock(block)
  }
  forget(block)
  if (details.length === 0) return
  blocks.set(block, details)
  draw(details)
}

/** Adds `root`'s block and every block inside `root` to `found`. */
function collectBlocks(root: Element, found: Set<Element>): void {
  if (root.closest(SKIP) !== null) return
  found.add(blockOf(root))
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (node) => {
    if ((node as Element).matches(SKIP)) return NodeFilter.FILTER_REJECT
    return INLINE.has((node as Element).localName) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT
  })
  while (walk.nextNode() !== null) found.add(walk.currentNode as Element)
}

function readAll(): void {
  const found = new Set<Element>()
  collectBlocks(document.body, found)
  for (const block of found) readBlock(block)
  readAttributes(document.body)
}

/** A change inside `target` itself: its block's text, or the words a field or an option draws. */
function collectChanged(target: Element, found: Set<Element>): void {
  const field = target.closest('option,textarea')
  if (field !== null) readOwnAttributes(field)
  else if (target.closest(SKIP) === null) found.add(blockOf(target))
}

/** Reads what a record put in the page, and adds the blocks whose text it changed to `found`. */
function collectRecord({ type, target, addedNodes }: MutationRecord, found: Set<Element>): void {
  const element = target instanceof Element ? target : target.parentElement
  if (element === null || !element.isConnected) return
  if (type === 'attributes') {
    readOwnAttributes(element)
    return
  }
  collectChanged(element, found)
  for (const node of addedNodes) {
    if (!(node instanceof Element) || !node.isConnected) continue
    collectBlocks(node, found)
    readAttributes(node)
  }
}

function readMutations(records: readonly MutationRecord[]): void {
  const found = new Set<Element>()
  for (const record of records) collectRecord(record, found)
  if (records.some(({ removedNodes }) => removedNodes.length > 0)) {
    for (const block of blocks.keys()) if (!block.isConnected) forget(block)
  }
  for (const block of found) readBlock(block)
}

const onMutations = (records: readonly MutationRecord[]): void => orHide(() => readMutations(records))

interface Pointed {
  text: string
  kind: ScreenDetailKind
  box: DOMRect
}

/** The box of `range` that holds the point. */
function boxAt({ startContainer, startOffset, endContainer, endOffset }: StaticRange, x: number, y: number): DOMRect | undefined {
  const live = document.createRange()
  live.setStart(startContainer, startOffset)
  live.setEnd(endContainer, endOffset)
  return [...live.getClientRects()].find((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
}

/** The covered words under the pointer, if any. */
function pointedAt({ target, clientX, clientY }: PointerEvent): Pointed | null {
  if (!(target instanceof Element)) return null
  const standIn = target.closest<HTMLElement>('[data-private-stand-in]')
  if (standIn !== null) {
    return { text: standIn.textContent ?? '', kind: standIn.dataset.privateKind as ScreenDetailKind, box: standIn.getBoundingClientRect() }
  }
  for (const { text, kind, range } of blocks.get(blockOf(target)) ?? []) {
    const box = isCovered(text, kind) ? boxAt(range, clientX, clientY) : undefined
    if (box !== undefined) return { text, kind, box }
  }
  return null
}

function onPointerMove(event: PointerEvent): void {
  const pointed = privateState() === 'on' ? pointedAt(event) : null
  if (pointed === null) hideTip()
  else showTip(pointed.kind, pointed.box)
}

/** The words a press at the event would show: text that could not be checked stays covered. */
function pressableAt(event: PointerEvent): string | null {
  const pointed = privateState() === 'on' && event.button === 0 ? pointedAt(event) : null
  return pointed === null || pointed.kind === 'unread' ? null : pointed.text
}

function onPointerDown(event: PointerEvent): void {
  pressed = pressableAt(event)
}

/** Read at the release: by its click, the page may have moved another bar under the pointer. */
function onPointerUp(event: PointerEvent): void {
  if (pressed !== null && pressableAt(event) !== pressed) pressed = null
}

function onClick(event: MouseEvent): void {
  const text = pressed
  pressed = null
  // A click no pointer made, such as Enter on a button, counts no presses.
  if (text === null || event.detail === 0) return
  event.preventDefault()
  event.stopImmediatePropagation()
  hideTip()
  addRevealed(text)
  redraw()
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || !clearRevealed()) return
  event.preventDefault()
  event.stopImmediatePropagation()
  redraw()
}

/** Draws every detail as it now is, after a click showed some or Esc hid them. */
function redraw(): void {
  orHide(() => {
    for (const details of blocks.values()) draw(details)
    readAttributes(document.body)
  })
}

const LISTENERS = [
  ['pointermove', onPointerMove], ['pointerdown', onPointerDown], ['pointerup', onPointerUp], ['click', onClick], ['keydown', onKeyDown],
  ['focusin', onFieldEvent], ['focusout', onFieldEvent], ['input', onFieldEvent]
] as const

function start(): void {
  const highlights = globalThis.CSS?.highlights
  if (highlights === undefined) throw new Error('This engine draws no highlights')
  bars = new Highlight()
  highlights.set(HIGHLIGHT, bars)
  observer = new MutationObserver(onMutations)
  observer.observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: READ_ATTRIBUTES
  })
  for (const [name, listener] of LISTENERS) window.addEventListener(name, listener as EventListener, true)
}

function stop(): void {
  globalThis.CSS?.highlights?.delete(HIGHLIGHT)
  bars = undefined
  observer?.disconnect()
  observer = null
  for (const [name, listener] of LISTENERS) window.removeEventListener(name, listener as EventListener, true)
}

/** Hides the whole window, all but the mode's own notice, until the mode is set again: its text can no longer be covered. */
function hideWindow(): void {
  stop()
  setState({ state: 'unread' }, true)
  hideTip()
  document.documentElement.toggleAttribute('data-private-blind', true)
}

/** Does `work`, which covers what it reads; hides the window when it fails. */
function orHide(work: () => void): void {
  try {
    work()
  } catch (error) {
    console.error('Private details could not be covered:', error)
    hideWindow()
  }
}

/** Turns the covers on or off, or covers everything while it is not known which. Off leaves nothing covered. */
export function setPrivateMode(mode: PrivateMode): void {
  if (mode.state === 'off' && privateState() === 'off') return
  setState(mode)
  pressed = null
  hideTip()
  document.documentElement.toggleAttribute('data-private-unread', mode.state === 'unread')
  document.documentElement.removeAttribute('data-private-blind')
  blocks.clear()
  bars?.clear()
  if (mode.state === 'off') {
    stop()
    readAttributes(document.body)
    return
  }
  orHide(() => {
    if (observer === null) start()
    readAll()
  })
}
