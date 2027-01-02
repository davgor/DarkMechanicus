import { AGENT_DEFINITIONS } from '../../../shared/desktop/agentKinds'
import type { AgentDetection, BuiltInAgentKind } from '../../../shared/desktop/api'
import { ActivityNote } from '../agents/ActivityNote'
import { CARD_KINDS, CardActions, ConnectedLine, SignInLine } from '../agents/AddAgentPane'
import { AGENT_BLURBS } from '../agents/agentText'
import type { AgentsModel } from '../agents/useAgents'
import { Button } from '../components/Button'
import type { Detection } from './useAgentDetection'

interface AgentsStepProps {
  agents: AgentsModel
  detection: Detection
  onLookAgain(): void
}

/** What the search came to, in words; a region that stays mounted, so a screen reader hears each change. */
function SearchNote({ agents, detection, onLookAgain }: AgentsStepProps): JSX.Element {
  return (
    <div className="first-launch-search">
      <p className="note" role="status" aria-busy={detection.status === 'looking'}>
        {searchText(detection, agents.agents.length > 0)}
      </p>
      {detection.status === 'failed' ? <p className="form-error" role="alert">{detection.message}</p> : null}
      {detection.status === 'looking' ? null : (
        <Button size="sm" icon="refresh" onClick={onLookAgain}>
          Look again
        </Button>
      )}
    </div>
  )
}

function searchText(detection: Detection, anyConnected: boolean): string {
  if (detection.status === 'looking') return 'Looking for agents on this computer… This can take a few seconds. You can go on with Next meanwhile.'
  if (detection.status === 'failed') return 'The search for agents did not finish. Use Find or Download below, or look again.'
  if (detection.found.length > 0) return 'Found on this computer. Connect the ones you want to use.'
  return anyConnected
    ? 'No other agents were found on this computer.'
    : 'No agents were found on this computer. Download installs one from its official source after you confirm; Find connects one installed somewhere else.'
}

function FoundActions({ kind, agents, found }: { kind: BuiltInAgentKind; agents: AgentsModel; found: AgentDetection }): JSX.Element {
  const activity = agents.activity(kind)
  return (
    <>
      <p className="agent-card-state">{found.version === null ? 'Found' : `Found · v${found.version}`}</p>
      <div className="button-row">
        <Button
          variant="primary"
          aria-label={`Connect ${AGENT_DEFINITIONS[kind].displayName}`}
          busy={activity.connecting}
          disabled={activity.busy}
          onClick={() => void agents.connectDetected(kind)}
        >
          Connect
        </Button>
      </div>
    </>
  )
}

/** One agent: connected with its sign-in state, found with Connect, or not found with Find and Download (also after a refused Connect). */
function AgentRow({ kind, agents, detection }: { kind: BuiltInAgentKind; agents: AgentsModel; detection: Detection }): JSX.Element {
  const name = AGENT_DEFINITIONS[kind].displayName
  const activity = agents.activity(kind)
  const connected = agents.agents.find((agent) => agent.id === kind)
  const found = detection.status === 'ready' ? detection.found.find((entry) => entry.kind === kind) : undefined
  const offerFind = connected === undefined && detection.status !== 'looking' && (found === undefined || activity.outcome !== null)
  return (
    <article className="card agent-card" aria-label={name}>
      <h3 className="agent-card-title">{name}</h3>
      <p className="note">{AGENT_BLURBS[kind]}</p>
      {connected ? <ConnectedLine agent={connected} /> : null}
      <ActivityNote name={name} activity={activity} />
      {connected ? <SignInLine agent={connected} status={agents.statuses[kind]} onStatus={(status) => agents.recordStatus(kind, status)} /> : null}
      {connected === undefined && found ? <FoundActions kind={kind} agents={agents} found={found} /> : null}
      {offerFind ? <CardActions kind={kind} agents={agents} connected={undefined} /> : null}
    </article>
  )
}

export function AgentsStep(props: AgentsStepProps): JSX.Element {
  return (
    <>
      <p className="lede">Dark Mechanicus runs coding agents that are installed on this computer. Connect at least one to start chats and runs.</p>
      <SearchNote {...props} />
      <div className="agent-cards">
        {CARD_KINDS.map((kind) => <AgentRow key={kind} kind={kind} agents={props.agents} detection={props.detection} />)}
      </div>
    </>
  )
}
