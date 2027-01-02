// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as finder from '../../../shared/privacy/privateDetails'
import { covered, installHighlights, press } from './__mocks__/fakeHighlights'
import { setPrivateMode } from './privateOnScreen'
import { privateState } from './privateState'

const context = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
let highlights: Map<string, Set<AbstractRange>>

const on = () => setPrivateMode({ state: 'on', context })
const draw = (html: string) => { document.body.innerHTML = html }
const get = <T extends Element = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!
/** Lets the mutation observer run, as it does before the next frame. */
const frame = () => Promise.resolve()
const escape = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

beforeEach(() => {
  highlights = installHighlights()
})

afterEach(() => {
  setPrivateMode({ state: 'off' })
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('bars', () => {
  it('covers emails, keys, home paths and names and leaves the page as it is', () => {
    draw(`<p>Sam &lt;sam@ex.com&gt;</p><ul><li>/Users/sam/repo</li><li>ghp_${'a1'.repeat(10)}</li></ul><p>nothing</p>`)
    const before = document.body.innerHTML
    on()
    expect(covered(highlights)).toEqual(['Sam', 'sam@ex.com', '/Users/sam/repo', `ghp_${'a1'.repeat(10)}`])
    expect(document.body.innerHTML).toBe(before)
  })

  it('covers a detail added, changed or moved later before the next frame, and drops a removed one', async () => {
    draw('<div id="log"></div><p>plain</p>')
    on()
    get('#log').innerHTML = '<div><b>by</b> <i>jo@ex.com</i></div>'
    await frame()
    expect(covered(highlights)).toEqual(['jo@ex.com'])
    get('p').firstChild!.nodeValue = 'now ann@ex.com'
    await frame()
    expect(covered(highlights)).toEqual(['jo@ex.com', 'ann@ex.com'])
    get('#log').remove()
    await frame()
    expect(highlights.get('dm-private')!.size).toBe(1)
  })

  it('covers a path drawn in several elements as one', () => {
    draw('<p>in /Users/<mark>sa</mark>m/<b>notes</b>.md.</p>')
    on()
    expect(covered(highlights)).toEqual(['/Users/sam/notes.md'])
  })

  it('does not cover the next item of a flex row', () => {
    draw('<div><span style="display:block">/Users/sam/repo</span><kbd style="display:block">Enter</kbd></div>')
    on()
    expect(covered(highlights)).toEqual(['/Users/sam/repo'])
  })

  it('leaves terminals, scripts and its own words alone', () => {
    draw('<div class="xterm"><span>jo@ex.com</span></div><script type="x">jo@ex.com</script><p data-private-own>jo@ex.com</p>')
    on()
    expect(covered(highlights)).toEqual([])
  })

  it('reads only the changed block of a long page', async () => {
    draw(`<div id="chat">${'<p>mail jo@ex.com</p>'.repeat(500)}<p id="last">so</p></div>`)
    on()
    const find = vi.spyOn(String.prototype, 'matchAll')
    get('#last').firstChild!.nodeValue = 'so far'
    await frame()
    const read = new Set(find.mock.contexts.map(String))
    expect([...read]).toEqual(['so far'])
    expect(covered(highlights)).toHaveLength(500)
  })
})

describe('covering everything', () => {
  it('covers all text, fields and tooltips while it is not known what to hide, and a click shows none of it', () => {
    draw('<p title="a tip">hello</p><input value="typed">')
    setPrivateMode({ state: 'unread' })
    expect(covered(highlights)).toEqual(['hello'])
    expect(get('p').title).toBe('[hidden text]')
    expect(get('input').hasAttribute('data-private-field')).toBe(true)
    expect(document.documentElement.hasAttribute('data-private-unread')).toBe(true)
    expect(press(get('p'))).toBe(true)
    expect(covered(highlights)).toEqual(['hello'])
  })

  it('covers the whole of a text the finder throws on, and a click does not show it', () => {
    vi.spyOn(finder, 'findPrivateDetails')
    draw('<p></p>')
    get('p').textContent = `at_0123456789abcdefghjkmnpqrs.${'a'.repeat(4 * 1024 * 1024)}`
    on()
    expect(covered(highlights)).toEqual([get('p').textContent])
    press(get('p'))
    expect(covered(highlights)).toHaveLength(1)
    get('p').dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }))
    expect(get('.private-tip').textContent).toBe('Hidden text: it could not be checked for private details.')
  })

  it('leaves nothing covered when switched off', () => {
    const html = '<p title="/Users/sam/a">jo@ex.com</p><input value="jo@ex.com" placeholder="/Users/sam"><select><option>sam</option></select>'
    draw(html)
    on()
    expect(document.body.innerHTML).not.toBe(html)
    setPrivateMode({ state: 'off' })
    expect(highlights.has('dm-private')).toBe(false)
    expect(document.body.innerHTML).toBe(html)
    expect(document.documentElement.hasAttribute('data-private-unread')).toBe(false)
  })
})

describe('showing a detail', () => {
  it('shows the pressed words in every place, and only those, until Esc', async () => {
    draw('<p id="a">jo@ex.com</p><p>to jo@ex.com</p><p>ann@ex.com</p><p id="later"></p>')
    on()
    expect(press(get('#a'))).toBe(false)
    expect(covered(highlights)).toEqual(['ann@ex.com'])
    get('#later').textContent = 'again jo@ex.com'
    await frame()
    expect(covered(highlights)).toEqual(['ann@ex.com'])
    expect(escape()).toBe(false)
    expect(covered(highlights)).toEqual(['jo@ex.com', 'jo@ex.com', 'ann@ex.com', 'jo@ex.com'])
    expect(escape()).toBe(true)
  })

  it('shows nothing for a press that moved off the bar, or started off it', () => {
    draw('<p>jo@ex.com</p><button>Open</button>')
    on()
    expect(press(get('p'), { upOn: get('button') })).toBe(true)
    expect(press(get('button'), { upOn: get('p') })).toBe(true)
    expect(press(get('p'), { at: { clientX: 300, clientY: 10 } })).toBe(true)
    expect(covered(highlights)).toEqual(['jo@ex.com'])
  })

  it('lets a click no pointer made through to the control', () => {
    draw('<button>jo@ex.com</button>')
    on()
    const clicked = vi.fn()
    get('button').addEventListener('click', clicked)
    get('button').click()
    expect(clicked).toHaveBeenCalledOnce()
    expect(covered(highlights)).toEqual(['jo@ex.com'])
  })

  it('says what the bar under the pointer hides', () => {
    draw('<p>jo@ex.com</p>')
    on()
    const move = (clientX: number) => get('p').dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 10 }))
    move(10)
    expect(get('[role=tooltip]').textContent).toBe('Hidden email address. Click to show it.')
    move(300)
    expect(document.querySelector('[role=tooltip]')).toBeNull()
  })
})

describe('what the browser draws from attributes and fields', () => {
  it('replaces a detail in a tooltip, keeps it for assistive technology and follows a change', async () => {
    draw('<p title="Open /Users/sam/a">a</p>')
    on()
    expect(get('p').title).toBe('Open [hidden path]')
    expect(get('p').getAttribute('aria-description')).toBe('Open /Users/sam/a')
    get('p').title = 'Open b'
    await frame()
    expect(get('p').title).toBe('Open b')
    expect(get('p').hasAttribute('aria-description')).toBe(false)
  })

  it('shows a tooltip\'s words with the same words on the page', () => {
    draw('<p title="/Users/sam/a">/Users/sam/a</p>')
    on()
    press(get('p'))
    expect(get('p').title).toBe('/Users/sam/a')
    escape()
    expect(get('p').title).toBe('[hidden path]')
  })

  it('names a list\'s option without its detail, and keeps its text', async () => {
    draw('<select><option value="1">sam</option></select>')
    on()
    const option = get<HTMLOptionElement>('option')
    expect([option.label, option.textContent, option.getAttribute('aria-label')]).toEqual(['[hidden user name]', 'sam', 'sam'])
    option.firstChild!.nodeValue = 'Mars'
    await frame()
    expect(option.label).toBe('Mars')
  })

  it('draws dots in a field that holds a detail, until it has the focus', async () => {
    draw('<input value="jo@ex.com"><textarea placeholder="/Users/sam/x">plain</textarea>')
    on()
    const [input, area] = [get<HTMLInputElement>('input'), get<HTMLTextAreaElement>('textarea')]
    expect(input.hasAttribute('data-private-field')).toBe(true)
    expect([area.hasAttribute('data-private-field'), area.hasAttribute('data-private-placeholder')]).toEqual([false, true])
    input.focus()
    expect(input.hasAttribute('data-private-field')).toBe(false)
    input.blur()
    await frame()
    expect(input.hasAttribute('data-private-field')).toBe(true)
    area.defaultValue = 'by sam'
    await frame()
    expect(area.hasAttribute('data-private-field')).toBe(true)
  })
})

describe('the edges of the covers', () => {
  it('draws the tooltip above a bar at the bottom of the window', () => {
    draw('<p>jo@ex.com</p>')
    on()
    Range.prototype.getClientRects = () => [new DOMRect(40, innerHeight - 20, 100, 20)] as unknown as DOMRectList
    get('p').dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 50, clientY: innerHeight - 10 }))
    expect(get('.private-tip').style.top).toBe(`${innerHeight - 26}px`)
    expect(get('.private-tip').style.left).toBe('40px')
  })

  it('names a group of options without its detail', () => {
    draw('<select><optgroup label="/Users/sam/a"><option>one</option></optgroup></select>')
    on()
    expect(get('optgroup').getAttribute('label')).toBe('[hidden path]')
    expect(get('optgroup').getAttribute('aria-label')).toBe('/Users/sam/a')
  })

  it('leaves a description the element already has', () => {
    draw('<p title="/Users/sam/a" aria-description="A folder">a</p>')
    on()
    expect(get('p').title).toBe('[hidden path]')
    setPrivateMode({ state: 'off' })
    expect([get('p').title, get('p').getAttribute('aria-description')]).toEqual(['/Users/sam/a', 'A folder'])
  })

  it('leaves the field a terminal reads its keys from alone', () => {
    draw('<div class="xterm"><textarea>jo@ex.com</textarea></div>')
    on()
    get('textarea').dispatchEvent(new Event('input', { bubbles: true }))
    expect(get('textarea').hasAttribute('data-private-field')).toBe(false)
  })
})

describe('failures', () => {
  it('covers the whole block that cannot be read, and still reads the others of the batch', async () => {
    draw('<div id="log"></div>')
    on()
    vi.stubGlobal('getComputedStyle', () => { throw new Error('no style') })
    // Only a detail that runs over two elements asks for the layout.
    get('#log').innerHTML = '<p id="bad">see <span>/Users/sam/a</span><span>b</span></p><p>mail jo@ex.com</p>'
    await frame()
    expect(covered(highlights)).toEqual(['see /Users/sam/ab', 'jo@ex.com'])
    press(get('#bad'))
    expect(covered(highlights)).toHaveLength(2)
  })

  it('hides all text, and does not count as on, where the engine draws no highlights', () => {
    vi.stubGlobal('CSS', {})
    draw('<p>jo@ex.com</p>')
    on()
    expect(privateState()).toBe('unread')
    expect(document.documentElement.hasAttribute('data-private-blind')).toBe(true)
    setPrivateMode({ state: 'off' })
    expect(document.documentElement.hasAttribute('data-private-blind')).toBe(false)
  })

  it('hides all text when a change to the page cannot be read at all', async () => {
    draw('<p>plain</p>')
    on()
    const paragraph = get('p')
    // jsdom's selectors use the walker too, so it fails only while the change is read.
    const walker = vi.spyOn(document, 'createTreeWalker').mockImplementation(() => { throw new Error('no walker') })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    paragraph.append(document.createElement('b'))
    await frame()
    walker.mockRestore()
    expect(privateState()).toBe('unread')
    expect(document.documentElement.hasAttribute('data-private-blind')).toBe(true)
  })
})

describe('the tooltip as the pointer moves', () => {
  const move = (target: EventTarget, clientX = 10) => target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 10 }))
  const tips = () => [...document.querySelectorAll('[role=tooltip]')]

  it('says nothing over a detail a click showed, and speaks again once Esc hid it', () => {
    draw('<p>jo@ex.com</p>')
    on()
    press(get('p'))
    move(get('p'))
    expect(tips()).toEqual([])
    escape()
    move(get('p'))
    expect(tips()).toHaveLength(1)
  })

  it('keeps one tooltip: untouched along the same bar, with new words over another', () => {
    draw('<p id="mail">jo@ex.com</p><p id="path">/Users/sam/a</p>')
    on()
    move(get('#mail'))
    const [tip] = tips()
    const written = new MutationObserver(() => undefined)
    written.observe(tip!, { childList: true, characterData: true, subtree: true })
    move(get('#mail'), 40)
    expect(tips()).toEqual([tip])
    expect(written.takeRecords()).toEqual([])
    move(get('#path'))
    expect(tips()).toEqual([tip])
    expect(tip!.textContent).toBe('Hidden path in your home folder. Click to show it.')
  })

  it('goes away when the pointer leaves the page’s elements', () => {
    draw('<p>jo@ex.com</p>')
    on()
    move(get('p'))
    expect(tips()).toHaveLength(1)
    move(document)
    expect(tips()).toEqual([])
  })

  it('offers no click while it is not known what to hide', () => {
    draw('<p>jo@ex.com</p>')
    setPrivateMode({ state: 'unread' })
    expect(covered(highlights)).toEqual(['jo@ex.com'])
    move(get('p'))
    expect(tips()).toEqual([])
  })
})

it('covers a detail as one around a comment or an empty text inside it', () => {
  draw('<p id="comment">jo@<!-- -->ex.com</p><p id="empty">ann@</p>')
  get('#empty').append('', 'ex.com')
  expect([get('#comment').childNodes.length, get('#empty').childNodes.length]).toEqual([3, 3])
  on()
  expect(covered(highlights)).toEqual(['jo@ex.com', 'ann@ex.com'])
})
