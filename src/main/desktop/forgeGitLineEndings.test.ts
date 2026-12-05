import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { seedForgeFixture } from '../../test/forgeFixture'
import { gitIn, scratchDir } from '../../test/gitScratch'
import { createGitRunner, type GitRunner } from '../git/runner'
import { ensureForgeAttributes } from './forgeAttributes'
import { ensureForgeDirections } from './forgeDirections'
import { ForgeGit } from './forgeGit'

const URL = 'https://github.com/tester/tickets.git'
const STORE = 'Demo/.darkmechanicus'
const NOTE = Buffer.from('# Evidence\n\nThe build passed.\nThe hash is the name.\n')
const RECORDS = ['kanban/kc_1/card.json', 'kanban/kc_2/card.json', 'history/rn_example/run.json'].map(path => STORE + '/' + path)

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const ATTACHMENT = STORE + '/history/rn_example/attachments/' + sha256(NOTE) + '.md'

const cleanups: Array<() => void> = []
// Every git process the code under test starts reads this machine-wide setting, as Git for Windows sets it in its
// system config; the fixtures' own `gitIn` passes `core.autocrlf=false`, so the published world holds LF blobs.
beforeEach(() => {
  const home = scratchDir('forge-eol-home-')
  cleanups.push(home.cleanup)
  const config = join(home.path, 'gitconfig')
  writeFileSync(config, '[core]\n\tautocrlf = true\n[user]\n\tname = Forge Test\n\temail = forge@example.test\n[maintenance]\n\tauto = false\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', config)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_TEST_FSYNC', '0')
})
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.unstubAllEnvs()
})

function put(root: string, path: string, bytes: Buffer | string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), bytes)
}

/**
 * A world published to a local bare origin with LF blobs: its manifest, directions, a Markdown attachment named by its
 * SHA-256 and three JSON records. `attributes` publishes the managed `.gitattributes` too, as a fixed client leaves it.
 */
function publishedWorld(attributes: boolean, extra: Record<string, Buffer> = {}) {
  const scratch = scratchDir('forge-eol-')
  cleanups.push(scratch.cleanup)
  const root = scratch.path
  const bare = join(root, 'origin.git')
  const first = join(root, 'one')
  gitIn(root, 'init', '--bare', '--initial-branch=main', bare)
  gitIn(root, 'clone', bare, first)
  seedForgeFixture(first, 'tester', [{ folder: 'Demo', repository: 'tester/Demo' }])
  ensureForgeDirections(first)
  if (attributes) ensureForgeAttributes(first)
  put(first, ATTACHMENT, NOTE)
  for (const [at, record] of RECORDS.entries()) put(first, record, '{\n  "id": ' + at + ',\n  "title": "Record"\n}\n')
  for (const [path, bytes] of Object.entries(extra)) put(first, path, bytes)
  gitIn(first, 'add', '-A')
  gitIn(first, 'commit', '-m', 'Published world')
  gitIn(first, 'push', bare, 'HEAD:refs/heads/main')
  const real = createGitRunner()
  const runner: GitRunner = {
    run: request => request.kind !== 'network' ? real.run(request) : real.run({ ...request, args: [
      '-c', 'url.' + pathToFileURL(bare).href + '.insteadOf=' + URL,
      ...request.args.map(a => a === 'protocol.allow=never' ? 'protocol.file.allow=always' : a)
    ] })
  }
  const client = new ForgeGit({ getAccount: () => null, getToken: () => null }, runner)
  return { root, bare, client, published: gitIn(bare, 'rev-parse', 'main').trim() }
}

/** The paths a commit range of the origin changes, sorted. */
function changedPaths(bare: string, from: string): string[] {
  return gitIn(bare, 'diff', '--name-only', '--no-renames', from, 'main').split('\n').filter(Boolean).sort()
}

/** `git status --porcelain` as the code under test's git (with `core.autocrlf=true`) reports it. */
async function status(client: ForgeGit, checkout: string): Promise<string> {
  return (await client.run(checkout, ['status', '--porcelain', '--untracked-files=all'])).stdout
}

it('c1: a desktop clone of a world without .gitattributes validates the attachment byte-exact and publishes only the attributes', async () => {
  const { root, bare, client, published } = publishedWorld(false)
  const checkout = join(root, 'two')
  await client.cloneWorld(root, URL, checkout)
  // The machine's core.autocrlf took effect: the clone damaged the attachment, as on the reported machine.
  expect(sha256(readFileSync(join(checkout, ATTACHMENT)))).not.toBe(sha256(NOTE))
  let validated = ''
  await client.sync(checkout, async () => { validated = sha256(readFileSync(join(checkout, ATTACHMENT))) })
  // What the member reconcile checks before it accepts the file: its SHA-256 is its name.
  expect(validated).toBe(sha256(NOTE))
  expect(readFileSync(join(checkout, ATTACHMENT))).toEqual(NOTE)
  expect(await status(client, checkout)).toBe('')
  expect(changedPaths(bare, published)).toEqual(['.gitattributes'])
  expect(gitIn(bare, 'show', 'main:.gitattributes')).toMatch(/^\*\*\/attachments\/\*\* -text$/m)
})

it('c1: a desktop clone of a world that publishes .gitattributes checks attachments out byte-exact before any sync', async () => {
  const { root, bare, client, published } = publishedWorld(true)
  const checkout = join(root, 'two')
  await client.cloneWorld(root, URL, checkout)
  expect(readFileSync(join(checkout, ATTACHMENT))).toEqual(NOTE)
  // Records outside the rule still follow the machine's setting, so their readers see what they always saw.
  expect(readFileSync(join(checkout, RECORDS[0]!), 'utf8')).toContain('\r\n')
  let validated = ''
  await client.sync(checkout, async () => { validated = sha256(readFileSync(join(checkout, ATTACHMENT))) })
  expect(validated).toBe(sha256(NOTE))
  expect(gitIn(bare, 'rev-parse', 'main').trim()).toBe(published)
  expect(await status(client, checkout)).toBe('')
})

it('c2: a damaged checkout that Git would commit as CRLF restores the committed bytes and publishes no line-ending change', async () => {
  const { root, bare, client, published } = publishedWorld(false)
  const checkout = join(root, 'two')
  await client.cloneWorld(root, URL, checkout)
  // The rule arrives while the damaged file is checked out, and the file is touched since: Git now reads its CRLF bytes
  // as a change to the attachment.
  ensureForgeAttributes(checkout)
  await client.run(checkout, ['add', '.gitattributes'])
  await client.run(checkout, ['commit', '-m', 'Mark content-addressed paths'])
  const damaged = readFileSync(join(checkout, ATTACHMENT))
  expect(damaged).not.toEqual(NOTE)
  writeFileSync(join(checkout, ATTACHMENT), damaged)
  expect(await status(client, checkout)).toBe(' M ' + ATTACHMENT + '\n')
  await client.sync(checkout, async () => undefined)
  expect(readFileSync(join(checkout, ATTACHMENT))).toEqual(NOTE)
  expect(sha256(readFileSync(join(checkout, ATTACHMENT)))).toBe(ATTACHMENT.slice(-67, -3))
  expect(await status(client, checkout)).toBe('')
  expect(changedPaths(bare, published)).toEqual(['.gitattributes'])
  expect(Buffer.from(gitIn(bare, 'cat-file', 'blob', 'main:' + ATTACHMENT), 'latin1')).toEqual(NOTE)
})

it('c3: a sync of CRLF-checked-out JSON records commits and pushes only their real changes', async () => {
  const { root, bare, client, published } = publishedWorld(true)
  const checkout = join(root, 'two')
  await client.cloneWorld(root, URL, checkout)
  // Every record is rewritten with its CRLF bytes, as a member reconcile may, so Git reads each one again.
  for (const record of RECORDS) {
    const text = readFileSync(join(checkout, record), 'utf8')
    expect(text).toContain('\r\n')
    writeFileSync(join(checkout, record), text)
  }
  writeFileSync(join(checkout, RECORDS[1]!), '{\r\n  "id": 1,\r\n  "title": "Renamed"\r\n}\r\n')
  put(checkout, STORE + '/kanban/kc_3/card.json', '{\r\n  "id": 3\r\n}\r\n')
  await client.sync(checkout, async () => undefined)
  expect(changedPaths(bare, published)).toEqual([RECORDS[1], STORE + '/kanban/kc_3/card.json'].sort())
  expect(gitIn(bare, 'diff', '--stat', published, 'main', '--', RECORDS[1]!)).toMatch(/1 file changed, 1 insertion\(\+\), 1 deletion\(-\)/)
  const eol = (await client.run(checkout, ['ls-files', '--eol', '--', STORE + '/kanban', STORE + '/history/rn_example/run.json'])).stdout
  expect(eol.split('\n').filter(Boolean).map(line => line.split(/\s+/)[0])).toEqual(['i/lf', 'i/lf', 'i/lf', 'i/lf'])
  expect(await status(client, checkout)).toBe('')
})

it('keeps a hash-named file whose checkout is its true content and commits those bytes, restores other recovered files, and leaves real edits and deletions to the commit', async () => {
  // A CRLF note an older client committed as LF under core.autocrlf: the checkout's CRLF bytes are the ones its name says.
  const original = Buffer.from('# Windows note\r\n\r\nWritten with CRLF.\r\n')
  const kept = STORE + '/history/rn_example/attachments/' + sha256(original) + '.md'
  const edited = STORE + '/recovered-attachments/im_example/notes.md'
  const removed = STORE + '/kanban/kc_1/attachments/' + sha256(Buffer.from('gone\n')) + '.md'
  // A recovered archive's file that is not named by a hash is restored all the same.
  const metadata = STORE + '/recovered-attachments/im_example/metadata.json'
  const recorded = Buffer.from('{\n  "id": "im_example"\n}\n')
  const { root, bare, client, published } = publishedWorld(false, {
    [kept]: Buffer.from(original.toString().replace(/\r\n/g, '\n')),
    [edited]: Buffer.from('First line\nSecond line\n'),
    [removed]: Buffer.from('gone\n'),
    [metadata]: recorded
  })
  const checkout = join(root, 'two')
  await client.cloneWorld(root, URL, checkout)
  expect(readFileSync(join(checkout, kept))).toEqual(original)
  // Rewritten as a member export may, so Git reads its bytes again whatever the clock did since the clone.
  writeFileSync(join(checkout, kept), original)
  const edit = Buffer.from('First line\r\nChanged line\r\n')
  writeFileSync(join(checkout, edited), edit)
  unlinkSync(join(checkout, removed))
  await client.sync(checkout, async () => undefined)
  expect(readFileSync(join(checkout, kept))).toEqual(original)
  expect(readFileSync(join(checkout, edited))).toEqual(edit)
  expect(readFileSync(join(checkout, ATTACHMENT))).toEqual(NOTE)
  expect(readFileSync(join(checkout, metadata))).toEqual(recorded)
  // The kept note's true bytes replace the LF blob, so other machines receive what its name says as well.
  expect(changedPaths(bare, published)).toEqual(['.gitattributes', edited, kept, removed].sort())
  expect(Buffer.from(gitIn(bare, 'cat-file', 'blob', 'main:' + kept), 'latin1')).toEqual(original)
})
