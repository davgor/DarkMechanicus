// Maintainer-only updater. No network access or execution of pack contents at app runtime.
// node scripts/sync-gamedev-skills.mjs --source gamedev --tag v2.0.0 --commit 2ee85183666929223cc8b1bdb53da5e7d3fb4804
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCES = new Map([
  ['gamedev', {
    slug: 'gamedev-skills/awesome-gamedev-agent-skills',
    destination: 'resources/gamedev-skills',
    directories: ['router', 'skills'],
    files: ['LICENSE', 'NOTICE']
  }]
])
const SHA = /^[0-9a-f]{40}$/

async function download(fetch, url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`)
  return response
}

async function resolveTag(fetch, slug, tag) {
  const api = `https://api.github.com/repos/${slug}/git`
  let url = `${api}/ref/tags/${encodeURIComponent(tag)}`
  const seen = new Set()
  for (;;) {
    const { object } = await (await download(fetch, url)).json()
    if (!SHA.test(object?.sha)) throw new Error(`Invalid Git object from ${url}`)
    if (object.type === 'commit') return object.sha
    if (object.type !== 'tag' || seen.has(object.sha)) throw new Error(`Tag ${tag} does not resolve to a commit`)
    seen.add(object.sha)
    url = `${api}/tags/${object.sha}`
  }
}

function checkPackData(path) {
  const stat = lstatSync(path)
  if (stat.isFile() && stat.nlink === 1) return
  if (!stat.isDirectory()) throw new Error(`Not a regular pack file: ${path}`)
  for (const entry of readdirSync(path)) checkPackData(join(path, entry))
}

function extractPack(archive, staged, source, commit) {
  const prefix = `${source.slug.split('/')[1]}-${commit}`
  const entries = [...source.directories, ...source.files].map((entry) => `${prefix}/${entry}`)
  // Only extract allowlisted trees and files. tar also rejects traversal outside the extraction directory.
  const result = spawnSync('tar', [
    '-xzf', archive, '-C', staged, '--strip-components=1', '--no-same-owner', '--no-same-permissions', ...entries
  ], { encoding: 'utf8' })
  if (result.status !== 0) throw result.error ?? new Error(result.stderr.trim() || 'Pack tar extraction failed')
  for (const name of source.directories) {
    if (!lstatSync(join(staged, name)).isDirectory()) throw new Error(`Expected a pack directory: ${name}`)
  }
  for (const name of source.files) {
    if (!lstatSync(join(staged, name)).isFile()) throw new Error(`Expected a pack file: ${name}`)
  }
  checkPackData(staged)
}

// A same-pin refresh keeps the prior valid timestamp, so the committed pack does not change.
function syncedAtFor(destination, pin) {
  try {
    const prior = JSON.parse(readFileSync(join(destination, 'SOURCE.json'), 'utf8'))
    const { syncedAt } = prior
    const valid = typeof syncedAt === 'string' && !Number.isNaN(Date.parse(syncedAt)) &&
      new Date(syncedAt).toISOString() === syncedAt
    if (valid && prior.repository === pin.repository && prior.tag === pin.tag && prior.commit === pin.commit) return syncedAt
  } catch {
    // Missing or unreadable metadata records a new timestamp.
  }
  return new Date().toISOString()
}

async function syncPack(source, tag, expectedCommit, { root, fetch, log }) {
  const { slug } = source
  const commit = await resolveTag(fetch, slug, tag)
  log(`${slug} ${tag} resolves to ${commit}`)
  if (expectedCommit && expectedCommit !== commit) {
    throw new Error(`Tag ${tag} resolved to ${commit}; expected ${expectedCommit}`)
  }

  const destination = join(root, source.destination)
  const parent = dirname(destination)
  mkdirSync(parent, { recursive: true })
  const scratch = mkdtempSync(join(parent, '.gamedev-sync-'))
  try {
    const response = await download(fetch, `https://codeload.github.com/${slug}/tar.gz/${commit}`)
    const archive = join(scratch, 'pack.tar.gz')
    writeFileSync(archive, new Uint8Array(await response.arrayBuffer()))
    const staged = join(scratch, 'pack')
    mkdirSync(staged)
    extractPack(archive, staged, source, commit)
    const pin = { repository: `https://github.com/${slug}`, tag, commit }
    const metadata = { ...pin, syncedAt: syncedAtFor(destination, pin) }
    writeFileSync(join(staged, 'SOURCE.json'), `${JSON.stringify(metadata, null, 2)}\n`)
    rmSync(destination, { recursive: true, force: true })
    renameSync(staged, destination)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function parseSourceArgs(argv) {
  const { values: { source: key, tag, commit } } = parseArgs({ args: argv, options: {
    source: { type: 'string' }, tag: { type: 'string' }, commit: { type: 'string' }
  } })
  const source = SOURCES.get(key)
  if (!source || !tag || (commit !== undefined && !SHA.test(commit))) {
    throw new Error(`Usage: --source ${[...SOURCES.keys()].join('|')} --tag <tag> [--commit <40-character SHA>]`)
  }
  return { source, tag, commit }
}

export async function runSyncCli(argv, { root = ROOT, fetch = globalThis.fetch, log = console.log, error = console.error } = {}) {
  try {
    const { source, tag, commit } = parseSourceArgs(argv)
    await syncPack(source, tag, commit, { root, fetch, log })
    return 0
  } catch (cause) {
    error(cause instanceof Error ? cause.message : String(cause))
    return 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runSyncCli(process.argv.slice(2))
}
