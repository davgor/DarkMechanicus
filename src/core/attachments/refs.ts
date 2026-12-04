import type { AttachmentRef } from '../../shared/domain/views'

/** The `attachments` columns a ref is made from; `width` and `height` are NULL for a document. */
export interface AttachmentRefColumns {
  id: string
  sha256: string
  mime: AttachmentRef['mime']
  bytes: number
  width: number | null
  height: number | null
  label: string
  purpose: AttachmentRef['purpose']
}

/**
 * The ref a row's columns make, keys in the saved order. An image keeps its width and height; a document (NULL
 * dimensions) omits both keys, so image refs stay byte-identical to the ones saved before documents existed and saved
 * plan content hashes do not change.
 */
export function attachmentRefOfColumns(row: AttachmentRefColumns): AttachmentRef {
  const { id, sha256, mime, bytes, width, height, label, purpose } = row
  return width === null || height === null
    ? { id, sha256, mime, bytes, label, purpose }
    : { id, sha256, mime, bytes, width, height, label, purpose }
}
