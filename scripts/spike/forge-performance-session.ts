/**
 * The revamp harness's hold on the built desktop's page: its CDP session and the renderer liveness sink. Both are lost
 * by ordinary harness steps (click to paint detaches its session and reloads the renderer), so every user re-establishes
 * them here instead of assuming an earlier stage left them in place.
 */
import type { Debugger, WebContents } from 'electron'

export type Cdp = Pick<Debugger, 'attach' | 'detach' | 'isAttached' | 'sendCommand'>
export type Page = Pick<WebContents, 'executeJavaScript'>

/** The Chrome DevTools Protocol version the harness speaks. */
const CDP_VERSION = '1.3'

/**
 * Runs `use` with a CDP session on `cdp`: attaches one when none is attached, and detaches only a session it attached,
 * so a stage nested in another keeps the outer session and a stage after one that detached gets its own.
 */
export async function withCdp<T>(cdp: Cdp, use: () => Promise<T>): Promise<T> {
  if (cdp.isAttached()) return use()
  cdp.attach(CDP_VERSION)
  try {
    return await use()
  } finally {
    cdp.detach()
  }
}

/** A left click at `point` (CSS pixels) through the page's input pipeline, as a person's click arrives. */
export function cdpClick(cdp: Cdp, point: { x: number; y: number }): Promise<void> {
  return withCdp(cdp, async () => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await cdp.sendCommand('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 })
    }
  })
}

/**
 * Installs the renderer sink `source` unless `window[reader]` is still a function. A renderer reload drops every global
 * the harness injected, so each liveness read calls this first.
 */
export async function ensureRendererSink(page: Page, reader: string, source: string): Promise<void> {
  await page.executeJavaScript(`typeof window[${JSON.stringify(reader)}] === 'function' || ${source}`)
}
