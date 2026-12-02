// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeDm } from '../__mocks__/fakeDm'
import { AttachmentGallery, type GalleryAttachment } from './AttachmentGallery'

afterEach(cleanup)

const FOLDER_KEY = '0123456789abcdef0123456789abcdef'

const SHOTS: GalleryAttachment[] = [
  { id: 'im_00000000000000000000000001', label: 'failing test', purpose: 'evidence', width: 800, height: 600 },
  { id: 'im_00000000000000000000000002', label: 'mockup', purpose: 'reference', width: 1200, height: 900 },
  { id: 'im_00000000000000000000000003', label: 'terminal', purpose: 'evidence', width: 640, height: 480 }
]

function gallery(attachments: readonly GalleryAttachment[] = SHOTS): JSX.Element {
  return <AttachmentGallery folderKey={FOLDER_KEY} attachments={attachments} />
}

function lightbox(): HTMLElement {
  return screen.getByRole('dialog', { name: /./ })
}

describe('AttachmentGallery thumbnails', () => {
  it('renders nothing for no attachments', () => {
    const { container } = render(gallery([]))
    expect(container.firstChild).toBeNull()
  })

  it('shows each image as a thumbnail with its label and purpose, addressed by folder key and id', () => {
    render(gallery())
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(3)
    const first = within(items[0] as HTMLElement)
    expect(first.getByText('Evidence')).toBeTruthy()
    expect(first.getByText('failing test')).toBeTruthy()
    const image = first.getByRole('img', { name: 'failing test' }) as HTMLImageElement
    expect(image.getAttribute('src')).toBe(`dm-attachment://${FOLDER_KEY}/im_00000000000000000000000001`)
    expect(within(items[1] as HTMLElement).getByText('Reference')).toBeTruthy()
  })
})

describe('AttachmentGallery lightbox', () => {
  it('opens at full size on click and closes with Escape', () => {
    render(gallery())
    fireEvent.click(screen.getByRole('button', { name: 'Open mockup' }))
    const open = lightbox()
    expect(within(open).getByText('mockup')).toBeTruthy()
    expect(within(open).getByText('2 / 3')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes from its close button', () => {
    render(gallery())
    fireEvent.click(screen.getByRole('button', { name: 'Open mockup' }))
    fireEvent.click(within(lightbox()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('steps with the arrow keys and wraps at both ends', () => {
    render(gallery())
    fireEvent.click(screen.getByRole('button', { name: 'Open failing test' }))
    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    expect(within(lightbox()).getByText('3 / 3')).toBeTruthy()
    expect(within(lightbox()).getByText('terminal')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    expect(within(lightbox()).getByText('1 / 3')).toBeTruthy()
  })

  it('shows the full-size image with the same address as its thumbnail', () => {
    render(gallery())
    fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }))
    const full = within(lightbox()).getByRole('img', { name: 'terminal' }) as HTMLImageElement
    expect(full.getAttribute('src')).toBe(`dm-attachment://${FOLDER_KEY}/im_00000000000000000000000003`)
  })
})

describe('AttachmentGallery missing images', () => {
  it('shows a placeholder with the label, and requests nothing, for a missing image', () => {
    const { container } = render(gallery([{ ...SHOTS[0], missing: true } as GalleryAttachment]))
    const placeholder = screen.getByRole('img', { name: 'failing test (image missing)' })
    expect(within(placeholder).getByText('failing test')).toBeTruthy()
    expect(within(placeholder).getByText('Image missing')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('swaps a thumbnail for the placeholder when its image fails to load', () => {
    render(gallery([SHOTS[0] as GalleryAttachment]))
    fireEvent.error(screen.getByRole('img', { name: 'failing test' }))
    expect(screen.getByRole('img', { name: 'failing test (image missing)' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'failing test' })).toBeNull()
  })
})

describe('AttachmentGallery lightbox edges', () => {
  it('ignores other keys, and closes only from a press on the backdrop itself', () => {
    render(gallery())
    fireEvent.click(screen.getByRole('button', { name: 'Open failing test' }))
    fireEvent.keyDown(document, { key: 'x' })
    expect(within(lightbox()).getByText('1 / 3')).toBeTruthy()
    fireEvent.mouseDown(lightbox())
    expect(screen.queryByRole('dialog', { name: /./ })).not.toBeNull()
    const backdrop = lightbox().parentElement as HTMLElement
    fireEvent.mouseDown(backdrop)
    expect(screen.queryByRole('dialog', { name: /./ })).toBeNull()
  })

  it('shows nothing when the open image is no longer in the list', () => {
    const { rerender } = render(gallery())
    fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }))
    rerender(gallery([SHOTS[0] as GalleryAttachment]))
    expect(screen.queryByRole('dialog', { name: /./ })).toBeNull()
  })
})

const PNG_AND_PDF: GalleryAttachment[] = [
  { id: 'im_00000000000000000000000001', label: 'mockup.png', purpose: 'reference', mime: 'image/png', bytes: 2048, width: 800, height: 600 },
  { id: 'im_00000000000000000000000002', label: 'Resume.pdf', purpose: 'reference', mime: 'application/pdf', bytes: 86_016 }
]

function withFakeDm(): FakeDm {
  const dm = new FakeDm()
  window.dm = dm
  return dm
}

describe('AttachmentGallery documents', () => {
  it('shows an image as a thumbnail and a PDF as a chip with its label and size, not an img', () => {
    render(gallery(PNG_AND_PDF))
    const items = screen.getAllByRole('listitem')
    expect(screen.getAllByRole('img')).toHaveLength(1)
    expect(within(items[0] as HTMLElement).getByRole('img', { name: 'mockup.png' })).toBeTruthy()
    const chip = within(items[1] as HTMLElement)
    expect(chip.queryByRole('img')).toBeNull()
    expect(chip.getByText('Resume.pdf')).toBeTruthy()
    expect(chip.getByText('84 KB')).toBeTruthy()
    expect(chip.getByText('PDF')).toBeTruthy()
  })

  it('opens a document through attachments:openExternal and the image in the lightbox', async () => {
    const dm = withFakeDm()
    render(gallery(PNG_AND_PDF))
    fireEvent.click(screen.getByRole('button', { name: 'Open Resume.pdf' }))
    await vi.waitFor(() => expect(dm.openedAttachments).toEqual([{ folderKey: FOLDER_KEY, attachmentId: 'im_00000000000000000000000002' }]))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open mockup.png' }))
    expect(within(lightbox()).getByText('1 / 1')).toBeTruthy()
  })

  it('shows a Markdown chip with its size in bytes or MB, and alerts a refusal', async () => {
    const dm = withFakeDm()
    dm.openAttachmentResult = { ok: false, error: { code: 'not_found', message: 'The attachment is not stored here.' } }
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined)
    render(gallery([
      { id: 'im_00000000000000000000000003', label: 'notes.md', purpose: 'evidence', mime: 'text/markdown', bytes: 512 },
      { id: 'im_00000000000000000000000004', label: 'big.pdf', purpose: 'evidence', mime: 'application/pdf', bytes: 3 * 1024 * 1024 }
    ]))
    expect(screen.getByText('MD')).toBeTruthy()
    expect(screen.getByText('512 B')).toBeTruthy()
    expect(screen.getByText('3.0 MB')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open notes.md' }))
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('The attachment is not stored here.'))
    alert.mockRestore()
  })

  it('shows a missing document without an Open action', () => {
    render(gallery([{ id: 'im_00000000000000000000000005', label: 'gone.pdf', purpose: 'evidence', mime: 'application/pdf', missing: true }]))
    expect(screen.getByText('Missing')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open gone.pdf' })).toBeNull()
  })
})
