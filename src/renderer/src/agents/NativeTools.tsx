import { useEffect, useState } from 'react'
import type { AgentId, AgentMcpAction, AgentMcpView } from '../../../shared/desktop/api'
import { errorMessage } from '../api/dm'
import { Button } from '../components/Button'

interface NativeToolsProps {
  /** The Antigravity agent's id; the only thing the actions send, with the action word. */
  agent: AgentId
  /** Another action on the agent runs, so Register and Remove wait. */
  disabled: boolean
}

function describe(view: AgentMcpView | null, error: string | null): string {
  if (error !== null) return error
  if (view === null) return 'Checking…'
  if (view.state === 'registered') return 'Registered in agy: chats in its terminal have the Dark Mechanicus tools.'
  if (view.state === 'stale') return 'Registered, but for another copy of the app. Register replaces it.'
  if (view.state === 'unavailable') return view.message ?? 'agy could not say.'
  return view.declined ? 'Not registered; terminal chats use the dm CLI. You declined, and are not asked again.' : 'Not registered; terminal chats use the dm CLI.'
}

/**
 * The global `darkmechanicus` entry of agy's own MCP configuration, which gives an Antigravity chat's terminal the native
 * tools. Register asks for one native confirmation in main (Cancel changes nothing); Remove undoes it.
 */
export function NativeTools({ agent, disabled }: NativeToolsProps): JSX.Element {
  const [view, setView] = useState<AgentMcpView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = (action: AgentMcpAction): Promise<void> => {
    setBusy(true)
    return window.dm.agentMcp(agent, action).then(
      (next) => { setView(next); setError(null); setBusy(false) },
      (failure: unknown) => { setError(errorMessage(failure)); setBusy(false) }
    )
  }
  useEffect(() => {
    let current = true
    window.dm.agentMcp(agent, 'status').then(
      (next) => { if (current) setView(next) },
      (failure: unknown) => { if (current) setError(errorMessage(failure)) }
    )
    return () => { current = false }
  }, [agent])
  const registered = view?.state === 'registered'
  const blocked = disabled || busy || view === null
  return (
    <>
      <p className="note">{describe(view, error)}</p>
      <div className="button-row">
        <Button size="sm" disabled={blocked || registered} onClick={() => void run('register')}>Register</Button>
        <Button size="sm" disabled={blocked || view?.state === 'absent'} onClick={() => void run('remove')}>Remove registration</Button>
      </div>
    </>
  )
}
