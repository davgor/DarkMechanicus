// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installHighlights, press } from './__mocks__/fakeHighlights'
import { PrivateText } from './PrivateText'
import { setPrivateMode } from './privateOnScreen'

const context = { homeDir: '/Users/sam', userName: 'sam' }
const standIns = () => [...document.querySelectorAll('[data-private-stand-in]')].map((element) => element.getAttribute('data-private-stand-in'))
const escape = () => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

beforeEach(() => {
  installHighlights()
})

afterEach(() => {
  act(() => setPrivateMode({ state: 'off' }))
  cleanup()
  vi.unstubAllGlobals()
})

function mount(): void {
  render(
    <>
      <button type="button"><PrivateText kind="user">Ada</PrivateText></button>
      <p><PrivateText kind="user">Bo</PrivateText> <PrivateText kind="email">ada@ex.com</PrivateText></p>
      <p><PrivateText kind="user">Ada</PrivateText></p>
    </>
  )
}

it('draws the words as they are while the mode is off', () => {
  mount()
  expect(standIns()).toEqual([])
  expect(document.body.textContent).toBe('AdaBo ada@ex.comAda')
})

it('gives the same words the same number for the whole run, and keeps the words in the page', () => {
  act(() => setPrivateMode({ state: 'on', context }))
  mount()
  const first = standIns()
  expect(first[0]).toBe(first[3])
  expect(new Set(first).size).toBe(3)
  expect(first).toEqual([expect.stringMatching(/^User \d$/), expect.stringMatching(/^User \d$/), 'Email 1', expect.any(String)])
  expect(document.body.textContent).toBe('AdaBo ada@ex.comAda')
  act(() => setPrivateMode({ state: 'off' }))
  act(() => setPrivateMode({ state: 'on', context }))
  expect(standIns()).toEqual(first)
})

it('shows the real words everywhere on a click, in the accessible name too, until Esc', () => {
  act(() => setPrivateMode({ state: 'on', context }))
  mount()
  const clicked = vi.fn()
  screen.getByRole('button').addEventListener('click', clicked)
  act(() => { press(document.querySelector('[data-private-stand-in]')!) })
  expect(clicked).not.toHaveBeenCalled()
  expect(standIns()).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Ada' }).innerHTML).toBe('Ada')
  escape()
  expect(standIns()).toHaveLength(4)
})
