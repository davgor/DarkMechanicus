import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkAtlasDir, ROLE_ACTIONS } from '../../../../scripts/antics/check-atlas.mjs'
import type { AnticsAction, AnticsRole } from './engine/types'

/**
 * Every Antics atlas folder against the action table in docs/antics/art-bible.md, through the same checker the art
 * tickets run (`scripts/antics/check-atlas.mjs`). Each persona art ticket adds its folder under `assets/antics/<role>/`;
 * the Acolyte is the existing mascot folder.
 */
const ROOT = join(__dirname, '..', '..', '..', '..')
const MASCOT = join(ROOT, 'src', 'renderer', 'src', 'assets', 'mascot')
const personaFolders = Object.keys(import.meta.glob('/src/renderer/src/assets/antics/*/atlas.json'))
  .map((key) => ({ role: key.split('/').at(-2)!, dir: join(ROOT, dirname(key)) }))

/** Every role and action of DM-1080's types.ts; the Record types make the compiler hold these lists to the unions. */
const ROLES: Record<AnticsRole, true> = { magos: true, lexmechanic: true, artis: true, acolyte: true, inquisitor: true, servitor: true, techmarine: true }
const ACTIONS: Record<AnticsAction, true> = {
  idle: true, walk: true, run: true, jump: true, climb: true, stumble: true,
  type: true, inspect: true, carry: true, drill: true, repair: true, wave: true, herd: true, salute: true
}

describe('the Antics action table', () => {
  it('has one row per engine role, naming only engine actions', () => {
    expect(Object.keys(ROLE_ACTIONS).sort()).toEqual(Object.keys(ROLES).sort())
    for (const actions of Object.values(ROLE_ACTIONS)) for (const action of actions) expect(ACTIONS).toHaveProperty(action)
  })

  it('gives every action at least one role that draws it', () => {
    const drawn = new Set(Object.values(ROLE_ACTIONS).flat())
    expect(Object.keys(ACTIONS).filter((action) => !drawn.has(action as AnticsAction))).toEqual([])
  })

  it('requires the seven Artis lead actions', () => {
    expect(ROLE_ACTIONS.artis).toEqual(['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'herd'])
  })

  it('requires the nine Techmarine actions', () => {
    expect(ROLE_ACTIONS.techmarine).toEqual(['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'repair', 'herd', 'salute'])
  })

  it('requires the nine Inquisitor actions, with inspect as its station action', () => {
    expect(ROLE_ACTIONS.inquisitor).toEqual(['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'type', 'inspect', 'wave'])
  })

  it('requires the nine Servitor actions, with carry as its station action', () => {
    expect(ROLE_ACTIONS.servitor).toEqual(['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'type', 'carry', 'wave'])
  })
})

describe('the Acolyte atlases (the existing mascot)', () => {
  it('pass the checker unchanged', () => {
    expect(checkAtlasDir(MASCOT).errors).toEqual([])
  })

  it('hold every Acolyte action, including the wave DM-1076 generated from the mascot master', () => {
    expect(checkAtlasDir(MASCOT, { role: 'acolyte' }).errors).toEqual([])
  })
})

describe('the persona atlas folders', () => {
  it('are named after engine roles other than the Acolyte', () => {
    for (const { role } of personaFolders) {
      expect(ROLES).toHaveProperty(role)
      expect(role).not.toBe('acolyte')
    }
  })

  for (const { role, dir } of personaFolders) {
    it(`${role}: holds its row of the action table and passes the checker`, () => {
      expect(checkAtlasDir(dir, { role: role as AnticsRole }).errors).toEqual([])
    })
  }
})
