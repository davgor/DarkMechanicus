import type { EdgeResizeSpec } from './edgeResize'

/**
 * Three lines of the border-box text area: 21 px lines (the body's 14 px text, which the composer inherits, at its
 * line-height of 1.5) plus its 8 px of padding.
 */
export const DEFAULT_HEIGHT = 71
/** One whole line plus the padding, so no line is ever cut off. */
export const MIN_HEIGHT = 29
export const MIN_WIDTH = 280
/** The text area grows to at most this share of the chat pane. */
const MAX_PANE_SHARE = 0.6
/** The reading column's widest card (chatComposer.css). */
const COLUMN_PX = 760
/** The card's side margins together (chatComposer.css `calc(100% - 32px)`). */
const GUTTER_PX = 32

/**
 * Every GUI chat composer's size: the text area's height and the card's width (null: the reading column's full
 * width). It stays put while text is typed and sent; only the edge handles change it.
 */
export const COMPOSER_RESIZE: EdgeResizeSpec = {
  key: 'dm.chatComposer.size',
  defaults: { height: DEFAULT_HEIGHT, width: null },
  min: { height: MIN_HEIGHT, width: MIN_WIDTH },
  max: {
    height: (card) => {
      const pane = card.closest<HTMLElement>('.agent-chat') ?? card.parentElement
      const height = pane?.clientHeight ?? 0
      return height > 0 ? Math.max(MIN_HEIGHT, height * MAX_PANE_SHARE) : Number.POSITIVE_INFINITY
    },
    width: (card) => {
      const column = card.parentElement?.clientWidth ?? 0
      return column > 0 ? Math.max(MIN_WIDTH, Math.min(COLUMN_PX, column - GUTTER_PX)) : Number.POSITIVE_INFINITY
    }
  },
  heightOn: 'inner',
  centred: true,
  labels: { height: 'Resize message height', width: 'Resize message width' }
}
