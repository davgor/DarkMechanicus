import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AgentAuthHandlers } from './agentAuth'
import type { AgentHandlers } from './agentHandlers'
import type { FolderDefaultHandlers } from './folderAgentDefaults'
import type { DesktopHandlers } from './handlers'
import type { KnowledgeHandlers } from './knowledgeHandlers'
import type { OmpThemeHandlers } from './ompTheme'
import { registerDesktopIpc, registerKnowledgeIpc, registerYoloIpc } from './ipc'
import { registerLearningApprovalIpc } from './learningApprovalIpc'

type Listener = Parameters<IpcMain['handle']>[1]

/** The handlers ignore the event, so an empty stand-in is enough. */
const EVENT = {} as IpcMainInvokeEvent

/** Records handle() registrations like ipcMain does, including refusing a channel registered twice. */
function createFakeIpcMain(): {
  handle(channel: string, listener: Listener): void
  channels(): string[]
  invoke(channel: string, ...args: unknown[]): unknown
} {
  const listeners = new Map<string, Listener>()
  return {
    handle(channel, listener) {
      if (listeners.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`)
      }
      listeners.set(channel, listener)
    },
    channels: () => [...listeners.keys()].sort(),
    invoke: (channel, ...args) => listeners.get(channel)?.(EVENT, ...args)
  }
}

const MCP_VIEW = { command: 'node', args: [], env: {}, json: '{}', note: 'n' }
const REMOVAL_PLAN = { remove: ['board/x.md'], kept: [], editByHand: [] }
const REMOVAL_RESULT = { removed: ['board/x.md'], removedFolders: ['board'], kept: [], editByHand: [] }

/** The folder's default agent and the omp terminal theme, logging like the others. */
function createRecordingPreferenceHandlers(calls: unknown[][]): FolderDefaultHandlers & OmpThemeHandlers {
  return {
    ompTerminalTheme: async () => {
      calls.push(['ompTerminalTheme'])
      return null
    },
    folderDefaultAgent: async (folder) => {
      calls.push(['folderDefaultAgent', folder])
      return 'claude'
    },
    setFolderDefaultAgent: async (request) => {
      calls.push(['setFolderDefaultAgent', request])
      return null
    }
  }
}

/** The agent handlers, logging like the others. */
function createRecordingAgentHandlers(calls: unknown[][]): AgentHandlers & AgentAuthHandlers & FolderDefaultHandlers & OmpThemeHandlers {
  return {
    ...createRecordingPreferenceHandlers(calls),
    listAgents: async () => {
      calls.push(['listAgents'])
      return []
    },
    findAgent: async (kind) => {
      calls.push(['findAgent', kind])
      return { outcome: 'cancelled' }
    },
    removeAgent: async (kind) => {
      calls.push(['removeAgent', kind])
      return []
    },
    downloadAgent: async (kind) => {
      calls.push(['downloadAgent', kind])
      return { outcome: 'cancelled' }
    },
    detectAgents: async () => {
      calls.push(['detectAgents'])
      return []
    },
    connectDetectedAgent: async (kind) => {
      calls.push(['connectDetectedAgent', kind])
      throw new Error('not connected in this test')
    },
    addCustomAgent: async (request) => {
      calls.push(['addCustomAgent', request])
      return { outcome: 'cancelled' }
    },
    updateCustomAgent: async (request) => {
      calls.push(['updateCustomAgent', request])
      return { outcome: 'cancelled' }
    },
    agentStatus: async (kind) => {
      calls.push(['agentStatus', kind])
      return { state: 'unknown', reason: 'Not connected yet.' }
    }
  }
}

/** Handlers that log each call as [name, ...args] and return a recognizable value. */
function recordFolderOpening(calls: unknown[][]): DesktopHandlers['openTrackedFolder'] {
  return async (folder, expectedPath) => {
    calls.push(['openTrackedFolder', folder, expectedPath])
    return { ok: true, data: null }
  }
}

function createRecordingHandlers(): { handlers: DesktopHandlers; calls: unknown[][] } {
  const calls: unknown[][] = []
  const handlers: DesktopHandlers = {
    openTrackedFolder: recordFolderOpening(calls),
    listFolders: async () => {
      calls.push(['listFolders'])
      return []
    },
    pickFolder: async (mode) => {
      calls.push(['pickFolder', mode])
      return { folder: null, added: false }
    },
    untrackFolder: async (path) => {
      calls.push(['untrackFolder', path])
      return []
    },
    command: async (folder, name, input) => {
      calls.push(['command', folder, name, input])
      return { ok: true, data: 'command-result' }
    },
    getGamedevPackVersion: async () => { calls.push(['getGamedevPackVersion']); return 'v2.0.0' },
    getMcpConfig: async (folder) => { calls.push(['getMcpConfig', folder]); return MCP_VIEW },
    installSkills: async (folder) => {
      calls.push(['installSkills', folder])
      return { written: ['a'] }
    },
    connectClaudeCode: async (folder, request) => {
      calls.push(['connectClaudeCode', folder, request])
      return { outcome: 'created' }
    },
    previewBoardRemoval: async (folder) => {
      calls.push(['previewBoardRemoval', folder])
      return REMOVAL_PLAN
    },
    removeBoardFiles: async (folder, paths) => {
      calls.push(['removeBoardFiles', folder, paths])
      return REMOVAL_RESULT
    },
    copyText: async (text) => {
      calls.push(['copyText', text])
    },
    openExternal: async (url) => {
      calls.push(['openExternal', url])
      return true
    },
    ...createRecordingAgentHandlers(calls)
  }
  return { handlers, calls }
}

const EXPECTED_CHANNELS = [
  'agents:addCustom',
  'agents:connectDetected',
  'agents:detect',
  'agents:download',
  'agents:find',
  'agents:folderDefault',
  'agents:list',
  'agents:ompTerminalTheme',
  'agents:remove',
  'agents:setFolderDefault',
  'agents:status',
  'agents:updateCustom',
  'dm:command',
  'dm:connectClaudeCode',
  'dm:copyText',
  'dm:getGamedevPackVersion',
  'dm:getMcpConfig',
  'dm:installSkills',
  'dm:listFolders',
  'dm:openExternal',
  'dm:openTrackedFolder',
  'dm:pickFolder',
  'dm:previewBoardRemoval',
  'dm:removeBoardFiles',
  'dm:untrackFolder'
]

describe('registerDesktopIpc registration', () => {
  it('registers exactly the dm and agents channels, each once', () => {
    const ipc = createFakeIpcMain()

    registerDesktopIpc(ipc, createRecordingHandlers().handlers)

    expect(ipc.channels()).toEqual(EXPECTED_CHANNELS)
  })

  it('passes missing arguments through as undefined for the handler to reject', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    await ipc.invoke('dm:command')
    await ipc.invoke('dm:untrackFolder')
    await ipc.invoke('dm:connectClaudeCode', '/repos/a')
    await ipc.invoke('dm:removeBoardFiles', '/repos/a')

    expect(calls).toEqual([
      ['command', undefined, undefined, undefined],
      ['untrackFolder', undefined],
      ['connectClaudeCode', '/repos/a', undefined],
      ['removeBoardFiles', '/repos/a', undefined]
    ])
  })
})

it('gets the pack version without forwarding a renderer-supplied path', async () => {
  const ipc = createFakeIpcMain()
  const { handlers, calls } = createRecordingHandlers()
  registerDesktopIpc(ipc, handlers)

  expect(await ipc.invoke('dm:getGamedevPackVersion', '/stray/path')).toBe('v2.0.0')
  expect(calls).toEqual([['getGamedevPackVersion']])
})

describe('registerDesktopIpc forwarding', () => {
  it('forwards each channel to its handler with only the payload arguments', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    await ipc.invoke('dm:listFolders', 'stray')
    await ipc.invoke('dm:pickFolder', 'forge-world', 'stray')
    await ipc.invoke('dm:openTrackedFolder', '/member', '/code', 'stray')
    await ipc.invoke('dm:untrackFolder', '/repos/a', 'stray')
    await ipc.invoke('dm:command', '/repos/a', 'getEpic', { epicId: 'e' }, 'stray')
    await ipc.invoke('dm:getMcpConfig', '/repos/a', 'stray')
    await ipc.invoke('dm:installSkills', '/repos/a', 'stray')
    await ipc.invoke('dm:connectClaudeCode', '/repos/a', { role: 'planner' }, 'stray')
    await ipc.invoke('dm:previewBoardRemoval', '/repos/a', 'stray')
    await ipc.invoke('dm:removeBoardFiles', '/repos/a', ['board/x.md'], 'stray')
    await ipc.invoke('dm:copyText', 'text', 'stray')
    await ipc.invoke('dm:openExternal', 'https://example.com', 'stray')

    expect(calls).toEqual([
      ['listFolders'],
      ['pickFolder', 'forge-world'],
      ['openTrackedFolder', '/member', '/code'],
      ['untrackFolder', '/repos/a'],
      ['command', '/repos/a', 'getEpic', { epicId: 'e' }],
      ['getMcpConfig', '/repos/a'],
      ['installSkills', '/repos/a'],
      ['connectClaudeCode', '/repos/a', { role: 'planner' }],
      ['previewBoardRemoval', '/repos/a'],
      ['removeBoardFiles', '/repos/a', ['board/x.md']],
      ['copyText', 'text'],
      ['openExternal', 'https://example.com']
    ])
  })

  it('returns whatever the handler resolves with', async () => {
    const ipc = createFakeIpcMain()
    registerDesktopIpc(ipc, createRecordingHandlers().handlers)

    expect(await ipc.invoke('dm:listFolders')).toEqual([])
    expect(await ipc.invoke('dm:pickFolder')).toEqual({ folder: null, added: false })
    expect(await ipc.invoke('dm:untrackFolder', 'p')).toEqual([])
    expect(await ipc.invoke('dm:command', 'f', 'n', 'i')).toEqual({ ok: true, data: 'command-result' })
    expect(await ipc.invoke('dm:getGamedevPackVersion')).toBe('v2.0.0')
    expect(await ipc.invoke('dm:getMcpConfig', 'f')).toEqual(MCP_VIEW)
    expect(await ipc.invoke('dm:installSkills', 'f')).toEqual({ written: ['a'] })
    expect(await ipc.invoke('dm:connectClaudeCode', 'f', 'r')).toEqual({ outcome: 'created' })
    expect(await ipc.invoke('dm:previewBoardRemoval', 'f')).toEqual(REMOVAL_PLAN)
    expect(await ipc.invoke('dm:removeBoardFiles', 'f', ['p'])).toEqual(REMOVAL_RESULT)
    expect(await ipc.invoke('dm:copyText', 't')).toBeUndefined()
    expect(await ipc.invoke('dm:openExternal', 'u')).toBe(true)
  })
})

describe('agent channels', () => {
  it('forward the kind to their handler and return what it resolves with', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    expect(await ipc.invoke('agents:list', 'stray')).toEqual([])
    expect(await ipc.invoke('agents:find', 'claude', 'stray')).toEqual({ outcome: 'cancelled' })
    expect(await ipc.invoke('agents:remove', 'codex', 'stray')).toEqual([])
    expect(await ipc.invoke('agents:download', 'cursor', 'stray')).toEqual({ outcome: 'cancelled' })

    expect(calls).toEqual([
      ['listAgents'],
      ['findAgent', 'claude'],
      ['removeAgent', 'codex'],
      ['downloadAgent', 'cursor']
    ])
  })
})

describe('agent channels never carry an executable path', () => {
  it('forward only the kind, dropping any path or options the renderer adds', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    await ipc.invoke('agents:find', 'claude', 'C:\\evil.exe', { executablePath: '/bin/sh' })
    await ipc.invoke('agents:remove', 'codex', '/bin/sh', { executablePath: '/bin/sh' })
    await ipc.invoke('agents:download', 'cursor', 'https://evil.example/install.sh', { command: 'calc' })

    expect(calls).toEqual([
      ['findAgent', 'claude'],
      ['removeAgent', 'codex'],
      ['downloadAgent', 'cursor']
    ])
  })

  it('detect takes nothing and connectDetected forwards only the kind, dropping any path the renderer adds', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    expect(await ipc.invoke('agents:detect', 'C:\\evil.exe')).toEqual([])
    await expect(ipc.invoke('agents:connectDetected', 'claude', 'C:\\evil.exe', { executablePath: '/bin/sh' })).rejects.toThrow('not connected in this test')

    expect(calls).toEqual([['detectAgents'], ['connectDetectedAgent', 'claude']])
  })

  it('status forwards only the kind, dropping any path, key or other option the renderer adds', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    await ipc.invoke('agents:status', 'claude', 'C:\\evil.exe', { executablePath: '/bin/sh', apiKey: 'sk-secret' })

    expect(calls).toEqual([['agentStatus', 'claude']])
  })

  it('hands a payload that carries a credential to the handler untouched, for it to reject', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    await ipc.invoke('agents:status', { kind: 'claude', apiKey: 'sk-secret' })

    expect(calls).toEqual([['agentStatus', { kind: 'claude', apiKey: 'sk-secret' }]])
  })

  it('hands a non-kind payload to the handler untouched, for it to reject', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    await ipc.invoke('agents:find', { kind: 'claude', executablePath: '/bin/sh' })
    await ipc.invoke('agents:download', { kind: 'claude', url: 'https://evil.example/install.sh' })

    expect(calls).toEqual([
      ['findAgent', { kind: 'claude', executablePath: '/bin/sh' }],
      ['downloadAgent', { kind: 'claude', url: 'https://evil.example/install.sh' }]
    ])
  })
})

describe('custom agent channels', () => {
  it('forward the custom agent payloads as one argument, untouched, for main to check', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)
    const add = { name: 'Mine', protocol: 'acp', args: ['{folder}'], executablePath: '/bin/sh' }
    const edit = { id: 'cu_01m65kwqqeyajbj5bnq81gngrb', name: 'Mine', args: [], repick: false, protocol: 'codex' }

    expect(await ipc.invoke('agents:addCustom', add, '/bin/sh')).toEqual({ outcome: 'cancelled' })
    expect(await ipc.invoke('agents:updateCustom', edit, { executablePath: '/bin/sh' })).toEqual({ outcome: 'cancelled' })

    expect(calls).toEqual([
      ['addCustomAgent', add],
      ['updateCustomAgent', edit]
    ])
  })
})

describe('folder default channels', () => {
  it('forwards the folder default channels their one argument, untouched', async () => {
    const ipc = createFakeIpcMain()
    const { handlers, calls } = createRecordingHandlers()
    registerDesktopIpc(ipc, handlers)

    expect(await ipc.invoke('agents:folderDefault', '/repos/a', 'stray')).toBe('claude')
    expect(await ipc.invoke('agents:setFolderDefault', { folder: '/repos/a', agentId: 'codex' }, 'stray')).toBeNull()

    expect(calls).toEqual([
      ['folderDefaultAgent', '/repos/a'],
      ['setFolderDefaultAgent', { folder: '/repos/a', agentId: 'codex' }]
    ])
  })
})

describe('knowledge channels', () => {
  const STATUS = {
    layers: { builtin: { count: 1 }, overall: { configured: false, path: null, count: 0 }, repo: { path: '/k', count: 0 } },
    diagnostics: [],
    git: null
  }

  function recordingKnowledge(calls: unknown[][]): KnowledgeHandlers {
    return {
      knowledgeStatus: async (folder) => {
        calls.push(['knowledgeStatus', folder])
        return STATUS
      },
      chooseKnowledgeRepository: async (...args: unknown[]) => {
        calls.push(['chooseKnowledgeRepository', ...args])
        return { outcome: 'cancelled' }
      },
      clearKnowledgeRepository: async (...args: unknown[]) => {
        calls.push(['clearKnowledgeRepository', ...args])
      }
    }
  }

  it('registers exactly the three knowledge channels', () => {
    const ipc = createFakeIpcMain()
    registerKnowledgeIpc(ipc, recordingKnowledge([]))
    expect(ipc.channels()).toEqual(['knowledge:choose-repository', 'knowledge:clear-repository', 'knowledge:status'])
  })

  it('forwards the folder to status, and never a path to choose or clear', async () => {
    const ipc = createFakeIpcMain()
    const calls: unknown[][] = []
    registerKnowledgeIpc(ipc, recordingKnowledge(calls))

    expect(await ipc.invoke('knowledge:status', '/repos/a', 'stray')).toEqual(STATUS)
    expect(await ipc.invoke('knowledge:choose-repository', '/evil/folder')).toEqual({ outcome: 'cancelled' })
    expect(await ipc.invoke('knowledge:clear-repository', { repository: '/evil' })).toBeUndefined()

    expect(calls).toEqual([['knowledgeStatus', '/repos/a'], ['chooseKnowledgeRepository'], ['clearKnowledgeRepository']])
  })

  it('are what the preload bridge invokes', () => {
    const ipc = createFakeIpcMain()
    registerKnowledgeIpc(ipc, recordingKnowledge([]))
    const preload = readFileSync(fileURLToPath(new URL('../../preload/index.ts', import.meta.url)), 'utf8')

    expect(preload).toContain("knowledgeStatus: (folder) => ipcRenderer.invoke('knowledge:status', folder)")
    expect(preload).toContain("chooseKnowledgeRepository: () => ipcRenderer.invoke('knowledge:choose-repository')")
    expect(preload).toContain("clearKnowledgeRepository: () => ipcRenderer.invoke('knowledge:clear-repository')")
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\(\s*'(knowledge:[a-z-]+)'/g)].map((match) => match[1]).sort()
    expect(invoked).toEqual(ipc.channels())
  })
})

describe('preload bridge', () => {
  it('invokes exactly the channels the main process registers', () => {
    const ipc = createFakeIpcMain()
    registerDesktopIpc(ipc, createRecordingHandlers().handlers)
    registerYoloIpc(ipc, { yolo: async () => ({ live: false, expiresAt: null, audit: [] }) })
    registerLearningApprovalIpc(ipc, { approveLearningCard: async () => ({ ok: false, error: { code: 'internal', message: 'unused' } }) })
    const preload = readFileSync(fileURLToPath(new URL('../../preload/index.ts', import.meta.url)), 'utf8')

    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\(\s*'((?:dm|agents):[A-Za-z]+)'/g)]
      .map((match) => match[1])
      .sort()

    expect(invoked).toEqual(ipc.channels())
  })

  it('sends the agent channels nothing but the agent id or, for find and download, the kind', () => {
    const preload = readFileSync(fileURLToPath(new URL('../../preload/index.ts', import.meta.url)), 'utf8')

    expect(preload).toContain("listAgents: () => ipcRenderer.invoke('agents:list')")
    expect(preload).toContain("findAgent: (kind) => ipcRenderer.invoke('agents:find', kind)")
    expect(preload).toContain("detectAgents: () => ipcRenderer.invoke('agents:detect')")
    expect(preload).toContain("connectDetectedAgent: (kind) => ipcRenderer.invoke('agents:connectDetected', kind)")
    expect(preload).toContain("removeAgent: (id) => ipcRenderer.invoke('agents:remove', id)")
    expect(preload).toContain("agentStatus: (id) => ipcRenderer.invoke('agents:status', id)")
    expect(preload).toContain("folderDefaultAgent: (folder) => ipcRenderer.invoke('agents:folderDefault', folder)")
    expect(preload).toContain("ompTerminalTheme: () => ipcRenderer.invoke('agents:ompTerminalTheme')")
    expect(preload).toContain(
      "setFolderDefaultAgent: (request) => ipcRenderer.invoke('agents:setFolderDefault', request)"
    )
    expect(preload).toContain("downloadAgent: (kind) => ipcRenderer.invoke('agents:download', kind)")
    expect(preload).toContain("addCustomAgent: (request) => ipcRenderer.invoke('agents:addCustom', request)")
    expect(preload).toContain("updateCustomAgent: (request) => ipcRenderer.invoke('agents:updateCustom', request)")
  })

  it('subscribes to download progress on the channel main sends it on, and can unsubscribe', () => {
    const preload = readFileSync(fileURLToPath(new URL('../../preload/index.ts', import.meta.url)), 'utf8')
    const bootstrap = readFileSync(fileURLToPath(new URL('./bootstrap.ts', import.meta.url)), 'utf8')

    expect(preload).toContain("ipcRenderer.on('agents:downloadProgress', handler)")
    expect(preload).toContain("ipcRenderer.removeListener('agents:downloadProgress', handler)")
    expect(bootstrap).toContain("webContents.send('agents:downloadProgress', progress)")
  })
})
