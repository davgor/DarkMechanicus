/** A real temporary Git repository, for tests that need real history (ancestry, merges, squashes). Not shipped. */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from './removeScratch'
import { releaseScratch } from './scratchHandles'
import { createTempRepo, type TempRepo } from './tempRepo'

export interface GitRepo {
  root: string
  /** Runs git in the repository and returns its trimmed output. */
  git(...args: string[]): string
  /** Commits one new file on the current branch (so `git add` never picks up record files) and returns the commit id. */
  commit(message: string): string
  /** The commit id `ref` names. */
  rev(ref: string): string
  /** Creates `name` at the current commit and switches to it. */
  branch(name: string): void
  switchTo(name: string): void
  /** Merges `name` into the current branch as a merge commit (never fast-forwarded); returns the merge commit id. */
  merge(name: string): string
  /** Squashes `name` into the current branch as one new single-parent commit; returns its id. */
  squash(name: string, message: string): string
  cleanup(): void
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
    delete env[key]
  }
  return env
}

const CONFIG = [
  '-c',
  'user.name=Test',
  '-c',
  'user.email=test@example.com',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.autocrlf=false',
  '-c',
  'maintenance.auto=false'
]

/**
 * Written into each new repository's own config: the identity (see `initRepository`) and no automatic maintenance.
 * Git otherwise starts a detached `git maintenance run --auto` after every commit, merge, fetch and push, the code
 * under test's included: one more process each time, and one that can still hold the folder when the test removes it.
 */
const REPO_CONFIG = '[user]\n\tname = Test\n\temail = test@example.com\n[maintenance]\n\tauto = false\n'

/** What the helper runs and creates, so a test can make `git init` or the temp folder fail. */
interface GitRepoDeps {
  execFileSync: (file: string, args: string[], options: ExecFileSyncOptionsWithStringEncoding) => string
  createTempRepo: () => TempRepo
  /** Told about each failure that is retried, so a retry never hides a flake from the test log. */
  warn: (message: string) => void
  /** Blocks between attempts: the helper is synchronous, like the tests that call it. */
  pause: (ms: number) => void
}

const DEFAULT_DEPS: GitRepoDeps = {
  execFileSync,
  createTempRepo,
  warn: (message) => console.warn(message),
  pause: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** How many times the temp folder and `git init` are tried before the failure is thrown. */
const ATTEMPTS = 3
/** The wait after the first failed attempt; it grows by this much after each one. */
const BACKOFF_MS = 50

/**
 * The transient failures: a temp folder another process holds for a moment (on Windows an indexer or a virus
 * scanner can) while it is created, or while `git init` writes the new repository into it. These are the
 * examples DM-214 names, not a reproduced failure.
 */
const BUSY_CODES: Record<string, true> = { EBUSY: true, EPERM: true, EACCES: true }
/** The calls that create the temp folder. The same codes from starting git (`spawnSync git`) are not a busy folder. */
const TEMP_FOLDER_CALLS: Record<string, true> = { mkdtemp: true, mkdir: true, realpath: true }
/** What git prints when it finds the new repository's files locked or busy. */
const GIT_BUSY = /could not lock|Device or resource busy|Permission denied/

function isBusyFolder(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if ('syscall' in error) {
    return 'code' in error && BUSY_CODES[String(error.code)] === true && TEMP_FOLDER_CALLS[String(error.syscall)] === true
  }
  return 'stderr' in error && typeof error.stderr === 'string' && GIT_BUSY.test(error.stderr)
}

function failureText(error: unknown): string {
  const stderr = error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
  return stderr !== '' ? stderr : String(error)
}

/** A git command slower than this is reported, so a stalled CI run shows which command stalled. */
const SLOW_GIT_MS = 2_000
/**
 * How far a file's time may be from the clock a call's start is read from: Windows stamps files from a clock that ticks
 * about every 16 ms. A stamp this close to the start may be the previous command's, so it is counted apart.
 */
const FILE_CLOCK_MS = 20

/** How a git call ended, from what `execFileSync` threw: the signal that killed it, its exit code, or why it never ran. */
function failedOutcome(error: unknown): string {
  const { signal, status, code } = error as { signal?: unknown; status?: unknown; code?: unknown }
  if (typeof signal === 'string') return `killed by ${signal}`
  return typeof status === 'number' ? `exit code ${status}` : `failed: ${String(code ?? 'no exit code')}`
}

/** When a call that started at `startedAt` wrote under `.git`, from the file times left there. Never throws. */
function writesUnderGit(root: string, startedAt: number): string {
  const folder = join(root, '.git')
  const after: number[] = []
  let unclear = 0
  try {
    for (const path of ['', ...readdirSync(folder, { recursive: true, encoding: 'utf8' })]) {
      const { birthtimeMs, mtimeMs } = lstatSync(join(folder, path))
      const offsets = [birthtimeMs - startedAt, mtimeMs - startedAt]
      after.push(...offsets.filter((ms) => ms > FILE_CLOCK_MS))
      if (offsets.some((ms) => Math.abs(ms) <= FILE_CLOCK_MS)) unclear += 1
    }
  } catch (error: unknown) {
    return `the file times under .git could not be read (${String((error as { code?: unknown }).code ?? error)})`
  }
  const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)} s`
  const [first, last] = after.reduce(([low, high], ms) => [Math.min(low, ms), Math.max(high, ms)], [Infinity, -Infinity])
  const seen = after.length === 0 ? 'no write seen under .git' : `first write under .git ${seconds(first)} after the call started, last ${seconds(last)}`
  return unclear === 0 ? seen : `${seen}; ${unclear} more stamped within ${FILE_CLOCK_MS} ms of the start, perhaps before it`
}

/**
 * Runs git. A call over `SLOW_GIT_MS`, failed or not, is reported with its start, its outcome and when it wrote under
 * `.git`; the files are read only then, so other calls pay one clock read. The limits of that report:
 * - It is not git's own timing. A late first write means the time passed before that write, whether git had started or
 *   not, and a file git rewrote or removed during the call no longer shows its earlier write.
 * - A command that only reads, such as `rev-parse`, leaves no file times.
 * - Only calls through this file are covered, not the git processes the code under test starts.
 */
function runGit(deps: GitRepoDeps, root: string, args: string[], input?: string): string {
  const startedAt = Date.now()
  const started = performance.now()
  let outcome = 'ok'
  try {
    const stdin = input === undefined ? 'ignore' : 'pipe'
    return deps.execFileSync('git', ['-C', root, ...CONFIG, ...args], { encoding: 'utf8', env: gitEnv(), stdio: [stdin, 'pipe', 'pipe'], ...(input === undefined ? {} : { input }) }).trim()
  } catch (error: unknown) {
    outcome = failedOutcome(error)
    throw error
  } finally {
    const ms = Math.round(performance.now() - started)
    if (ms > SLOW_GIT_MS) {
      deps.warn(`slow git: git ${args.join(' ')} took ${ms} ms (started ${new Date(startedAt).toISOString()}, ${outcome}); ${writesUnderGit(root, startedAt)}`)
    }
  }
}

/**
 * `git init` on `main`, with the identity in the repository's own config: the code under test runs git without this
 * helper's `-c` options, and on a machine with no global identity (a CI runner) its commits would be refused.
 */
function initRepository(deps: GitRepoDeps, root: string): void {
  runGit(deps, root, ['init', '-q', '-b', 'main'])
  // Written straight into the file: a `git config` process each costs tests that build many repositories.
  appendFileSync(join(root, '.git', 'config'), REPO_CONFIG)
}

/** A temp folder holding a new, empty repository on `main`; each failed attempt's folder is removed. */
function initFolder(deps: GitRepoDeps): TempRepo {
  for (let attempt = 1; ; attempt += 1) {
    let temp: TempRepo | undefined
    try {
      temp = deps.createTempRepo()
      initRepository(deps, temp.root)
      return temp
    } catch (error: unknown) {
      if (temp !== undefined) {
        removeScratch(temp.base)
      }
      if (attempt === ATTEMPTS || !isBusyFolder(error)) {
        throw error
      }
      const wait = BACKOFF_MS * attempt
      deps.warn(`createGitRepo: the new repository's folder was busy (attempt ${attempt} of ${ATTEMPTS}), retrying in ${wait} ms: ${failureText(error)}`)
      deps.pause(wait)
    }
  }
}

/** The text of `path` when it is a file, else null. */
function fileText(path: string): string | null {
  return existsSync(path) && statSync(path).isFile() ? readFileSync(path, 'utf8').trim() : null
}

const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/**
 * The commit HEAD names, read from the repository's files when HEAD is a loose branch ref or a detached commit (one
 * git process fewer per commit); anything else, such as a packed ref or a worktree's `.git` file, asks git.
 */
function headCommit(root: string, git: (...args: string[]) => string): string {
  const head = fileText(join(root, '.git', 'HEAD')) ?? ''
  const ref = /^ref: (refs\/heads\/\S+)$/.exec(head)
  const oid = ref === null ? head : (fileText(join(root, '.git', ref[1] ?? '')) ?? '')
  return OID.test(oid) ? oid : git('rev-parse', 'HEAD')
}

/** How many files each repository's `commit` has written, so a copy carries on from its template's count. */
const counters = new WeakMap<GitRepo, () => number>()

function openRepo(deps: GitRepoDeps, root: string, start: number, cleanup: () => void): GitRepo {
  let counter = start
  const git = (...args: string[]): string => runGit(deps, root, args)
  const commit = (message: string): string => {
    counter += 1
    const file = `file-${counter}.txt`
    writeFileSync(join(root, file), `${message}\n${counter}\n`)
    git('add', '--', file)
    git('commit', '-q', '-m', message)
    return headCommit(root, git)
  }
  const repo: GitRepo = {
    root,
    git,
    commit,
    rev: (ref) => git('rev-parse', '--verify', `${ref}^{commit}`),
    branch: (name) => {
      git('checkout', '-q', '-b', name)
    },
    switchTo: (name) => {
      git('checkout', '-q', name)
    },
    merge: (name) => {
      git('merge', '--no-ff', '--no-edit', '-q', name)
      return headCommit(root, git)
    },
    squash: (name, message) => {
      git('merge', '--squash', '-q', name)
      git('commit', '-q', '-m', message)
      return headCommit(root, git)
    },
    cleanup
  }
  counters.set(repo, () => counter)
  return repo
}

/**
 * The cleanup of a repository made at a caller's `root`: what is registered inside it is released first
 * (`releaseScratch`), then the folder is removed, failing if it cannot be.
 */
function removeAt(root: string): () => void {
  return () => {
    releaseScratch(root)
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * A repository whose `main` branch holds one initial commit: in a temporary directory of its own, or at `root`
 * (created here, and removed by `cleanup`), e.g. a child of a folder of repositories. A temporary directory and its
 * `git init` are tried up to three times while the folder is busy; any other failure, and every failure after
 * `git init`, throws at once.
 */
export function createGitRepo(options: { root?: string } & Partial<GitRepoDeps> = {}): GitRepo {
  const { root: at, ...overrides } = options
  const deps: GitRepoDeps = { ...DEFAULT_DEPS, ...overrides }
  const temp = at === undefined ? initFolder(deps) : null
  const root = at ?? temp?.root ?? ''
  if (temp === null) {
    mkdirSync(root)
    initRepository(deps, root)
  }
  const repo = openRepo(deps, root, 0, temp?.cleanup ?? removeAt(root))
  repo.commit('initial commit')
  return repo
}

/**
 * A copy of `template` (history, branches, index, working files and any operation in progress), made without a git
 * process: in a temporary directory of its own, or at `root` (created here, and removed by `cleanup`). Its `commit`
 * carries on from the template's file count. The template must name no other repository by path (a remote); copy a
 * folder of repositories with `copyRepositories` instead.
 */
export function copyGitRepo(template: GitRepo, options: { root?: string } = {}): GitRepo {
  const temp = options.root === undefined ? createTempRepo() : null
  const root = options.root ?? temp?.root ?? ''
  cpSync(template.root, root, { recursive: true })
  return openRepo(DEFAULT_DEPS, root, counters.get(template)?.() ?? 0, temp?.cleanup ?? removeAt(root))
}

/** A repository already on disk at `root`, as `createGitRepo` would give it, whose `commit` has written `files` files. */
export function openGitRepo(root: string, files: number, cleanup: () => void): GitRepo {
  return openRepo(DEFAULT_DEPS, root, files, cleanup)
}

/**
 * One step of a history `importGitRepo` writes, as `GitRepo` would take it: `commit` (on the current branch, writing the
 * next `file-<n>.txt` like `GitRepo.commit`, or exactly `files` when given), `branch` (create at the current commit and
 * switch to it) or `switchTo`.
 */
type HistoryStep = { commit: string; files?: Record<string, string> } | { branch: string } | { switchTo: string }

/** The `git fast-import` stream of `createGitRepo`'s initial commit followed by `steps`; ends on `current`. */
function historyStream(steps: HistoryStep[]): { stream: string; current: string; files: number } {
  const tips = new Map<string, number>()
  const parts: string[] = []
  let current = 'main'
  let files = 0
  let marks = 0
  const commit = (message: string, written: Record<string, string>): void => {
    marks += 1
    const text = `${message}\n`
    const parent = tips.get(current)
    parts.push(
      `commit refs/heads/${current}\nmark :${marks}\ncommitter Test <test@example.com> ${1_700_000_000 + marks} +0000\n`,
      `data ${Buffer.byteLength(text)}\n${text}`,
      parent === undefined ? '' : `from :${parent}\n`,
      ...Object.entries(written).map(([path, content]) => `M 100644 inline ${path}\ndata ${Buffer.byteLength(content)}\n${content}\n`),
      '\n'
    )
    tips.set(current, marks)
  }
  const counted = (message: string): void => {
    files += 1
    commit(message, { [`file-${files}.txt`]: `${message}\n${files}\n` })
  }
  counted('initial commit')
  for (const step of steps) {
    if ('commit' in step) {
      if (step.files === undefined) counted(step.commit)
      else commit(step.commit, step.files)
    } else if ('branch' in step) {
      parts.push(`reset refs/heads/${step.branch}\nfrom :${tips.get(current)}\n\n`)
      tips.set(step.branch, tips.get(current) ?? 0)
      current = step.branch
    } else {
      current = step.switchTo
    }
  }
  return { stream: parts.join(''), current, files }
}

/**
 * What `createGitRepo` followed by `steps` would build (and `origin`, when given, as `git remote add origin` writes it),
 * with three git processes however long the history: `git init`, one `git fast-import` and one `git reset --hard` that
 * checks out the branch the steps end on. On a loaded Windows runner each git process can take seconds, so a fixture
 * with many commits builds this way. Returns the repository and the id of each `commit` step, in order.
 */
export function importGitRepo(
  steps: HistoryStep[],
  options: { root?: string; origin?: string } & Partial<GitRepoDeps> = {}
): { repo: GitRepo; commits: string[] } {
  const { root: at, origin, ...overrides } = options
  const deps: GitRepoDeps = { ...DEFAULT_DEPS, ...overrides }
  const temp = at === undefined ? initFolder(deps) : null
  const root = at ?? temp?.root ?? ''
  if (temp === null) {
    mkdirSync(root)
    initRepository(deps, root)
  }
  if (origin !== undefined) {
    appendFileSync(join(root, '.git', 'config'), `[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`)
  }
  const { stream, current, files } = historyStream(steps)
  const marks = join(root, '.git', 'dm-import-marks')
  runGit(deps, root, ['fast-import', '--quiet', `--export-marks=${marks}`], stream)
  const ids = new Map(readFileSync(marks, 'utf8').trim().split('\n').map((line) => line.split(' ') as [string, string]))
  rmSync(marks)
  // HEAD of a new repository names refs/heads/main; pointing it at another branch is what `git symbolic-ref` writes.
  writeFileSync(join(root, '.git', 'HEAD'), `ref: refs/heads/${current}\n`)
  runGit(deps, root, ['reset', '-q', '--hard'])
  const commits = steps.filter((step) => 'commit' in step).map((_, index) => ids.get(`:${index + 2}`) ?? '')
  return { repo: openRepo(deps, root, files, temp?.cleanup ?? removeAt(root)), commits }
}
