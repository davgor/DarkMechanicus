// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { OPTIONAL_HINT, OptionalBadge, OptionalCount } from './OptionalBadge'

afterEach(cleanup)

describe('OptionalBadge', () => {
  it('shows the route-fork icon and the word, named for assistive technology and explained on hover', () => {
    render(<OptionalBadge />)
    const badge = screen.getByRole('img', { name: 'Optional ticket' })
    expect(badge.textContent).toBe('Optional')
    expect(badge.querySelector('svg')?.getAttribute('data-icon')).toBe('optional')
    expect(badge.getAttribute('title')).toBe(OPTIONAL_HINT)
    expect(badge.className).toBe('optional-badge')
  })

  it('draws the compact pill of a graph card with a smaller icon', () => {
    render(<OptionalBadge compact className="extra" />)
    const badge = screen.getByRole('img', { name: 'Optional ticket' })
    expect(badge.className).toBe('optional-badge is-compact extra')
    expect(badge.querySelector('svg')?.getAttribute('width')).toBe('10')
  })
})

describe('OptionalCount', () => {
  it('shows nothing for a sprint without optional tickets', () => {
    const { container } = render(<OptionalCount count={0} />)
    expect(container.innerHTML).toBe('')
  })

  it.each([
    [1, '1 optional ticket'],
    [3, '3 optional tickets']
  ])('counts %i optional ticket(s) with the icon', (count, label) => {
    render(<OptionalCount count={count} className="here" />)
    const badge = screen.getByRole('img', { name: label })
    expect(badge.textContent).toBe(`${count} optional`)
    expect(badge.className).toBe('optional-badge here')
    expect(badge.querySelector('svg')?.getAttribute('data-icon')).toBe('optional')
  })
})
