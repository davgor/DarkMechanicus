/**
 * Renders a targeted resume from Markdown to a PDF in the main process, with no dependency beyond Electron.
 *
 * The Markdown goes through the renderer's pure parser (`parse.ts`, which never emits HTML) and then through
 * `resumeHtml`, which escapes every text node and writes no attribute that can load anything: links are printed as
 * text with their URL, images arrive from the parser as links, and the print CSS names no font or image file. The page
 * is printed by a hidden, sandboxed window with JavaScript off, on its own in-memory partition that cancels every
 * request other than `data:`, so even HTML that slipped past the builder could not reach the network.
 */
import { BrowserWindow, session } from 'electron'
import { parseMarkdown, type Block, type Inline, type ListItem } from '../../renderer/src/markdown/parse'

/** The in-memory partition the print window uses; never `persist:`, so nothing outlives the process. */
export const RESUME_PDF_PARTITION = 'dm-resume-pdf'
export const RESUME_PDF_TIMEOUT_MS = 20_000

/** One request the print partition saw, and whether it cancelled it. */
export interface ResumePdfRequest {
  url: string
  cancelled: boolean
}

export interface ResumePdfOptions {
  /** Called for every request the print partition sees, after it decides. */
  onRequest?: (request: ResumePdfRequest) => void
  timeoutMs?: number
}

const PRINT_CSS = [
  '@page { size: Letter; margin: 0.6in; }',
  'html { -webkit-print-color-adjust: economy; }',
  'body { margin: 0; color: #111; font: 10.5pt/1.4 Georgia, "Times New Roman", Times, serif; }',
  'h1, h2, h3, h4, h5, h6 { font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; margin: 0.9em 0 0.3em; line-height: 1.2; }',
  'h1 { font-size: 20pt; margin-top: 0; } h2 { font-size: 13pt; border-bottom: 1px solid #999; padding-bottom: 2pt; }',
  'h3 { font-size: 11.5pt; } h4, h5, h6 { font-size: 10.5pt; }',
  'p, ul, ol, pre, blockquote { margin: 0 0 0.5em; } ul, ol { padding-left: 1.3em; } li { margin: 0.1em 0; }',
  'hr { border: 0; border-top: 1px solid #999; margin: 0.8em 0; }',
  'code, pre { font-family: Menlo, Consolas, "Courier New", monospace; font-size: 9.5pt; } pre { white-space: pre-wrap; }',
  'blockquote { margin-left: 0; padding-left: 0.8em; border-left: 2px solid #999; }',
  '.link-url { color: #444; }'
].join('\n')

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch)
}

function inlineText(nodes: Inline[]): string {
  return nodes.map((node) => ('children' in node ? inlineText(node.children) : node.kind === 'break' ? ' ' : node.text)).join('')
}

/** A link printed as its label followed by its target; an autolink (label equal to the target) prints once. */
function linkHtml(href: string, children: Inline[]): string {
  const shown = href.startsWith('mailto:') ? href.slice('mailto:'.length) : href
  const label = inlineText(children).trim()
  if (label === '' || label === href || label === shown) {
    return `<span class="link-url">${escapeHtml(shown)}</span>`
  }
  return `${renderInline(children)} <span class="link-url">(${escapeHtml(shown)})</span>`
}

function inlineHtml(node: Inline): string {
  switch (node.kind) {
    case 'text':
      return escapeHtml(node.text)
    case 'code':
      return `<code>${escapeHtml(node.text)}</code>`
    case 'em':
      return `<em>${renderInline(node.children)}</em>`
    case 'strong':
      return `<strong>${renderInline(node.children)}</strong>`
    case 'link':
      return linkHtml(node.href, node.children)
    case 'break':
      return '<br>'
  }
}

function renderInline(nodes: Inline[]): string {
  return nodes.map(inlineHtml).join('')
}

const TASK_MARKS = { open: '[ ] ', done: '[x] ' } as const

function itemHtml(item: ListItem): string {
  const mark = item.task === null ? '' : TASK_MARKS[item.task]
  // A tight item is one paragraph: print its text without the paragraph's margins.
  const only = item.blocks.length === 1 ? item.blocks[0] : undefined
  const body = only?.kind === 'paragraph' ? renderInline(only.children) : renderBlocks(item.blocks)
  return `<li>${mark}${body}</li>`
}

function listHtml(block: Extract<Block, { kind: 'list' }>): string {
  const items = block.items.map(itemHtml).join('')
  return block.ordered ? `<ol start="${block.start}">${items}</ol>` : `<ul>${items}</ul>`
}

function blockHtml(block: Block): string {
  switch (block.kind) {
    case 'heading':
      return `<h${block.level}>${renderInline(block.children)}</h${block.level}>`
    case 'paragraph':
      return `<p>${renderInline(block.children)}</p>`
    case 'code':
      return `<pre><code>${escapeHtml(block.text)}</code></pre>`
    case 'list':
      return listHtml(block)
    case 'quote':
      return `<blockquote>${renderBlocks(block.blocks)}</blockquote>`
    case 'rule':
      return '<hr>'
  }
}

function renderBlocks(blocks: Block[]): string {
  return blocks.map(blockHtml).join('\n')
}

/**
 * The complete print page for a resume: escaped Markdown under fixed print CSS. The CSP forbids every load, so the
 * page stays inert even if a future change let an attribute through.
 */
export function resumeHtml(markdown: string): string {
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    '<title>Resume</title>',
    `<style>\n${PRINT_CSS}\n</style>`,
    '</head><body>',
    renderBlocks(parseMarkdown(markdown)),
    '</body></html>'
  ].join('\n')
}

/** The print partition, answering only `data:` requests; every other scheme is cancelled before it is sent. */
function printSession(onRequest: ResumePdfOptions['onRequest']): Electron.Session {
  const partition = session.fromPartition(RESUME_PDF_PARTITION)
  partition.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  partition.webRequest.onBeforeRequest((details, callback) => {
    const cancelled = !details.url.startsWith('data:')
    onRequest?.({ url: details.url, cancelled })
    callback(cancelled ? { cancel: true } : {})
  })
  return partition
}

/** Rejects after `ms`; `clear` stops the timer so a finished print leaves nothing pending. */
function deadline(ms: number): { promise: Promise<never>; clear: () => void } {
  // The main tsconfig's lib predates `Promise.withResolvers`, so the executor form stays here.
  let timer: NodeJS.Timeout | undefined
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`resume PDF render timed out after ${ms} ms`)), ms)
  })
  return { promise, clear: () => clearTimeout(timer) }
}

/** Prints arbitrary HTML in the hidden, sandboxed print window; `renderResumePdf` is the only production caller. */
export async function printHtmlToPdf(html: string, options: ResumePdfOptions = {}): Promise<Buffer> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      session: printSession(options.onRequest),
      sandbox: true,
      javascript: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })
  const timeout = deadline(options.timeoutMs ?? RESUME_PDF_TIMEOUT_MS)
  try {
    const print = (async () => {
      await window.webContents.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`)
      return window.webContents.printToPDF({ pageSize: 'Letter', printBackground: false })
    })()
    return await Promise.race([print, timeout.promise])
  } finally {
    timeout.clear()
    window.destroy()
  }
}

export function renderResumePdf(markdown: string, options: ResumePdfOptions = {}): Promise<Buffer> {
  return printHtmlToPdf(resumeHtml(markdown), options)
}
