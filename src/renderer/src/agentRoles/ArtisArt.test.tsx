// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ArtisArt } from './ArtisArt'

afterEach(cleanup)

describe('ArtisArt', () => {
  it.each([96, 160])('renders an accessible, scalable inline role illustration at %i px', (size) => {
    const { container } = render(<ArtisArt size={size} />)
    const svg = container.querySelector('svg')!
    expect([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')]).toEqual([String(size), String(size), '0 0 160 160'])
    expect(svg.getAttribute('aria-label')).toMatch(/violet-hooded sculptor-priest/)
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.classList.contains('role-art')).toBe(true)
  })

  it('uses only themed SVG paint and has unique per-instance definition ids', () => {
    const { container } = render(<><ArtisArt /><ArtisArt size={96} /></>)
    expect(container.querySelector('image, foreignObject, use, [href], [xlink\\:href], [style]')).toBeNull()
    const painted = [...container.querySelectorAll('[fill], [stroke], [stop-color]')]
      .flatMap((element) => ['fill', 'stroke', 'stop-color'].map((attribute) => element.getAttribute(attribute)))
      .filter((value): value is string => value !== null)
    expect(painted.every((value) => value === 'none' || /^url\(#role-art-[A-Za-z0-9]+-(hood|robe|glow)\)$/.test(value))).toBe(true)
    const css = readFileSync(join(__dirname, 'agentRoles.css'), 'utf8')
    const used = new Set([...container.querySelectorAll('[class]')].flatMap((element) => [...element.classList]).filter((name) => name.startsWith('ra-')))
    expect(used.has('ra-artis-glow')).toBe(true)
    for (const name of used) expect(css).toMatch(new RegExp(`\\.role-art \\.${name} \\{ (fill|stroke|stop-color): var\\(--[a-z-]+\\); \\}`))
    const ids = [...container.querySelectorAll('linearGradient, filter')].map((element) => element.id)
    expect(ids).toHaveLength(6)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
