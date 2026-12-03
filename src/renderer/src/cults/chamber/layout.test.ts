import { describe, expect, it } from 'vitest'
import measured from '../../assets/chamber/props.json'
import { chamberLayout, MAX_CONSOLES, spriteScaleFor, type ChamberLayout, type Rect } from './layout'
import { PROPS, ROOMS } from './testFixtures'

const right = (rect: Rect): number => rect.x + rect.width
const intersects = (a: Rect, b: Rect): boolean =>
  a.x < right(b) && b.x < right(a) && a.y < b.y + b.height && b.y < a.y + a.height

/** The window is at least half the room wide when W/H ≤ 1.9, else at least 0.45 of the floor line tall. */
function expectReadableWindow(layout: ChamberLayout): void {
  const { size, floorY, viewscreen: { window } } = layout
  if (size.width / size.height <= 1.9) expect(window.width).toBeGreaterThanOrEqual(size.width * 0.5)
  else expect(window.height).toBeGreaterThanOrEqual(floorY * 0.45)
}

/** The window lies inside the room and the frame's art overlaps no door, console, pad or helm. */
function expectWindowClear(layout: ChamberLayout): void {
  const { size, viewscreen: { window } } = layout
  expect(window.x).toBeGreaterThanOrEqual(0)
  expect(window.y).toBeGreaterThanOrEqual(0)
  expect(right(window)).toBeLessThanOrEqual(size.width + 1e-6)
  expect(window.y + window.height).toBeLessThanOrEqual(layout.floorY)
  const fixed = [layout.door, layout.teleportPad, layout.helm, ...layout.consoles].map((prop) => prop.bounds)
  for (const bounds of fixed) expect(intersects(layout.viewscreen.window, bounds)).toBe(false)
}

/** The banner area is inside the room and never over the window. */
function expectBannersClear(layout: ChamberLayout): void {
  const { banners, size, viewscreen: { window } } = layout
  expect(intersects(banners, window)).toBe(false)
  expect(banners.x).toBeGreaterThanOrEqual(0)
  expect(banners.y + banners.height).toBeLessThanOrEqual(size.height)
  expect(right(banners)).toBeLessThanOrEqual(size.width)
}

/** Door, consoles with their operator spots, pad and the helm's Magos reserve, left to right, never overlapping. */
function expectSpacedLeftToRight(layout: ChamberLayout): void {
  const half = layout.spriteSize.width / 2
  let previousRight = right(layout.door.bounds)
  for (const station of layout.consoles) {
    expect(station.operatorFacing).toBe('left')
    expect(station.bounds.x).toBeGreaterThanOrEqual(previousRight)
    expect(station.operatorX - half).toBeGreaterThanOrEqual(right(station.bounds) - 1e-6)
    expect(station.rect.y + station.rect.height).toBeGreaterThanOrEqual(layout.floorY - 1e-6)
    previousRight = station.operatorX + half
  }
  expect(previousRight).toBeLessThanOrEqual(layout.teleportPad.bounds.x)
  expect(right(layout.teleportPad.bounds)).toBeLessThanOrEqual(layout.helm.reserve.x)
  expect(layout.helm.reserve.x).toBeLessThanOrEqual(layout.helm.bounds.x)
  expect(layout.helm.reserve.x).toBeLessThanOrEqual(layout.magos.x - layout.magosCell * 1.3 / 2)
  expect(right(layout.helm.reserve)).toBeLessThanOrEqual(layout.size.width + 1e-6)
}

describe('chamberLayout', () => {
  it.each(ROOMS)('puts the helm flush right and the door at the left edge at %o', (size) => {
    const layout = chamberLayout(size, PROPS, 6)
    expect(right(layout.helm.reserve)).toBeCloseTo(size.width, 6)
    expect(layout.door.bounds.x).toBe(0)
    expect(layout.helm.rect.y + layout.helm.rect.height).toBeCloseTo(layout.floorY, 6)
    expect(layout.teleportPad.rect.x + layout.teleportPad.rect.width).toBeLessThanOrEqual(layout.helm.rect.x)
    expect(layout.magos.x).toBeGreaterThan(layout.helm.rect.x)
    expect(layout.magos.y).toBeLessThan(layout.floorY)
  })

  it.each(ROOMS)('spreads up to six consoles between door and pad without overlap at %o', (size) => {
    const layout = chamberLayout(size, PROPS, 6)
    expect(layout.consoles.length).toBeGreaterThan(0)
    expect(layout.consoles.length).toBeLessThanOrEqual(MAX_CONSOLES)
    expectSpacedLeftToRight(layout)
    const pitches = layout.consoles.slice(1).map((item, index) => item.rect.x - layout.consoles[index]!.rect.x)
    for (const pitch of pitches) expect(pitch).toBeCloseTo(pitches[0]!, 6)
  })

  it('fits six consoles in the widest room', () => {
    expect(chamberLayout(ROOMS[2], PROPS, 6).consoles).toHaveLength(6)
  })
})

describe('chamberLayout with the measured props.json', () => {
  const sizes = [
    { width: 800, height: 450 }, { width: 1280, height: 800 }, { width: 1920, height: 800 },
    { width: 1920, height: 1080 }, { width: 2560, height: 1200 }, { width: 3840, height: 1600 }
  ]

  it('fits at least three consoles at 1280x800 and four at 1920 wide', () => {
    expect(chamberLayout({ width: 1280, height: 800 }, measured, 6).consoles.length).toBeGreaterThanOrEqual(3)
    expect(chamberLayout({ width: 1920, height: 800 }, measured, 6).consoles.length).toBeGreaterThanOrEqual(4)
    expect(chamberLayout({ width: 1920, height: 1080 }, measured, 24).consoles.length).toBeGreaterThanOrEqual(4)
  })

  it.each(sizes)('never places more than six consoles at %o', (size) => {
    expect(chamberLayout(size, measured, 6).consoles.length).toBeLessThanOrEqual(MAX_CONSOLES)
  })

  it.each(sizes)('keeps consoles clear of each other, the door, the pad and the Magos reserve at %o', (size) => {
    for (const count of [6, 24]) expectSpacedLeftToRight(chamberLayout(size, measured, count))
  })

  it.each(sizes)('places props by their opaque bounds at %o', (size) => {
    const layout = chamberLayout(size, measured, 6)
    expect(layout.door.bounds.x).toBeCloseTo(0, 6)
    expect(layout.door.bounds.y + layout.door.bounds.height).toBeCloseTo(layout.floorY, 6)
    expect(right(layout.helm.bounds)).toBeLessThanOrEqual(size.width + 1e-6)
    expect(layout.helm.bounds.x).toBeGreaterThanOrEqual(right(layout.teleportPad.bounds))
    for (const station of layout.consoles) expect(station.bounds.height).toBeCloseTo(layout.spriteSize.height / layout.spriteScale, 6)
  })
})

describe('chamberLayout viewscreen and banners', () => {
  const readableRooms = [...ROOMS, { width: 840, height: 650 }, { width: 605, height: 486 }, { width: 989, height: 892 },
    { width: 1280, height: 800 }, { width: 1920, height: 1080 }, { width: 400, height: 300 }, { width: 3840, height: 1600 }]

  it.each(readableRooms)('makes the viewscreen window readable, inside the room and clear of every prop at %o', (size) => {
    for (const props of [PROPS, measured]) {
      for (const count of [1, 6, 24]) {
        const layout = chamberLayout(size, props, count)
        expectReadableWindow(layout)
        expectWindowClear(layout)
        expectBannersClear(layout)
      }
    }
  })

  it('gives the 840x650 fixture room a window at least 420 px wide', () => {
    expect(chamberLayout({ width: 840, height: 650 }, PROPS, 6).viewscreen.window.width).toBeGreaterThanOrEqual(420)
    expect(chamberLayout({ width: 840, height: 650 }, measured, 6).viewscreen.window.width).toBeGreaterThanOrEqual(420)
  })

  it('puts banners top-left beside a window that leaves room, else below it', () => {
    const wide = chamberLayout({ width: 1920, height: 800 }, measured, 6)
    expect(wide.banners).toMatchObject({ x: 8, y: 8 })
    expect(right(wide.banners)).toBeLessThanOrEqual(wide.viewscreen.window.x - 8)
    const narrow = chamberLayout({ width: 840, height: 650 }, measured, 6)
    expect(narrow.banners.x).toBe(8)
    expect(narrow.banners.y).toBeCloseTo(narrow.viewscreen.window.y + narrow.viewscreen.window.height + 8, 6)
  })

  it('keeps the viewscreen frame no wider than the room and centred on a window inside its art', () => {
    for (const size of ROOMS) {
      const { viewscreen } = chamberLayout(size, PROPS, 6)
      expect(viewscreen.window.x).toBeGreaterThan(viewscreen.rect.x)
      expect(right(viewscreen.window)).toBeLessThan(right(viewscreen.rect))
      expect(viewscreen.rect.width).toBeLessThanOrEqual(size.width)
    }
  })
})

describe('chamberLayout surfaces and scale', () => {

  it.each(ROOMS)('gives the motion engine only the console tops as platforms, never the helm, at %o', (size) => {
    const layout = chamberLayout(size, PROPS, 6)
    const ids = layout.surfaces.tickets.map((ticket) => ticket.id)
    expect(ids).toEqual(layout.consoles.map((item) => item.id))
    expect(layout.surfaces.viewport).toEqual({ width: size.width, height: layout.floorY })
    for (const ticket of layout.surfaces.tickets) {
      expect(ticket.width).toBeGreaterThanOrEqual(layout.spriteSize.width + 4)
      expect(ticket.y + ticket.height).toBeLessThan(layout.floorY)
    }
  })

  it('scales sprites 1 up to 6 acolytes, linearly down to 0.6 at 24', () => {
    expect(spriteScaleFor(1)).toBe(1)
    expect(spriteScaleFor(6)).toBe(1)
    expect(spriteScaleFor(24)).toBeCloseTo(0.6, 10)
    expect(spriteScaleFor(15)).toBeCloseTo(0.8, 10)
    expect(spriteScaleFor(30)).toBeCloseTo(0.6, 10)
    for (let count = 6; count < 24; count += 1) {
      expect(spriteScaleFor(count) - spriteScaleFor(count + 1)).toBeCloseTo(0.4 / 18, 10)
    }
    const layout = chamberLayout(ROOMS[1], PROPS, 24)
    expect(layout.spriteScale).toBeCloseTo(0.6, 10)
    expect(layout.surfaces.mascotSize).toEqual(layout.spriteSize)
    expect(layout.spriteSize.width).toBeCloseTo(52 * 0.6, 10)
  })
})

describe('chamberLayout with degenerate input', () => {
  it('treats a non-finite room size as empty', () => {
    const layout = chamberLayout({ width: Number.NaN, height: Number.POSITIVE_INFINITY }, PROPS, 6)
    expect(layout.size).toEqual({ width: 0, height: 0 })
    expect(layout.floorY).toBe(0)
    expect(layout.propScale).toBe(0)
    expect(layout.consoles).toEqual([])
  })

  it('scales fixed props by room height alone when they have no width', () => {
    const flat = { ...PROPS, door: { ...PROPS.door, width: 0 }, teleportPad: { ...PROPS.teleportPad, width: 0 },
      helm: { ...PROPS.helm, width: 0 } }
    expect(chamberLayout(ROOMS[1], flat, 6).propScale).toBeCloseTo(ROOMS[1].height / 1200, 10)
  })

  it('draws zero-sized consoles and an empty viewscreen for zero-sized console and viewscreen art', () => {
    const empty = { ...PROPS, console: { ...PROPS.console, height: 0 }, viewscreen: { ...PROPS.viewscreen, width: 0 } }
    const layout = chamberLayout(ROOMS[1], empty, 6)
    expect(layout.consoleScale).toBe(0)
    expect(layout.consoles.length).toBeGreaterThan(0)
    for (const station of layout.consoles) {
      expect(station.rect).toMatchObject({ width: 0, height: 0, y: layout.floorY })
      expect(station.operatorX - station.bounds.x).toBe(26)
    }
    expect(layout.viewscreen.rect.width).toBe(0)
    expect(layout.viewscreen.rect.height).toBe(0)
    expect(layout.viewscreen.window.width).toBe(0)
    expect(layout.viewscreen.window.height).toBe(0)
  })
})
