import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { replaceForgeFile, type RenameRetryNote } from '../../core/repo/forgeManifest'
import { credentialArgs, type CredentialSession } from '../git/credentials'
import { createGitRunner, type GitRunner } from '../git/runner'
import { CONTENT_ADDRESSED_PATHS, ensureForgeAttributes } from './forgeAttributes'
import { ensureForgeDirections, FORGE_DIRECTIONS } from './forgeDirections'
import { FORGE_FILE, githubRemote, parseForge } from './forgeManifest'

const MAIN_REF = 'refs/heads/main'

/** A merged index entry of an ordinary file, `<mode> <object> 0\t<path>`, from `ls-files --stage -z`. */
const FILE_ENTRY = /^100[0-7]{3} ([0-9a-f]+) 0\t([\s\S]*)$/

/** A file named by the SHA-256 of its bytes, as attachment folders name theirs. */
const HASH_NAME = /^([0-9a-f]{64})\.[a-z]+$/

/** The id Git gives a blob of `bytes`, in the object format of `object` (SHA-256 for a 64-digit id, otherwise SHA-1). */
function blobId(bytes: Buffer, object: string): string {
  return createHash(object.length === 64 ? 'sha256' : 'sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
}

function privateState(path: string): boolean {
  return /(?:^|\/)\.darkmechanicus\/local(?:\/|$)/i.test(path)
}

function inspectEntries(entries: string): void {
  for (const entry of entries.split('\0').filter(Boolean)) {
    const path = entry.slice(entry.indexOf('\t') + 1).toLowerCase()
    if (privateState(path)) throw new Error('The Forge World contains tracked machine-private state.')
    if ((path === FORGE_FILE || path === FORGE_DIRECTIONS.toLowerCase() || /(?:^|\/)\.darkmechanicus(?:\/|$)/.test(path)) && (entry.startsWith('120000 ') || entry.startsWith('160000 '))) {
      throw new Error('Ticket records and repository directions must be ordinary files.')
    }
  }
}

/** The stage of a `ls-files --stage` entry, `<mode> <object> <stage>\t<path>`: 0 when merged, 1 to 3 while unmerged. */
const STAGE = /^[0-7]+ [0-9a-f]+ ([0-3])\t/

/**
 * `ls-files -t --stage --others --exclude-standard -z`, read as the index (unmerged entries refused, every entry
 * inspected) and the paths a commit stages: tracked and untracked, without machine-private state. `-t` tags each
 * untracked path `? ` and each index entry with another letter, so neither is read as the other.
 */
function commitCandidates(listing: string): string[] {
  const index: string[] = []
  const paths: string[] = []
  for (const tagged of listing.split('\0').filter(Boolean)) {
    const entry = tagged.slice(2)
    if (tagged.startsWith('? ')) {
      paths.push(entry)
      continue
    }
    if (STAGE.exec(entry)?.[1] !== '0') throw new Error('Forge World has an unresolved merge.')
    index.push(entry)
    paths.push(entry.slice(entry.indexOf('\t') + 1))
  }
  // A Forge World is its own repository: sync includes its documentation and
  // every portable project file, including formats added after this client.
  // Private state is never publishable, even if someone force-staged it.
  inspectEntries(index.join('\0'))
  return paths.filter(path => !privateState(path))
}

/**
 * What a check of a Forge World checkout established, reused by the rest of one sync instead of asking git again: the
 * check confirmed the folder is its repository's root and on `main`, and inspected the index and HEAD's tree.
 */
export interface WorldCheckout {
  /** The origin's GitHub repository URL. */
  url: string
  /** Commits whose trees were inspected. A commit's tree never changes, so each is inspected once. */
  inspected: Set<string>
}

/**
 * Passed on each command, never written to a config: git's automatic maintenance after a commit, fetch or push
 * (packing loose objects, repacking) finishes before the command returns. Detached, it went on in the background and
 * changed `.git/objects` between the two reads of a checkout's metadata that provisioning compares
 * (`forgeProvisioningWork.ts` `readOrigin`), which failed the creation as "metadata changed" on a loaded machine.
 */
export const FORGE_GIT_MAINTENANCE = ['-c', 'maintenance.autoDetach=false', '-c', 'gc.autoDetach=false'] as const

/** A stage of a Forge World sync: committing local work, merging origin's main, validating the result, publishing it. */
export type ForgeSyncPhase = 'commit' | 'merge' | 'validate' | 'push'

interface ForgeSyncOptions {
  /** Refuses publication by throwing; asked before each push and again as Git starts it. */
  beforePush?: () => void
  /** Capture local evidence for a new merge, or recover the pre-merge parent for an older held merge. */
  beforeMerge?: (heldParent?: string) => Promise<void>
  /**
   * A Forge World check made just before: its root, origin and `main` are reused, and the trees it inspected are not
   * inspected again. Without one the sync checks them itself.
   */
  checked?: WorldCheckout
  /** Told each stage as it starts. */
  onPhase?: (phase: ForgeSyncPhase) => void
}

export class ForgeGit {
  /** `onRenameRetry` is told of each busy directions rename that is asked again (the main process logs it). */
  constructor(private readonly session: CredentialSession, private readonly runner: GitRunner = createGitRunner(), private readonly onRenameRetry?: RenameRetryNote) {}

  run(root: string, args: string[], url?: string, options: { acceptExitCodes?: number[]; stdin?: string; beforeStart?: () => void } = {}) {
    const credentials = url ? credentialArgs(url, this.session) : null
    return this.runner.run({ cwd: root, kind: url ? 'network' : 'write', args: [
      '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', ...FORGE_GIT_MAINTENANCE,
      ...(credentials?.args ?? []), ...args
    ], stdin: options.stdin, env: credentials?.env, redact: credentials?.secrets, acceptExitCodes: options.acceptExitCodes, beforeStart: options.beforeStart })
  }

  async inspectTree(root: string, ref: string) {
    const tree = (await this.run(root, ['ls-tree', '-r', '-z', ref])).stdout
    inspectEntries(tree)
  }

  /** Check imported/staged data before anything treats local hints as machine-owned. HEAD's commit joins `inspected`. */
  async inspectCheckout(root: string, inspected = new Set<string>()): Promise<void> {
    const [, index] = await Promise.all([this.inspectHead(root, inspected), this.run(root, ['ls-files', '--stage', '-z'])])
    inspectEntries(index.stdout)
  }

  /** Inspects HEAD's tree unless its commit is in `inspected`; nothing while HEAD is unborn. */
  private async inspectHead(root: string, inspected: Set<string>): Promise<void> {
    const head = await this.run(root, ['rev-parse', '--verify', 'HEAD'], undefined, { acceptExitCodes: [0, 128] })
    if (head.code === 0) await this.inspectCommit(root, head.stdout.trim(), inspected)
  }

  /** Inspects the tree of `commit` (a full commit id) unless it is in `inspected`. */
  private async inspectCommit(root: string, commit: string, inspected: Set<string>): Promise<void> {
    if (inspected.has(commit)) return
    await this.inspectTree(root, commit)
    inspected.add(commit)
  }

  private async inspectOutgoing(root: string, range: string) {
    const history = (await this.run(root, ['log', '--format=', '--name-only', '--no-renames', '-z', range])).stdout
    if (history.split('\0').some(path => privateState(path.trimStart()))) {
      throw new Error('The Forge World has machine-private state in outgoing history. Remove it from the unpublished commits before syncing.')
    }
  }

  private async commitRepository(root: string) {
    const listing = (await this.run(root, ['ls-files', '-t', '--stage', '--others', '--exclude-standard', '-z'])).stdout
    const pathspec = commitCandidates(listing).join('\0') + '\0'
    await this.run(root, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], undefined, { stdin: pathspec })
    inspectEntries((await this.run(root, ['ls-files', '--stage', '-z'])).stdout)
    const changed = (await this.run(root, ['diff', '--cached', '--quiet'], undefined, { acceptExitCodes: [0, 1] })).code === 1
    const merging = !changed && (await this.run(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], undefined, { acceptExitCodes: [0, 1] })).code === 0
    if (changed || merging) {
      const user = this.session.getAccount()?.login
      const identity = user && (await this.run(root, ['var', 'GIT_AUTHOR_IDENT'], undefined, { acceptExitCodes: [0, 128] })).code !== 0
        ? ['-c', 'user.name=' + user, '-c', 'user.email=' + user + '@users.noreply.github.com'] : []
      await this.run(root, [...identity, 'commit', '-m', 'Sync Forge World repository'])
    }
  }

  /**
   * Writes back the committed bytes of each tracked content-addressed file (`CONTENT_ADDRESSED_PATHS`) whose checkout
   * differs from its index blob only by line endings: what a checkout under `core.autocrlf` left before
   * `.gitattributes` marked those paths `-text`. Git counts such a file unchanged, so neither a `.gitattributes`
   * change nor a commit repairs it, and its name's hash fails until its bytes are restored. A file whose bytes already
   * hold the hash its name says is kept. Only files whose size differs from their blob's are read.
   */
  private async restoreContentAddressed(root: string): Promise<void> {
    const listing = (await this.run(root, ['ls-files', '--stage', '-z', '--', ...CONTENT_ADDRESSED_PATHS.map(path => ':(glob)' + path)])).stdout
    const files = listing.split('\0').flatMap(entry => {
      const [, object = '', path = ''] = FILE_ENTRY.exec(entry) ?? []
      const file = join(root, path)
      const stat = object === '' ? undefined : lstatSync(file, { throwIfNoEntry: false })
      return stat?.isFile() ? [{ object, file, size: stat.size }] : []
    })
    if (files.length === 0) return
    const batch = await this.run(root, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], undefined, { stdin: files.map(f => f.object).join('\n') + '\n' })
    const sizes = new Map(batch.stdout.split('\n').map(line => line.split(' ') as [string, string | undefined]))
    for (const { object, file, size } of files) {
      if (sizes.get(object) === String(size)) continue
      const bytes = readFileSync(file)
      const committed = Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')
      const named = HASH_NAME.exec(basename(file))?.[1]
      if (blobId(committed, object) !== object || named === createHash('sha256').update(bytes).digest('hex')) continue
      const temporary = file + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(temporary, committed, { flag: 'wx' })
        replaceForgeFile(temporary, file, this.onRenameRetry)
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary)
      }
    }
  }

  /** Keep the dedicated ticket repository on main while retaining all off-branch work. */
  async ensureMain(root: string): Promise<void> {
    const branch = await this.run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], undefined, { acceptExitCodes: [0, 1] })
    if (branch.stdout.trim() === 'main') return
    const gitRoot = (await this.run(root, ['rev-parse', '--show-toplevel'])).stdout.trim()
    if (relative(gitRoot, root) !== '') throw new Error('The Forge World must be the root of its ticket repository.')
    const manifest = lstatSync(join(root, FORGE_FILE))
    if (!manifest.isFile() || manifest.isSymbolicLink()) throw new Error('Invalid Forge World manifest.')
    parseForge(readFileSync(join(root, FORGE_FILE), 'utf8'))
    await this.inspectCheckout(root)
    await this.restoreContentAddressed(root)
    await this.commitRepository(root)
    const prior = (await this.run(root, ['rev-parse', 'HEAD'])).stdout.trim()
    const main = await this.run(root, ['show-ref', '--verify', '--quiet', 'refs/heads/main'], undefined, { acceptExitCodes: [0, 1] })
    await this.run(root, main.code === 0 ? ['switch', 'main'] : ['switch', '-c', 'main'])
    if (main.code === 0) await this.run(root, ['merge', '--no-edit', '-m', 'Recover off-main Forge World work into main', prior])
  }

  /** Clones the world at `url` into `root` and checks out its main tree once that tree is inspected; an empty origin leaves none. */
  async cloneWorld(parent: string, url: string, root: string): Promise<void> {
    await this.run(parent, ['clone', '--no-checkout', '--', url, root], url)
    if ((await this.run(root, ['rev-parse', '--verify', 'HEAD'], undefined, { acceptExitCodes: [0, 128] })).code !== 0) return
    await this.inspectTree(root, 'HEAD')
    await this.run(root, ['checkout', 'HEAD', '--', '.'])
  }

  /** What a sync checks first when no Forge World check just did: the root, the manifest, the origin and `main`. */
  private async checkSyncTarget(root: string): Promise<WorldCheckout> {
    const gitRoot = (await this.run(root, ['rev-parse', '--show-toplevel'])).stdout.trim()
    if (relative(gitRoot, root) !== '') throw new Error('The Forge World must be the root of its ticket repository.')
    parseForge(readFileSync(join(root, FORGE_FILE), 'utf8'))
    const url = githubRemote((await this.run(root, ['remote', 'get-url', 'origin'])).stdout.trim())
    await this.ensureMain(root)
    return { url, inspected: new Set() }
  }

  /**
   * Fetches main from origin and merges it, after inspecting its tree and the history this checkout would publish.
   * Returns HEAD's commit before the merge, origin's main (none while origin has no main) and the range of unpublished
   * history. Leaves the index and HEAD's tree inspected.
   */
  private async mergeOrigin(root: string, url: string, inspected: Set<string>, beforeMerge?: ForgeSyncOptions['beforeMerge']) {
    const hasUpstream = (await this.run(root, ['ls-remote', '--heads', url, MAIN_REF], url)).stdout.trim() !== ''
    if (hasUpstream) await this.run(root, ['fetch', '--no-tags', url, MAIN_REF], url)
    const [local = '', upstream] = (await this.run(root, ['rev-parse', 'HEAD', ...(hasUpstream ? ['FETCH_HEAD'] : [])])).stdout.trim().split(/\s+/)
    const range = upstream === undefined ? '' : upstream + '..'
    if (upstream !== undefined) await this.inspectCommit(root, upstream, inspected)
    // Reject private unpublished history before opening a merge or invoking validation.
    await this.inspectOutgoing(root, range + local)
    const own = await this.prepareMerge(root, { local, upstream, range }, beforeMerge)
    if (upstream === undefined) {
      // The commit before this inspected the index it left, and HEAD is `local`.
      await this.inspectCommit(root, local, inspected)
    } else {
      await this.run(root, ['merge', '--no-edit', '-m', 'Merge remote main into Forge World main', upstream])
      await this.inspectCheckout(root, inspected)
    }
    const published = local === upstream || (!own && upstream !== undefined && (await this.run(root, ['rev-parse', 'HEAD'])).stdout.trim() === upstream)
    return { local, upstream, range, own, published }
  }

  private async prepareMerge(root: string, refs: { local: string; upstream?: string; range: string }, beforeMerge?: ForgeSyncOptions['beforeMerge']): Promise<boolean> {
    const { local, upstream, range } = refs
    if (local === upstream) return false
    // Follow the local line, not the peer commits it merged. Its oldest unpublished merge's first parent predates
    // every held merge, even when the old client continued committing or merging after its first failed validation.
    const merges = await this.run(root, ['rev-list', '--first-parent', '--reverse', '--merges', '--parents', range + local])
    const heldParent = merges.stdout.trim().split(/\s+/)[1]
    if (!heldParent && upstream !== undefined) {
      const base = await this.run(root, ['merge-base', '--is-ancestor', upstream, local], undefined, { acceptExitCodes: [0, 1] })
      if (base.code === 0) return true
    }
    await beforeMerge?.(heldParent)
    return false
  }

  /** A private repository with its own index, refs, config and worktree. Only immutable objects are shared with
   * the live world. Restore just its ticket records, with no checkout hooks, smudge filters or EOL conversions. */
  async restoreTicketSnapshot(root: string, revision: string, scratch: string): Promise<string[]> {
    const tree = (await this.run(root, ['ls-tree', '-r', '-z', revision])).stdout
    inspectEntries(tree)
    const paths = tree.split('\0').map(entry => entry.slice(entry.indexOf('\t') + 1))
    if (!paths.includes(FORGE_FILE)) return []
    const { projects } = parseForge((await this.run(root, ['show', `${revision}:${FORGE_FILE}`])).stdout)
    const members = new Set(projects.map(project => project.folder))
    const records = paths.filter(path => {
      const [folder, dir] = path.split('/', 3)
      return folder !== undefined && members.has(folder) && dir === '.darkmechanicus'
    })
    const objects = (await this.run(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).stdout.trim()
    await this.run(scratch, ['init', '--template=', '--initial-branch=main', '--object-format=' + (revision.length === 64 ? 'sha256' : 'sha1')])
    writeFileSync(join(scratch, '.git/objects/info/alternates'), objects + '\n')
    mkdirSync(join(scratch, '.git/info'), { recursive: true })
    writeFileSync(join(scratch, '.git/info/attributes'), '* -text !eol !filter !ident !working-tree-encoding\n')
    await this.run(scratch, ['reset', '--mixed', '--quiet', revision])
    await this.run(scratch, ['checkout-index', '-z', '--stdin'], undefined, { stdin: [FORGE_FILE, ...records, ''].join('\0') })
    return [...members].filter(folder => existsSync(join(scratch, folder, '.darkmechanicus/project.json')))
  }

  private async push(root: string, url: string, revision: string, beforePush?: () => void): Promise<void> {
    beforePush?.()
    await this.run(root, ['push', url, revision + ':' + MAIN_REF], url, { beforeStart: beforePush })
  }

  /**
   * Commits, merges main from origin and publishes. `validate` gets the checkout as the merge left it, its index and
   * HEAD's tree inspected, for the check it runs to reuse, and origin's main as fetched (none while origin has no main).
   *
   * Commits that only add this checkout's own work on top of origin's main are published before `validate`, whose
   * member reconciles can wait a long time behind busy workspaces. A merge of other history, including a resolved
   * merge left by an earlier sync, is published only after `validate` accepts it.
   */
  async sync(root: string, validate: (checkout: WorldCheckout, upstream: string | undefined, published: boolean) => Promise<void>, { beforeMerge, beforePush, checked, onPhase = () => undefined }: ForgeSyncOptions = {}) {
    onPhase('commit')
    if (checked !== undefined) parseForge(readFileSync(join(root, FORGE_FILE), 'utf8'))
    const { url, inspected } = checked ?? await this.checkSyncTarget(root)
    await this.inspectHead(root, inspected)
    ensureForgeDirections(root, this.onRenameRetry)
    ensureForgeAttributes(root, this.onRenameRetry)
    await this.restoreContentAddressed(root)
    await this.commitRepository(root)
    onPhase('merge')
    const merge = await this.mergeOrigin(root, url, inspected, beforeMerge)
    const { local, upstream, range } = merge
    let published = merge.published ? upstream : undefined
    if (merge.own) {
      // The merge left HEAD at `local`, its tree inspected, and inspected the outgoing history.
      onPhase('push')
      await this.push(root, url, local, beforePush)
      published = local
    }
    onPhase('validate')
    await validate({ url, inspected }, upstream, published !== undefined)
    // Reconciliation/health upgrades can create portable records after merging.
    // Include those writes in this same sync rather than leaving them behind.
    onPhase('commit')
    await this.commitRepository(root)
    // Pin the checked object: another local commit may arrive while the network runner queues the push.
    const revision = (await this.run(root, ['rev-parse', 'HEAD'])).stdout.trim()
    if (revision === published) return
    await this.inspectCommit(root, revision, inspected)
    if (revision !== local) await this.inspectOutgoing(root, range + revision)
    onPhase('push')
    await this.push(root, url, revision, beforePush)
  }
}
