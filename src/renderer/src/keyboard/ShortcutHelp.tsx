import { useState } from 'react'
import { KEYBOARD_COMMANDS, type KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordLabel } from '../../../shared/keyboard/chords'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { useCommand, useKeymap } from './KeyboardProvider'
import './shortcutHelp.css'

const GROUPS = ['Navigation', 'Agent tabs', 'View'] as const

const GROUP_OF: Readonly<Record<KeyboardCommandId, (typeof GROUPS)[number]>> = {
  'commands.palette': 'Navigation',
  'help.shortcuts': 'Navigation',
  'settings.open': 'Navigation',
  'settings.keyboard': 'Navigation',
  'folder.track': 'Navigation',
  'folder.clone': 'Navigation',
  'chat.new': 'Navigation',
  'firstLaunch.open': 'Navigation',
  'agentTabs.next': 'Agent tabs',
  'agentTabs.previous': 'Agent tabs',
  'privacy.toggle': 'View',
  'theme.next': 'View'
}

/** The shortcut help overlay and the two commands about keys: show the help, and open Settings → Keyboard. */
export function ShortcutHelp({ onOpenKeyboardSettings }: { onOpenKeyboardSettings(): void }): JSX.Element | null {
  const [open, setOpen] = useState(false)
  useCommand('help.shortcuts', () => setOpen(true))
  useCommand('settings.keyboard', onOpenKeyboardSettings)
  if (!open) return null
  return (
    <ShortcutHelpDialog
      onClose={() => setOpen(false)}
      onChangeKeys={() => {
        setOpen(false)
        onOpenKeyboardSettings()
      }}
    />
  )
}

/** Every command that has a key now, with its installed keys. */
function ShortcutHelpDialog({ onClose, onChangeKeys }: { onClose(): void; onChangeKeys(): void }): JSX.Element {
  const { bindings } = useKeymap()
  const withKeys = KEYBOARD_COMMANDS.filter((command) => bindings[command.id].length > 0)
  return (
    <Dialog
      title="Keyboard shortcuts"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onChangeKeys}>Change keys…</Button>
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {withKeys.length === 0 ? <p className="shortcut-help-empty">No command has a key.</p> : null}
      {GROUPS.map((group) => (
        <ShortcutGroup key={group} title={group} commands={withKeys.filter((command) => GROUP_OF[command.id] === group)} />
      ))}
    </Dialog>
  )
}

function ShortcutGroup({ title, commands }: { title: string; commands: typeof KEYBOARD_COMMANDS }): JSX.Element | null {
  const { bindings, system } = useKeymap()
  if (commands.length === 0) return null
  return (
    <section className="shortcut-help-group" aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {commands.map((command) => (
          <li key={command.id}>
            <span>{command.label}</span>
            <span className="shortcut-help-keys">
              {bindings[command.id].map((chord) => {
                const label = chordLabel(chord, system)
                return <kbd key={label}>{label}</kbd>
              })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
