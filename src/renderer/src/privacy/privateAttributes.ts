/**
 * The words the browser draws from attributes and fields, where no highlight reaches: the tooltip of a `title`, a list's
 * options, a field's placeholder and its value. A tooltip and an option get words in place of their details, and keep the
 * real ones for assistive technology; a field draws dots.
 */
import { PLACEHOLDERS } from '../../../shared/privacy/privateDetails'
import { findCovered, isCovered } from './privateState'

const READ = '[title],option,optgroup,input,textarea'
/** The attributes to watch for a change. */
export const READ_ATTRIBUTES = ['title', 'label', 'placeholder', 'value']

/** What an attribute held before its details were replaced, and what it holds since. */
interface Replaced {
  original: string | null
  /** The words drawn without the replacement. */
  real: string
  shown: string
  /** The attribute that tells assistive technology the real words, when it was free. */
  spoken: string | null
}

const titles = new WeakMap<Element, Replaced>()
const labels = new WeakMap<Element, Replaced>()

function withoutCovered(text: string): string {
  let result = ''
  let at = 0
  for (const { start, end, kind } of findCovered(text)) {
    if (!isCovered(text.slice(start, end), kind)) continue
    result += text.slice(at, start) + (kind === 'unread' || kind === 'cut' ? '[hidden text]' : PLACEHOLDERS[kind])
    at = end
  }
  return result + text.slice(at)
}

function restore(element: Element, name: string, replaced: Replaced, current: string | null): void {
  if (replaced.spoken !== null) element.removeAttribute(replaced.spoken)
  if (current !== replaced.shown) return
  if (replaced.original === null) element.removeAttribute(name)
  else element.setAttribute(name, replaced.original)
}

/** Whether the words in place of the details still say what they should. */
function stands(element: Element, name: string, { original, real, shown }: Replaced, words: string): boolean {
  return real === (original || words) && element.getAttribute(name) === shown && withoutCovered(real) === shown
}

/** Takes `element`'s words back, if they were replaced, and answers what the attribute holds without that. */
function takeBack(element: Element, name: 'title' | 'label'): string | null {
  const kept = name === 'title' ? titles : labels
  const before = kept.get(element)
  if (before !== undefined) {
    restore(element, name, before, element.getAttribute(name))
    kept.delete(element)
  }
  return element.getAttribute(name)
}

/** Replaces the details `name` draws on `element`; `words` is what is drawn without the attribute. */
function replace(element: Element, name: 'title' | 'label', speakWith: string, words: string): void {
  const kept = name === 'title' ? titles : labels
  const before = kept.get(element)
  // Words that still stand are not written again, as writing them is a change to read.
  if (before !== undefined && stands(element, name, before, words)) return
  const original = takeBack(element, name)
  const real = original || words
  const shown = withoutCovered(real)
  if (shown === real) return
  const spoken = element.hasAttribute(speakWith) ? null : speakWith
  if (spoken !== null) element.setAttribute(spoken, real)
  element.setAttribute(name, shown)
  kept.set(element, { original, real, shown, spoken })
}

const holdsCovered = (text: string): boolean => findCovered(text).some(({ start, end, kind }) => isCovered(text.slice(start, end), kind))

/** Marks a field whose value or placeholder holds a detail; the value's dots give way to the focus. */
function readField(field: HTMLInputElement | HTMLTextAreaElement): void {
  field.toggleAttribute('data-private-field', field !== document.activeElement && holdsCovered(field.value))
  field.toggleAttribute('data-private-placeholder', holdsCovered(field.placeholder))
}

function readElement(element: Element): void {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) readField(element)
  if (element instanceof HTMLOptionElement) replace(element, 'label', 'aria-label', element.text)
  else if (element instanceof HTMLOptGroupElement) replace(element, 'label', 'aria-label', '')
  replace(element, 'title', 'aria-description', '')
}

/** Reads `root` and everything in it. */
export function readAttributes(root: Element): void {
  if (root.closest('.xterm') !== null) return
  readElement(root)
  for (const element of root.querySelectorAll(READ)) if (element.closest('.xterm') === null) readElement(element)
}

/** Reads one element whose own words changed. */
export function readOwnAttributes(element: Element): void {
  if (element.closest('.xterm') === null) readElement(element)
}

/** Reads a field again when the focus or its value moves; `focusout` comes before the field loses the focus. */
export function onFieldEvent(event: Event): void {
  const field = event.target
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.closest('.xterm') !== null) return
  if (event.type === 'focusout') queueMicrotask(() => readField(field))
  else readField(field)
}
