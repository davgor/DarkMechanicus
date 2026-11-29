// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRolePicker } from './AgentRolePicker'
import { TechmarineArt } from './TechmarineArt'

afterEach(cleanup)

describe('TechmarineArt', () => {
  it.each([16, 64])('renders a decorative inline SVG at %i px', (size) => {
    const { container } = render(<TechmarineArt size={size} />)
    const svg = container.querySelector('svg')!
    expect([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')]).toEqual([String(size), String(size), '0 0 160 160'])
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.hasAttribute('role')).toBe(false)
    expect(svg.hasAttribute('aria-label')).toBe(false)
    expect(svg.classList.contains('role-art')).toBe(true)
  })

  it('is original vector art painted only with theme classes and its own gradients', () => {
    const { container } = render(<TechmarineArt />)
    expect(container.querySelector('image, foreignObject, use, [href], [xlink\\:href], [style]')).toBeNull()
    const painted = [...container.querySelectorAll('[fill], [stroke], [stop-color]')]
      .flatMap((element) => ['fill', 'stroke', 'stop-color'].map((attribute) => element.getAttribute(attribute)))
      .filter((value): value is string => value !== null)
    expect(painted.every((value) => value === 'none' || /^url\(#role-art-[A-Za-z0-9]+-(hood|robe)\)$/.test(value))).toBe(true)
  })

  it('colours every class it uses with a theme variable, the Techmarine role colour among them', () => {
    const css = readFileSync(join(__dirname, 'agentRoles.css'), 'utf8')
    const { container } = render(<TechmarineArt />)
    const used = new Set([...container.querySelectorAll('[class]')].flatMap((element) => [...element.classList]).filter((name) => name.startsWith('ra-')))
    expect(used.has('ra-stroke-techmarine')).toBe(true)
    for (const name of used) expect(css).toMatch(new RegExp(`\\.role-art \\.${name} \\{ (fill|stroke|stop-color): var\\(--[a-z-]+\\); \\}`))
    expect(css).toContain('.role-art .ra-stroke-techmarine { stroke: var(--role-techmarine); }')
  })

  it('gives two copies their own gradient and glow ids', () => {
    const { container } = render(<><TechmarineArt size={16} /><TechmarineArt size={64} /></>)
    const ids = [...container.querySelectorAll('linearGradient, filter')].map((element) => element.id)
    expect(ids).toHaveLength(6)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('stays out of the New chat role picker: a Techmarine only comes from recover_tooling', () => {
    render(<AgentRolePicker onChoose={() => undefined} />)
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['MagosOrchestrator', 'LexmechanicPlanner'])
    expect(document.querySelector('.ra-stroke-techmarine')).toBeNull()
  })
})
