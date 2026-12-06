import type { ChatRole } from '../../../shared/agents/chat'

/** The roles a person can choose when starting a chat in a tracked folder. */
export type AgentRole = Extract<ChatRole, 'orchestrator' | 'planner' | 'artist'>

export interface AgentRoleInfo {
  role: AgentRole
  /** The root callsign the agent tree shows for this role (`rootCallsignOf` in shared/agents/callsign.ts). */
  name: 'Magos' | 'Lexmechanic' | 'Artis'
  roleLine: string
  facts: readonly string[]
}

/** The role → card table, in picker order. */
export const AGENT_ROLES: readonly AgentRoleInfo[] = [
  {
    role: 'orchestrator',
    name: 'Magos',
    roleLine: 'Orchestrator',
    facts: [
      'Runs the epic’s sprints and summons Acolytes and Inquisitors',
      'Delivers each sprint to main',
      'Asks you only at checkpoints and real decisions'
    ]
  },
  {
    role: 'planner',
    name: 'Lexmechanic',
    roleLine: 'Planner',
    facts: ['Plans with you: questions, tickets, sprints', 'Saves plans when allowed', 'Never runs work']
  },
  {
    role: 'artist',
    name: 'Artis',
    roleLine: 'Modelling lead',
    facts: ['Turns your brief into concept art', 'Builds and checks 3D models in Blender', 'Asks before setting up Blender']
  }
]
