import type { EdgeResizeSpec } from './edgeResize'

export const TRANSCRIPT_MIN_HEIGHT = 120
export const TRANSCRIPT_MIN_WIDTH = 320
/** The pane's top margin and its two side margins (agentChat.css `.agent-chat-pane`). */
const TOP_PX = 12
const GUTTER_PX = 32

/**
 * Every GUI chat transcript pane's size. Unset (the default) it fills the chat; once the person sets one it keeps it
 * however the composer, the prompt cards or the messages change, giving way only when the window is too small.
 */
export const TRANSCRIPT_RESIZE: EdgeResizeSpec = {
  key: 'dm.chatTranscript.size',
  defaults: { height: null, width: null },
  min: { height: TRANSCRIPT_MIN_HEIGHT, width: TRANSCRIPT_MIN_WIDTH },
  max: {
    height: (pane) => {
      const column = pane.parentElement?.clientHeight ?? 0
      return column > 0 ? Math.max(TRANSCRIPT_MIN_HEIGHT, column - TOP_PX) : Number.POSITIVE_INFINITY
    },
    width: (pane) => {
      const column = pane.parentElement?.clientWidth ?? 0
      return column > 0 ? Math.max(TRANSCRIPT_MIN_WIDTH, column - GUTTER_PX) : Number.POSITIVE_INFINITY
    }
  },
  heightOn: 'box',
  centred: false,
  labels: { height: 'Resize chat messages height', width: 'Resize chat messages width' }
}
