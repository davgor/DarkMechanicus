/**
 * Where the revamp harness clicks in the built renderer: the on-screen center of an element that a click there would
 * actually reach. Bundled into the renderer helpers (`forge-performance-renderer.ts`); it reads the page's own layout.
 */

/** The `.folder` sidebar block of the tracked folder named `folderName`, or the document when null. */
function scopeOf(folderName: string | null): ParentNode | null {
  if (folderName === null) return document
  const name = [...document.querySelectorAll<HTMLElement>('.folder .folder-name')].find((node) => node.title === folderName)
  return name?.closest('.folder') ?? null
}

/** The center of `box` when the box is non-empty and its center lies inside the window, in CSS pixels. */
export function onScreenCenter(box: DOMRect): { x: number; y: number } | null {
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  const inside = x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight
  return box.width > 0 && box.height > 0 && inside ? { x, y } : null
}

/** True when a click at `point` would reach `node` (no overlay, such as the sidebar footer, covers it there). */
function reaches(node: Element, point: { x: number; y: number }): boolean {
  const hit = document.elementFromPoint(point.x, point.y)
  return hit !== null && (hit === node || node.contains(hit))
}

/**
 * The center of the first element matching `selector` (and `text` when given) that a click would reach, in CSS
 * pixels. An element that is covered or off screen is scrolled to the middle of its scroll container first.
 */
export function centerOf(folderName: string | null, selector: string, text: string | null): { x: number; y: number } | null {
  for (const node of scopeOf(folderName)?.querySelectorAll(selector) ?? []) {
    if (text !== null && node.textContent !== text) continue
    const point = onScreenCenter(node.getBoundingClientRect())
    if (point !== null && reaches(node, point)) return point
    node.scrollIntoView({ block: 'center', inline: 'nearest' })
    const scrolled = onScreenCenter(node.getBoundingClientRect())
    if (scrolled !== null && reaches(node, scrolled)) return scrolled
  }
  return null
}

/** Fully visible ticket nodes of the plan graph that a click at their center reaches, in DOM order, with that point. */
export function visibleTickets(): { id: string; title: string; x: number; y: number }[] {
  return [...document.querySelectorAll<HTMLElement>('.react-flow__node .pg-card[data-ticket]')].flatMap((node) => {
    const box = node.getBoundingClientRect()
    const point = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    const visible = box.width > 0 && box.top > 0 && box.bottom < window.innerHeight && box.left > 0 && box.right < window.innerWidth
    const title = node.querySelector('.pg-card-title')?.textContent ?? ''
    // The workspace header and graph controls overlay the graph's edges.
    return visible && reaches(node, point) ? [{ id: node.dataset['ticket'] ?? '', title, ...point }] : []
  })
}
