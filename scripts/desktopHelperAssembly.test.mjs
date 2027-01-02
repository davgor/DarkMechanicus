import { describe, expect, it } from 'vitest'
import { compileDesktopHelperAssembly, desktopHelperAssemblyDefine } from './desktopHelperAssembly.mjs'

describe.runIf(process.platform === 'win32')('the desktop helper assembly build', () => {
  it('inlines a .NET library image of the shipped helper source as base64', () => {
    const assembly = Buffer.from(JSON.parse(desktopHelperAssemblyDefine().__DM_DESKTOP_HELPER_ASSEMBLY__), 'base64')
    expect(assembly.toString('latin1', 0, 2)).toBe('MZ')
    expect(assembly.includes(Buffer.from('DmDesktopHelper'))).toBe(true)
  })

  it('fails the build with the compiler diagnostics when the source does not compile', () => {
    expect(() => compileDesktopHelperAssembly('public static class DmDesktopHelper { int }'))
      .toThrow(/^Compiling the desktop helper assembly with .*csc\.exe failed: .*error CS\d+/s)
  })
})

describe.runIf(process.platform !== 'win32')('the desktop helper assembly off Windows', () => {
  it('is empty, so the build needs no C# compiler', () => {
    expect(desktopHelperAssemblyDefine()).toEqual({ __DM_DESKTOP_HELPER_ASSEMBLY__: '""' })
  })
})
