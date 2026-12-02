import { afterEach, describe, expect, it, vi } from 'vitest'
import { escapeHtml, printHtmlToPdf, renderResumePdf, resumeHtml, RESUME_PDF_PARTITION } from './resumePdf'

type BeforeRequest = (details: { url: string }, callback: (answer: { cancel?: boolean }) => void) => void

const electron = vi.hoisted(() => {
  const state = {
    beforeRequest: undefined as BeforeRequest | undefined,
    partition: '',
    windowOptions: undefined as unknown,
    loadURL: (_url: string): Promise<void> => Promise.resolve(),
    printToPDF: (_options: unknown): Promise<Buffer> => Promise.resolve(Buffer.from('%PDF-1.4')),
    destroyed: 0,
    permission: undefined as ((wc: unknown, permission: string, callback: (granted: boolean) => void) => void) | undefined
  }
  class BrowserWindow {
    webContents = {
      loadURL: (url: string) => state.loadURL(url),
      printToPDF: (options: unknown) => state.printToPDF(options)
    }
    constructor(options: unknown) {
      state.windowOptions = options
    }
    destroy(): void {
      state.destroyed += 1
    }
  }
  const session = {
    fromPartition(name: string) {
      state.partition = name
      return {
        setPermissionRequestHandler: (handler: typeof state.permission) => { state.permission = handler },
        webRequest: { onBeforeRequest: (listener: BeforeRequest) => { state.beforeRequest = listener } }
      }
    }
  }
  return { state, BrowserWindow, session }
})

vi.mock('electron', () => ({ BrowserWindow: electron.BrowserWindow, session: electron.session }))

/** The page body alone, without the fixed head (CSP meta and print CSS). */
function body(markdown: string): string {
  const html = resumeHtml(markdown)
  return html.slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('</body>')).trim()
}

describe('resumeHtml', () => {
  it('escapes <script> and raw HTML in the Markdown as text', () => {
    const html = resumeHtml('# Jane <b>Doe</b>\n\n<script>alert("x")</script>\n\n- <img src=http://x onerror=alert(1)>\n')
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/<img/i)
    expect(html).not.toMatch(/<b>/)
    expect(body('<script>alert("x")</script>')).toBe('<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>')
    expect(body('# Jane <b>Doe</b>')).toBe('<h1>Jane &lt;b&gt;Doe&lt;/b&gt;</h1>')
    expect(body("it's & <done>")).toBe('<p>it&#39;s &amp; &lt;done&gt;</p>')
  })

  it('renders links as text with their URL and never as an href', () => {
    expect(body('[Portfolio](https://jane.example/work)')).toBe(
      '<p>Portfolio <span class="link-url">(https://jane.example/work)</span></p>'
    )
    expect(body('<https://jane.example/>')).toBe('<p><span class="link-url">https://jane.example/</span></p>')
    expect(body('Mail <jane@example.com>')).toBe('<p>Mail <span class="link-url">jane@example.com</span></p>')
    expect(body('[jane@example.com](mailto:jane@example.com)')).toBe('<p><span class="link-url">jane@example.com</span></p>')
    expect(body('[a\\<b](https://x.example/?q="1")')).toBe('<p>a&lt;b <span class="link-url">(https://x.example/?q=%221%22)</span></p>')
    // Unsafe schemes keep only their label.
    expect(body('[click](javascript:alert(1))')).toBe('<p>click</p>')
  })

  it('prints a Markdown image as its alt text and URL, never loading it', () => {
    expect(body('![Jane](http://x/photo.png)')).toBe('<p>Jane <span class="link-url">(http://x/photo.png)</span></p>')
  })

  it('references no external resource', () => {
    const html = resumeHtml('# Jane\n\n[site](https://jane.example) ![p](http://x/p.png) <https://y.example>\n\n---\n')
    expect(html).not.toMatch(/\b(?:src|href|srcset|action|poster|background)\s*=/i)
    expect(html).not.toMatch(/url\(|@import|<link|<iframe|<object|<embed/i)
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`)
  })
})

describe('resumeHtml layout', () => {
  it('embeds Letter print CSS with 0.6in margins and a system font stack', () => {
    const html = resumeHtml('x')
    expect(html).toContain('@page { size: Letter; margin: 0.6in; }')
    expect(html).toMatch(/font: [^;]*serif/)
    expect(html).toMatch(/sans-serif/)
  })

  it('renders the resume subset: headings, paragraphs, lists, emphasis, rules, code and quotes', () => {
    expect(body('## Experience')).toBe('<h2>Experience</h2>')
    expect(body('*Lead* and **senior** `TS`\nline')).toBe('<p><em>Lead</em> and <strong>senior</strong> <code>TS</code>\nline</p>')
    expect(body('- one\n- two')).toBe('<ul><li>one</li><li>two</li></ul>')
    expect(body('3. three\n4. four')).toBe('<ol start="3"><li>three</li><li>four</li></ol>')
    expect(body('- [ ] open\n- [x] done')).toBe('<ul><li>[ ] open</li><li>[x] done</li></ul>')
    expect(body('- one\n\n  more')).toBe('<ul><li><p>one</p>\n<p>more</p></li></ul>')
    expect(body('---')).toBe('<hr>')
    expect(body('```\n<b>x</b>\n```')).toBe('<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>')
    expect(body('> quoted')).toBe('<blockquote><p>quoted</p></blockquote>')
    expect(body('a  \nb')).toBe('<p>a<br>b</p>')
    expect(body('[*a*  \nb](https://z.example)')).toBe('<p><em>a</em><br>b <span class="link-url">(https://z.example/)</span></p>')
  })

  it('escapes every HTML-significant character', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
  })
})

afterEach(() => {
  vi.useRealTimers()
  electron.state.loadURL = () => Promise.resolve()
  electron.state.printToPDF = () => Promise.resolve(Buffer.from('%PDF-1.4'))
  electron.state.destroyed = 0
})

describe('printHtmlToPdf', () => {
  it('prints a data: URL in a hidden sandboxed window without JavaScript, then destroys it', async () => {
    const loaded: string[] = []
    const printed: unknown[] = []
    electron.state.loadURL = async (url) => { loaded.push(url) }
    electron.state.printToPDF = async (options) => { printed.push(options); return Buffer.from('%PDF-1.7') }

    const pdf = await renderResumePdf('# Jane Doe')

    expect(pdf.toString()).toBe('%PDF-1.7')
    expect(electron.state.partition).toBe(RESUME_PDF_PARTITION)
    expect(RESUME_PDF_PARTITION.startsWith('persist:')).toBe(false)
    expect(electron.state.windowOptions).toMatchObject({
      show: false,
      webPreferences: { sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false }
    })
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatch(/^data:text\/html;charset=utf-8;base64,/)
    expect(Buffer.from(loaded[0]!.split(',')[1]!, 'base64').toString('utf8')).toContain('<h1>Jane Doe</h1>')
    expect(printed).toEqual([{ pageSize: 'Letter', printBackground: false }])
    expect(electron.state.destroyed).toBe(1)
  })

  it('cancels every non-data: request on its partition, reports each one and denies permissions', async () => {
    const seen: { url: string; cancelled: boolean }[] = []
    await printHtmlToPdf('<p>x</p>', { onRequest: (request) => seen.push(request) })
    const answers: { cancel?: boolean }[] = []
    for (const url of ['data:text/html,x', 'http://x/', 'https://y.example/a.png', 'file:///etc/passwd', 'ws://z/']) {
      electron.state.beforeRequest!({ url }, (answer) => answers.push(answer))
    }
    expect(answers).toEqual([{}, { cancel: true }, { cancel: true }, { cancel: true }, { cancel: true }])
    expect(seen.map((request) => request.cancelled)).toEqual([false, true, true, true, true])
    const granted: boolean[] = []
    electron.state.permission!(null, 'media', (value) => granted.push(value))
    expect(granted).toEqual([false])
    // Without a listener the partition still cancels.
    await printHtmlToPdf('<p>x</p>')
    electron.state.beforeRequest!({ url: 'http://x/' }, (answer) => answers.push(answer))
    expect(answers.at(-1)).toEqual({ cancel: true })
  })
})

describe('printHtmlToPdf failures', () => {
  it('destroys the window when loading fails', async () => {
    electron.state.loadURL = () => Promise.reject(new Error('load failed'))
    await expect(printHtmlToPdf('<p>x</p>')).rejects.toThrow('load failed')
    expect(electron.state.destroyed).toBe(1)
  })

  it('gives up after its timeout and destroys the window', async () => {
    vi.useFakeTimers()
    electron.state.printToPDF = () => new Promise<Buffer>(() => {})
    const result = expect(printHtmlToPdf('<p>x</p>', { timeoutMs: 50 })).rejects.toThrow('timed out after 50 ms')
    await vi.advanceTimersByTimeAsync(50)
    await result
    expect(electron.state.destroyed).toBe(1)
  })

  it('defaults to a 20 second timeout', async () => {
    vi.useFakeTimers()
    electron.state.printToPDF = () => new Promise<Buffer>(() => {})
    const result = expect(printHtmlToPdf('<p>x</p>')).rejects.toThrow('timed out after 20000 ms')
    await vi.advanceTimersByTimeAsync(20_000)
    await result
  })
})
