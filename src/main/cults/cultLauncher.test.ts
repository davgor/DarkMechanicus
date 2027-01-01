/**
 * Launching cult runs over the real pieces (`__mocks__/cultRig.ts`): desktop workspaces (the sanctum's in db mode, on a
 * folder that is not a Git repository), real chat grants with mailbox binding, the cult store on a real app database,
 * the sanctum registry on disk, and the members on the fake GUI member host (`fakeMemberHost.ts`).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dbProjectDir } from '../../core/repo/storageMode'
import { chatRecordSchema, type ChatRecord } from '../../shared/agents/chat'
import type { CultInput } from '../../shared/cults/cult'
import { removeScratch } from '../../test/removeScratch'
import { resolveLaunchFolder } from '../agents/launchFolder'
import { eventually, settle } from '../terminals/__mocks__/terminalSessionsRig'
import type { FakeMember } from './__mocks__/fakeMemberHost'
import { CHARTER, CHEAPEST, cultHarness, disposeCultHarness, folderCultInput, hearingHost, MAGOS_MODEL, ptyOf as ptyIn, type CultHarness } from './__mocks__/cultRig'
import { cultControlPath } from './cultControl'
import { createCultLauncher, EXIT_KEYS_AFTER_MS, GRACEFUL_EXIT_MS, LAUNCH_TIMEOUT_MS, type CultLauncher } from './cultLauncher'
import { readCultRules } from './cultRules'

let h: CultHarness

beforeEach(async () => {
  h = await cultHarness()
})

afterEach(async () => {
  await disposeCultHarness(h)
})

function folderCult(overrides: Partial<CultInput> = {}): CultInput {
  return folderCultInput(h, overrides)
}

function sanctumCult(): CultInput {
  return folderCult({ name: 'Sanctum Choir', scope: 'sanctum', folderPath: null })
}

function ptyOf(chat: ChatRecord): FakeMember {
  return ptyIn(h, chat)
}

async function grantsIn(folder: string) {
  return h.pool.get(folder).listGrants()
}

/** The rules the member started with, which its GUI start appends to its instructions (`agentChatSessions.ts`). */
function instructionsOf(chat: ChatRecord): Promise<string> {
  return readCultRules(h.rig.userData, chat.id)
}

describe('cult launcher: a folder cult run', () => {
  it('starts the Magos in the folder with an orchestrator grant without Allow save, the charter first and its model', async () => {
    const cult = h.cults.createCult(folderCult())
    const { run, magos } = await h.launcher.launch(cult.id)

    expect(run.state).toBe('running')
    expect(magos.start.state).toBe('running')
    expect(magos.chat).toMatchObject({ folder: h.rig.repo, agent: 'omp', role: 'orchestrator', allowSave: false, title: 'Magos Ferrum', model: MAGOS_MODEL, firstPrompt: CHARTER, cultRunId: run.id, cultRole: 'magos' })
    const args = ptyOf(magos.chat).spec.args
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', MAGOS_MODEL])
    expect(ptyOf(magos.chat).start).toMatchObject({ kickoff: CHARTER, cultRole: 'magos' })
    expect(ptyOf(magos.chat).spec.cwd).toBe(h.rig.repo)
    const [grant] = (await grantsIn(h.rig.repo)).filter((candidate) => h.rig.store.getChat(magos.chat)?.grantIds?.includes(candidate.id))
    expect(grant).toMatchObject({ role: 'orchestrator', allowSave: false, active: true })
    expect(h.rig.store.getChat(magos.chat)?.endpointId).toEqual(expect.any(String))
    expect(await instructionsOf(magos.chat)).toContain('## Cult rules: Magos')
    expect(await instructionsOf(magos.chat)).toContain('You are "Magos Ferrum"')
    expect(await instructionsOf(magos.chat)).not.toContain(CHARTER)
    expect(h.cults.listMembers(run.id)).toEqual([expect.objectContaining({ chatId: magos.chat.id, role: 'magos', displayName: 'Magos Ferrum', model: MAGOS_MODEL })])
  })

  it('starts an acolyte with a worker grant, its mission first, the cheapest model by default, as a member of the run', async () => {
    const cult = h.cults.createCult(folderCult())
    const { run } = await h.launcher.launch(cult.id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Tests', mission: 'Write the parser tests.' })

    expect(acolyte.start.state).toBe('running')
    expect(acolyte.chat).toMatchObject({ role: 'worker', allowSave: false, title: 'Acolyte Tests', model: CHEAPEST, firstPrompt: 'Write the parser tests.', cultRunId: run.id, cultRole: 'acolyte' })
    expect(ptyOf(acolyte.chat).spec.args).toContain(CHEAPEST)
    expect(ptyOf(acolyte.chat).start).toMatchObject({ kickoff: 'Write the parser tests.', cultRole: 'acolyte' })
    const grant = (await grantsIn(h.rig.repo)).find((candidate) => h.rig.store.getChat(acolyte.chat)?.grantIds?.includes(candidate.id))
    expect(grant).toMatchObject({ role: 'worker', allowSave: false, active: true })
    expect(await instructionsOf(acolyte.chat)).toContain('You are "Acolyte Tests", an acolyte of the cult "Order of the Cog". Your Magos is "Magos Ferrum".')
    expect(h.cults.listMembers(run.id).map((member) => [member.displayName, member.role, member.mission, member.model])).toEqual([
      ['Magos Ferrum', 'magos', '', MAGOS_MODEL],
      ['Acolyte Tests', 'acolyte', 'Write the parser tests.', CHEAPEST]
    ])
  })

  it('names an unnamed acolyte, and refuses a model id that cannot go on a command line', async () => {
    const { run } = await h.launcher.launch(h.cults.createCult(folderCult()).id)
    const named = await h.launcher.startAcolyte(run, { mission: 'Sweep the nave.' })

    expect(named.member.displayName).toMatch(/^Acolyte /)
    expect(named.chat.title).toBe(named.member.displayName)
    await expect(h.launcher.startAcolyte(run, { mission: 'x', model: '--dangerous' })).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('cult launcher: member chats stay out of folder chat lists', () => {
  it('lists the folder ordinary chats only, in the folder list and in every-chat listing', async () => {
    const ordinary = h.rig.newChat('omp', 'Ordinary chat')
    const { magos } = await h.launcher.launch(h.cults.createCult(folderCult()).id)

    const listed = await h.handlers.list(h.rig.repo)
    const all = await h.handlers.listAll()
    expect(listed.ok && listed.data.map((chat) => chat.id)).toEqual([ordinary.id])
    expect(all.ok && all.data.map((chat) => chat.id)).toEqual([ordinary.id])
    expect(h.rig.store.listChats(h.rig.repo).map((chat) => chat.id)).toContain(magos.chat.id)
  })

  it('loads a legacy chat record with no cult fields, and lists it', async () => {
    const legacy = { id: 'chat_legacy', folder: h.rig.repo, agent: 'claude', model: null, role: 'worker', allowSave: false, title: 'Old', createdAt: 'a', updatedAt: 'b', sessionId: null }
    const parsed = chatRecordSchema.parse(legacy)

    expect(parsed.cultRunId).toBeUndefined()
    expect(parsed.cultRole).toBeUndefined()
    const stored = h.rig.store.createChat({ folder: h.rig.repo, agent: 'claude', model: null, role: 'worker', allowSave: false, title: 'Old' })
    expect(Object.keys(h.rig.reopenedStore().getChat(stored)!)).not.toContain('cultRunId')
    const listed = await h.handlers.list(h.rig.repo)
    expect(listed.ok && listed.data.map((chat) => chat.id)).toEqual([stored.id])
  })
})

describe('cult launcher: a sanctum run', () => {
  it('creates and registers a db-mode sanctum on a non-Git folder and starts the Magos in it', async () => {
    const cult = h.cults.createCult(sanctumCult())
    const { run, magos } = await h.launcher.launch(cult.id)
    const sanctum = join(realpathSync.native(h.rig.userData), 'cults', cult.id)

    expect(run.workDir).toBe(sanctum)
    expect(h.sanctums.resolve(sanctum)).toBe(sanctum)
    expect(JSON.parse(readFileSync(join(h.rig.userData, 'cults', 'sanctums.json'), 'utf8')).sanctums).toEqual([cult.id])
    expect(existsSync(join(sanctum, '.git'))).toBe(false)
    expect(readdirSync(sanctum)).toEqual([])
    expect(existsSync(join(dbProjectDir(sanctum, h.dmHome), 'project.json'))).toBe(true)
    expect(magos.start.state).toBe('running')
    expect(ptyOf(magos.chat).spec.cwd).toBe(sanctum)
    expect((await grantsIn(sanctum)).find((grant) => h.rig.store.getChat(magos.chat)?.grantIds?.includes(grant.id))).toMatchObject({ role: 'orchestrator', allowSave: false })
    expect(h.gates.list().map((folder) => folder.path)).toEqual([h.rig.repo])
  })

  it('ends the run, then deleting the cult removes its member chats, grants, sanctum and database project', async () => {
    const cult = h.cults.createCult(sanctumCult())
    const { run, magos } = await h.launcher.launch(cult.id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Psalm', mission: 'Sing.' })
    const sanctum = run.workDir
    await expect(h.launcher.deleteCult(cult.id)).rejects.toMatchObject({ code: 'active_run_exists' })

    h.cults.transitionRun(run.id, { type: 'shutdown', reason: 'stopped' })
    h.cults.transitionRun(run.id, { type: 'finish' })
    const grantIds = [magos.chat, acolyte.chat].flatMap((chat) => h.rig.store.getChat(chat)?.grantIds ?? [])
    expect(grantIds).toHaveLength(2)
    await h.launcher.deleteCult(cult.id)

    expect(h.rig.store.getChat(magos.chat)).toBeNull()
    expect(h.rig.store.getChat(acolyte.chat)).toBeNull()
    expect(h.rig.revoked).toEqual(expect.arrayContaining(grantIds))
    // Their trees were killed, and the sanctum's database went with the cult, grants and all.
    expect([ptyOf(magos.chat).kills, ptyOf(acolyte.chat).kills]).toEqual([1, 1])
    expect(existsSync(sanctum)).toBe(false)
    expect(existsSync(dbProjectDir(sanctum, h.dmHome))).toBe(false)
    expect(h.sanctums.resolve(sanctum)).toBeNull()
    expect(h.cults.getCult(cult.id)).toBeNull()
  })
})

describe('cult launcher: only a registered sanctum passes the untracked-folder checks', () => {
  it('refuses an arbitrary untracked path, an unregistered folder under the sanctum root and a removed sanctum', async () => {
    const stranger = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-untracked-')))
    const squatter = join(realpathSync.native(h.rig.userData), 'cults', 'ct_00000000000000000000000000')
    mkdirSync(squatter, { recursive: true })
    const sanctum = await h.sanctums.create('ct_11111111111111111111111111')
    try {
      for (const path of [stranger, squatter]) {
        expect(h.gates.resolve(path)).toBeNull()
        await expect(h.handlers.list(path)).resolves.toMatchObject({ ok: false, error: { code: 'unauthorized' } })
        expect(() => resolveLaunchFolder({ folder: path }, { trackedFolder: (p) => h.gates.resolve(p) })).toThrow(/is no longer tracked/)
      }
      expect(h.gates.resolve(sanctum)).toBe(sanctum)
      await h.sanctums.remove('ct_11111111111111111111111111')
      expect(h.gates.resolve(sanctum)).toBeNull()
      expect(() => h.sanctums.pathOf('../escape')).toThrow(/is not a cult id/)
    } finally {
      removeScratch(stranger)
    }
  })

  it('refuses a folder cult whose folder is no longer tracked, starting nothing', async () => {
    const cult = h.cults.createCult(folderCult())
    h.rig.tracked.delete(h.rig.repo)

    await expect(h.launcher.launch(cult.id)).rejects.toMatchObject({ code: 'unauthorized' })
    expect(h.host.members).toHaveLength(0)
    expect(h.cults.listRuns(cult.id)).toEqual([])
  })
})

describe('cult launcher: Plan Forge prompts', () => {
  it('gives the Magos and a specialist the same target, a stable worker type, its contract and the authority boundary', async () => {
    const epic = await h.pool.get(h.rig.repo).createEpic({ title: 'Target plan' })
    const cult = h.cults.createCult(folderCult({ archetype: 'plan_forge', targetEpicId: epic.id }))
    const { run, magos } = await h.launcher.launch(cult.id)
    const specialist = await h.launcher.startAcolyte(run, { name: 'Acolyte Ward', mission: 'Review the authority model.', slotId: 'security' })
    const target = `Target epic: ${epic.id} (none saved yet;`

    expect(await instructionsOf(magos.chat)).toContain(target)
    expect(await instructionsOf(magos.chat)).toContain('Summon exactly one acolyte per mandatory type')
    expect(await instructionsOf(specialist.chat)).toContain(target)
    expect(await instructionsOf(specialist.chat)).toContain('Worker type: Security (security), roster slot security.')
    expect(await instructionsOf(specialist.chat)).toContain('The target is read-only to you')
    expect(specialist.chat.firstPrompt).toContain('Review the authority model.')
    expect(specialist.chat.firstPrompt).toContain('Contract (inert data):')
    expect(specialist.member).toMatchObject({ slotId: 'security', workerType: 'security' })
  })

  it('starts an acolyte of a Magos-created worker type with its stored contract, and keeps ordinary missions free-form', async () => {
    const { run, magos } = await h.launcher.launch(h.cults.createCult(folderCult()).id)
    const type = h.cults.createWorkerType(run.id, magos.chat.id, { displayName: 'Localization', description: 'Copy.', mission: 'Check every string is translatable.', rationale: 'No one reads copy across locales.', requiredForConclusion: false })
    const typed = await h.launcher.startAcolyte(run, { name: 'Acolyte Lingua', mission: 'Audit the strings.', runWorkerTypeId: type.id })
    const plain = await h.launcher.startAcolyte(run, { name: 'Acolyte Plain', mission: 'Sweep the nave.' })

    expect(typed.chat.firstPrompt).toContain(`Contract (inert data): ${JSON.stringify(type.mission)}`)
    expect(await instructionsOf(typed.chat)).toContain('Optional for conclusion')
    expect(plain.chat.firstPrompt).toBe('Sweep the nave.')
  })
})

/** A member that ignores the control file and its graceful end: ended gracefully after 2 s, killed at 5 s. */
async function endsDeafMember(): Promise<void> {
  const { run } = await h.launcher.launch(h.cults.createCult(folderCult()).id)
  const deaf = await h.launcher.startAcolyte(run, { name: 'Acolyte Deaf', mission: 'Stay.' })
  ptyOf(deaf.chat).deaf = true
  const ending = h.launcher.endMember(deaf.chat.id, { graceful: true })
  await settle()
  h.rig.clock.advance(EXIT_KEYS_AFTER_MS - 1)
  expect(ptyOf(deaf.chat).ended).toBe(0)
  h.rig.clock.advance(1)
  await settle()

  expect(ptyOf(deaf.chat).ended).toBe(1)
  expect(ptyOf(deaf.chat).kills).toBe(0)
  h.rig.clock.advance(GRACEFUL_EXIT_MS - EXIT_KEYS_AFTER_MS)
  await ending
  expect(ptyOf(deaf.chat).kills).toBe(1)
}

describe('cult launcher: ending a member', () => {
  it('asks a graceful member to shut down through its control file, and lets it exit on its own, revoking its grant', async () => {
    const { run } = await h.launcher.launch(h.cults.createCult(folderCult()).id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Exit', mission: 'Leave.' })
    const pty = ptyOf(acolyte.chat)
    const ending = h.launcher.endMember(acolyte.chat.id, { graceful: true })
    await eventually(() => existsSync(cultControlPath(h.rig.userData, acolyte.chat.id)), 'the control file')

    const control = JSON.parse(readFileSync(cultControlPath(h.rig.userData, acolyte.chat.id), 'utf8'))
    const epoch = h.host.generationOf(acolyte.chat.id)
    expect(epoch).toEqual(expect.any(String))
    expect(control).toEqual({ version: 1, chatId: acolyte.chat.id, epoch, actions: [{ seq: 1, action: 'shutdown' }] })
    expect(pty.ended).toBe(0)
    pty.exit()
    await ending
    await settle()
    expect([pty.ended, pty.kills]).toEqual([0, 0])
    const grantId = h.rig.store.getChat(acolyte.chat)!.grantIds![0]!
    expect((await grantsIn(h.rig.repo)).find((grant) => grant.id === grantId)?.active).toBe(false)
  })

  it('ends a member whose extension did not act gracefully on its host, then kills it at the graceful window', endsDeafMember)

  it('kills a member that does not exit within the graceful window, and at once without it', async () => {
    const { run } = await h.launcher.launch(h.cults.createCult(folderCult()).id)
    const stubborn = await h.launcher.startAcolyte(run, { name: 'Acolyte Stubborn', mission: 'Stay.' })
    ptyOf(stubborn.chat).deaf = true
    const ending = h.launcher.endMember(stubborn.chat.id, { graceful: true })
    await settle()
    h.rig.clock.advance(EXIT_KEYS_AFTER_MS)
    await settle()
    h.rig.clock.advance(GRACEFUL_EXIT_MS - EXIT_KEYS_AFTER_MS)
    await ending

    expect(ptyOf(stubborn.chat).kills).toBe(1)
    const abrupt = await h.launcher.startAcolyte(run, { name: 'Acolyte Abrupt', mission: 'Stay.' })
    await h.launcher.endMember(abrupt.chat.id, { graceful: false })
    expect([ptyOf(abrupt.chat).ended, ptyOf(abrupt.chat).kills]).toEqual([0, 1])
    expect(existsSync(cultControlPath(h.rig.userData, abrupt.chat.id))).toBe(false)
  })
})

describe('cult launcher: ending a member out of step', () => {
  it('reports a failed shutdown request and still ends the member; one already gone is only killed', async () => {
    const errors: unknown[] = []
    const refused = new Error('The disk is full.')
    const launcher = launcherWith({ control: { send: () => Promise.reject(refused) }, clock: h.rig.clock, onError: (error) => errors.push(error) })
    const { run } = await launcher.launch(h.cults.createCult(folderCult()).id)
    const acolyte = await launcher.startAcolyte(run, { name: 'Acolyte Quiet', mission: 'Leave.' })
    const ending = launcher.endMember(acolyte.chat.id, { graceful: true })
    await settle()
    h.rig.clock.advance(EXIT_KEYS_AFTER_MS)
    await ending

    expect(errors).toEqual([refused])
    expect([ptyOf(acolyte.chat).ended, ptyOf(acolyte.chat).kills]).toEqual([1, 0])
    await launcher.endMember(acolyte.chat.id, { graceful: true })
    expect(h.host.killed).toEqual([acolyte.chat.id])
  })

  it('deletes the chat again when the membership cannot be recorded, starting nothing', async () => {
    const { run } = await h.launcher.launch(h.cults.createCult(folderCult({ defaultCap: 1 })).id)
    const full = new Error('No room.')
    const launcher = launcherWith({ cults: { ...h.cults, addMember: () => { throw full } } })

    await expect(launcher.startAcolyte(run, { name: 'Acolyte Late', mission: 'x' })).rejects.toBe(full)
    expect(h.rig.store.listChats(h.rig.repo).filter((chat) => chat.title === 'Acolyte Late')).toEqual([])
    expect(h.host.members).toHaveLength(1)
  })
})

/** A launcher over the harness's pieces with some dependencies replaced, for failures the real ones never produce. */
function launcherWith(overrides: Partial<Parameters<typeof createCultLauncher>[0]>): CultLauncher {
  return createCultLauncher({
    cults: h.cults, documents: h.documents, folders: { resolve: (path) => (h.rig.tracked.has(path) ? path : null) }, sanctums: h.sanctums, chats: h.records,
    host: h.host, control: h.control, workspaceFor: (folder) => h.pool.get(folder), closeWorkspace: (folder) => h.pool.close(folder),
    cheapestModel: async () => CHEAPEST, userData: h.rig.userData, dmHome: h.dmHome, ...overrides
  })
}

/** Launches the cult again; its earlier run's kept Magos is asked to exit, and is ended gracefully on its host. */
async function launchEndingKeptMagos(cultId: string, kept: ChatRecord) {
  const launching = h.launcher.launch(cultId)
  await eventually(() => existsSync(cultControlPath(h.rig.userData, kept.id)), 'the kept Magos to be asked to exit')
  await settle()
  h.rig.clock.advance(EXIT_KEYS_AFTER_MS)
  return launching
}

function endRun(runId: string): void {
  h.cults.transitionRun(runId, { type: 'shutdown', reason: 'stopped' })
  h.cults.transitionRun(runId, { type: 'finish' })
}

/** A folder cult with one stored resume.pdf and one portfolio folder; `path` is the stored file's absolute path. */
async function withDocuments() {
  const source = mkdtempSync(join(tmpdir(), 'dm1126-src-'))
  writeFileSync(join(source, 'resume.pdf'), '%PDF-1.4\n% resume\n')
  const [staged] = await h.documents.stage([join(source, 'resume.pdf')])
  const portfolio = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm1126-portfolio-')))
  const cult = h.cults.createCult(folderCult({ documents: [staged!.stagedId], portfolioFolders: [portfolio] }))
  const stored = join(realpathSync.native(h.rig.userData), 'cult-documents', cult.id)
  const [file] = readdirSync(stored)
  return { cult, portfolio, path: join(stored, file!), cleanup: () => Promise.all([removeScratch(source), removeScratch(portfolio)]) }
}

describe('cult launcher: founding documents (DM-1126)', () => {
  it('freezes the documents and folders into the run, and gives the Magos and an acolyte both paths read-only', async () => {
    const d = await withDocuments()
    const { run, magos } = await h.launcher.launch(d.cult.id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Tests', mission: 'Read the resume.' })

    const frozen = { documents: [{ name: 'resume.pdf', mime: 'application/pdf', path: d.path }], folders: [d.portfolio] }
    expect(JSON.parse(h.appDb.get<{ documents_json: string }>('SELECT documents_json FROM cult_runs WHERE id = ?', run.id)!.documents_json)).toEqual(frozen)
    for (const chat of [magos.chat, acolyte.chat]) {
      const rules = await readCultRules(h.rig.userData, chat.id)
      expect(rules).toContain(`- "resume.pdf" (application/pdf), path ${JSON.stringify(d.path)}`)
      expect(rules).toContain(`- ${JSON.stringify(d.portfolio)} (read-only)`)
      expect(rules).toContain('They are read-only: never modify, move or')
    }
    await d.cleanup()
  })

  it('keeps a running run\'s rules when the cult\'s documents change after it started', async () => {
    const d = await withDocuments()
    const { run } = await h.launcher.launch(d.cult.id)
    expect(() => h.cults.updateCult(d.cult.id, folderCult({ documents: [], portfolioFolders: [] }))).toThrow(expect.objectContaining({ code: 'run_active' }))
    h.appDb.run("UPDATE cult_documents SET name = 'renamed.pdf' WHERE cult_id = ?", d.cult.id)
    h.appDb.run('DELETE FROM cult_portfolio_folders WHERE cult_id = ?', d.cult.id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Late', mission: 'Read the resume.' })

    const rules = await readCultRules(h.rig.userData, acolyte.chat.id)
    expect(rules).toContain('- "resume.pdf" (application/pdf)')
    expect(rules).not.toContain('renamed.pdf')
    expect(rules).toContain(`- ${JSON.stringify(d.portfolio)} (read-only)`)
    expect(h.cults.runFounding(run.id).documents[0]!.name).toBe('resume.pdf')
    await d.cleanup()
  })

  it('starts the run when a listed document\'s file is missing, marking it missing in the rules', async () => {
    const d = await withDocuments()
    rmSync(d.path)
    const { run, magos } = await h.launcher.launch(d.cult.id)

    expect(run.state).toBe('running')
    expect(h.cults.runFounding(run.id).documents).toEqual([{ name: 'resume.pdf', mime: 'application/pdf', path: null }])
    expect(await readCultRules(h.rig.userData, magos.chat.id)).toContain('- "resume.pdf" (application/pdf), its file is missing and cannot be read')
    await d.cleanup()
  })

  it('gives a cult without documents or folders no founding section, and an older run with nothing frozen none', async () => {
    const cult = h.cults.createCult(folderCult())
    const { run, magos } = await h.launcher.launch(cult.id)
    h.appDb.run('UPDATE cult_runs SET documents_json = NULL WHERE id = ?', run.id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Tests', mission: 'Write tests.' })

    expect(await readCultRules(h.rig.userData, magos.chat.id)).not.toContain('Founding documents')
    expect(await readCultRules(h.rig.userData, acolyte.chat.id)).not.toContain('Founding documents')
    expect(h.cults.runFounding(run.id)).toEqual({ documents: [], folders: [] })
  })
})

describe('cult launcher: refusals', () => {
  it('refuses an unknown cult, and a folder cult that has no folder, starting nothing', async () => {
    const cult = h.cults.createCult(folderCult())

    await expect(h.launcher.launch('ct_00000000000000000000000000')).rejects.toMatchObject({ code: 'not_found', message: 'No cult ct_00000000000000000000000000.' })
    await expect(h.launcher.prepareWorkspace({ ...cult, folderPath: null })).rejects.toMatchObject({ code: 'invalid_state', message: 'Cult Order of the Cog has no folder.' })
    expect(h.host.members).toHaveLength(0)
  })

  it('refuses an acolyte of a roster slot the cult lacks, or of a worker type the run lacks, adding no member', async () => {
    const { run } = await h.launcher.launch(h.cults.createCult(folderCult()).id)

    await expect(h.launcher.startAcolyte(run, { mission: 'x', slotId: 'astropath' })).rejects.toMatchObject({ code: 'invalid_input', message: 'The cult has no roster slot astropath.' })
    await expect(h.launcher.startAcolyte(run, { mission: 'x', runWorkerTypeId: 'wt_missing' })).rejects.toMatchObject({ code: 'invalid_input', message: 'The run has no worker type wt_missing.' })
    expect(h.cults.listMembers(run.id).map((member) => member.role)).toEqual(['magos'])
  })
})

describe("cult launcher: the cult's host", () => {
  it('creates the members of an Antigravity cult with agent antigravity, asking the cheapest model of that host, and an OMP cult stays on omp', async () => {
    const asked: string[] = []
    const launcher = launcherWith({ cheapestModel: async (agent) => { asked.push(agent); return CHEAPEST } })
    const agy = await launcher.launch(h.cults.createCult(folderCult({ name: 'Agy', agent: 'antigravity', magosModelId: null })).id)
    const acolyte = await launcher.startAcolyte(agy.run, { mission: 'Sweep.' })
    expect([agy.magos.chat.agent, acolyte.chat.agent]).toEqual(['antigravity', 'antigravity'])
    expect(h.cults.getCult(agy.run.cultId)).toMatchObject({ agent: 'antigravity' })

    const omp = await launcher.launch(h.cults.createCult(folderCult({ name: 'Omp', magosModelId: null })).id)
    expect(omp.magos.chat.agent).toBe('omp')
    expect(asked).toEqual(['antigravity', 'antigravity', 'omp'])
  })
})

describe('cult launcher: an Antigravity cult (DM-1243)', () => {
  async function antigravityRun() {
    const cult = h.cults.createCult(folderCult({ name: 'Agy', agent: 'antigravity' }))
    const { run, magos } = await h.launcher.launch(cult.id)
    const acolyte = await h.launcher.startAcolyte(run, { name: 'Acolyte Agy', mission: 'Sweep the nave.' })
    return { run, magos, acolyte }
  }

  it('starts the Magos and an acolyte as Antigravity GUI chats with their cult role, rules in their own folders and live grants', async () => {
    const { run, magos, acolyte } = await antigravityRun()
    expect(run.state).toBe('running')
    for (const [member, role] of [[magos, 'magos'], [acolyte, 'acolyte']] as const) {
      expect(member.start.state).toBe('running')
      expect(member.chat).toMatchObject({ agent: 'antigravity', cultRunId: run.id, cultRole: role })
      expect(ptyOf(member.chat).spec.args).toEqual(['acp'])
      expect(h.host.agentOf(member.chat.id)).toBe('antigravity')
      const rules = await readCultRules(h.rig.userData, member.chat.id, 'antigravity')
      expect(rules).toContain('the Dark Mechanicus mailbox')
      expect(rules).not.toContain('Skitarii mailbox')
      const grantId = h.rig.store.getChat(member.chat)!.grantIds![0]!
      expect((await grantsIn(h.rig.repo)).find((grant) => grant.id === grantId)?.active).toBe(true)
    }
    expect(existsSync(join(h.rig.userData, 'agents', 'omp', acolyte.chat.id))).toBe(false)
  })

  it('applies a graceful end at once (no extension poll), records it in the member\'s own folder and revokes its grant', async () => {
    const { acolyte } = await antigravityRun()
    await h.launcher.endMember(acolyte.chat.id, { graceful: true })
    expect(h.host.applied).toEqual([{ chatId: acolyte.chat.id, action: 'shutdown' }])
    expect([ptyOf(acolyte.chat).ended, ptyOf(acolyte.chat).kills, ptyOf(acolyte.chat).exited]).toEqual([1, 0, true])
    expect(JSON.parse(readFileSync(cultControlPath(h.rig.userData, acolyte.chat.id, 'antigravity'), 'utf8')).actions).toEqual([{ seq: 1, action: 'shutdown' }])
    await settle()
    const grantId = h.rig.store.getChat(acolyte.chat)!.grantIds![0]!
    expect((await grantsIn(h.rig.repo)).find((grant) => grant.id === grantId)?.active).toBe(false)
  })

  it('kills an Antigravity member that does not exit within the graceful window', async () => {
    const { acolyte } = await antigravityRun()
    ptyOf(acolyte.chat).deaf = true
    const ending = h.launcher.endMember(acolyte.chat.id, { graceful: true })
    await settle()
    h.rig.clock.advance(EXIT_KEYS_AFTER_MS)
    await settle()
    h.rig.clock.advance(GRACEFUL_EXIT_MS - EXIT_KEYS_AFTER_MS)
    await ending
    expect(ptyOf(acolyte.chat).kills).toBe(1)
    expect(h.host.isRunning(acolyte.chat.id)).toBe(false)
  })
})

describe('cult launcher: the Magos', () => {
  it('runs on the cheapest model when the cult names none', async () => {
    const { magos } = await h.launcher.launch(h.cults.createCult(folderCult({ magosModelId: null })).id)

    expect(magos.chat.model).toBe(CHEAPEST)
    expect(magos.member.model).toBe(CHEAPEST)
  })

  it('ends the run as failed with the reason when the Magos cannot start', async () => {
    const cult = h.cults.createCult(folderCult())
    h.host.failNextStart('posix_spawnp failed.')

    await expect(h.launcher.launch(cult.id)).rejects.toMatchObject({ code: 'internal_error', message: 'The Magos did not start: posix_spawnp failed.' })
    const [run] = h.cults.listRuns(cult.id)
    expect(run).toMatchObject({ state: 'ended', endReason: 'failed' })
    expect(h.cults.pageEvents(run!.id).events.find((event) => event.kind === 'ended')?.summary).toBe('The Magos did not start: posix_spawnp failed.')
  })

  it('ends the run as failed with the default summary when binding throws a non-error', async () => {
    const cult = h.cults.createCult(folderCult())
    const launcher = launcherWith({ bindTarget: () => Promise.reject('target gone') })

    await expect(launcher.launch(cult.id)).rejects.toBe('target gone')
    const [run] = h.cults.listRuns(cult.id)
    expect(run).toMatchObject({ state: 'ended', endReason: 'failed' })
    expect(h.cults.pageEvents(run!.id).events.find((event) => event.kind === 'ended')?.summary).toBe('Run ended (failed).')
    expect(h.host.members).toHaveLength(0)
  })
})

describe('cult launcher: a launch that hangs or is given up (DM-1274)', () => {
  it('ends the run failed when its Magos has not started within the launch limit, and ends that Magos once it starts', async () => {
    const cult = h.cults.createCult(folderCult())
    const release = h.host.holdNextStart()
    const launching = h.launcher.launch(cult.id)
    await eventually(() => h.host.starts.length === 1, 'the Magos start')
    h.rig.clock.advance(LAUNCH_TIMEOUT_MS)

    await expect(launching).rejects.toMatchObject({ code: 'timeout', message: 'The Magos did not start within 3 minutes.' })
    const [run] = h.cults.listRuns(cult.id)
    expect(run).toMatchObject({ state: 'ended', endReason: 'failed' })
    expect(h.cults.pageEvents(run!.id).events.find((event) => event.kind === 'ended')?.summary).toBe('The Magos did not start within 3 minutes.')
    release()
    await eventually(() => h.host.members.length === 1 && h.host.members[0]!.exited, 'the late Magos to be ended')
    expect(h.host.members[0]).toMatchObject({ kills: 1 })
    expect(h.cults.listMembers(run!.id)).toEqual([expect.objectContaining({ role: 'magos', state: 'left' })])
    // The cult starts again.
    await expect(h.launcher.launch(cult.id)).resolves.toMatchObject({ run: { state: 'running' } })
  })

  it('gives up at once when its signal aborts, leaving the run starting for the caller to end, and ends the late Magos', async () => {
    const cult = h.cults.createCult(folderCult())
    const release = h.host.holdNextStart()
    const giveUp = new AbortController()
    const told: string[] = []
    const launching = h.launcher.launch(cult.id, {}, { onRun: (run) => told.push(run.id), signal: giveUp.signal })
    const cancelled = expect(launching).rejects.toMatchObject({ code: 'cancelled' })
    await eventually(() => h.host.starts.length === 1, 'the Magos start')
    expect(told).toEqual([h.cults.listRuns(cult.id)[0]!.id])
    giveUp.abort()

    await cancelled
    expect(h.cults.getRun(told[0]!)).toMatchObject({ state: 'starting' })
    release()
    await eventually(() => h.host.members.length === 1 && h.host.members[0]!.exited, 'the late Magos to be ended')
  })
})

describe('cult launcher: a kept Magos that will not end (DM-1274)', () => {
  it('starts the next run when a kept Magos of an earlier run cannot be ended, and reports why', async () => {
    const cult = h.cults.createCult(folderCult())
    const first = await h.launcher.launch(cult.id)
    endRun(first.run.id)
    const errors: unknown[] = []
    const stuck = launcherWith({
      clock: h.rig.clock, onError: (error) => errors.push(error),
      host: { ...hearingHost(h, () => true), endGracefully: () => Promise.reject(new Error('Agent shutdown did not complete within 5 seconds.')) }
    })
    const launching = stuck.launch(cult.id)
    await eventually(() => existsSync(cultControlPath(h.rig.userData, first.magos.chat.id)), 'the kept Magos to be asked to exit')
    await settle()
    h.rig.clock.advance(EXIT_KEYS_AFTER_MS)
    await settle()
    h.rig.clock.advance(GRACEFUL_EXIT_MS - EXIT_KEYS_AFTER_MS)

    await expect(launching).resolves.toMatchObject({ run: { state: 'running' } })
    expect(errors).toEqual([expect.objectContaining({ message: 'Agent shutdown did not complete within 5 seconds.' })])
  })
})

describe('cult launcher: reruns and deletion', () => {
  it('reuses a sanctum and its db project for the next run', async () => {
    const cult = h.cults.createCult(sanctumCult())
    const first = await h.launcher.launch(cult.id)
    const projectFile = join(dbProjectDir(first.run.workDir, h.dmHome), 'project.json')
    const project = readFileSync(projectFile, 'utf8')
    endRun(first.run.id)
    const second = await launchEndingKeptMagos(cult.id, first.magos.chat)

    expect(second.run.workDir).toBe(first.run.workDir)
    expect(second.run.state).toBe('running')
    expect(readFileSync(projectFile, 'utf8')).toBe(project)
  })

})

describe('cult launcher: the Magos kept after a run and the handoff to the next (DM-1272)', () => {
  it('ends the kept Magos of an earlier run gracefully before the next run\'s Magos starts', async () => {
    const cult = h.cults.createCult(folderCult())
    const first = await h.launcher.launch(cult.id)
    endRun(first.run.id)
    expect(ptyOf(first.magos.chat).exited).toBe(false)

    const second = await launchEndingKeptMagos(cult.id, first.magos.chat)
    expect(ptyOf(first.magos.chat)).toMatchObject({ exited: true, ended: 1, kills: 0 })
    expect(h.host.starts).toEqual([first.magos.chat.id, second.magos.chat.id])
    expect(ptyOf(second.magos.chat).exited).toBe(false)
  })

  it('writes the earlier run\'s handoff before the next Magos starts, and lists it JSON-quoted in every member\'s rules', async () => {
    const cult = h.cults.createCult(folderCult())
    const first = await h.launcher.launch(cult.id)
    h.cults.setChronicle(first.run.id, 'Polished half the reliquary.')
    endRun(first.run.id)

    const second = await launchEndingKeptMagos(cult.id, first.magos.chat)
    const handoff = h.documents.handoffPath(cult.id, first.run.id)
    expect(readFileSync(handoff, 'utf8')).toContain('"Polished half the reliquary."')
    const listed = `- run started ${first.run.startedAt.slice(0, 10)}, ended stopped: handoff ${JSON.stringify(handoff)}`
    expect(await instructionsOf(second.magos.chat)).toContain(listed)
    const acolyte = await h.launcher.startAcolyte(second.run, { name: 'Acolyte Heir', mission: 'Finish the polish.' })
    expect(await instructionsOf(acolyte.chat)).toContain(listed)
    expect(await instructionsOf(first.magos.chat)).not.toContain('### Previous runs')
  })

  it('ends a kept Magos when its cult is deleted', async () => {
    const cult = h.cults.createCult(folderCult())
    const { run, magos } = await h.launcher.launch(cult.id)
    endRun(run.id)

    await h.launcher.deleteCult(cult.id)
    expect(ptyOf(magos.chat)).toMatchObject({ exited: true, kills: 1 })
    expect(h.cults.getCult(cult.id)).toBeNull()
  })

  it('deletes a cult whose member chat is already gone', async () => {
    const cult = h.cults.createCult(folderCult())
    const { run, magos } = await h.launcher.launch(cult.id)
    endRun(run.id)
    await h.records.deleteChat(magos.chat)

    await h.launcher.deleteCult(cult.id)
    expect(h.cults.getCult(cult.id)).toBeNull()
  })

  it('keeps the cult when deleting a member chat fails for another reason', async () => {
    const cult = h.cults.createCult(folderCult())
    const { run } = await h.launcher.launch(cult.id)
    endRun(run.id)
    const launcher = launcherWith({ chats: { createChat: h.records.createChat, deleteChat: () => Promise.reject(new Error('disk full')) } })

    await expect(launcher.deleteCult(cult.id)).rejects.toThrow('disk full')
    expect(h.cults.getCult(cult.id)).not.toBeNull()
  })
})
