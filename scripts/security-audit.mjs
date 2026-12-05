/**
 * Apply the repository's narrow npm audit policy.
 *
 * GHSA-fc5q-39xc-vjpf affects every currently published picomatch version
 * (<=4.0.7), so upgrading or overriding cannot remove it yet. The installed
 * paths are development/build/test tooling; `npm audit --omit=dev` is clean.
 * Remove this exception as soon as a patched picomatch release is available
 * and package-lock.json has been upgraded to that release.
 *
 * NODE_GYP_TAR_POLICY allows the listed tar advisories only while every
 * installed copy of the vulnerable tar sits under node-gyp
 * (`node_modules/node-gyp/`); a tar anywhere else still fails.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const BLOCKED_SEVERITIES = new Set(['moderate', 'high', 'critical'])

export const AUDIT_POLICY = Object.freeze({
  advisory: 'GHSA-fc5q-39xc-vjpf',
  exposure:
    'The affected dependency paths are development-only build, test, packaging, and dead-code tooling.',
  rationale:
    'All published picomatch versions are affected and GitHub lists no patched version, so no safe upgrade or override is currently available.',
  removalCondition:
    'Remove this exception when a patched picomatch release is published and the lockfile (package-lock.json) is upgraded to that release.'
})

/** The tar advisories fixed only in tar 8, which node-gyp cannot use yet. */
export const NODE_GYP_TAR_POLICY = Object.freeze({
  package: 'tar',
  nodePrefix: 'node_modules/node-gyp/',
  // GHSA-9239-v992-p74f (unbounded memory allocation bypassing maxDecompressedSize, <8.0.0; DM-1106) follows the same
  // rationale and removal condition: node-gyp 13.1.0 still requires tar ^7.5.7 and no tar 7.x is patched.
  advisories: Object.freeze([
    'GHSA-25mm-r35j-6hgm', 'GHSA-mhqm-9wj8-w7r4', 'GHSA-jmj2-9c5q-vw73', 'GHSA-hqgx-p3r3-2cfg', 'GHSA-gvrf-jx37-rjv5',
    'GHSA-6wwr-g865-f46r', 'GHSA-4pf9-5fpx-xmr6', 'GHSA-3wwj-8j6r-q339', 'GHSA-98v3-7xjr-fg83', 'GHSA-wpwg-r92p-fjjh',
    'GHSA-rgjp-p5j7-w36x', 'GHSA-qv2w-fc3h-pm27', 'GHSA-p96f-8xj2-g85p', 'GHSA-mpg7-vg3p-wc3m', 'GHSA-ffhw-4r4q-5cwv',
    'GHSA-7c32-79xj-j3jp', 'GHSA-72fp-85cc-g945', 'GHSA-xm6h-2993-3ch9', 'GHSA-9hmx-4f52-v64x', 'GHSA-9239-v992-p74f'
  ]),
  exposure:
    'Development-only: node-gyp (electron-builder > app-builder-lib > @electron/rebuild) extracts Electron header tarballs from electronjs.org only when a native module builds from source.',
  rationale:
    'tar 8 removed the stream-extract form node-gyp 12.4.0 (the latest) calls (install.js:234, "TypeError: extract needs input or file"), and no tar 7.x is patched; app-builder-lib itself runs tar 8 through a scoped override.',
  removalCondition:
    'Remove this exception and the app-builder-lib > @electron/rebuild > node-gyp tar override when node-gyp or @electron/rebuild accepts tar >=8, or a patched tar 7.x is released.'
})

/**
 * Whether the vulnerable tar is installed only under node-gyp.
 *
 * @param {Record<string, unknown>} vulnerabilities
 */
function tarOnlyUnderNodeGyp(vulnerabilities) {
  const tar = vulnerabilities[NODE_GYP_TAR_POLICY.package]
  return isObject(tar) && Array.isArray(tar.nodes) && tar.nodes.length > 0
    && tar.nodes.every((node) => typeof node === 'string' && node.startsWith(NODE_GYP_TAR_POLICY.nodePrefix))
}

/**
 * Whether a finding's traced advisories fall wholly inside one documented exception.
 *
 * @param {{ advisories: Set<string>, unresolved: boolean }} trace
 * @param {Record<string, unknown>} vulnerabilities
 */
function isDocumentedException(trace, vulnerabilities) {
  if (trace.unresolved || trace.advisories.size === 0) return false
  const ids = [...trace.advisories]
  if (ids.length === 1 && ids[0] === AUDIT_POLICY.advisory) return true
  return tarOnlyUnderNodeGyp(vulnerabilities) && ids.every((id) => NODE_GYP_TAR_POLICY.advisories.includes(id))
}

/** @param {unknown} value */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @param {unknown} advisory */
function advisoryId(advisory) {
  if (!isObject(advisory) || typeof advisory.url !== 'string') return null
  const match = /\/advisories\/(GHSA-[\w-]+)\/?$/.exec(advisory.url)
  return match?.[1] ?? null
}

/**
 * Find every root advisory reachable through npm's transitive `via` graph.
 * Missing references and chains with no advisory are deliberately unresolved.
 *
 * @param {string} start
 * @param {Record<string, unknown>} vulnerabilities
 */
function traceAdvisories(start, vulnerabilities) {
  const advisories = new Set()
  const visited = new Set()
  let unresolved = false

  /** @param {string} packageName */
  function visit(packageName) {
    if (visited.has(packageName)) return
    visited.add(packageName)

    const vulnerability = vulnerabilities[packageName]
    if (!isObject(vulnerability) || !Array.isArray(vulnerability.via)) {
      unresolved = true
      return
    }

    for (const cause of vulnerability.via) {
      if (typeof cause === 'string') {
        if (!(cause in vulnerabilities)) {
          unresolved = true
        } else {
          visit(cause)
        }
        continue
      }

      const id = advisoryId(cause)
      if (id === null) {
        unresolved = true
      } else {
        advisories.add(id)
      }
    }
  }

  visit(start)
  if (advisories.size === 0) unresolved = true
  return { advisories, unresolved }
}

/**
 * Split moderate-or-higher findings into the documented exception and findings
 * that must still fail CI.
 *
 * @param {unknown} audit
 */
export function evaluateAudit(audit) {
  const vulnerabilities =
    isObject(audit) && isObject(audit.vulnerabilities) ? audit.vulnerabilities : {}
  const allowed = []
  const blocked = []

  for (const [packageName, vulnerability] of Object.entries(vulnerabilities)) {
    if (
      !isObject(vulnerability) ||
      typeof vulnerability.severity !== 'string' ||
      !BLOCKED_SEVERITIES.has(vulnerability.severity)
    ) {
      continue
    }

    if (isDocumentedException(traceAdvisories(packageName, vulnerabilities), vulnerabilities)) {
      allowed.push(packageName)
    } else {
      blocked.push(packageName)
    }
  }

  allowed.sort()
  blocked.sort()
  return { allowed, blocked }
}

/** @param {string | undefined} inputPath */
function loadAudit(inputPath) {
  let source
  let errorDetail = 'npm audit did not return JSON'

  if (inputPath) {
    source = readFileSync(inputPath, 'utf8')
    errorDetail = `Audit input is not valid JSON: ${inputPath}`
  } else {
    const command = process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'npm'
    const args =
      process.platform === 'win32'
        ? ['/d', '/s', '/c', 'npm audit --json --audit-level=moderate']
        : ['audit', '--json', '--audit-level=moderate']
    const result = spawnSync(command, args, { encoding: 'utf8' })
    if (result.error) throw result.error
    source = result.stdout
    errorDetail = result.stderr?.trim() || errorDetail
  }

  try {
    return JSON.parse(source)
  } catch {
    throw new Error(errorDetail)
  }
}

function main() {
  const audit = loadAudit(process.argv[2])

  const { allowed, blocked } = evaluateAudit(audit)
  if (allowed.length > 0) {
    console.log('Documented exceptions:')
    for (const packageName of allowed) console.log(`- ${packageName}`)
    for (const policy of [AUDIT_POLICY, NODE_GYP_TAR_POLICY]) {
      console.log(`\n${policy.advisory ?? `${policy.package} under ${policy.nodePrefix}: ${policy.advisories.join(', ')}`}`)
      console.log(`Rationale: ${policy.rationale}`)
      console.log(`Exposure: ${policy.exposure}`)
      console.log(`Removal condition: ${policy.removalCondition}`)
    }
  }

  if (blocked.length > 0) {
    console.error('\nUnallowlisted moderate-or-higher vulnerabilities:')
    for (const packageName of blocked) console.error(`- ${packageName}`)
    process.exitCode = 1
    return
  }

  console.log('\nNo unallowlisted moderate-or-higher vulnerabilities found.')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}