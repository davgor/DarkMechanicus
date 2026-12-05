import { useState } from 'react'
import { attachmentUrl } from '../../../shared/desktop/attachmentUrl'
import type { AttachmentMime, AttachmentPurpose, AttachmentRef } from '../../../shared/domain/views'
import { classNames } from '../components/classNames'
import { Icon } from '../components/Icon'
import { Lightbox, Picture, useBrokenIds, type BrokenIds } from './Lightbox'
import './attachments.css'

/**
 * What the gallery shows of an attachment: its id, label, purpose, pixel size, stored type and byte count, and whether
 * its bytes are gone. A PDF or Markdown `mime` makes it a document chip; anything else is an image thumbnail.
 */
export interface GalleryAttachment
  extends Pick<AttachmentRef, 'id' | 'label' | 'purpose' | 'width' | 'height'>, Partial<Pick<AttachmentRef, 'mime' | 'bytes'>> {
  /** True when the stored bytes are gone: a placeholder is shown and nothing is requested. */
  missing?: boolean
}

interface AttachmentGalleryProps {
  /** The folder's attachment key (`TrackedFolderView.attachmentKey`): the host of each image address. */
  folderKey: string
  attachments: readonly GalleryAttachment[]
}

const PURPOSE_LABEL: Record<AttachmentPurpose, string> = { evidence: 'Evidence', reference: 'Reference' }

function PurposeBadge({ purpose }: { purpose: AttachmentPurpose }): JSX.Element {
  return <span className={classNames('attachment-badge', `attachment-badge-${purpose}`)}>{PURPOSE_LABEL[purpose]}</span>
}

const DOCUMENT_KIND: Partial<Record<AttachmentMime, string>> = { 'application/pdf': 'PDF', 'text/markdown': 'MD' }

/** 86016 -> "84 KB": whole bytes below 1 KB, whole KB below 1 MB, then MB to one place. */
function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface DocumentChipProps {
  kind: string
  item: GalleryAttachment
  onOpen(): void
}

/** One document as a chip: its type, label, size and an Open action that hands it to the system viewer. */
function DocumentChip({ kind, item, onOpen }: DocumentChipProps): JSX.Element {
  return (
    <div role="listitem" className="attachment-item attachment-document">
      <div className="attachment-document-chip">
        <span className="attachment-document-kind" aria-hidden="true"><Icon name="file" size={14} />{kind}</span>
        <span className="attachment-document-label" title={item.label}>{item.label}</span>
        {item.bytes === undefined ? null : <span className="attachment-document-size">{sizeText(item.bytes)}</span>}
        {item.missing ? <span className="attachment-document-size">Missing</span> : (
          <button type="button" className="attachment-document-open" aria-label={`Open ${item.label}`} onClick={onOpen}>Open</button>
        )}
      </div>
      <div className="attachment-caption"><PurposeBadge purpose={item.purpose} /></div>
    </div>
  )
}

/** Hands a document to main, which opens it in the system viewer; a refusal shows as an alert. */
async function openDocument(folderKey: string, id: string): Promise<void> {
  const result = await window.dm.openAttachment(folderKey, id)
  if (!result.ok) window.alert(result.error.message)
}

interface ThumbnailProps {
  folderKey: string
  item: GalleryAttachment
  broken: BrokenIds
  onBroken(id: string): void
  onOpen(): void
}

/** One image as a fixed-height thumbnail, with its badge and label under it. */
function Thumbnail({ folderKey, item, broken, onBroken, onOpen }: ThumbnailProps): JSX.Element {
  return (
    <div role="listitem" className="attachment-item">
      <button type="button" className="attachment-thumb" aria-label={`Open ${item.label}`} onClick={onOpen}>
        <Picture item={item} srcOf={(shown) => attachmentUrl(folderKey, shown.id)} broken={broken} onBroken={onBroken}
          className="attachment-thumb-image" />
      </button>
      <div className="attachment-caption">
        <PurposeBadge purpose={item.purpose} />
        <span className="attachment-caption-label">{item.label}</span>
      </div>
    </div>
  )
}

const documentKind = (item: GalleryAttachment): string | undefined => (item.mime === undefined ? undefined : DOCUMENT_KIND[item.mime])

/**
 * Thumbnails of stored images, fixed height, each with its label and an Evidence or Reference badge. A click
 * opens the lightbox at full size. Images are requested through `dm-attachment:` by id; nothing here takes a path.
 * A PDF or Markdown document shows as a chip whose Open hands it to the system viewer (`attachments:openExternal`).
 */
export function AttachmentGallery({ folderKey, attachments }: AttachmentGalleryProps): JSX.Element | null {
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [broken, onBroken] = useBrokenIds()
  const images = attachments.filter((item) => documentKind(item) === undefined)

  if (attachments.length === 0) {
    return null
  }

  return (
    <>
      <div className="attachment-gallery" role="list" aria-label="Attachments">
        {attachments.map((item) => {
          const kind = documentKind(item)
          return kind !== undefined ? (
            <DocumentChip key={item.id} kind={kind} item={item} onOpen={() => void openDocument(folderKey, item.id)} />
          ) : (
          <Thumbnail
            key={item.id}
            folderKey={folderKey}
            item={item}
            broken={broken}
            onBroken={onBroken}
            onOpen={() => setOpenIndex(images.indexOf(item))}
          />
          )
        })}
      </div>
      {openIndex === null ? null : (
        <Lightbox
          items={images}
          index={openIndex}
          srcOf={(item) => attachmentUrl(folderKey, item.id)}
          badge={(item) => <PurposeBadge purpose={item.purpose} />}
          broken={broken}
          onBroken={onBroken}
          onIndex={setOpenIndex}
          onClose={() => setOpenIndex(null)}
        />
      )}
    </>
  )
}
