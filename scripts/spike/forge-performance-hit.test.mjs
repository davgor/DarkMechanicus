// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { centerOf, visibleTickets } from './forge-performance-hit'

/** Layout the test gives each element, and the paint order `elementFromPoint` hit-tests (last painted on top). */
let boxes
let painted

function rect({ top, left = 0, width = 200, height = 20 }) {
  return { top, left, width, height, bottom: top + height, right: left + width, x: left, y: top }
}

function place(node, layout) {
  boxes.set(node, rect(layout))
  painted.push(node)
  return node
}

function element(html) {
  const holder = document.createElement('div')
  holder.innerHTML = html
  return holder.firstElementChild
}

beforeEach(() => {
  boxes = new Map()
  painted = []
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box() {
    return boxes.get(this) ?? { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0, x: 0, y: 0 }
  })
  document.elementFromPoint = (x, y) => painted.findLast((node) => {
    const box = boxes.get(node)
    return box !== undefined && x >= box.left && x < box.right && y >= box.top && y < box.bottom
  }) ?? null
  // Scrolling a row into view centers it in the 768 px tall window; it keeps its place in the paint order.
  Element.prototype.scrollIntoView = function scroll() {
    boxes.set(this, rect({ ...boxes.get(this), top: 374 }))
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
  Reflect.deleteProperty(document, 'elementFromPoint')
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function folder(name, rows) {
  const block = element(`<div class="folder"><span class="folder-name" title="${name}"></span></div>`)
  for (const title of rows) block.append(element(`<div class="epic-row-title">${title}</div>`))
  document.body.append(block)
  return [...block.querySelectorAll('.epic-row-title')]
}

it('clicks the epic row of the named folder, not a same-titled row of another', () => {
  const [first] = folder('tickets-100', ['Synthetic epic 1'])
  const [second] = folder('real-store', ['Synthetic epic 1'])
  place(first, { top: 100 })
  place(second, { top: 300 })
  expect(centerOf('real-store', '.epic-row-title', 'Synthetic epic 1')).toEqual({ x: 100, y: 310 })
  expect(centerOf('missing', '.epic-row-title', 'Synthetic epic 1')).toBeNull()
})

it('scrolls a row the sidebar footer covers into view before clicking it', () => {
  const [row] = folder('tickets-100', ['Synthetic epic 1'])
  place(row, { top: 740 })
  place(element('<footer class="sidebar-footer"></footer>'), { top: 720, height: 48 })
  // The defect: the row's on-screen center was returned while the footer covered it, so the click hit the footer.
  expect(document.elementFromPoint(100, 750)?.className).toBe('sidebar-footer')
  const point = centerOf('tickets-100', '.epic-row-title', 'Synthetic epic 1')
  expect(point).toEqual({ x: 100, y: 384 })
  expect(document.elementFromPoint(point.x, point.y)).toBe(row)
})

it('finds no click point while an overlay still covers the row, so the harness waits instead of clicking the overlay', () => {
  const [row] = folder('tickets-100', ['Synthetic epic 1'])
  place(row, { top: 740 })
  place(element('<div class="modal-backdrop"></div>'), { top: 0, height: 768, width: 1024 })
  expect(centerOf('tickets-100', '.epic-row-title', 'Synthetic epic 1')).toBeNull()
})

it('offers only ticket nodes a click at their center reaches (the workspace header overlays the graph edge)', () => {
  const graph = element(`<div>
    <div class="react-flow__node"><div class="pg-card" data-ticket="t1"><span class="pg-card-title">Under header</span></div></div>
    <div class="react-flow__node"><div class="pg-card" data-ticket="t2"><span class="pg-card-title">Clear</span></div></div>
  </div>`)
  document.body.append(graph)
  const [hidden, clear] = graph.querySelectorAll('.pg-card')
  place(hidden, { top: 30, left: 100, height: 40 })
  place(clear, { top: 200, left: 100, height: 40 })
  place(element('<header class="ws-header"></header>'), { top: 0, height: 60, width: 1024 })
  expect(visibleTickets()).toEqual([{ id: 't2', title: 'Clear', x: 200, y: 220 }])
})
