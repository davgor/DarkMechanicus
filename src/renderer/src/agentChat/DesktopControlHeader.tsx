import { useEffect, useState } from 'react'
import type { AgentChatApi, DesktopControlPhase, DesktopControlState } from '../../../shared/agents/agentChat'
import { desktopEndReason } from '../../../shared/agents/desktopControlEnd'
import type { ChatModelCatalog } from '../../../shared/agents/models'
import type { CommandResult } from '../../../shared/desktop/api'
import type { RailChat } from './ChatAgentsRail'
import { noteDesktopControl } from './useDesktopControlOwners'
import type { DesktopEnd } from './agentChatModel'

/** The hosts whose chats can control the desktop. */
type DesktopHost = Extract<ChatModelCatalog, 'omp' | 'antigravity'>

/**
 * The host a chat could control the desktop on, or null: a Skitarii (OMP) chat, or an Antigravity chat of a folder other
 * than a Forge World (`forgeWorld`) that was not summoned and is no cult member. Main decides (`desktopControl.ts`); this only hides what it would refuse.
 */
export function desktopHost(catalog: ChatModelCatalog | null | undefined, folder: string | null, chat: RailChat, forgeWorld = false): DesktopHost | null {
  if (catalog === 'omp') return catalog
  return catalog === 'antigravity' && folder !== null && !forgeWorld && chat.parentChatId === undefined && chat.cultRunId === undefined ? catalog : null
}

/**
 * A chat header's desktop control: only a GUI chat with a `host` for it has one, and only on Windows (design D §3.1) one
 * the person steers may enable it; a watch-only chat may still Stop it. The chat's phase also reaches the agent trees
 * mounted elsewhere, so a tree learns an owner from this chat's snapshot as well as from main's pushes.
 */
export function ChatDesktopControl({ api = window.dm.agentChat, chatId, host, watchOnly, phase, ended, set }: {
  api: AgentChatApi | undefined
  chatId: string
  host: DesktopHost | null
  watchOnly: boolean
  /** The chat's phase from its snapshot or main's pushes; undefined before it is read. */
  phase: DesktopControlPhase | undefined
  ended: DesktopEnd | undefined
  set(on: boolean): Promise<CommandResult<DesktopControlState>>
}): JSX.Element | null {
  useEffect(() => { if (phase !== undefined) noteDesktopControl(api, chatId, phase) }, [api, chatId, phase])
  if (host === null) return null
  return <DesktopControlHeader phase={phase ?? 'off'} ended={ended} canEnable={!watchOnly && /^win/i.test(navigator.platform)} set={set} />
}

/**
 * The chat header's desktop control (design D §5.2), drawn only from main's pushed state: the "Desktop control: Off"
 * toggle while off (when the chat may enable it), "Starting desktop control" and "Ending desktop control" while main
 * moves it, and the light red "Desktop control on" badge with Stop while active. An "Ended: <reason>" line follows an
 * end. Stop never waits on an enable still under way. A refusal shows beside it; the person's own Cancel does not.
 */
function DesktopControlHeader({ phase, ended, canEnable, set }: {
  phase: DesktopControlPhase
  /** The last end (reason and kill timings), while off. */
  ended: DesktopEnd | undefined
  /** A chat on Windows the person steers: only it offers the toggle. */
  canEnable: boolean
  set(on: boolean): Promise<CommandResult<DesktopControlState>>
}): JSX.Element | null {
  const [enabling, setEnabling] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function request(on: boolean, busy: (value: boolean) => void): Promise<void> {
    busy(true)
    setError(null)
    try {
      const result = await set(on)
      if (!result.ok && result.error.code !== 'cancelled') setError(result.error.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Desktop control did not answer.')
    } finally {
      busy(false)
    }
  }
  const control = phaseControl(phase, canEnable, {
    enable: { busy: enabling, run: () => void request(true, setEnabling) },
    stop: { busy: stopping, run: () => void request(false, setStopping) }
  })
  const endedLine = phase === 'off' && ended !== undefined ? endedText(ended) : null
  if (control === null && endedLine === null && error === null) return null
  return (
    <div className="agent-chat-desktop">
      {control}
      {endedLine !== null && <span className="agent-chat-desktop-ended">{endedLine}</span>}
      {error !== null && <span className="agent-chat-desktop-error" role="alert">{error}</span>}
    </div>
  )
}

/** "Ended: <reason> (overlay <n> ms, tree <m> ms)"; each time shows only when main measured it, the parenthetical only when one did. */
function endedText({ reason, overlayClosedMs, treeExitedMs }: DesktopEnd): string {
  const times = [
    ...overlayClosedMs !== undefined ? [`overlay ${Math.round(overlayClosedMs)} ms`] : [],
    ...treeExitedMs !== undefined ? [`tree ${Math.round(treeExitedMs)} ms`] : []
  ]
  return `Ended: ${desktopEndReason(reason)}${times.length > 0 ? ` (${times.join(', ')})` : ''}`
}

interface Action { busy: boolean; run(): void }

function phaseControl(phase: DesktopControlPhase, canEnable: boolean, { enable, stop }: { enable: Action; stop: Action }): JSX.Element | null {
  switch (phase) {
    case 'active':
      return <>
        <span className="agent-chat-desktop-badge" role="status">Desktop control on</span>
        <button className="btn btn-sm btn-danger" type="button" disabled={stop.busy} onClick={stop.run}>Stop desktop control</button>
      </>
    case 'starting':
      return <span className="agent-chat-desktop-note" role="status">Starting desktop control</span>
    case 'ending':
      return <span className="agent-chat-desktop-note" role="status">Ending desktop control</span>
    case 'off':
      return canEnable
        ? <button className="btn btn-sm" type="button" aria-pressed={false} disabled={enable.busy} onClick={enable.run}>Desktop control: Off</button>
        : null
  }
}
