import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { ChatPermissionMode } from '../../../shared/agents/chat'
import type { CommandResult } from '../../../shared/desktop/api'
import { Icon } from '../components/Icon'
import type { AgentChatState } from './agentChatModel'
import './modeChip.css'

/** The modes in menu order, as the chip names them; Ask is agy's `default`. */
const MODES: readonly { mode: ChatPermissionMode; label: string; hint?: string }[] = [
  { mode: 'auto', label: 'Auto' },
  { mode: 'default', label: 'Ask' },
  { mode: 'accept-edits', label: 'Accept edits' },
  { mode: 'plan', label: 'Plan' },
  { mode: 'unattended', label: 'Unattended', hint: 'Skips every permission' }
]
const LABELS = Object.fromEntries(MODES.map((entry) => [entry.mode, entry.label])) as Record<ChatPermissionMode, string>
const RELAUNCH_REASON = 'Restarts the chat: wait until it is idle'
const CONTROL_REASON = 'Restarts the chat: stop desktop control first'
const MEMBER_REASON = 'Restarts the chat, which would end its service in the cult'

interface ModeChipProps {
  /** The chat's mode and the modes its live session offers (`AgentChatSnapshot`), and whether it is busy, waiting on a prompt, has turns queued or controls the desktop. */
  state: Pick<AgentChatState, 'mode' | 'modes' | 'status' | 'pending' | 'queued' | 'desktopControl'>
  /** Switches the chat's permission mode (`agentChat:setMode`). */
  choose(mode: ChatPermissionMode): Promise<CommandResult<unknown>>
  /** Whether the chat is a cult run's member, which a restart would end. */
  cultMember?: boolean
}

/** Auto is listed only when the session offers it (or the chat is in it); the others always are. */
function listed(state: ModeChipProps['state']): typeof MODES {
  return MODES.filter((entry) => entry.mode !== 'auto' || state.mode === 'auto' || state.modes?.includes('auto') === true)
}

/**
 * Why the chat cannot switch to `to` now; null when it can. To or from unattended is agy's skip-permissions flag on argv:
 * the chat restarts, so it must be idle with nothing pending or queued, not control the desktop, and never be a cult member.
 */
function refusal({ state, cultMember }: Pick<ModeChipProps, 'state' | 'cultMember'>, to: ChatPermissionMode): string | null {
  const relaunch = to !== state.mode && (to === 'unattended' || state.mode === 'unattended')
  if (!relaunch) return null
  if (cultMember === true) return MEMBER_REASON
  if ((state.desktopControl ?? 'off') !== 'off') return CONTROL_REASON
  return state.status === 'busy' || state.pending !== null || state.queued > 0 ? RELAUNCH_REASON : null
}

/**
 * An Antigravity chat's permission mode chip in the composer footer, left of the model chip: `Auto`, `Ask`,
 * `Accept edits`, `Plan` or `Unattended`. It opens an upward menu; a change that restarts the chat (to or from
 * Unattended) is disabled with its reason while the chat is busy, has a prompt or queued turn or controls the desktop, and
 * always for a cult member.
 */
export function ModeChip({ state, choose, cultMember }: ModeChipProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const close = useCallback((focusChip: boolean) => {
    setOpen(false)
    if (focusChip) chip.current?.focus()
  }, [])
  useEffect(() => {
    if (!open) return undefined
    const onPress = (event: MouseEvent): void => {
      if (!(event.target instanceof Node && root.current?.contains(event.target))) close(false)
    }
    document.addEventListener('mousedown', onPress)
    return () => document.removeEventListener('mousedown', onPress)
  }, [open, close])
  async function apply(mode: ChatPermissionMode): Promise<void> {
    close(true)
    if (pending || mode === state.mode) return
    setError(null)
    setPending(true)
    try {
      const result = await choose(mode)
      if (!result.ok) setError(result.error.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The mode could not be switched.')
    } finally {
      setPending(false)
    }
  }
  const label = state.mode == null ? 'Mode' : LABELS[state.mode]
  return (
    <div className="mode-chip" ref={root}>
      {error !== null && <span className="mode-chip-error" role="alert">{error}</span>}
      <button ref={chip} type="button" className="model-picker-chip mode-chip-button" aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} aria-busy={pending} aria-label={`Mode: ${label}`} title="Permission mode"
        data-mode={state.mode ?? undefined} onClick={() => setOpen(!open)}
        onKeyDown={(event) => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(true) } }}>
        {pending && <span className="model-picker-spinner" aria-hidden="true" />}
        <span className="model-picker-label">{label}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      {open && <ModeMenu id={menuId} state={state} cultMember={cultMember} apply={(mode) => void apply(mode)} close={close} />}
    </div>
  )
}

function ModeMenu({ id, state, cultMember, apply, close }: Pick<ModeChipProps, 'state' | 'cultMember'> & { id: string; apply(mode: ChatPermissionMode): void; close(focusChip: boolean): void }): JSX.Element {
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const items = menu.current?.querySelectorAll<HTMLElement>('[data-mode-item]')
    ;(menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items?.[0])?.focus()
  }, [])
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      return close(true)
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[data-mode-item]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null
    if (next === null || items.length === 0) return
    event.preventDefault()
    items[(next + items.length) % items.length].focus()
  }
  return (
    <div ref={menu} id={id} role="menu" aria-label="Permission mode" className="model-picker-menu mode-chip-menu glass-strong" onKeyDown={onKeyDown}>
      {listed(state).map(({ mode, label, hint }) => {
        const reason = refusal({ state, cultMember }, mode)
        const checked = state.mode === mode
        return (
          <button key={mode} type="button" role="menuitemradio" aria-checked={checked} aria-disabled={reason !== null || undefined}
            className="model-picker-item mode-chip-item" data-mode-item tabIndex={-1} onClick={() => { if (reason === null) apply(mode) }}>
            <span className="model-picker-check" aria-hidden="true">{checked && <Icon name="check" size={14} strokeWidth={2} />}</span>
            <span className="mode-chip-text">
              <span className="model-picker-name">{label}</span>
              {(reason ?? hint) !== undefined && <span className="mode-chip-reason">{reason ?? hint}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}
