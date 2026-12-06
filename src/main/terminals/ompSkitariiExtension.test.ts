import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import packageJson from '../../../package.json'
import { skitariiExtensionPath } from './ompSkitariiExtension'

describe('skitariiExtensionPath', () => {
  it('is the extension directory in the project in development, with no entry file suffix', () => {
    expect(skitariiExtensionPath({ packaged: false, appPath: '/src/dm', resourcesPath: '/electron/resources' })).toBe(
      join('/src/dm', 'resources', 'skitarii', 'extension')
    )
  })

  it('is the extension directory beside app.asar when packaged, where OMP can read it', () => {
    expect(skitariiExtensionPath({ packaged: true, appPath: '/app/resources/app.asar', resourcesPath: '/app/resources' })).toBe(
      join('/app/resources', 'skitarii', 'extension')
    )
    expect(packageJson.build.extraResources).toContainEqual({ from: 'resources/skitarii', to: 'skitarii' })
  })

  it('ships a package manifest whose omp.extensions entries exist, plus the agents and skills folders OMP scans', () => {
    const dir = skitariiExtensionPath({ packaged: false, appPath: process.cwd(), resourcesPath: '' })
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; private?: boolean; omp?: { extensions?: string[] } }

    expect(manifest.name).toBe('skitarii-extension')
    expect(manifest.private).toBe(true)
    expect(manifest.omp?.extensions).toEqual(['./index.ts'])
    for (const entry of manifest.omp?.extensions ?? []) expect(existsSync(join(dir, entry))).toBe(true)
    expect(existsSync(join(dir, 'agents', 'README.md'))).toBe(true)
    expect(existsSync(join(dir, 'skills', 'README.md'))).toBe(true)
    expect(packageJson.scripts.lint).toContain('resources/skitarii/extension')
  })
})
