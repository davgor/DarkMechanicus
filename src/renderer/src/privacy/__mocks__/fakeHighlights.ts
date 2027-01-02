/** The CSS Custom Highlight API and text boxes, which jsdom has neither of. */
import { vi } from 'vitest'

class FakeHighlight extends Set<AbstractRange> {}

/** Installs `CSS.highlights` and gives every range one box of 100 by 20 at the top left. `vi.unstubAllGlobals` removes the first. */
export function installHighlights(): Map<string, Set<AbstractRange>> {
  const highlights = new Map<string, Set<AbstractRange>>()
  vi.stubGlobal('Highlight', FakeHighlight)
  vi.stubGlobal('CSS', { ...globalThis.CSS, highlights })
  Range.prototype.getClientRects = () => [new DOMRect(0, 0, 100, 20)] as unknown as DOMRectList
  return highlights
}

/** The words under bars, in the order of the page. */
export function covered(highlights: ReadonlyMap<string, Set<AbstractRange>>): string[] {
  return [...(highlights.get('dm-private') ?? [])]
    .filter(({ startContainer }) => startContainer.isConnected)
    .map(({ startContainer, startOffset, endContainer, endOffset }) => {
      const range = document.createRange()
      range.setStart(startContainer, startOffset)
      range.setEnd(endContainer, endOffset)
      return range
    })
    .sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b))
    .map(String)
}

interface Press {
  /** Where the press ends, when not where it starts. */
  upOn?: Element
  at?: { clientX: number; clientY: number }
}

/** A whole press of the main button, on the bar's box unless told otherwise; true when the click reached the page. */
export function press(element: Element, { upOn = element, at = { clientX: 10, clientY: 10 } }: Press = {}): boolean {
  const init = { bubbles: true, cancelable: true, button: 0, detail: 1, ...at }
  element.dispatchEvent(new MouseEvent('pointerdown', init))
  upOn.dispatchEvent(new MouseEvent('pointerup', init))
  return upOn.dispatchEvent(new MouseEvent('click', init))
}
