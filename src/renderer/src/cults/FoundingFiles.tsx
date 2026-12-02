/**
 * The Found-a-cult dialog's Documents and Portfolio folders sections: main's native dialogs pick and check each file or
 * folder; the form only lists, removes and orders them, and shows main's refusal inline beside its section.
 */
import { useState } from 'react'
import { MAX_CULT_DOCUMENTS, MAX_PORTFOLIO_FOLDERS, type CultDocumentMime, type CultDocumentView } from '../../../shared/cults/cult'
import { Button } from '../components/Button'
import type { FoundCultDraft } from './foundCultForm'
import type { CultPickers } from './useCults'

interface FoundingFilesProps {
  draft: FoundCultDraft
  change(patch: Partial<FoundCultDraft>): void
  pickers: CultPickers
  /** The cult has an active run: main refuses document and folder changes until it ends. */
  locked: boolean
}

const TYPE_LABELS: Record<CultDocumentMime, string> = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'text/plain': 'Text',
  'text/markdown': 'Markdown',
  'image/png': 'PNG',
  'image/jpeg': 'JPEG'
}

const KIB = 1024
const MIB = KIB * KIB

/** A document's size as people read it: bytes, then KB and MB to one decimal. */
function sizeLabel(bytes: number): string {
  if (bytes < KIB) return `${bytes} B`
  if (bytes < MIB) return `${(bytes / KIB).toFixed(1)} KB`
  return `${(bytes / MIB).toFixed(1)} MB`
}

const LOCKED_NOTE = 'Stop the run to change documents.'

/** Runs one pick at a time; a refusal stays shown until the next pick or removal. */
function usePick(): { busy: boolean; refusal: string | null; clear(): void; run(work: () => Promise<string | null>): Promise<void> } {
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const run = async (work: () => Promise<string | null>): Promise<void> => {
    setBusy(true)
    setRefusal(null)
    setRefusal(await work())
    setBusy(false)
  }
  return { busy, refusal, clear: () => setRefusal(null), run }
}

function DocumentRow({ document, disabled, onRemove }: { document: CultDocumentView; disabled: boolean; onRemove(): void }): JSX.Element {
  return (
    <li className="cult-file">
      <span className="cult-file-name" title={document.name}>{document.name}</span>
      <span className="badge">{TYPE_LABELS[document.mime]}</span>
      <span className="cult-file-size mono">{sizeLabel(document.bytes)}</span>
      <Button variant="ghost" size="sm" disabled={disabled} aria-label={`Remove ${document.name}`} onClick={onRemove}>Remove</Button>
    </li>
  )
}

function DocumentsSection({ draft, change, pickers, locked }: FoundingFilesProps): JSX.Element {
  const pick = usePick()
  const { documents } = draft
  const add = (): Promise<void> => pick.run(async () => {
    const result = await pickers.pickDocuments(documents.length)
    if (!result.ok) return result.error.message
    const staged = result.data.map(({ stagedId, name, mime, bytes }) => ({ id: stagedId, name, mime, bytes }))
    change({ documents: [...documents, ...staged] })
    return null
  })
  return (
    <section className="cult-files" aria-label="Documents">
      <span className="cult-files-head">
        <span className="field-label">Documents</span>
        <span className="field-hint mono">{`${documents.length} / ${MAX_CULT_DOCUMENTS}`}</span>
      </span>
      <p className="field-hint">PDF, DOCX, text, Markdown, PNG or JPEG; each up to 10 MiB. Every member may read them.</p>
      {documents.length === 0 ? null : (
        <ul className="cult-file-list">
          {documents.map((document) => (
            <DocumentRow key={document.id} document={document} disabled={locked}
              onRemove={() => { pick.clear(); change({ documents: documents.filter((kept) => kept.id !== document.id) }) }} />
          ))}
        </ul>
      )}
      <Button size="sm" icon="plus" busy={pick.busy} disabled={locked || documents.length >= MAX_CULT_DOCUMENTS} onClick={() => void add()}>Add documents…</Button>
      {pick.refusal === null ? null : <p role="alert" className="form-error">{pick.refusal}</p>}
    </section>
  )
}

function PortfolioSection({ draft, change, pickers, locked }: FoundingFilesProps): JSX.Element {
  const pick = usePick()
  const folders = draft.portfolioFolders
  const add = (): Promise<void> => pick.run(async () => {
    const result = await pickers.pickPortfolioFolder(folders.length)
    if (!result.ok) return result.error.message
    if (result.data !== null && !folders.includes(result.data)) change({ portfolioFolders: [...folders, result.data] })
    return null
  })
  return (
    <section className="cult-files" aria-label="Portfolio folders">
      <span className="cult-files-head">
        <span className="field-label">Portfolio folders</span>
        <span className="field-hint mono">{`${folders.length} / ${MAX_PORTFOLIO_FOLDERS}`}</span>
      </span>
      <p className="field-hint">Read-only: members may read these folders, never change them.</p>
      {folders.length === 0 ? null : (
        <ul className="cult-file-list">
          {folders.map((folder) => (
            <li key={folder} className="cult-file">
              <span className="cult-file-name mono" title={folder}>{folder}</span>
              <Button variant="ghost" size="sm" disabled={locked} aria-label={`Remove ${folder}`}
                onClick={() => { pick.clear(); change({ portfolioFolders: folders.filter((kept) => kept !== folder) }) }}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" icon="folder" busy={pick.busy} disabled={locked || folders.length >= MAX_PORTFOLIO_FOLDERS} onClick={() => void add()}>Add folder…</Button>
      {pick.refusal === null ? null : <p role="alert" className="form-error">{pick.refusal}</p>}
    </section>
  )
}

/** Both sections, disabled with a note while the cult has an active run. */
export function FoundingFiles(props: FoundingFilesProps): JSX.Element {
  return (
    <div className="cult-founding-files">
      {props.locked ? <p className="field-hint cult-files-locked" role="note">{LOCKED_NOTE}</p> : null}
      <DocumentsSection {...props} />
      <PortfolioSection {...props} />
    </div>
  )
}
