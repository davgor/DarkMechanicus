/** Types of `nativeBrowser.mjs`, the fake agent's `[browser-native]` turn, for its unit test. */
export function typeScriptSiblings(
  specifier: string, context: object, next: (specifier: string, context: object) => { url: string }
): { url: string }

export function descriptorFacts(path: string | undefined, configPath: string | undefined): {
  descriptor: string | null
  exists: boolean
  chatId: string | null
  generation?: string
  names: boolean
}

export function nativeBrowserStatus(options: {
  env: Readonly<Record<string, string | undefined>>
  configPath: string | undefined
  extensionPath: string
  load?: (url: string) => Promise<unknown>
}): Promise<ReturnType<typeof descriptorFacts> & { error?: string; loadError?: string; reply?: unknown }>
