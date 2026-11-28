import { describe, expect, it } from 'vitest'
import { cdpClick, ensureRendererSink, withCdp } from './forge-performance-session'

/** Electron's `webContents.debugger` as the harness meets it: one session at a time, commands only while attached. */
function fakeDebugger() {
  let attached = false
  const sent = []
  return {
    sent,
    isAttached: () => attached,
    attach() {
      if (attached) throw new Error('Debugger is already attached to the target')
      attached = true
    },
    detach() {
      if (!attached) throw new Error('No target available')
      attached = false
    },
    sendCommand(method, params) {
      if (!attached) return Promise.reject(new Error('No target available'))
      sent.push({ method, type: params.type })
      return Promise.resolve({})
    }
  }
}

describe('CDP clicks', () => {
  it('lands a click after an earlier stage detached its session (the footer-idle stage after click to paint)', async () => {
    const cdp = fakeDebugger()
    await withCdp(cdp, () => cdpClick(cdp, { x: 10, y: 20 }))
    expect(cdp.isAttached()).toBe(false)
    // The defect: footer idle sent its click on the session click to paint had already detached.
    await expect(cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved' })).rejects.toThrow('No target available')
    await cdpClick(cdp, { x: 30, y: 40 })
    expect(cdp.sent.map(({ type }) => type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseMoved', 'mousePressed', 'mouseReleased'])
    expect(cdp.isAttached()).toBe(false)
  })

  it('keeps a stage session open across its clicks and detaches it once, even when a click fails', async () => {
    const cdp = fakeDebugger()
    await withCdp(cdp, async () => {
      await cdpClick(cdp, { x: 1, y: 1 })
      expect(cdp.isAttached()).toBe(true)
      await cdpClick(cdp, { x: 2, y: 2 })
    })
    expect(cdp.sent).toHaveLength(6)
    expect(cdp.isAttached()).toBe(false)
    await expect(withCdp(cdp, () => Promise.reject(new Error('paint timed out')))).rejects.toThrow('paint timed out')
    expect(cdp.isAttached()).toBe(false)
  })
})

/** A page whose injected globals a reload drops, as a renderer reload drops the harness's sinks. */
function fakePage() {
  const page = {
    window: {},
    installs: 0,
    executeJavaScript: async (code) => new Function('window', 'page', `return ${code}`)(page.window, page),
    reload() {
      page.window = {}
    }
  }
  return page
}

const SINK = '(() => { page.installs += 1; let reads = 0; window.dmPerfRead = () => ({ reads: ++reads }); return true })()'

describe('renderer liveness sink', () => {
  it('is reinstalled after a renderer reload, so the next fixture\'s liveness probe can read it', async () => {
    const page = fakePage()
    await ensureRendererSink(page, 'dmPerfRead', SINK)
    expect(await page.executeJavaScript('window.dmPerfRead()')).toEqual({ reads: 1 })
    // Click to paint reloads the shell. The defect: the next cold open read the sink the reload had dropped.
    page.reload()
    await expect(page.executeJavaScript('window.dmPerfRead()')).rejects.toThrow(TypeError)
    await ensureRendererSink(page, 'dmPerfRead', SINK)
    expect(await page.executeJavaScript('window.dmPerfRead()')).toEqual({ reads: 1 })
    expect(page.installs).toBe(2)
  })

  it('keeps a live sink and its samples instead of installing a second one', async () => {
    const page = fakePage()
    await ensureRendererSink(page, 'dmPerfRead', SINK)
    await page.executeJavaScript('window.dmPerfRead()')
    await ensureRendererSink(page, 'dmPerfRead', SINK)
    expect(await page.executeJavaScript('window.dmPerfRead()')).toEqual({ reads: 2 })
    expect(page.installs).toBe(1)
  })
})
