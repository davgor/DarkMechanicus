/**
 * The command palette (`commands.palette`): one search field over every screen and action of the window. It is a modal
 * dialog, so its keys are its own: the arrows, Home and End move, Enter runs the active row and Esc closes. The palette
 * closes, and the focus returns to where it was, before a row runs.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { chordLabel } from '../../../shared/keyboard/chords'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import type { ShellModel } from '../app/useShell'
import { Dialog } from '../components/Dialog'
import { useCults } from '../cults/useCults'
import { useCommand, useCommandHandlers, useCommandKeys, useKeyboardSystem } from '../keyboard/KeyboardProvider'
import { SETTINGS_SECTIONS } from '../settings/SettingsView'
import { paletteRows, rankRows, recentRows, rememberRow, rowTitle, type PaletteRow } from './paletteRows'
import './palette.css'

/** The command's installed keys; nothing for a command that has none. */
function KeyHint({ command }: { command: KeyboardCommandId }): JSX.Element {
  const keys = useCommandKeys(command)
  const system = useKeyboardSystem()
  return <>{keys.map((chord) => chordLabel(chord, system)).map((label) => <kbd key={label} className="palette-key">{label}</kbd>)}</>
}

interface OptionProps {
  id: string
  row: PaletteRow
  active: boolean
  onRun(row: PaletteRow): void
}

function Option({ id, row, active, onRun }: OptionProps): JSX.Element {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // jsdom has no scrollIntoView.
    if (active) element.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  return (
    <div ref={element} id={id} className="palette-row" role="option" aria-selected={active} aria-disabled={row.refusal !== null} onClick={() => onRun(row)}>
      <span className="palette-kind">{row.kind}</span>
      <span className="palette-title">{rowTitle(row)}</span>
      {row.refusal === null ? null : <span className="palette-refusal">{row.refusal}</span>}
      {row.command === undefined ? null : <KeyHint command={row.command} />}
    </div>
  )
}

/** The index a key moves the active row to, or null for a key that does not move it. */
function movedIndex(key: string, index: number, count: number): number | null {
  if (count === 0) return null
  switch (key) {
    case 'ArrowDown':
      return (index + 1) % count
    case 'ArrowUp':
      return (index + count - 1) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

/** The rows for the query, kept current while cults load and screens register their commands. */
function useRows(shell: ShellModel, query: string): PaletteRow[] {
  const { state } = useCults()
  const cults = state.status === 'ready' ? state.cults : null
  const handlers = useCommandHandlers()
  const [recent] = useState(() => recentRows())
  const rows = useMemo(() => paletteRows(shell, { cults: cults ?? [], settingsSections: SETTINGS_SECTIONS, handlers }), [shell, cults, handlers])
  return useMemo(() => rankRows(rows, query, recent), [rows, query, recent])
}

interface SearchFieldProps {
  query: string
  onQuery(query: string): void
  rowsId: string
  /** The element id of the active row; undefined when nothing matches. */
  activeRowId: string | undefined
  onKeyDown(event: KeyboardEvent<HTMLInputElement>): void
}

function SearchField({ query, onQuery, rowsId, activeRowId, onKeyDown }: SearchFieldProps): JSX.Element {
  return (
    <input
      className="palette-field"
      type="text"
      role="combobox"
      aria-label="Search commands"
      aria-expanded="true"
      aria-autocomplete="list"
      aria-controls={rowsId}
      aria-activedescendant={activeRowId}
      placeholder="Search screens and actions"
      autoComplete="off"
      spellCheck={false}
      value={query}
      onChange={(event) => onQuery(event.target.value)}
      onKeyDown={onKeyDown}
    />
  )
}

function PaletteDialog({ shell, onClose }: { shell: ShellModel; onClose(): void }): JSX.Element {
  const id = useId()
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const rows = useRows(shell, query)
  // The active row is kept by its id, so rows that load meanwhile do not move it; the first row when it is gone.
  const index = Math.max(0, rows.findIndex((row) => row.id === activeId))
  const active = rows[index]

  const search = (next: string): void => {
    setQuery(next)
    setActiveId(null)
  }
  const run = (row: PaletteRow): void => {
    if (row.refusal !== null) return
    rememberRow(row.id)
    // Closed and the focus returned before the row runs, so a dialog the row opens finds neither in its way.
    flushSync(onClose)
    row.run()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    const enter = event.key === 'Enter'
    const moved = movedIndex(event.key, index, rows.length)
    if (!enter && moved === null) return
    event.preventDefault()
    if (moved !== null) setActiveId(rows[moved]?.id ?? null)
    else if (active !== undefined) run(active)
  }

  return (
    <Dialog title="Command palette" onClose={onClose}>
      <SearchField query={query} onQuery={search} rowsId={`${id}-rows`} activeRowId={active === undefined ? undefined : `${id}-${index}`} onKeyDown={onKeyDown} />
      {/* Pressing a row keeps the focus in the field. */}
      <div id={`${id}-rows`} className="palette-rows" role="listbox" aria-label="Commands" onMouseDown={(event) => event.preventDefault()}>
        {rows.map((row, position) => <Option key={row.id} id={`${id}-${position}`} row={row} active={position === index} onRun={run} />)}
      </div>
      {rows.length === 0 ? <p className="palette-empty" role="status">Nothing matches “{query}”.</p> : null}
    </Dialog>
  )
}

/** Opens the palette on its command from any screen; renders nothing until then. */
export function CommandPalette({ shell }: { shell: ShellModel }): JSX.Element | null {
  const [open, setOpen] = useState(false)
  useCommand('commands.palette', () => setOpen(true), { enabled: !open, refusal: 'The command palette is already open.' })
  return open ? <PaletteDialog shell={shell} onClose={() => setOpen(false)} /> : null
}
