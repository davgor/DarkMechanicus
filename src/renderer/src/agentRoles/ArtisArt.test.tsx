// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRoleCardView } from './AgentRoleCard'
import { AgentRolePicker } from './AgentRolePicker'
import type { AgentRole } from './agentRoles'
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

function CardComparison(): JSX.Element {
  const [request, setRequest] = useState<AgentRole | 'artis' | null>(null)
  return (
    <>
      <div role="radiogroup" aria-label="Role card preview">
        <AgentRoleCardView
          name="Artis"
          roleLine="Modelling lead"
          facts={['Shapes 3D assets']}
          illustration={<ArtisArt />}
          checked={false}
          focusable={false}
          disabledReason="Artis is a preview, not a chat role."
          motion={false}
          radioRef={() => undefined}
          onClick={() => setRequest('artis')}
        />
      </div>
      <AgentRolePicker onChoose={setRequest} />
      <output>{request === null ? 'No chat requested' : `Chat requested for ${request}`}</output>
    </>
  )
}

it('shows Artis in a non-selectable preview and starts a chat only for the chosen ordinary role', () => {
  render(<CardComparison />)
  const preview = within(screen.getByRole('radiogroup', { name: 'Role card preview' }))
  const picker = within(screen.getByRole('radiogroup', { name: 'Agent role' }))
  const artis = preview.getByRole('radio', { name: 'Artis', checked: false })
  const magos = picker.getByRole('radio', { name: 'Magos', checked: true })
  const planner = picker.getByRole('radio', { name: 'Lexmechanic', checked: false })
  const portrait = (radio: HTMLElement, name: RegExp): HTMLElement => within(radio.closest<HTMLElement>('.arc')!).getByRole('img', { name })
  expect(portrait(artis, /^Artis: .*wireframe sphere/)).toBeInstanceOf(SVGElement)
  expect(portrait(magos, /^Magos: .*cog halo/)).toBeInstanceOf(SVGElement)
  expect(portrait(planner, /^Lexmechanic: .*data-slate/)).toBeInstanceOf(SVGElement)
  expect(picker.queryByRole('radio', { name: 'Artis' })).toBeNull()

  expect(artis.getAttribute('aria-disabled')).toBe('true')
  expect(artis.tabIndex).toBe(-1)
  expect(preview.getByRole('radio', { name: 'Artis', description: /Artis is a preview, not a chat role/ })).toBe(artis)
  fireEvent.click(artis)
  expect(screen.getByRole('status').textContent).toBe('No chat requested')

  fireEvent.click(planner)
  expect(picker.getByRole('radio', { name: 'Lexmechanic', checked: true })).toBe(document.activeElement)
  expect(screen.getByRole('status').textContent).toBe('Chat requested for planner')
})
