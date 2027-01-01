/** The helper assembly compiled from `source`, the shipped source unless a test passes a variant. Windows only. */
export function compileDesktopHelperAssembly(source?: string): Buffer
/** The `define` that gives desktopHelper.ts its assembly: base64, or empty when built off Windows. */
export function desktopHelperAssemblyDefine(): { __DM_DESKTOP_HELPER_ASSEMBLY__: string }
