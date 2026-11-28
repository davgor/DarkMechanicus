/** Types of `nativeBrowser.mjs`, the fake agent's `[browser-native]` turn, for its unit test. */
interface ResolveResult { url: string }
type NextResolve = (specifier: string, context: object) => ResolveResult

export function typeScriptSiblings(specifier: string, context: object, next: NextResolve): ResolveResult

export interface DescriptorFacts {
  descriptor: string | null
  exists: boolean
  chatId: string | null
  generation?: string
  names: boolean
}

export function descriptorFacts(path: string | undefined, configPath: string | undefined): DescriptorFacts

export interface NativeOutcome extends DescriptorFacts {
  error?: string
  loadError?: string
  reply?: unknown
}

export function nativeBrowserStatus(options: {
  env: Readonly<Record<string, string | undefined>>
  configPath: string | undefined
  extensionPath: string
  load?: (url: string) => Promise<unknown>
}): Promise<NativeOutcome>
