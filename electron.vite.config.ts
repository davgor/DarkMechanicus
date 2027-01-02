import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { agentJobAssemblyDefine } from './scripts/agentJobAssembly.mjs'
import { desktopHelperAssemblyDefine } from './scripts/desktopHelperAssembly.mjs'

const DEV_SERVER_ORIGIN = 'http://localhost:5173'
const DEV_SERVER_WS_ORIGIN = 'ws://localhost:5173'

export const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data: dm-attachment: dm-chat-image: dm-shrine:",
  "frame-src dm-shrine:",
  "object-src 'none'",
  "base-uri 'none'"
].join('; ')

export const DEV_CSP = [
  `default-src 'self'`,
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${DEV_SERVER_ORIGIN} ${DEV_SERVER_WS_ORIGIN}`,
  `style-src 'self' 'unsafe-inline'`,
  `connect-src 'self' ${DEV_SERVER_ORIGIN} ${DEV_SERVER_WS_ORIGIN}`,
  "img-src 'self' data: dm-attachment: dm-chat-image: dm-shrine:",
  "frame-src dm-shrine:",
  "object-src 'none'",
  "base-uri 'none'"
].join('; ')

function cspPlugin(isDev: boolean): Plugin {
  return {
    name: 'inject-csp',
    transformIndexHtml(html) {
      return html.replace('%CSP%', isDev ? DEV_CSP : PROD_CSP)
    }
  }
}

export default defineConfig(({ command }) => {
  const isDev = command === 'serve'
  return {
    main: {
      // The Windows agent job supervisor's and the desktop helper's assemblies, compiled from source here and inlined
      // (windowsAgentJob.ts, desktopHelper.ts).
      define: { ...agentJobAssemblyDefine(), ...desktopHelperAssemblyDefine() },
      build: {
        outDir: 'out/main',
        rollupOptions: {
          // `mcp` is the headless stdio MCP server agents launch; it shares src/core with the desktop.
          input: {
            index: 'src/main/index.ts',
            workspaceOwner: 'src/main/desktop/workspaceOwner.ts',
            // The project utility's sync lane thread (`syncLane.ts`): reconcile on its own connection while the utility serves.
            syncLaneWorker: 'src/main/desktop/syncLaneWorker.ts',
            // The usage collector's session reader thread (`sessionSamplesLane.ts`): parses one session's files off the main thread.
            sessionSamplesWorker: 'src/main/usage/sessionSamplesWorker.ts',
            mcp: 'src/mcp/main.ts',
            // `cli` is the `dm` command: the same command table over a one-shot process.
            cli: 'src/cli/main.ts',
            // The MCP server an Antigravity GUI chat's agy starts for its native `dm_call` (`chatBridge.ts`).
            chatBridge: 'src/mcp/chatBridge.ts',
            // The `PreToolUse` hook a chat terminal's Claude Code runs before a file write (`claudeSettingsFile.ts`).
            claudeMemoryHook: 'src/main/terminals/claudeMemoryHook.ts'
          }
        }
      }
    },
    preload: {
      build: {
        // Sandboxed preloads cannot require npm packages; inline the event validator's runtime.
        externalizeDeps: { exclude: ['zod'] },
        outDir: 'out/preload',
        rollupOptions: {
          input: 'src/preload/index.ts'
        }
      }
    },
    renderer: {
      root: 'src/renderer',
      build: {
        outDir: 'out/renderer',
        rollupOptions: {
          input: 'src/renderer/index.html'
        }
      },
      plugins: [react(), cspPlugin(isDev)]
    }
  }
})
