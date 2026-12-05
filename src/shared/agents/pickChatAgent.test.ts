import { describe, expect, it } from 'vitest'
import type { AgentAuthStatus, AgentView } from '../desktop/api'
import { pickChatAgent } from './pickChatAgent'

function agent(kind: AgentView['kind'], id = kind): AgentView {
  return { id, kind, displayName: kind, executablePath: kind, args: [], version: null, needsReview: false, connectedVia: 'found', connectedAt: '', lastProbed: '' }
}
const signedIn: AgentAuthStatus = { state: 'signed_in', reason: '' }
const signedOut: AgentAuthStatus = { state: 'signed_out', reason: '' }

describe('pickChatAgent', () => {
  it('prefers installed signed-in Skitarii regardless of list order', () => {
    expect(pickChatAgent([agent('codex'), agent('claude'), agent('omp')], { codex: signedIn, claude: signedIn, omp: signedIn }))
      .toEqual({ agentId: 'omp', surface: 'gui' })
  })

  it.each([{ others: [] }, { others: [agent('omp')] }])('chooses Claude when Skitarii is missing or signed out ($others)', ({ others }) => {
    expect(pickChatAgent([agent('codex'), ...others, agent('claude')], { codex: signedIn, claude: signedIn, omp: signedOut }))
      .toEqual({ agentId: 'claude', surface: 'gui' })
  })

  it('does not select a signed-in agent that is not installed', () => {
    expect(pickChatAgent([agent('claude')], { claude: signedIn, omp: signedIn })).toEqual({ agentId: 'claude', surface: 'gui' })
  })

  it('uses the first signed-in agent of the preferred GUI kind', () => {
    const second = { ...agent('claude'), id: 'other-claude' }
    expect(pickChatAgent([agent('codex'), agent('claude'), second], { codex: signedIn, claude: signedIn, 'other-claude': signedIn }))
      .toEqual({ agentId: 'claude', surface: 'gui' })
  })

  it.each([
    { listed: ['omp', 'claude', 'codex'], expected: 'omp' },
    { listed: ['codex', 'claude', 'omp'], expected: 'omp' },
    { listed: ['claude', 'codex'], expected: 'claude' },
    { listed: ['codex', 'claude'], expected: 'claude' },
    { listed: ['codex'], expected: 'codex' }
  ] as const)('keeps omp > claude > codex whatever the list order ($listed)', ({ listed, expected }) => {
    const auth = Object.fromEntries(listed.map(kind => [kind, signedIn]))
    expect(pickChatAgent(listed.map(kind => agent(kind)), auth)).toEqual({ agentId: expected, surface: 'gui' })
  })

})

describe('pickChatAgent with Antigravity', () => {
  it('picks Codex with the GUI surface when Codex and Antigravity are both signed in, whatever the list order', () => {
    for (const listed of [['codex', 'antigravity'], ['antigravity', 'codex']] as const) {
      expect(pickChatAgent(listed.map(kind => agent(kind)), { codex: signedIn, antigravity: signedIn })).toEqual({ agentId: 'codex', surface: 'gui' })
    }
  })

  it('picks a signed-in Antigravity with the GUI surface only when no Skitarii, Claude or Codex is signed in', () => {
    expect(pickChatAgent([agent('cursor'), agent('antigravity'), agent('codex')], { cursor: signedIn, antigravity: signedIn, codex: signedOut }))
      .toEqual({ agentId: 'antigravity', surface: 'gui' })
    expect(pickChatAgent([agent('antigravity')], { antigravity: signedOut })).toBeNull()
  })

})

describe('pickChatAgent fallbacks', () => {
  it('prefers signed-in Codex on the GUI surface over any terminal-only agent', () => {
    expect(pickChatAgent([agent('cursor'), agent('codex')], { cursor: signedIn, codex: signedIn }))
      .toEqual({ agentId: 'codex', surface: 'gui' })
  })

  it('falls back to the first signed-in terminal agent', () => {
    expect(pickChatAgent([agent('cursor'), agent('autonomous')], { cursor: signedIn, autonomous: signedIn }))
      .toEqual({ agentId: 'cursor', surface: 'terminal' })
    expect(pickChatAgent([agent('codex'), agent('cursor')], { codex: signedOut, cursor: signedIn }))
      .toEqual({ agentId: 'cursor', surface: 'terminal' })
  })

  it.each(['signed_out', 'unknown', 'unchecked'] as const)('returns null when auth is %s, missing, or the list is empty', (state) => {
    expect(pickChatAgent([agent('omp'), agent('claude'), agent('codex')], { omp: { state, reason: '' }, claude: signedOut })).toBeNull()
    expect(pickChatAgent([], { omp: signedIn })).toBeNull()
  })
})
