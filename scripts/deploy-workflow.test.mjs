import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const deployYml = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8')

/** Slice the `release:` job block (until EOF — it is the last job). */
function releaseJobSource(yml) {
  const normalized = yml.replace(/\r\n/g, '\n')
  const marker = /\n {2}release:\n/
  const match = marker.exec(normalized)
  if (!match) {
    throw new Error('deploy.yml: could not find top-level release job')
  }
  return normalized.slice(match.index)
}

/** Slice the `package-mac:` job block (until the next top-level job). */
function packageMacJobSource(yml) {
  const normalized = yml.replace(/\r\n/g, '\n')
  const match = /\n {2}package-mac:\n[\s\S]*?(?=\n {2}[\w-]+:\n|$)/.exec(normalized)
  if (!match) {
    throw new Error('deploy.yml: could not find top-level package-mac job')
  }
  return match[0]
}

/** Slice the `should_deploy:` job block (until the next top-level job). */
function shouldDeployJobSource(yml) {
  const normalized = yml.replace(/\r\n/g, '\n')
  const match = /\n {2}should_deploy:\n[\s\S]*?(?=\n {2}[\w-]+:\n|$)/.exec(normalized)
  if (!match) {
    throw new Error('deploy.yml: could not find top-level should_deploy job')
  }
  return match[0]
}

/** Slice the `prepare:` job block (until the next top-level job). */
function prepareJobSource(yml) {
  const normalized = yml.replace(/\r\n/g, '\n')
  const match = /\n {2}prepare:\n[\s\S]*?(?=\n {2}[\w-]+:\n|$)/.exec(normalized)
  if (!match) {
    throw new Error('deploy.yml: could not find top-level prepare job')
  }
  return match[0]
}

describe('releaseJobSource', () => {
  it('finds the release job when the workflow uses CRLF line endings', () => {
    const crlf = [
      'jobs:',
      '  prepare:',
      '    runs-on: ubuntu-latest',
      '  release:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      ''
    ].join('\r\n')

    expect(releaseJobSource(crlf)).toContain('  release:\n')
    expect(releaseJobSource(crlf)).toContain('actions/checkout@v4')
  })
})

describe('packageMacJobSource', () => {
  it('stops at the next top-level job', () => {
    const yml = [
      'jobs:',
      '  package-mac:',
      '    runs-on: macos-latest',
      '  release:',
      '    runs-on: ubuntu-latest',
      ''
    ].join('\n')

    expect(packageMacJobSource(yml)).toContain('macos-latest')
    expect(packageMacJobSource(yml)).not.toContain('ubuntu-latest')
  })
})

describe('deploy.yml concurrency', () => {
  const normalized = deployYml.replace(/\r\n/g, '\n')

  it('runs one Deploy at a time and never cancels one mid-release', () => {
    const groupAt = normalized.search(/^concurrency:\n {2}group: deploy\n {2}cancel-in-progress: false$/m)
    expect(groupAt).toBeGreaterThan(-1)
    expect(groupAt).toBeLessThan(normalized.indexOf('\njobs:\n'))
    expect(normalized).not.toMatch(/cancel-in-progress:\s*true/)
  })
})

describe('deploy.yml should_deploy job', () => {
  const gate = shouldDeployJobSource(deployYml)

  it('checks out full history so it can diff against the last release commit', () => {
    expect(gate).toMatch(/uses:\s*actions\/checkout@v4[\s\S]*fetch-depth:\s*0/)
    expect(gate).toMatch(/git log -1 --format=%H --grep='\^chore: release v' "\$HEAD_SHA"/)
  })

  it('only deploys when the changes since the last release reach the app', () => {
    expect(gate).toMatch(
      /git diff --name-only "\$BASE" "\$HEAD_SHA" \| node scripts\/release-paths\.mjs/
    )
  })

  it('still deploys on a manual dispatch without checking paths', () => {
    const dispatchAt = gate.indexOf('"workflow_dispatch" ]')
    const diffAt = gate.indexOf('git diff --name-only')
    expect(dispatchAt).toBeGreaterThan(-1)
    expect(diffAt).toBeGreaterThan(dispatchAt)
  })

  it('checks out the current tip of the triggering branch, not the commit the event recorded', () => {
    expect(gate).toMatch(
      /uses:\s*actions\/checkout@v4\n\s*with:\n\s*ref:\s*\$\{\{\s*github\.ref\s*\}\}\n\s*fetch-depth:\s*0/
    )
  })

  it('skips a trigger that a release on the current tip already contains, before diffing paths', () => {
    const dispatchAt = gate.indexOf('"workflow_dispatch" ]')
    const releasedAt = gate.search(/RELEASED=\$\(git log -1 --format=%H --grep='\^chore: release v' HEAD\)/)
    const skipAt = gate.search(
      /git merge-base --is-ancestor "\$HEAD_SHA" "\$RELEASED"; then\n[^\n]*\n\s*echo "deploy=false" >> "\$GITHUB_OUTPUT"\n\s*exit 0/
    )
    const baseAt = gate.indexOf('BASE=$(')
    expect(releasedAt).toBeGreaterThan(dispatchAt)
    expect(skipAt).toBeGreaterThan(releasedAt)
    expect(baseAt).toBeGreaterThan(skipAt)
  })
})

describe('deploy.yml prepare job', () => {
  const prepare = prepareJobSource(deployYml)

  it('bumps the version on the current branch tip, after any release queued ahead of it', () => {
    expect(prepare).toMatch(
      /uses:\s*actions\/checkout@v4\n\s*with:\n\s*ref:\s*\$\{\{\s*github\.ref\s*\}\}\n\s*token:/
    )
    expect(prepare).toMatch(/git commit -m "chore: release v\$\{\{ steps\.version\.outputs\.version \}\} \[skip ci\]"/)
  })
})

describe('deploy.yml package-mac job', () => {
  const packageMac = packageMacJobSource(deployYml)

  it('strictly verifies every packaged app signature between packaging and upload', () => {
    const packageAt = packageMac.indexOf('npm run package:mac')
    const verifyAt = packageMac.search(
      /codesign --verify --deep --strict[^\n]*"\$app"/
    )
    const uploadAt = packageMac.indexOf('actions/upload-artifact')

    expect(packageMac).toMatch(/for app in release\/mac\*\/\*\.app/)
    expect(packageAt).toBeGreaterThan(-1)
    expect(verifyAt).toBeGreaterThan(packageAt)
    expect(uploadAt).toBeGreaterThan(verifyAt)
  })
})

describe('deploy.yml release job', () => {
  const release = releaseJobSource(deployYml)

  it('checks out the prepare SHA before creating the GitHub Release', () => {
    expect(release).toMatch(/uses:\s*actions\/checkout@v4/)
    expect(release).toMatch(/ref:\s*\$\{\{\s*needs\.prepare\.outputs\.sha\s*\}\}/)
    expect(release).toMatch(/fetch-depth:\s*0/)
  })

  it('passes --repo so gh does not depend on an ambient git remote', () => {
    expect(release).toMatch(
      /gh release create[\s\S]*--repo\s+"\$\{\{\s*github\.repository\s*\}\}"/
    )
  })
})
