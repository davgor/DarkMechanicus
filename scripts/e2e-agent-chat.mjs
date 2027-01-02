/**
 * Built-app e2e harness for agent chats. Launches the built Electron app (run `npm run build` first) with an isolated
 * profile and the deterministic fake agent CLI seeded as the built-in `claude` agent (`fake-claude`) and, with
 * `--agent omp`, also as the built-in `omp` (Skitarii) agent (`fake-omp`), drives it over CDP and runs named steps, each
 * exactly once under a 10 s condition-based deadline (or the longer one a step declares) with no retries.
 *
 *   node scripts/e2e-agent-chat.mjs --out <dir> [--exe <packaged app exe>] [--agent claude|omp] [--steps ready,new-chat,stream,tool,approval,todo,toggle,epic-agent,quit,restart-resume]
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps polish-picker,polish-composer,polish-copy,polish-multiselect,polish-worked-for,polish-untrack
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps polish-multiquestion
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps image-send,image-result
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps coord-tabs,coord-mail,coord-wake,coord-close
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps model-pick,model-busy,model-restart
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps browser-drive,browser-skitarii,browser-shot,browser-guard,browser-signin,quit
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps browser-origin,browser-stop,browser-take,quit
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps repair-restart
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps antics-cast,antics-poke,antics-hidden,antics-toggle,antics-cpu,antics-techmarine
 *   node scripts/e2e-agent-chat.mjs --out <dir> --agent codex --steps codex-new-chat,codex-stream,codex-approval,codex-question,codex-stop,codex-steer,codex-model,codex-toggle,codex-quit
 *   node scripts/e2e-agent-chat.mjs --out <dir> --agent antigravity [--steps antigravity-chat,antigravity-terminal-toggle,antigravity-bridge,antigravity-mail,antigravity-wait,antigravity-transfer,antigravity-summon,antigravity-magos,antigravity-cult,antigravity-terminal-tools]
 *   node scripts/e2e-agent-chat.mjs --out <dir> --steps desktop-enable,desktop-drive,desktop-injected-esc,desktop-lock,desktop-stop,desktop-failclosed,desktop-overlay-lost,desktop-single-owner,desktop-untrack,desktop-quit,desktop-restart-off,desktop-crash
 *
 * `--agent` selects the kind the fixture folder's chats use (its default agent; `claude` when omitted, `omp` when a
 * coord or model step is named). Both shims are always written, but the omp agent is only connected with `--agent omp`:
 * the app prefers a signed-in OMP for a planner, and the Claude steps after `new-chat` drive Claude-protocol scenarios.
 * So `--agent omp` runs only `ready`, `new-chat`, `quit`, the coord and model steps and `polish-multiquestion`.
 *
 * `--agent codex` (implied by a codex step) connects the codex fake (`fake-codex`, the fake CLI's Codex persona) alone,
 * by path, as the folder's default, and runs only `ready` and the codex steps (all of them, in order, without
 * `--steps`), each under its own deadline; the fake logs every frame it receives to `<out>/fake-controls.jsonl`.
 * `codex-new-chat` opens a New chat (a GUI chat over one contained fake app-server) that the later ones drive:
 * `codex-stream` streams a reply, `codex-approval` answers `[approval]` with Allow (`accept` in the log) and a second
 * one with Deny (`decline`), `codex-question` answers `[questions]`' two-question form with one Submit (one answers
 * frame), `codex-stop` stops `[interrupt]` (`turn/interrupt` naming the running turn, then the Stopped notice),
 * `codex-steer` sends a message during `[steer]` (`turn/steer` naming it, never a new turn) and `codex-model` switches
 * the chip to a model of the fake's catalog, which the next `turn/start` carries with its effort. `codex-toggle`
 * (DM-1101) switches that chat (or a new one) to Terminal (the app-server exits first, then the terminal runs `codex
 * resume <containment> --no-daemon [-m <model>] <threadId>` and shows `fake-tui ready <threadId>`) and back through the
 * native confirmation (the terminal exits, then a new app-server gets `thread/resume` on the same thread and answers a
 * turn), and `codex-quit` quits the app: every codex process ends within its quit bound. Each captures 1024x768 and
 * 1440x900.
 *
 * `--agent antigravity` (implied by an antigravity step, DM-1413) connects the fake agy (`fake-antigravity`) and the fake
 * Skitarii, both signed in, and runs only `ready` and the antigravity steps (all of them without `--steps`), each phase
 * under its own deadline. The fake agy keeps its sessions under the isolated home as agy does and logs every frame to
 * `<out>/fake-controls.jsonl`; the fake Skitarii logs every prompt to `<out>/fake-prompts.jsonl`. A prompt ending in
 * `[mcp <tool>] <arguments JSON>` has either fake call that tool, through the built chat bridge or the extension.
 * `antigravity-chat` streams a reply, answers an approval and a question, stops a turn and switches model and mode;
 * `antigravity-terminal-toggle` goes to agy's terminal and back on one session; `antigravity-bridge` calls `dm_call` and
 * searches every log for a grant; `antigravity-mail` has an Antigravity Magos and a Skitarii Lexmechanic mail each other
 * across an app restart that falls before either receipt, each message arriving once; `antigravity-wait` declares a human
 * wait and gets one wake, no sooner than the wait lasts; `antigravity-transfer` moves a chat to Antigravity, back and
 * again, one handoff per move on the resumed sessions, and is refused a move while a turn runs; `antigravity-summon`
 * summons an agent in each direction and closes the parent, which leaves no agent or bridge process that was not there
 * before it; `antigravity-magos` runs Start run, host registration, a claim and the summoned Acolyte; `antigravity-cult`
 * founds, runs and concludes a cult; `antigravity-terminal-tools` calls the tools from agy's terminal. In these runs the
 * wrapper answers native message boxes (`installSeams`: every box is logged, so the native box itself is not exercised),
 * and with `antigravity-wait` the ten-minute wait lasts 3 s. On macOS the wrapper ends the app at Electron's `quit` event
 * (`endAtQuit`) and the harness ends a helper that outlives it; each forced end is in the verdict's `forcedEnds`. The
 * verdict also names the `commit` the harness ran at and how many files were `uncommitted`.
 * `antigravity-desktop-border` (DM-1249) runs only when named, on Windows and without the other antigravity steps: an
 * Antigravity chat takes desktop control through the real native dialog, the toggle, the badge and the border with its
 * note are captured, and Stop takes the border away. CI Checks runs it on a dispatch (`antigravity-desktop-windows`), with
 * `--overlay-bound-not-judged`: the hosted runner misses the 10 ms overlay bound for every host, so there the overlay only
 * has to be gone within the tree's 150 ms, and the verdict says whether 10 ms was met. Never pass it on a real machine.
 *
 * The `polish-*` steps (the polished GUI chat: role picker, composer, Copy, multi-question forms, `Worked for`, untrack)
 * run only when named: `polish-picker` starts the chat the others drive, and `polish-untrack` seeds a second fixture
 * folder. A step list that does not start the app itself (`ready` or `restart-resume`) gets `ready` first.
 * `polish-multiquestion` instead starts its own folder chat on the omp fake (`--agent omp` implied, `--agent claude`
 * refused), which replays the recorded OMP 18.20.2 ask form, and answers all three questions with one Submit.
 *
 * The `image-*` steps (screenshots in GUI chats) also run only when named: `image-send` sends `swatch.png` from a new
 * folder chat's composer, and `image-result` has the seeded epic's Magos (started through Start run) return it from a
 * tool, opens it and attaches it to the epic as evidence.
 *
 * The `coord-*` steps (the epic's Lexmechanic and Magos as tabs, coordinating over Skitarii mail) also run only when
 * named, and they run the omp fake (`--agent omp` is implied; `--agent claude` is refused): `coord-tabs` starts the
 * seeded epic's Magos through Start run and a Lexmechanic from the tab strip's "+", `coord-mail` has the Lexmechanic's
 * fake find the Magos by epic and role and mail it with the real `dm` CLI, `coord-wake` stops the Lexmechanic and has
 * the Magos mail it awake in the GUI, and `coord-close` stops it for good from its tab.
 *
 * The `model-*` steps (a Skitarii chat's composer model picker) also run only when named, on the omp fake (`--agent
 * omp` implied), which starts on Opus 5.5 at High as the person's configured default: `model-pick` opens a new folder
 * chat and switches it to a Codex model at Medium, `model-busy` switches it to a Claude model at High during a `[slow]`
 * turn, and `model-restart` relaunches the app and checks the chat starts again on that model and effort. The fake
 * logs each session control it receives to `<out>/fake-controls.jsonl`.
 *
 * The `browser-*` steps (agents driving the in-app browser) also run only when named, each under its own deadline. The
 * harness starts the two fixture servers (`browser-fixture-server.mjs`) and, before launch, always allows site `a` for
 * the fixture folder by writing its site file (`<userData>/browser/sites/<folderStoreId>.json`); `b` is not allowed.
 * `browser-drive` has a Claude chat's fake drive the Browser tab through its instructions' `dm` line, `browser-skitarii`
 * the same from a Skitarii (omp-kind) chat (the omp fake is connected too, and the folder's default switched to it for
 * that chat), `browser-shot` checks the screenshot attachment and the camera, `browser-guard` the file:, popup and
 * download guards and a site the person allows once, and `browser-signin` the Private tab. `browser-origin` has a new
 * chat's agent ask for `b`: Deny keeps the view on `a`, Allow once loads `b` without listing it in Sites, and Always
 * allow in a second new chat lists it in Sites and the site file. `browser-stop` stops a `[browser-loop]` from the
 * panel and hands back, and `browser-take` takes control of one, types into the page through the view's own target
 * and hands back; each opens its own chat. They run on the claude default (`--agent omp` is refused). Each also saves
 * `e2e-<step>-view.png` from the view's own DevTools target, which the renderer capture never contains.
 *
 * The `repair-restart` step (an epic Magos's tooling repair, its Techmarine tab and the repair across app restarts)
 * also runs only when named, on the claude default (`--agent omp` is refused). The harness seeds a Dark Mechanicus
 * source checkout (`<root>/dm-source`: a Git clone with the package and source marker files, set up, tracked and
 * associated in `<userData>/source-checkout.json`). Its phases, each under its own deadline: Start run makes the
 * seeded epic's Magos; its fake escalates (`[repair-escalate]`, `dm call recover_tooling` with its own grant) and the
 * Techmarine tab appears right after the Magos with its kickoff answered; the Magos messages it; a quit and relaunch
 * resumes the repair chat on its same session with the restart message and no replayed escalate, and a message typed
 * into the Techmarine tab reaches the Magos; available then the Magos's resume close the incident and the tab leaves;
 * a last quit and relaunch shows no tab and launches no repair chat within the no-resume window.
 *
 * The `antics-*` steps (the Antics stage behind GUI chats) also run only when named, on the claude default, and read
 * the stage's `data-antics-*` observation surface. `antics-cast` starts a Lexmechanic folder chat (its lead) and sends
 * the fake's `[antics]` scenario: an Acolyte, an Inquisitor and a Servitor come in, the Acolyte waits on its approval
 * and waves at the lead, Allow once fails the Servitor (it stumbles) and finishes the others, and all three walk out.
 * `antics-poke` clicks (CDP) empty backdrop space found by DM-1086's scan within reach of a dooder and pokes it, then
 * selects transcript text, focuses the composer and sends with Send, none of which pokes. `antics-hidden` minimizes
 * the window: the stage pauses and its step counter stays still; restoring resumes it. `antics-toggle` picks Gradient
 * in Settings (no stage, no floor band), which survives a quit and relaunch, then Antics again, live. `antics-cpu`
 * reads renderer CPU (`Performance.getMetrics`) at 1440x900 with Antics against Gradient. `antics-techmarine` runs
 * the `repair-restart` escalation: the visiting Techmarine repairs at cogitator-c on the Magos's stage, leads the
 * Techmarine tab's, is fixed and salutes once the repair is available, and leaves after the Magos's resume. Steps
 * after `antics-cast` (but `antics-techmarine`) drive its chat.
 *
 * The `desktop-*` steps (desktop control, DM-1168) also run only when named, on the omp fake (`--agent omp` implied),
 * on Windows, each once under its own deadline; the app and its children get an isolated TEMP. `desktop-enable` starts
 * the desktop fixture window (`desktop-fixture.electron.cjs`, top centre, the only window ever clicked or driven) and a
 * Skitarii folder chat, turns control on from the header through its native confirmation (answered by
 * `e2e-native-dialog.ps1`), and checks the overlay windows in `scripts/spike/desktop/windows.ps1`'s list: topmost above
 * the fixture, display affinity none. `desktop-drive` has the fake's `[computer]` turn click, type "hello" and inject
 * Escape into the fixture, `desktop-injected-esc` that the injected Escape ended nothing, `desktop-lock` that main
 * refuses the human-only controls with `desktop_control_active`, and `desktop-stop` that the header's Stop ends control
 * within D §6.2's bounds with no key after. The helper's kill watch (the overlay windows and the tree's pids on one
 * clock) arms first, then itself clicks Stop (SendInput), hides, kills or lets the harness trigger the end: Stop's
 * overlay ≤ 10 ms and tree ≤ 150 ms are measured from the click's arrival in the page (its trusted click event on the
 * watch's clock, before main's decision), main's end record gives its own figures after the kill decision (held to the
 * same bounds), and the click's whole way (SendInput, delivery to the page, the IPC hop) is reported. Every later step
 * turns control on again through the same IPC call and its dialog: `desktop-failclosed` kills the hook helper
 * (`hook-exited`), `desktop-overlay-lost` hides an overlay window (decided within 500 ms), `desktop-single-owner` runs
 * a second isolated instance whose enable and checkpoint Approve and Start run are refused, `desktop-untrack` clicks
 * Stop tracking on a controlling chat's folder, `desktop-quit` quits with control on, `desktop-restart-off` relaunches
 * and finds the chat Off with the default overlay, and `desktop-crash` runs `taskkill /F` on this run's DM main (no
 * OMP pid, helper or overlay window 1 s after; a failure ends the step's own surviving pids). The fixture's state
 * record is kept as `<out>/desktop-fixture-state.json`.
 *
 * Without `--steps` every step but the polish, image, coord, model, browser, repair, antics, codex, antigravity and desktop ones runs. Writes `<out>/verdict.json` ({steps: [{name, ok, ms, detail, startedAt, endedAt}], ok}), a
 * `<out>/e2e-<step>.png` per passed scenario step (size-checked), the main-process output and the fake agent's
 * invocation log; a failed step leaves `<out>/e2e-<step>-failed.png` and its detail carries the run's latest
 * wall-clock marks (quit asked, app exited, a restart launch, the no-resume window). The verdict is written even when
 * the harness itself fails (a `harness` step). Exits 1 unless every step passed. The `toggle`
 * step answers the app's real native terminal-stop dialog through Windows UI Automation (`e2e-native-dialog.ps1`),
 * only in the isolated app it launched, so it runs on Windows only. The `restart-resume` step starts the app itself
 * (with the app stopped: alone, or after `quit`) on a seeded restart marker, as Restart now leaves it, and runs in
 * phases, each under the same deadline.
 *
 * `--exe` runs the same steps against a packaged app (for example an extracted Portable build) instead of the built
 * sources: the exe starts in the same isolated environment, paused in main's inspector (`--inspect-brk`), which the
 * harness uses to point the app's home at the isolated one before main runs, and later to resize and quit it. The
 * header must show the packaged app's own version. The stores are seeded by this checkout's code, so the exe should be
 * built from the same revision.
 *
 * Each run first removes the isolated roots that earlier runs left behind when they were killed before their own
 * cleanup (`harness.json` names the harness that owns a root; a root whose harness is gone is stale).
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, posix, resolve, win32 } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { startFixtureServers } from './browser-fixture-server.mjs'
import { LIVE_DISABLED_PLUGIN_IDS, allowedCommand, assertContainedLaunch, capabilitiesCall, containmentSummary, dmPrefixOf, gitBashOf, isCodexProcess, liveTapSource, liveTurns, maskLine, processTree, sentFrames, tapEntries, tapLaunches } from './live-codex.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const FAKE_AGENT_CLI = join(REPO, 'src', 'main', 'agentChat', '__fixtures__', 'fakeAgentCli.mjs')
const NATIVE_DIALOG_HELPER = join(REPO, 'scripts', 'e2e-native-dialog.ps1')
const BUILT_MAIN = join(REPO, 'out', 'main', 'index.js')
const STEP_DEADLINE_MS = 10_000
const POLL_MS = 100
const SCREENSHOT_BOUND_MS = 5_000
const STDERR_TAIL_LINES = 40
/** How many of the latest wall-clock marks a failed step's detail carries. */
const MARKS_SHOWN = 20
const FOLDER_NAME = 'e2e-repo'
const FAKE_VERSION = '2.1.329'
/** What the fake's OMP persona prints for `--version` (`omp/18.16.0`), as the app stores it. */
const FAKE_OMP_VERSION = '18.16.0'
/** What the fake's Codex persona prints for `--version` (`codex-cli 0.171.0-alpha.13.2`), as the app stores it. */
const FAKE_CODEX_VERSION = '0.171.0-alpha.13.2'
/** What the fake's Antigravity persona prints for `--version`, as the app stores it: the goldens' `agentInfo` version. */
const FAKE_ANTIGRAVITY_VERSION = '1.6.7'
/** The agent kinds `--agent` takes; with `omp` only these steps run, with `codex` or `antigravity` only `ready` and that kind's own steps (see the header). */
const AGENT_KINDS = ['claude', 'omp', 'codex', 'antigravity']
const OMP_STEPS = ['ready', 'new-chat', 'quit']
/** Every turn of the fake codex replays the `turn_text` golden, whose reply is this. */
const CODEX_REPLY = 'pong'
/**
 * The containment `-c` overrides every Codex launch carries (`src/main/agentChat/codexContainment.ts`,
 * CODEX_CONTAINMENT_ARGS, which the harness test pins this copy to); scripts cannot import TypeScript.
 */
export const CODEX_CONTAINMENT_ARGS = Object.freeze([
  '-c', 'plugins.computer-use@openai-bundled.enabled=false', '-c', 'plugins.unified-computer-use@openai-bundled.enabled=false',
  '-c', 'plugins.browser@openai-bundled.enabled=false', '-c', 'plugins.chrome@openai-bundled.enabled=false',
  '-c', 'mcp_servers.node_repl.enabled=false', '-c', 'computer_use.default_app_access="deny"', '-c', 'notify=[]'
])
const EPIC_TITLE = 'E2E epic'
/** The window every chat step is captured at, and the wide one the epic's Agent stage with its open rail is. */
const WINDOW = { width: 1024, height: 768 }
const WIDE_WINDOW = { width: 1440, height: 900 }
/** Inherited variables that would redirect the app: `ELECTRON_RUN_AS_NODE=1` alone would start plain Node. */
const STRIPPED_ENV = /^(?:ELECTRON_.*|NODE_OPTIONS|DM_SESSION_TOKEN|DM_DESKTOP_PIPE|DM_BROWSER_PIPE)$/i
/**
 * The protocol (GUI) and TUI invocations, which run until the app stops them. Version, auth and arbiter runs exit by
 * themselves and the app observes that directly; Windows recycles their pids, so they are not checked.
 */
const LONG_LIVED_MODES = new Set(['claude', 'omp', 'codex', 'acp', 'tui'])
const TERMINAL_STOP_TITLE = 'Stop the terminal and switch to the GUI?'
/** The isolated roots under the system temp folder, and the file in each naming the harness pid that owns it. */
const ROOT_PREFIX = 'dm-e2e-agent-chat-'
const OWNER_FILE = 'harness.json'
/**
 * A root with no owner file is a fresh run's own until it writes one, or a live run of a harness from before owner
 * files, which lasts minutes. Only one older than any run is stale.
 */
const UNOWNED_GRACE_MS = 6 * 60 * 60_000
/** The title the fake agent names a new chat with (`fakeAgentCli.mjs`, FAKE_CHAT_TITLE); scripts cannot import it. */
const FAKE_CHAT_TITLE = 'Fake agent conversation'
/** The second fixture folder, seeded and tracked only for `polish-untrack`, which untracks it. */
const SECOND_FOLDER_NAME = 'e2e-repo-2'
/** The fake's `[markdown]` reply (`fakeAgentCli.mjs`, MARKDOWN_REPLY) and the code of its fenced block. */
const MARKDOWN_REPLY = 'Here is the **fix**:\n\n```js\nconst answer = 42\nconsole.log(answer)\n```'
const MARKDOWN_CODE = 'const answer = 42\nconsole.log(answer)'
/** The steps that start the app themselves; a step list starting with any other step gets `ready` first. */
const APP_STARTING_STEPS = ['ready', 'restart-resume']
/** The fixture image both `image-*` steps send or receive; the fake's `[image]` tool result carries the same bytes. */
const SWATCH = join(REPO, 'src', 'main', 'agentChat', '__fixtures__', 'images', 'swatch.png')
/** The confirmation the epic shows once Attach as evidence took (`ChatImages.tsx`, AttachEvidence). */
const EVIDENCE_TOAST = 'Attached the image to the epic as evidence.'

/**
 * The environment the app and its children get: `base` minus the stripped variables, with every home and config
 * directory under `root`. Keys are replaced case-insensitively, so a Windows `UserProfile` never survives beside ours.
 */
export function isolatedEnv(base, root, platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix
  const home = path.join(root, 'home')
  const isolated = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    // OMP's and Codex's own folders, should either ever run: nothing reads the person's agent folders.
    PI_CODING_AGENT_DIR: path.join(home, '.omp', 'agent'),
    CODEX_HOME: path.join(home, '.codex'),
    DARKMECHANICUS_HOME: path.join(root, 'dm-home'),
    DISABLE_AUTO_UPDATE: '1',
    FAKE_AGENT_LOG: path.join(root, 'fake-agent.jsonl'),
    // The fake then reports the session id it was started with, as Claude Code does, instead of a fixture placeholder
    // the app would store over the chat's UUID (and a terminal could then never resume); and a resumed session goes
    // on numbering its turns, so its replies never reuse an earlier turn's message ids.
    FAKE_AGENT_SESSION_FILES: '1',
    // The fake agy keeps its sessions, transcripts and MCP configuration under the isolated home, as agy does.
    FAKE_AGENT_AGY_SESSIONS: '1',
    FAKE_AGENT_CONTINUE_TURNS: '1',
    // A new chat's first message is named through the app's own `dm` line, as a real agent names it.
    FAKE_AGENT_NAME_CHATS: '1'
  }
  const replaced = new Set(Object.keys(isolated))
  const kept = Object.entries(base).filter(
    ([key, value]) => value !== undefined && !STRIPPED_ENV.test(key) && !replaced.has(key.toUpperCase())
  )
  return { ...Object.fromEntries(kept), ...isolated }
}

/**
 * The same shim text as `src/main/agentChat/__mocks__/fakeAgentShim.ts`; scripts cannot import TypeScript. Every shim
 * but `fake-claude` sets FAKE_AGENT_PERSONA, so the fake answers `--version` as OMP, Codex or Antigravity.
 */
function shimFiles(fixture, platform, kind, name = `fake-${kind}`) {
  const persona = kind === 'claude' ? '' : `process.env.FAKE_AGENT_PERSONA = '${kind}'\n`
  if (platform === 'win32') {
    return [
      { name: `${name}.cmd`, text: `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\${name}.js" %*\r\n` },
      // A bare `C:\…` specifier makes import() fail with ERR_UNSUPPORTED_ESM_URL_SCHEME, so it goes through a file URL.
      { name: `${name}.js`, text: `${persona}import(require('node:url').pathToFileURL(${JSON.stringify(fixture)}).href)\n` }
    ]
  }
  const exported = kind === 'claude' ? '' : `export FAKE_AGENT_PERSONA=${kind}\n`
  return [{ name, text: `#!/bin/sh\n${exported}exec node '${fixture.replaceAll("'", "'\\''")}' "$@"\n`, mode: 0o755 }]
}

/**
 * Writes the fake agent's `kind` shim (`fake-claude`, `fake-omp`, `fake-codex` or `fake-antigravity`) into `directory` and
 * returns the executable to register; `kind` may be `{kind, name}` to name the shim otherwise (a rehearsal's `codex`).
 */
export function writeShim(directory, fixture, platform = process.platform, kind = 'claude') {
  mkdirSync(directory, { recursive: true })
  const files = typeof kind === 'string' ? shimFiles(fixture, platform, kind) : shimFiles(fixture, platform, kind.kind, kind.name)
  for (const file of files) {
    const path = join(directory, file.name)
    writeFileSync(path, file.text)
    if (file.mode !== undefined) chmodSync(path, file.mode)
  }
  return join(directory, files[0].name)
}

/**
 * The connected agents a run seeds: always the claude fake, and the omp fake when the fixture chats use OMP or a step
 * starts a Skitarii chat beside the claude default (`omp`). `--agent codex` connects the codex fake alone, by path;
 * `--agent antigravity` the omp and antigravity fakes, the two hosts a chat moves and summons between.
 */
export function seededAgents(shims, agent, omp = agent === 'omp') {
  if (agent === 'codex') return [{ kind: 'codex', executablePath: shims.codex, version: FAKE_CODEX_VERSION }]
  const skitarii = { kind: 'omp', executablePath: shims.omp, version: FAKE_OMP_VERSION }
  if (agent === 'antigravity') return [skitarii, { kind: 'antigravity', executablePath: shims.antigravity, version: FAKE_ANTIGRAVITY_VERSION }]
  const claude = { kind: 'claude', executablePath: shims.claude, version: FAKE_VERSION }
  return omp ? [claude, skitarii] : [claude]
}

/**
 * The agents a run seeds: none for a live run, whose Codex is found through the Agents page, else `seededAgents`, each
 * replaced by the session's `agentOverrides` entry of its kind (the live desktop smoke's `omp`) when there is one.
 */
function runSeededAgents(session) {
  if (session.live !== null) return []
  return seededAgents(session.shims, session.agent, session.omp).map((agent) => session.agentOverrides?.[agent.kind] ?? agent)
}

/** The folder's seeded default agent: none for a live run until live-codex-find connects Codex and sets it. */
function runDefaultAgent(session) {
  return session.live === null ? session.agent : null
}

/** The fake agent's invocation log, one entry per launch, in launch order. */
export function fakeAgentLog(logText) {
  return logText.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => {
    const entry = JSON.parse(line)
    if (!Number.isInteger(entry.pid)) throw new Error(`Fake agent log line without a pid: ${line}`)
    return entry
  })
}

/** Pids of the long-lived (protocol and TUI) fake agent processes in a `FAKE_AGENT_LOG`. */
export function fakeAgentPids(logText) {
  return [...new Set(fakeAgentLog(logText).filter((entry) => LONG_LIVED_MODES.has(entry.mode)).map((entry) => entry.pid))]
}

/** The GUI (protocol) and terminal (TUI) launches that name `sessionId`, with the flag that names it. */
export function chatLaunches(logText, sessionId) {
  return fakeAgentLog(logText)
    .filter((entry) => LONG_LIVED_MODES.has(entry.mode) && entry.argv.includes(sessionId))
    .map((entry) => ({
      surface: entry.mode === 'tui' ? 'terminal' : 'gui', flag: entry.argv[entry.argv.indexOf(sessionId) - 1],
      pid: entry.pid, at: entry.at, grantHash: entry.grantHash
    }))
}

/** The toggle's three launches of one session: GUI `--session-id`, PTY `--resume`, GUI `--resume`; throws otherwise. */
export function assertToggleLaunches(launches) {
  const seen = launches.map((launch) => `${launch.surface} ${launch.flag}`)
  const expected = ['gui --session-id', 'terminal --resume', 'gui --resume']
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    throw new Error(`Expected the launches ${expected.join(', ')}; the log has ${seen.join(', ') || 'none'}.`)
  }
  return { gui: launches[0], terminal: launches[1], resumed: launches[2] }
}

/**
 * The confirmed handoff's order, all in epoch ms: the click on "Stop terminal and switch" comes first, then the old
 * terminal's exit and its grant's revocation, and only after both the GUI's resume launch. Throws on any inversion.
 */
export function assertHandoffOrder({ confirmedAt, terminalExitedAt, grantRevokedAt, resumedAt }) {
  for (const [name, value] of Object.entries({ confirmedAt, terminalExitedAt, grantRevokedAt, resumedAt })) {
    if (!Number.isFinite(value)) throw new Error(`The handoff has no ${name}.`)
  }
  const order = [['confirmation', confirmedAt], ['terminal exit', terminalExitedAt], ['GUI resume', resumedAt]]
  const revocation = [['confirmation', confirmedAt], ['grant revocation', grantRevokedAt], ['GUI resume', resumedAt]]
  for (const sequence of [order, revocation]) {
    for (let index = 1; index < sequence.length; index++) {
      const [before, earlier] = sequence[index - 1]
      const [after, later] = sequence[index]
      if (later < earlier) throw new Error(`The ${after} (${later}) came before the ${before} (${earlier}).`)
    }
  }
  return { confirmedAt, terminalExitedAt, grantRevokedAt, resumedAt }
}

/** A PNG's pixel size, from its IHDR chunk. */
export function pngSize(bytes) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('Not a PNG.')
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/** Signal 0 only checks: ESRCH means gone, EPERM means alive but not ours to signal. */
export function isAlive(pid, kill = process.kill.bind(process)) {
  try {
    kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code === 'EPERM') return true
    throw error
  }
}

function rootOwner(root) {
  try {
    return JSON.parse(readFileSync(join(root, OWNER_FILE), 'utf8')).pid
  } catch {
    return null
  }
}

/**
 * The isolated roots in `parent` that no running harness owns: a run killed outright (a crash, `taskkill /F`) never
 * reaches its own cleanup. A root is stale when the pid in its `harness.json` is gone, or when it has no such file
 * and is older than six hours. A reused pid keeps a root, never removes a live one. A root that disappears during the
 * sweep (its run finished and removed it) is skipped.
 */
export function staleRoots(parent, alive = isAlive, now = Date.now()) {
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(ROOT_PREFIX))
    .map((entry) => join(parent, entry.name))
    .filter((root) => {
      try {
        const owner = rootOwner(root)
        return owner === null ? now - statSync(root).mtimeMs > UNOWNED_GRACE_MS : !alive(owner)
      } catch (error) {
        if (error.code === 'ENOENT') return false
        throw error
      }
    })
}

/** Removes every stale root; one that cannot be removed (a file still held open) fails the step, named. */
export function removeStaleRoots(parent = tmpdir(), alive = isAlive) {
  const removed = []
  const kept = []
  for (const root of staleRoots(parent, alive)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    if (existsSync(root)) kept.push(root)
    else removed.push(root)
  }
  if (kept.length > 0) throw new Error(`Stale isolated roots could not be removed: ${kept.join(', ')}`)
  return { removed }
}

/** Polls `condition` until it returns a truthy value, which it returns; throws once `signal` aborts. */
export async function waitFor(condition, signal, intervalMs = POLL_MS) {
  for (;;) {
    signal.throwIfAborted()
    const value = await condition()
    if (value) return value
    await delay(intervalMs, undefined, { signal })
  }
}

const elapsed = (started) => Math.round(performance.now() - started)
const messageOf = (error) => (error instanceof Error ? error.message : String(error))

/**
 * Runs one step exactly once under its deadline: `run` gets a signal that aborts at the deadline. A step that misses
 * it, throws, or blocks past it fails with its name; `onFailure` adds what the failure leaves behind to its detail.
 */
export async function runStep(name, run, { deadlineMs = STEP_DEADLINE_MS, onFailure = async () => ({}) } = {}) {
  const started = performance.now()
  const startedAt = new Date().toISOString()
  const controller = new AbortController()
  let timer
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}: missed its ${deadlineMs} ms deadline`)), deadlineMs)
  })
  let outcome
  try {
    const detail = await Promise.race([run(controller.signal), deadline])
    const ms = elapsed(started)
    outcome = ms > deadlineMs
      ? { ok: false, ms, detail: { error: `${name}: took ${ms} ms, past its ${deadlineMs} ms deadline` } }
      : { ok: true, ms, detail: detail ?? null }
  } catch (error) {
    outcome = { ok: false, ms: elapsed(started), detail: { error: messageOf(error) } }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
  if (!outcome.ok) {
    const extra = await onFailure(name).catch((error) => ({ failureCapture: messageOf(error) }))
    outcome.detail = { ...outcome.detail, ...extra }
  }
  // Wall-clock bounds, comparable with the app's main.log, so a failure's time can be placed among the app's lines.
  return { name, ...outcome, startedAt, endedAt: new Date().toISOString() }
}

export function verdict(steps) {
  return { steps, ok: steps.length > 0 && steps.every((step) => step.ok) }
}

/** Records a wall-clock mark within a step (`session.marks`), which a failed step's detail carries. */
export function mark(session, label) {
  session.marks.push({ label, at: new Date().toISOString() })
}

export function failureScreenshotName(step) {
  return `e2e-${step.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-failed.png`
}

/** `env` with this Node's folder first on its one PATH key (whatever its case): the fake's shim runs `node`. */
export function withNodeFirst(env, nodePath = process.execPath, platform = process.platform) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'
  const separator = platform === 'win32' ? ';' : ':'
  const folder = (platform === 'win32' ? win32 : posix).dirname(nodePath)
  return { ...env, [key]: [folder, env[key]].filter(Boolean).join(separator) }
}

/**
 * The app's environment for a run of `keys` in `root` (`isolatedEnv`, this Node first on PATH). With a coord step the
 * fakes deliver their inbox at startup (`FAKE_AGENT_DELIVER_MAIL`), as the Skitarii extension delivers mail; other
 * runs never make that `dm` call. A model or codex step has the fakes log what they receive to `FAKE_AGENT_CONTROL_LOG`.
 * A live rehearsal (`rehearse`) keeps the isolated CODEX_HOME and puts the fake as `codex` first on PATH, where Find
 * looks before the Codex Desktop app.
 */
export function sessionEnv(base, root, keys, rehearse = false) {
  const env = withNodeFirst(isolatedEnv(base, root))
  if (keys.some((key) => STEPS[key].coord || STEPS[key].mail)) env.FAKE_AGENT_DELIVER_MAIL = '1'
  // The fake agy then records peer mail only as it exits, so a restart falls between the send and its receipt.
  if (keys.some((key) => STEPS[key].mail)) env.FAKE_AGENT_LATE_MAIL = '1'
  if (keys.some((key) => STEPS[key].model)) {
    Object.assign(env, {
      FAKE_AGENT_OMP_START_MODEL: MODEL_START.model, FAKE_AGENT_OMP_START_THINKING: MODEL_START.thinking,
      FAKE_AGENT_CONTROL_LOG: join(root, 'fake-controls.jsonl'), FAKE_AGENT_SLOW_MS: String(MODEL_SLOW_MS)
    })
  }
  // The fake codex logs every frame it receives: the thread opens, each turn/start's model and effort, the answers to
  // its approvals and questions, and the turn/interrupt and turn/steer requests with the turn then running.
  // The fake Antigravity logs its frames the same way: session/new, resume, prompt, set_model, set_mode and cancel.
  if (keys.some((key) => (STEPS[key].codex && !STEPS[key].live) || STEPS[key].antigravity)) env.FAKE_AGENT_CONTROL_LOG = join(root, 'fake-controls.jsonl')
  if (keys.some((key) => STEPS[key].antigravity)) env.FAKE_AGENT_PROMPT_LOG = join(root, 'fake-prompts.jsonl')
  // The live run's Codex signs in as the person's own (DM-1104): their CODEX_HOME reaches the app, and from it only the
  // Codex child, which is the only agent connected. Nothing here reads it. A rehearsal runs the fake there instead.
  if (keys.some((key) => STEPS[key].live)) Object.assign(env, rehearse ? rehearsalEnv(env, root) : { CODEX_HOME: liveCodexHome(base) })
  return keys.some((key) => STEPS[key].desktop) ? desktopTemp(env, root) : env
}

/**
 * A run's state. With a browser step `browser` holds the fixture servers and what the browser steps share; a Skitarii
 * browser step connects the omp fake as well (`omp`).
 */
function createSession(out, exe, agent = 'claude', { keys = [], rehearse = false } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), ROOT_PREFIX)))
  writeFileSync(join(root, OWNER_FILE), JSON.stringify({ pid: process.pid }))
  const env = sessionEnv(process.env, root, keys, rehearse)
  const browser = keys.some((key) => STEPS[key].browser)
  return {
    out, root, exe, agent, env, omp: agent === 'omp' || keys.some((key) => STEPS[key].browser && STEPS[key].skitarii),
    userData: join(root, 'user-data'), folder: join(root, FOLDER_NAME), wrapper: join(root, 'app.cjs'),
    second: ['polish-untrack', 'desktop-untrack'].some((key) => keys.includes(key)) ? join(root, SECOND_FOLDER_NAME) : null,
    source: keys.some((key) => STEPS[key].repair) ? join(root, SOURCE_FOLDER_NAME) : null, sourceCheckout: null, repair: null,
    shims: null, child: null, exited: null, port: null, inspectorPort: null, page: null, main: null, version: null,
    stdout: '', stderr: '', lastProbe: null, fakePids: [], marks: [], dialogs: null, epicId: null, folderPath: null, chat: null,
    store: null, restart: null, console: [], coord: null, model: null, antics: null, browser: browser ? { servers: null } : null,
    live: keys.some((key) => STEPS[key].live) ? liveSession(root, rehearse) : null, desktop: desktopSession(keys),
    seams: antigravitySeams(root, keys)
  }
}

/** An antigravity run's dialog and clock seams (`installSeams`); null for any other run, and for its desktop step, which answers the real native dialog. */
function antigravitySeams(root, keys) {
  if (!keys.some((key) => STEPS[key].antigravity && !STEPS[key].desktop)) return null
  return { log: join(root, 'dialogs.jsonl'), plans: join(root, 'dialog-plans.jsonl'), waitMs: keys.includes('antigravity-wait') ? SHORT_WAIT_MS : null }
}

/** What the desktop steps share: the fixture window, the desktop chat, the owner while control is on, the second instance. */
function desktopSession(keys) {
  if (!keys.some((key) => STEPS[key].desktop)) return null
  return { fixture: null, chat: null, owner: null, confirmations: 0, secondInstance: null, startedAt: Date.now() }
}

function git(session, folder, args) {
  const result = spawnSync('git', args, { cwd: folder, env: session.env, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`git ${args.at(-1)} failed: ${result.stderr || result.error}`)
}

function seedRepository(session, folder) {
  mkdirSync(folder)
  git(session, folder, ['init', '-q'])
  writeFileSync(join(folder, 'README.md'), '# e2e fixture\n')
  commitSeed(session, folder, ['README.md'])
}

/** Adds `files` (relative to `folder`) and commits them as the run's seed. */
function commitSeed(session, folder, files) {
  git(session, folder, ['add', ...files])
  git(session, folder, ['-c', 'user.name=DM e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Seed'])
}

/** The folders a run seeds as Git repositories: the fixture folder, and the second one when `polish-untrack` runs. */
function fixtureFolders(session) {
  return session.second === null ? [session.folder] : [session.folder, session.second]
}

/**
 * The fakes are built-in agents (`seededAgents`): a custom agent is terminal-only and its sign-in is never checked. The
 * folder is set up in database mode (its records live under the isolated Dark Mechanicus home, so the Git tree stays
 * clean) with one saved epic, whose id the seed prints, and its default agent is the kind `--agent` selects. A second
 * folder (`polish-untrack`) is set up and tracked the same way, without an epic.
 * Notifications are on while the window is focused, as an unattended run's window is.
 */
export const SEED_SOURCE = `
import { writeFileSync } from 'node:fs'
import { openWorkspace } from './src/core/workspace'
import { openAppDatabase } from './src/main/desktop/appDatabase'
import { createAgentRegistry } from './src/main/desktop/agentRegistry'
import { createAppSettings } from './src/main/desktop/appSettings'
import { createFolderAgentDefaults } from './src/main/desktop/folderAgentDefaults'
import { createFolderRegistry } from './src/main/desktop/folderRegistry'
import { DEFAULT_NOTIFICATION_SETTINGS } from './src/shared/desktop/notificationSettings'
const seed = JSON.parse(process.argv[2])
async function main() {
  const workspace = openWorkspace({ repoRoot: seed.folder, homeDir: seed.dmHome, role: 'desktop', transport: 'desktop', label: 'e2e seed' })
  let epicId
  try {
    await workspace.initializeRepository({ name: 'E2E fixture', keyPrefix: 'DM', mode: 'db' })
    const epic = await workspace.createEpic({ title: seed.epicTitle, successCriteria: ['GUI agent chats work end to end'] })
    const draft = await workspace.updatePlanDraft({ epicId: epic.id, ops: [
      { op: 'add_ticket', ref: 'one', sprint: '1', ticket: { title: 'Add retry banner' } },
      { op: 'add_ticket', ref: 'two', sprint: '1', ticket: { title: 'Fix lint' } }
    ] })
    const saved = await workspace.savePlan({ epicId: epic.id, expectedDraftRevision: draft.draftRevision })
    if (saved.status !== 'saved') throw new Error('The seeded plan was not saved: ' + saved.status)
    epicId = epic.id
  } finally {
    workspace.close()
  }
  if (seed.second !== null) {
    const second = openWorkspace({ repoRoot: seed.second, homeDir: seed.dmHome, role: 'desktop', transport: 'desktop', label: 'e2e seed' })
    try {
      await second.initializeRepository({ name: 'E2E second fixture', keyPrefix: 'DM', mode: 'db' })
    } finally {
      second.close()
    }
  }
  let target = null
  if (seed.source !== null) {
    const source = openWorkspace({ repoRoot: seed.source.path, homeDir: seed.dmHome, role: 'desktop', transport: 'desktop', label: 'e2e seed' })
    try {
      const project = await source.initializeRepository({ name: seed.source.name, keyPrefix: 'DM', mode: 'db' })
      target = { kind: 'darkmechanicus_source', projectId: project.projectId, projectName: project.name }
    } finally {
      source.close()
    }
  }
  const folders = createFolderRegistry({ file: seed.folders, homeDir: seed.home, dmHome: seed.dmHome })
  const paths = [seed.folder, ...(seed.second === null ? [] : [seed.second]), ...(seed.source === null ? [] : [seed.source.path])]
  const tracked = paths.map((path) => folders.track(path).folder)
  // The association the source checkout chooser writes (sourceCheckout.ts), at the tracked canonical path.
  if (target !== null) {
    const local = { path: tracked.at(-1).path, associatedAt: new Date().toISOString() }
    writeFileSync(seed.source.association, JSON.stringify({ version: 1, checkout: { target, local } }, null, 2) + '\\n')
  }
  const db = openAppDatabase(seed.userData)
  try {
    const registry = createAgentRegistry({ db })
    for (const agent of seed.agents) registry.upsert({ ...agent, connectedVia: 'found' })
    for (const folder of tracked) createFolderAgentDefaults({ db }).set(folder.path, seed.defaultAgent)
    await createAppSettings({ db, confirm: async () => false, logger: console })
      .setNotifications({ ...DEFAULT_NOTIFICATION_SETTINGS, whenFocused: 'notify' })
  } finally {
    db.close()
  }
  process.stdout.write(JSON.stringify({ epicId, source: target === null ? null : { ...target, path: tracked.at(-1).path } }))
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
`

function seedStores(session) {
  const bundle = join(session.root, 'seed.cjs')
  buildSync({
    absWorkingDir: REPO, stdin: { resolveDir: REPO, contents: SEED_SOURCE, loader: 'ts' }, outfile: bundle,
    bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'warning'
  })
  const seed = {
    userData: session.userData, agents: runSeededAgents(session), defaultAgent: runDefaultAgent(session),
    folders: join(session.userData, 'folders.json'), home: session.env.HOME, dmHome: session.env.DARKMECHANICUS_HOME,
    folder: session.folder, second: session.second, epicTitle: EPIC_TITLE,
    source: session.source === null ? null : { path: session.source, name: SOURCE_PROJECT_NAME, association: join(session.userData, 'source-checkout.json') }
  }
  const result = spawnSync(process.execPath, [bundle, JSON.stringify(seed)], { env: session.env, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`Seeding the app stores failed: ${result.stderr || result.error}`)
  const seeded = JSON.parse(result.stdout)
  session.epicId = seeded.epicId
  session.sourceCheckout = seeded.source
}

/** The title of every desktop-control overlay window (`overlayWindows.ts`, overlayWindowOptions); scripts cannot import TypeScript. */
const OVERLAY_TITLE = 'Dark Mechanicus desktop control'
/** Main's expression for the app window: the first window that is not an overlay window (they have no other title). */
const APP_WINDOW = `BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle?.() !== ${JSON.stringify(OVERLAY_TITLE)})`

/**
 * The Electron entry the harness launches: the app's own `home` path is the isolated one (Electron reads the real
 * profile otherwise), its version is the package's (an unpackaged entry file otherwise reports Electron's own), a
 * `quit` message asks for a normal quit, with the app's process disposal, on every platform, a `resize` message
 * sets the app window's content size, `minimize` and `restore` minimize the app window and restore it (the
 * `antics-hidden` step), and a `move` message moves it (to x, y in DIPs: below the always-on-top desktop fixture, for a
 * desktop step's click on the app). A harness that goes away (crash, kill) closes the IPC channel: the app then quits
 * the same way, so it never outlives the run. The app window is the first window that is not a desktop-control
 * overlay window (`APP_WINDOW`): while control is on, an overlay window may be listed first.
 *
 * Windows' native occlusion tracking is off. An unattended run's window is often covered by other windows. Chromium
 * then marks its page hidden and does not lay out a larger content size until the window is shown again: the
 * `epic-agent` step's grow to 1440x900 then never reached the page within its deadline, while shrinking still did.
 *
 * On macOS the process ends at Electron's `quit` event (`endAtQuit`): on macOS 27.2 a bare Electron 42.11.18 app that
 * opened a window hangs in native teardown after that event, when the app's own disposal has already finished.
 */
export function wrapperSource({ repo, main, home, version, prelude = [], platform = process.platform, forcedEnds = '' }) {
  return [
    `const { app, BrowserWindow } = require('electron')`,
    `app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')`,
    `app.setAppPath(${JSON.stringify(repo)})`,
    `app.setPath('home', ${JSON.stringify(home)})`,
    `app.setVersion(${JSON.stringify(version)})`,
    `process.on('disconnect', () => app.quit())`,
    `process.on('message', (message) => {`,
    `  const window = ${APP_WINDOW}`,
    `  if (message === 'quit') app.quit()`,
    `  if (message?.type === 'resize') {`,
    `    if (window?.isMaximized()) window.unmaximize()`,
    `    window?.setContentSize(message.width, message.height)`,
    `  }`,
    `  if (message === 'minimize') window?.minimize()`,
    `  if (message === 'restore') window?.restore()`,
    `  if (message?.type === 'move') window?.setPosition(message.x, message.y)`,
    `})`,
    // A live run's tap (`live-codex.mjs`) wraps child_process.spawn before main loads.
    ...prelude,
    `require(${JSON.stringify(main)})`,
    // Registered after main's own listeners, so they all ran. An app that never gets to `quit` is not ended here.
    ...(platform === 'darwin' ? [
      leftoverProcesses.toString(), endAtQuit.toString(),
      `endAtQuit({ app, process, run: require('node:child_process').spawnSync, fs: require('node:fs') }, ${JSON.stringify({ file: forcedEnds, fixture: FAKE_AGENT_CLI, bridge: join(dirname(main), 'chatBridge.js') })})`
    ] : []),
    ''
  ].join('\n')
}

/**
 * The run's processes still alive in a `ps -axo pid=,ppid=,stat=,command=` table, Electron's own helpers and zombies left
 * out: every descendant of the app `pid`, and, had its parent died, any logged fake (`fakePids`) or chat bridge.
 * Runs in the app (`endAtQuit`), so it uses only its parameters.
 */
export function leftoverProcesses(table, { pid, fakePids, fixture, bridge }) {
  const rows = table.split('\n').map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map((row) => ({ pid: Number(row[1]), ppid: Number(row[2]), stat: row[3], command: row[4] }))
  const tree = new Set([pid])
  for (let size = 0; size !== tree.size;) {
    size = tree.size
    for (const row of rows) if (tree.has(row.ppid)) tree.add(row.pid)
  }
  const ours = (row) => tree.has(row.pid) || (row.command.includes(fixture) && fakePids.includes(row.pid)) || row.command.includes(bridge)
  const ignored = (row) => row.pid === pid || row.stat.startsWith('Z') || row.command === '(node)' || row.command.includes('Electron Helper') || row.command.startsWith('/bin/ps ')
  return rows.filter((row) => ours(row) && !ignored(row)).map((row) => ({ pid: row.pid, ppid: row.ppid, command: row.command.slice(0, 300) }))
}

/**
 * Main side, macOS only: once Electron's `quit` event fired, lists the run's processes still alive, records the forced
 * end in `file` (one JSON line) and only then ends the process with Electron's exit code. `quit` fails on a leftover.
 */
export function endAtQuit({ app, process: main, run, fs }, { file, fixture, bridge }) {
  app.on('quit', (_event, code) => {
    const record = { forced: true, reason: 'ended by the e2e wrapper after Electron\'s quit event (macOS native teardown hang)', pid: main.pid, code, at: new Date().toISOString() }
    try {
      const log = main.env.FAKE_AGENT_LOG
      const fakePids = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).pid) : []
      const listed = run('/bin/ps', ['-axo', 'pid=,ppid=,stat=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      if (listed.status !== 0) throw new Error(`ps failed: ${listed.stderr || listed.error}`)
      record.leftovers = leftoverProcesses(listed.stdout, { pid: main.pid, fakePids, fixture, bridge })
    } catch (error) {
      record.error = String(error)
    }
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`)
    main.reallyExit(code)
  })
}

/** What the human wait's ten minutes last in a run with `antigravity-wait`. */
const SHORT_WAIT_MS = 3_000

/**
 * Main side of an antigravity run, before the app loads. A native message box cannot be clicked on macOS without
 * accessibility rights, so `dialog.showMessageBox` answers the button the harness planned for the box's title (a line of
 * the file `plans`, read as the box opens, so a plan written before the click is always seen) and Cancel for any other;
 * every box is logged whole in `log`, which also tells how many of a title's plans are used, across an app restart too.
 * With `waitMs`, a ten-minute timer (`humanWait.ts`, TEN_MINUTES) fires after that long instead.
 */
export function installSeams({ dialog, fs, globals }, { log, plans, waitMs }) {
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
  dialog.showMessageBox = async (...args) => {
    const { title, message, detail, buttons, cancelId = 0 } = args.at(-1)
    const used = read(log).filter((box) => box.title === title && box.planned).length
    const button = read(plans).filter((answer) => answer.title === title)[used]?.button
    const response = button === undefined ? cancelId : buttons.indexOf(button)
    fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), title, message, detail, buttons, planned: button !== undefined, answer: buttons[response] ?? null })}\n`)
    if (response < 0) throw new Error(`The box "${title}" has no button "${button}".`)
    return { response, checkboxChecked: false }
  }
  if (waitMs === null) return
  const { setTimeout: real } = globals
  globals.setTimeout = Object.assign((callback, ms, ...rest) => real(callback, ms === 600_000 ? waitMs : ms, ...rest), real)
}

/** `installSeams` as a wrapper line; the leading semicolon keeps it apart from the unterminated line before it. */
export function seamSource(options) {
  return `;(${installSeams.toString()})({ dialog: require('electron').dialog, fs: require('node:fs'), globals: globalThis }, ${JSON.stringify(options)})`
}

/** The message boxes the app showed, in order (`installSeams`). */
function shownDialogs(session) {
  return existsSync(session.seams.log) ? readFileSync(session.seams.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}

/** Plans `button` for the next message box titled `title`, runs `act`, and answers the box once it showed. */
async function answeringDialog(session, signal, { title, button }, act) {
  const before = shownDialogs(session).length
  appendFileSync(session.seams.plans, `${JSON.stringify({ title, button })}\n`)
  await act()
  const shown = await waitFor(() => shownDialogs(session)[before], signal)
  if (shown.title !== title || shown.answer !== button) throw new Error(`Expected "${title}" answered "${button}": ${JSON.stringify(shown)}`)
  return shown
}

/** The wrapper's forced ends of this run, in order; none when every app process exited by itself. */
function forcedEnds(session) {
  const file = forcedEndsFile(session)
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}

/** How long the run's Electron helpers get to follow their app before they are ended. */
const HELPER_EXIT_MS = 1_000

/** The Electron helpers in a `ps` table (`leftoverProcesses`) that serve the app profile `userData`: `{pid, type}`. */
export function runHelpers(table, userData) {
  return table.split('\n').filter((line) => line.includes('Electron Helper') && line.includes(`--user-data-dir=${userData} `))
    .map((line) => ({ pid: Number(line.trim().split(/\s+/)[0]), type: line.match(/--type=(\S+)/)?.[1] ?? null }))
}

/** Every process on this Mac as a `ps` table (`leftoverProcesses`). */
function psTable() {
  const listed = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,stat=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (listed.status !== 0) throw new Error(`ps failed: ${listed.stderr || listed.error}`)
  return listed.stdout
}

/** Kills `pid` and tells whether the signal was sent: false when the process had already exited. */
export function killIfRunning(pid, kill = (target, signal) => process.kill(target, signal)) {
  try {
    kill(pid, 'SIGKILL')
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}

/**
 * macOS, once the app is gone: a helper may outlive it, spinning, and holds the app's output pipes, so this harness could
 * never exit. Each of this run's own still there after `HELPER_EXIT_MS` is ended by its pid and recorded as a forced end.
 */
async function endHelpers(session) {
  if (process.platform !== 'darwin') return
  const helpers = () => runHelpers(psTable(), session.userData)
  for (const until = Date.now() + HELPER_EXIT_MS; helpers().length > 0 && Date.now() < until;) await delay(POLL_MS)
  for (const { pid, type } of helpers()) {
    if (!killIfRunning(pid)) continue
    appendFileSync(forcedEndsFile(session), `${JSON.stringify({ forced: true, reason: `an Electron helper (${type}) outlived its app`, pid, at: new Date().toISOString() })}\n`)
  }
}

const forcedEndsFile = (session) => join(session.root, 'forced-ends.jsonl')

/**
 * The UI Automation helper (`e2e-native-dialog.ps1`), started once so each dialog answer costs no PowerShell start.
 * `request` sends one JSON request and resolves with its answer; requests are answered in order. A kill watch also
 * writes one armed line before its answer, which goes to the request's `onArmed`.
 */
function startDialogHelper(session) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NATIVE_DIALOG_HELPER]
  const child = spawn('powershell.exe', args, { env: session.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const waiting = []
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  // A helper that died leaves a closed pipe: the write fails (EPIPE) and the waiting request is rejected on exit.
  child.stdin.on('error', (error) => { stderr += `\nstdin: ${error.message}` })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const onArmed = waiting[0]?.onArmed
    const parsed = onArmed ? JSON.parse(line) : null
    if (parsed !== null && 'armed' in parsed) {
      waiting[0].onArmed = null
      onArmed(parsed)
      return
    }
    waiting.shift()?.resolve(line)
  })
  child.once('exit', (code) => {
    for (const entry of waiting.splice(0)) entry.reject(new Error(`The dialog helper exited (code ${code}): ${stderr.trim()}`))
  })
  const next = (onArmed = null) => new Promise((resolveLine, reject) => waiting.push({ resolve: resolveLine, reject, onArmed }))
  const ready = next()
  // A helper that dies before any step asks is reported by the step that asks; it must not end the harness.
  ready.catch(() => {})
  session.dialogs = {
    child,
    async request(body, onArmed = null) {
      await ready
      const line = next(onArmed)
      child.stdin.write(`${JSON.stringify(body)}\n`)
      const answer = JSON.parse(await line)
      if (!answer.ok) throw new Error(`Dialog helper ${body.op}: ${answer.error}`)
      return answer
    }
  }
}

function stopDialogHelper(session) {
  if (session.dialogs === null) return
  session.dialogs.child.stdin.end()
  if (session.dialogs.child.exitCode === null) session.dialogs.child.kill()
  session.dialogs = null
}

/** The built sources' Electron entry (`wrapperSource`), with a live run's tap; a live run never runs a packaged exe. */
function writeWrapper(session) {
  if (session.live !== null && session.exe !== null) throw new Error('The live-codex steps run on the built sources (the tap is the wrapper\'s), not --exe.')
  if (session.exe !== null && session.seams !== null) throw new Error('The antigravity steps run on the built sources (their dialog and clock seams are the wrapper\'s), not --exe.')
  if (session.exe !== null) return
  const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  session.version = version
  const prelude = session.live !== null ? liveTapSource({ log: session.live.tapLog, ...session.live.mask, rehearse: session.live.rehearse })
    : session.seams === null ? [] : [seamSource(session.seams)]
  writeFileSync(session.wrapper, wrapperSource({ repo: REPO, main: BUILT_MAIN, home: session.env.HOME, version, prelude, forcedEnds: forcedEndsFile(session) }))
}

async function setup(session) {
  if (session.exe === null && !existsSync(BUILT_MAIN)) throw new Error('out/main/index.js is missing: run `npm run build` first.')
  if (session.exe !== null && !existsSync(session.exe)) throw new Error(`The packaged app ${session.exe} does not exist.`)
  const { env } = session
  for (const directory of [env.APPDATA, env.LOCALAPPDATA, env.CLAUDE_CONFIG_DIR, env.DARKMECHANICUS_HOME, session.userData, ...(session.desktop === null ? [] : [env.TEMP])]) {
    mkdirSync(directory, { recursive: true })
  }
  seedFixtures(session)
  writeWrapper(session)
  if (process.platform === 'win32') startDialogHelper(session)
  const browser = await setupBrowser(session)
  return {
    shims: session.shims, agent: session.agent, folder: session.folder, second: session.second, userData: session.userData, epicId: session.epicId, home: session.env.HOME,
    sourceCheckout: session.sourceCheckout,
    app: session.exe ?? BUILT_MAIN, ...browser
  }
}

/** The shims, the Git folders (the fixture folders, and the source checkout for `repair-restart`) and the app stores. */
function seedFixtures(session) {
  const shimDirectory = join(session.root, 'shim')
  session.shims = Object.fromEntries(AGENT_KINDS.map((kind) => [kind, writeShim(shimDirectory, FAKE_AGENT_CLI, process.platform, kind)]))
  // A live rehearsal's fake, as `codex` on PATH for Find (`rehearsalEnv`).
  if (session.live?.rehearse) writeShim(join(session.root, REHEARSAL_BIN), FAKE_AGENT_CLI, process.platform, { kind: 'codex', name: 'codex' })
  for (const folder of fixtureFolders(session)) seedRepository(session, folder)
  if (session.source !== null) seedSourceCheckout(session)
  seedStores(session)
}

async function freePort() {
  const server = createServer()
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  await new Promise((resolveClose) => server.close(resolveClose))
  return port
}

/** Starts the app: the built sources through the wrapper, or the packaged exe paused in main's inspector. */
async function launch(session, signal) {
  session.port = await freePort()
  const chromium = [`--remote-debugging-port=${session.port}`, `--user-data-dir=${session.userData}`]
  if (session.exe === null) {
    session.child = spawn(require('electron'), [session.wrapper, ...chromium], { cwd: REPO, env: session.env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  } else {
    let inspector = await freePort()
    while (inspector === session.port) inspector = await freePort()
    // The occlusion switch is the wrapper's (see `wrapperSource`), here on the command line.
    const args = [`--inspect-brk=127.0.0.1:${inspector}`, '--disable-features=CalculateNativeWinOcclusion', ...chromium]
    session.child = spawn(session.exe, args, { cwd: session.root, env: session.env, stdio: ['ignore', 'pipe', 'pipe'] })
    session.inspectorPort = inspector
  }
  const { child } = session
  child.stdout.on('data', (chunk) => { session.stdout += chunk })
  child.stderr.on('data', (chunk) => { session.stderr += chunk })
  if (session.live !== null) listenForRpc(session)
  session.exited = new Promise((resolveExit) => child.once('exit', (code, signal) => resolveExit({ code, signal })))
  if (session.exe !== null) await startPackagedMain(session, signal)
}

const isRunning = (child) => child !== null && child.exitCode === null && child.signalCode === null

/** The app processes the harness killed itself: they can no longer be asked to quit. */
const forceKilled = new WeakSet()

/**
 * Sends `message` to the built app's wrapper over its IPC channel. A closed channel rejects (rather than emitting an
 * unhandled 'error' on the child, which would end the harness before it writes its verdict), as does a failed send.
 */
export function sendToChild(child, message) {
  if (!child.connected) return Promise.reject(new Error(`The app's IPC channel is closed; could not send ${JSON.stringify(message)}.`))
  return new Promise((resolveSend, rejectSend) => {
    child.send(message, (error) => (error ? rejectSend(error) : resolveSend()))
  })
}

/**
 * Whether the harness can still ask the app to quit: always for the packaged app (through its inspector), and for the
 * built sources only over a connected IPC channel to a child the harness has not force-killed.
 */
export function canAskToQuit(child, exe, killed = forceKilled) {
  if (child === null || exe !== null) return true
  return child.connected && !killed.has(child)
}

function assertRunning(session) {
  if (!isRunning(session.child)) throw new Error(`The app exited (code ${session.child.exitCode}) before it was ready.`)
}

/**
 * One DevTools protocol connection (the renderer page, or main's Node inspector): `call` sends a command and resolves
 * with its result; every event goes to `onEvent`.
 */
async function connect(url, onEvent = () => {}) {
  const socket = new WebSocket(url)
  await new Promise((resolveOpen, reject) => {
    socket.onopen = resolveOpen
    socket.onerror = () => reject(new Error(`The DevTools socket ${url} did not open.`))
  })
  const pending = new Map()
  let nextId = 0
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    const entry = pending.get(message.id)
    if (entry === undefined) return onEvent(message)
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(`CDP ${message.error.message}`))
    else entry.resolve(message.result)
  }
  const call = (method, params = {}) => new Promise((resolveCall, reject) => {
    const id = ++nextId
    pending.set(id, { resolve: resolveCall, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  return { socket, call }
}

function cdp(session, method, params = {}) {
  return session.page.call(method, params)
}

async function evaluateOn(connection, expression, params = {}) {
  const result = await connection.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...params })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

function evaluate(session, expression) {
  return evaluateOn(session.page, expression)
}

/**
 * Runs `expression` in the packaged app's main process, where the inspector's command-line `require` loads `electron`.
 * Never `awaitPromise`: while main is paused on its first line no microtask runs, and an awaited evaluation never answers.
 */
function evaluateMain(session, expression) {
  const wrapped = `(() => { const { app, BrowserWindow } = require('electron'); return ${expression} })()`
  return evaluateOn(session.main, wrapped, { includeCommandLineAPI: true, awaitPromise: false })
}

/** The first target a DevTools endpoint lists that `match` accepts, once it lists one. */
async function devtoolsTarget(session, port, signal, match) {
  assertRunning(session)
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal }).then((response) => response.json(), () => [])
  return targets.find(match)
}

async function attach(session, signal) {
  const target = await waitFor(() => devtoolsTarget(session, session.port, signal, (entry) => entry.type === 'page' && entry.url.includes('/renderer/index.html')), signal)
  session.page = await connect(target.webSocketDebuggerUrl, (message) => {
    const text = consoleText(message)
    if (text !== null) session.console.push(text)
  })
  // The renderer's console and browser log (a Content-Security-Policy refusal is a log entry), from the page's start.
  await cdp(session, 'Log.enable')
  await cdp(session, 'Runtime.enable')
  // The steps judge a running Antics stage whatever the host's own Windows setting: a host with animations off would
  // pause it (reduced motion). The harness emulates; it never changes the person's settings.
  await cdp(session, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
}

/**
 * Under `--inspect-brk` a worker thread inherits the break and waits for a debugger before its first line. node-pty
 * starts its ConPTY output worker and then blocks main until that worker reads, so a terminal would deadlock the app.
 * Worker threads the app starts get an explicit empty `execArgv` (Electron's main has none of its own), which drops
 * the inherited break; a worker given its own `execArgv` keeps it.
 */
const UNPAUSED_WORKERS = `(() => {
  const threads = require('node:worker_threads')
  const { Worker } = threads
  threads.Worker = class extends Worker { constructor(file, options) { super(file, { execArgv: [], ...options }) } }
  return true
})()`

/**
 * The packaged app's main, paused on its first line by `--inspect-brk`: its home becomes the isolated one (Electron
 * reads the real profile otherwise; the wrapper does the same for the built sources), its worker threads start
 * unpaused, it quits once this harness is gone (as the wrapper's IPC disconnect does), and then it runs.
 */
async function startPackagedMain(session, signal) {
  const target = await waitFor(() => devtoolsTarget(session, session.inspectorPort, signal, () => true), signal)
  let paused
  const firstPause = new Promise((resolvePause) => { paused = resolvePause })
  session.main = await connect(target.webSocketDebuggerUrl, (event) => { if (event.method === 'Debugger.paused') paused() })
  await session.main.call('Runtime.enable')
  await session.main.call('Debugger.enable')
  await session.main.call('Runtime.runIfWaitingForDebugger')
  await Promise.race([firstPause, new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))])
  await evaluateMain(session, `(app.setPath('home', ${JSON.stringify(session.env.HOME)}), true)`)
  await evaluateMain(session, UNPAUSED_WORKERS)
  await evaluateMain(session, `(setInterval(() => { try { process.kill(${process.pid}, 0) } catch { app.quit() } }, 1000).unref(), true)`)
  session.version = await evaluateMain(session, 'app.getVersion()')
  await session.main.call('Debugger.resume')
  await session.main.call('Debugger.disable')
}

/** The packaged app's main-process command for each named message `tellApp` sends (a resize or a move is an object). */
const MAIN_COMMANDS = {
  quit: 'app.quit()',
  minimize: `${APP_WINDOW}?.minimize()`,
  restore: `${APP_WINDOW}?.restore()`
}

/** Asks the app to resize, minimize, restore or move its window, or to quit: over the wrapper's IPC, or in the packaged app's main. */
function tellApp(session, message) {
  if (session.exe === null) {
    return sendToChild(session.child, message)
  }
  const command = typeof message === 'string'
    ? MAIN_COMMANDS[message]
    : message.type === 'move'
      ? `${APP_WINDOW}?.setPosition(${message.x}, ${message.y})`
      : `(() => { const window = ${APP_WINDOW}; if (window?.isMaximized()) window.unmaximize(); window?.setContentSize(${message.width}, ${message.height}) })()`
  return evaluateMain(session, `(${command}, true)`)
}

/**
 * Ready: the renderer is mounted and lists each seeded agent with its shim and the folder, and each fake signs in
 * through its shim (Claude's `auth status`, OMP's `usage --json`). `agent` is the one the fixture chats use.
 */
function readyProbe(seeded, selected) {
  return `(async () => {
    if (typeof window.dm !== 'object' || !document.getElementById('root')?.firstElementChild) return { ready: false, reason: 'renderer not mounted' }
    try {
      const agents = await window.dm.listAgents()
      const auths = {}
      for (const seeded of ${JSON.stringify(seeded)}) {
        const agent = agents.find((entry) => entry.id === seeded.kind)
        if (agent?.executablePath !== seeded.executablePath) return { ready: false, reason: 'seeded ' + seeded.kind + ' agent not listed', agent: agent ?? null }
        const auth = await window.dm.agentStatus(seeded.kind)
        if (auth.state !== 'signed_in') return { ready: false, reason: 'fake ' + seeded.kind + ' not signed in', auth }
        auths[seeded.kind] = auth.state
      }
      const folder = (await window.dm.listFolders()).find((entry) => entry.name === ${JSON.stringify(FOLDER_NAME)})
      if (!folder?.available || !folder.initialized) return { ready: false, reason: 'seeded folder not tracked and set up' }
      const defaultAgent = await window.dm.folderDefaultAgent(folder.path)
      if (defaultAgent !== ${JSON.stringify(selected)}) return { ready: false, reason: 'folder default agent is ' + defaultAgent }
      const agent = agents.find((entry) => entry.id === ${JSON.stringify(selected)})
      return {
        ready: true, agent: agent === undefined ? null : { id: agent.id, kind: agent.kind, version: agent.version, connectedVia: agent.connectedVia },
        agents: agents.map((entry) => ({ id: entry.id, kind: entry.kind, executablePath: entry.executablePath })),
        folder: { name: folder.name, path: folder.path, storageMode: folder.storageMode }, defaultAgent, auth: auths
      }
    } catch (error) {
      return { ready: false, reason: String(error) }
    }
  })()`
}

function readLog(session) {
  const log = session.env.FAKE_AGENT_LOG
  return existsSync(log) ? readFileSync(log, 'utf8') : ''
}

function fakeInvocations(session) {
  return fakeAgentLog(readLog(session)).map(({ mode, pid, argv }) => ({ mode, pid, argv }))
}

/**
 * Page-side helpers, installed once after the app is ready. A reload would drop them, so their presence later proves
 * the page was not reloaded. `events` records each agent chat push's shape (never its text).
 */
function installHelpers(_h) {
  const events = []
  window.dm.agentChat.onEvent((event) => {
    events.push({ type: event.type, chatId: event.chatId, kind: event.kind ?? event.item?.kind ?? null })
  })
  window.__e2e = {
    events,
    setValue(element, value) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value)
      element.dispatchEvent(new Event('input', { bubbles: true }))
    },
    button(root, label) {
      return root ? [...root.querySelectorAll('button')].find((button) => button.textContent.trim() === label) ?? null : null
    },
    rect(element) {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect()
      return { left, top, right, bottom, width, height }
    },
    /** The newest Bash card in `root` whose summary starts with `prefix`, in pill state `state`; opens folded work while there is none. */
    toolCard(root, prefix, state) {
      const cards = root ? [...root.querySelectorAll('.chat-transcript li.chat-tool[aria-label="Tool call: Bash"]')] : []
      const card = cards.findLast((entry) => (entry.querySelector('.chat-tool-summary')?.textContent ?? '').startsWith(prefix) &&
        entry.querySelector('[data-state]')?.getAttribute('data-state') === state)
      if (!card) [...(root?.querySelectorAll('.chat-work-toggle[aria-expanded="false"]') ?? [])].at(-1)?.click()
      return card ?? null
    },
    /** The GUI chat's section, found by its composer; null while it is not shown. */
    chatSection(chatId) {
      return document.getElementById(`agent-message-${chatId}`)?.closest('section.agent-chat') ?? null
    },
    /** The top-level bubbles of a chat transcript: who wrote each and its text. */
    messages(root) {
      const articles = root ? [...root.querySelectorAll('.chat-transcript > ol.chat-rows > li.chat-msg > article')] : []
      return articles.map((article) => ({
        who: article.getAttribute('aria-label'),
        text: [...article.children].slice(1).map((child) => child.textContent).join(' ').trim()
      }))
    }
  }
  return { ok: true }
}

/**
 * The Antics page helpers (the `antics-*` steps), added to `window.__e2e` beside `installHelpers`'. A surface spec is
 * `{chatId}` for a folder GUI chat's section, `{selector}` for any other (the epic Agent tab's `section.eap`).
 */
function installAnticsHelpers(h) {
  const surfaceOf = (spec) => (spec.chatId === undefined ? document.querySelector(spec.selector) : h.chatSection(spec.chatId))
  const words = (value) => (value ? value.split(' ') : [])
  const stageState = (element) => ({
    paused: element.dataset.anticsPaused, lead: element.dataset.anticsLead, roles: words(element.dataset.anticsRoles),
    states: words(element.dataset.anticsStates), step: Number(element.dataset.anticsStep ?? -1), actors: Number(element.dataset.anticsActors ?? 0),
    floor: element.dataset.anticsFloor, band: Number(element.dataset.anticsBand), lastPoke: element.dataset.anticsLastPoke, seed: element.dataset.anticsSeed,
    pokeSeq: Number(element.dataset.anticsPokeSeq ?? -1),
    props: [...element.querySelectorAll('.antics-prop')].map((prop) => ({
      prop: prop.dataset.prop, centre: Math.round(parseFloat(prop.style.left) + parseFloat(prop.style.width) / 2)
    })),
    drawn: [...element.querySelectorAll('.antics-actor')].map((actor) => ({
      id: actor.dataset.id, role: actor.dataset.role, action: actor.dataset.action, feetX: Number(actor.dataset.feetX),
      feet: Number(actor.dataset.feet), shown: actor.style.display !== 'none' && actor.getBoundingClientRect().width > 0
    }))
  })
  Object.assign(window.__e2e, {
    /** The surface's backdrop, floor band and Antics observation surface (`data-antics-*`): its stage and every drawn dooder. */
    antics(spec) {
      const surface = surfaceOf(spec)
      if (!surface) return { surface: false }
      const element = surface.querySelector(':scope > .antics-stage')
      const band = surface.querySelector('.antics-band')
      return {
        surface: true, backdrop: surface.dataset.backdrop ?? null, bandHeight: band === null ? null : band.getBoundingClientRect().height,
        stage: element === null ? null : stageState(element)
      }
    },
    /** From now on records the surface's stage (`anticsLog`), so a short clip (a stumble, a salute) is seen however briefly it plays. */
    watchAntics(spec) {
      const stage = surfaceOf(spec)?.querySelector(':scope > .antics-stage') ?? null
      if (stage === null) return false
      window.__e2e.anticsWatch?.disconnect()
      const { log, batch } = h.anticsRecorder(stage)
      const observer = new MutationObserver(batch)
      observer.observe(stage, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-action', 'data-feet-x', 'data-antics-states', 'data-antics-roles', 'data-antics-step'] })
      Object.assign(window.__e2e, { anticsWatch: observer, anticsLog: log })
      return true
    }
  })
  return { ok: true }
}

/**
 * The Antics stage recorder `h.watchAntics` starts (`h.anticsRecorder`). It logs every action each dooder is drawn in,
 * every cast the stage reports, each dooder's feet x as it moves (`trails`, a sample per 4 px, per scene `epoch`) and
 * each removal (`removals`: the dooder, its last feet x, the stage step, the scene epoch, whether the same batch also
 * removed the lead or the step went back, either of which is a scene restart, and whether the lead is still drawn).
 * `batch` takes one MutationObserver callback's records, which one drawn frame produces together.
 */
function installAnticsRecorder(_h) {
  window.__e2e.anticsRecorder = (stage) => {
    const log = { actions: {}, states: [], gone: [], removals: [], trails: {}, epoch: 0, step: Number(stage.dataset.anticsStep ?? 0) }
    const keyOf = (actor) => `${actor.dataset.role}:${actor.dataset.id}`
    const seen = (actor) => {
      const list = log.actions[keyOf(actor)] ??= []
      if (actor.dataset.action && list.at(-1) !== actor.dataset.action) list.push(actor.dataset.action)
      const trail = log.trails[keyOf(actor)] ??= []
      const x = Number(actor.dataset.feetX)
      const last = trail.at(-1)
      if (Number.isFinite(x) && (last === undefined || last.epoch !== log.epoch || Math.abs(last.x - x) >= 4)) trail.push({ x, epoch: log.epoch })
    }
    const cast = () => {
      const states = `${stage.dataset.anticsRoles}|${stage.dataset.anticsStates}`
      if (log.states.at(-1) !== states) log.states.push(states)
      const step = Number(stage.dataset.anticsStep ?? 0)
      if (step < log.step) log.epoch += 1
      log.step = step
    }
    const isActor = (node) => node.classList?.contains('antics-actor') === true
    const batch = (records) => {
      const epoch = log.epoch
      for (const { type, target, addedNodes } of records) {
        if (type === 'attributes') (target === stage ? cast : seen)(target)
        for (const node of [...addedNodes].filter(isActor)) seen(node)
      }
      const removed = records.flatMap((record) => [...record.removedNodes].filter(isActor))
      const restart = log.epoch !== epoch || removed.some((node) => node.dataset.id === 'lead')
      if (restart && log.epoch === epoch && removed.length > 0) log.epoch += 1
      const leadDrawn = stage.querySelector('.antics-actor[data-id="lead"]') !== null
      for (const node of removed) {
        log.gone.push(keyOf(node))
        log.removals.push({ key: keyOf(node), x: Number(node.dataset.feetX), step: log.step, epoch, restart, leadDrawn })
      }
    }
    for (const actor of stage.querySelectorAll('.antics-actor')) seen(actor)
    cast()
    return { log, batch }
  }
  return { ok: true }
}

/** The poke scan's page geometry (`antics-poke`): empty backdrop space as `poke.ts` reads it, and an element's centre. */
function installAnticsGeometry(_h) {
  Object.assign(window.__e2e, {
    /** Whether `hit`, the topmost element at (x, y), is empty backdrop space as `poke.ts` (`isEmptySpace`) reads it. */
    emptySpace(hit, x, y) {
      if (hit === null || !hit.matches('.agent-chat, .agent-chat-body, .agent-chat-main, .eap, .eap-centre, [data-antics-empty]')) return false
      const box = hit.getBoundingClientRect()
      if (x >= box.left + hit.clientLeft + hit.clientWidth || y >= box.top + hit.clientTop + hit.clientHeight) return false
      return !hit.matches('.agent-chat-scroll') || [...hit.children].every((child) => y >= child.getBoundingClientRect().bottom)
    },
    /** The centre of `element` in client px; null without one. */
    centre(element) {
      if (!element) return null
      const box = element.getBoundingClientRect()
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
    }
  })
  return { ok: true }
}

/** Runs `fn` in the page with the helpers and `args`; `fn` is serialized, so it may use only its parameters. */
function page(session, fn, ...args) {
  return evaluate(session, `(${fn.toString()})(window.__e2e, ...${JSON.stringify(args)})`)
}

/** Polls `fn` in the page until it answers `{ok: true}`, which it returns; the last answer is kept for a failure. */
function until(session, signal, fn, ...args) {
  return waitFor(async () => {
    assertRunning(session)
    session.lastProbe = await page(session, fn, ...args)
    return session.lastProbe?.ok ? session.lastProbe : null
  }, signal)
}

function clickSelector(_h, selector) {
  const element = document.querySelector(selector)
  if (!element || element.disabled) return { ok: false, selector, found: !!element }
  element.click()
  return { ok: true }
}

function buttonReady(h, scope, label) {
  const button = h.button(document.querySelector(scope), label)
  return { ok: !!button && !button.disabled, scope, label, found: !!button }
}

function clickButton(h, scope, label) {
  const button = h.button(document.querySelector(scope), label)
  if (!button || button.disabled) return { ok: false, scope, label, found: !!button }
  button.click()
  return { ok: true }
}

function fill(h, selector, text) {
  const element = document.querySelector(selector)
  if (!element || element.disabled) return { ok: false, selector, found: !!element }
  if (element.value !== text) h.setValue(element, text)
  return { ok: element.value === text }
}

/** Types `text` into the chat's GUI composer, then (on a later poll, once React enabled it) clicks Send. */
function composeAndSend(h, chatId, text) {
  const input = document.getElementById(`agent-message-${chatId}`)
  if (!input || input.disabled) return { ok: false, phase: 'composer', found: !!input }
  if (input.value !== text) {
    h.setValue(input, text)
    return { ok: false, phase: 'typed' }
  }
  const send = input.form?.querySelector('button[aria-label="Send"]') ?? null
  if (!send || send.disabled) return { ok: false, phase: 'send button', found: !!send }
  send.click()
  return { ok: true }
}

/**
 * Whether the turn that the user message `text` started has ended in `snapshot`: the last user message equal to
 * `text` (or starting with it, for `prefix`, as a kickoff) exists and the chat is idle with nothing pending or queued.
 * The message is stored and `busy` pushed in the same send, so idle after it means its turn ended. Installed in the
 * page as `h.turnEnded`.
 */
export function turnEnded({ items, status, pending, queued }, text, prefix = false) {
  const sent = items.findLastIndex((item) => item.kind === 'user_message' && (prefix ? item.text.startsWith(text) : item.text === text))
  return { ok: sent >= 0 && status === 'idle' && pending === null && queued === 0, status, pending: pending?.kind ?? null, sent }
}

/**
 * The bubble right after the last `You` bubble that is exactly `user`, when it is the assistant's reply `reply`
 * exactly; null otherwise. A later turn's reply never stands in. Installed in the page as `h.replyAfter`.
 */
export function replyAfter(messages, user, reply) {
  const asked = messages.findLastIndex((message) => message.who === 'You' && message.text === user)
  const next = asked >= 0 ? messages[asked + 1] : undefined
  return next?.who === 'Assistant' && next.text === reply ? { index: asked + 1, ...next } : null
}

/** `match` is the user message `text`, matched exactly unless `prefix` (a kickoff the harness only knows the start of). */
async function turnDone(h, folder, chatId, match) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  return h.turnEnded(result.data, match.text, match.prefix === true)
}

/** The GUI chat shows its composer, and the bubble `user` directly followed by the assistant's `reply`. */
function guiShows(h, chatId, user, reply) {
  const composer = document.getElementById(`agent-message-${chatId}`)
  const section = composer?.closest('section.agent-chat')
  const messages = h.messages(section)
  const answered = h.replyAfter(messages, user, reply)
  return { ok: !!composer && answered !== null, composer: !!composer, section: section?.getAttribute('aria-label') ?? null, answered, messages }
}

async function chatRecord(_h, folder, predicate) {
  const result = await window.dm.chats.list(folder)
  if (!result.ok) return { ok: false, error: result.error.message }
  const chat = result.data.find((entry) => Object.entries(predicate).every(([key, value]) => entry[key] === value))
  if (!chat) return { ok: false, chats: result.data.length }
  const { id, agent, surface, sessionId, role, runId, epicId, title, firstPrompt } = chat
  return { ok: sessionId !== null, chat: { id, agent, surface, sessionId, role, runId: runId ?? null, epicId: epicId ?? null, title, firstPrompt } }
}

async function sendInChat(session, signal, { chatId, text, reply }) {
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  return until(session, signal, guiShows, chatId, text, reply)
}

async function resizeWindow(session, signal, size) {
  await tellApp(session, { type: 'resize', ...size })
  await waitFor(async () => {
    const view = await evaluate(session, '({ width: innerWidth, height: innerHeight })')
    session.lastProbe = { resize: size, view }
    return view.width === size.width && view.height === size.height
  }, signal)
}

/** Saves the app window's page as `<out>/<name>`, after checking the window is `size` and the PNG matches it. */
async function capture(session, name, size) {
  const view = await evaluate(session, '({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })')
  if (view.width !== size.width || view.height !== size.height) {
    throw new Error(`${name}: the window is ${view.width}x${view.height}, not ${size.width}x${size.height}.`)
  }
  const { data } = await cdp(session, 'Page.captureScreenshot', { format: 'png' })
  const bytes = Buffer.from(data, 'base64')
  const png = pngSize(bytes)
  const expected = { width: Math.round(size.width * view.dpr), height: Math.round(size.height * view.dpr) }
  if (png.width !== expected.width || png.height !== expected.height) {
    throw new Error(`${name}: the capture is ${png.width}x${png.height}, not ${expected.width}x${expected.height}.`)
  }
  writeFileSync(join(session.out, name), bytes)
  return { file: name, window: `${view.width}x${view.height}`, png: `${png.width}x${png.height}`, dpr: view.dpr }
}

/** The version the sidebar header shows, from its label (`AppVersionLabel`), or null before it renders. */
function headerVersion() {
  return document.querySelector('.app-version-label')?.getAttribute('aria-label')?.replace(/^Application version /, '') ?? null
}

/** Installs the steps' helpers in the window's page. */
async function installPage(session) {
  await page(session, installHelpers)
  await page(session, installAnticsHelpers)
  await page(session, installAnticsRecorder)
  await page(session, installAnticsGeometry)
  // The matchers the unit tests cover run in the page as they are, serialized from this module.
  await evaluate(session, `Object.assign(window.__e2e, { turnEnded: ${turnEnded.toString()}, replyAfter: ${replyAfter.toString()} }), true`)
}

async function appReady(session, signal) {
  await launch(session, signal)
  await attach(session, signal)
  const probe = await waitFor(async () => {
    assertRunning(session)
    session.lastProbe = await evaluate(session, readyProbe(runSeededAgents(session), runDefaultAgent(session)))
    return session.lastProbe.ready && session.lastProbe
  }, signal)
  session.folderPath = probe.folder.path
  // The header shows the app's own version: the package's for the built sources, the packaged app's for `--exe`.
  const header = await waitFor(async () => {
    session.lastProbe = { header: await evaluate(session, `(${headerVersion.toString()})()`), expected: session.version }
    return session.lastProbe.header === session.version && session.lastProbe.header
  }, signal)
  await installPage(session)
  await resizeWindow(session, signal, WINDOW)
  return {
    ...probe, app: session.exe ?? BUILT_MAIN, headerVersion: header, cdpPort: session.port,
    window: `${WINDOW.width}x${WINDOW.height}`, fakeInvocations: fakeInvocations(session)
  }
}

/**
 * The GUI (protocol) launch of the new chat, the run's first chat: the one long-lived fake run whose mode and persona
 * are the selected kind. Throws unless there is exactly one.
 */
export function newChatLaunch(logText, agent) {
  const launches = fakeAgentLog(logText).filter((entry) => entry.mode === agent && entry.persona === agent)
  if (launches.length !== 1) throw new Error(`Expected one ${agent} GUI launch; the log has ${launches.length}.`)
  const [{ mode, persona, pid, cwd, argv }] = launches
  return { mode, persona, pid, cwd, argv }
}

/** Step 1: a folder chat from the New chat popup, with the selected kind's fake, opens in the GUI with its first turn. */
async function newChat(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', 'hello first')
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: 'hello first' })
  if (chat.surface !== 'gui' || chat.agent !== session.agent) {
    throw new Error(`The new chat is ${chat.agent} on ${chat.surface}, not ${session.agent} on gui.`)
  }
  session.chat = { chatId: chat.id, sessionId: chat.sessionId }
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: 'hello first' })
  const shown = await until(session, signal, guiShows, chat.id, 'hello first', 'Hello world')
  const launch = newChatLaunch(readLog(session), session.agent)
  if (!isAlive(launch.pid)) throw new Error(`The ${session.agent} fake (pid ${launch.pid}) is not running.`)
  return { chat, launch, section: shown.section, messages: shown.messages, screenshot: await capture(session, 'e2e-new-chat.png', WINDOW) }
}

function streamEvents(h, chatId, from) {
  const events = h.events.slice(from).filter((event) => event.chatId === chatId)
  const textDeltas = events.filter((event) => event.type === 'delta' && event.kind === 'text').length
  const streamEnds = events.filter((event) => event.type === 'stream_end').length
  return { ok: textDeltas > 0 && streamEnds > 0, textDeltas, streamEnds, total: events.length }
}

/** Step 2: `hello` streams its reply (text deltas, then the stored bubble). */
async function stream(session, signal) {
  const { chatId } = session.chat
  const from = await page(session, (h) => h.events.length)
  const shown = await sendInChat(session, signal, { chatId, text: 'hello', reply: 'Hello world' })
  const streamed = await until(session, signal, streamEvents, chatId, from)
  return { streamed, messages: shown.messages, screenshot: await capture(session, 'e2e-stream.png', WINDOW) }
}

/** The tool card's state; an ended turn folds its work behind a `Worked for` row, so a missing card opens the newest folded row. */
function toolCard(_h, name, state) {
  const section = document.querySelector('section.agent-chat')
  if (!section) return { ok: false, section: false }
  const card = section.querySelector(`.chat-transcript li.chat-tool[aria-label="Tool call: ${name}"]`)
  if (!card) {
    const folded = [...section.querySelectorAll('.chat-work-toggle[aria-expanded="false"]')].at(-1)
    if (folded) folded.click()
    return { ok: false, found: false, opened: Boolean(folded) }
  }
  const actual = card.querySelector('[data-state]')?.getAttribute('data-state') ?? null
  return { ok: actual === state, found: true, state: actual }
}

/** Step 3: `[tool]` shows a tool card that finishes. */
async function tool(session, signal) {
  const shown = await sendInChat(session, signal, { chatId: session.chat.chatId, text: '[tool]', reply: 'alpha' })
  const card = await until(session, signal, toolCard, 'Read', 'accepted')
  return { card, messages: shown.messages, screenshot: await capture(session, 'e2e-tool.png', WINDOW) }
}

/** The prompt card docked above the chat's composer, once it offers `allow` (a Claude card's `Allow once`, a Codex one's `Allow`). */
function dockedPrompt(h, chatId, allow = 'Allow once') {
  const card = document.querySelector('section.agent-chat section.agent-prompt[role="alertdialog"]')
  const composer = document.getElementById(`agent-message-${chatId}`)?.form
  if (!card || !composer) return { ok: false, card: !!card, composer: !!composer }
  const docked = h.rect(card).bottom <= h.rect(composer).top + 1
  return {
    ok: docked && !!h.button(card, allow), docked, heading: card.getAttribute('aria-label'),
    buttons: [...card.querySelectorAll('.agent-prompt-options button')].map((button) => button.textContent.trim()),
    arbitrated: !!card.querySelector('.agent-prompt-arbitration')
  }
}

/** Step 4: `[approval]` docks a card above the composer; Allow once finishes the turn, whose folded work holds the Bash card. */
async function approval(session, signal) {
  const { chatId } = session.chat
  await until(session, signal, composeAndSend, chatId, '[approval]')
  const prompt = await until(session, signal, dockedPrompt, chatId)
  if (prompt.arbitrated) throw new Error('The New chat approval went to the Magos; a New chat is never arbitrated.')
  const card = await capture(session, 'e2e-approval-card.png', WINDOW)
  await until(session, signal, clickButton, 'section.agent-chat section.agent-prompt', 'Allow once')
  await until(session, signal, turnDone, session.folderPath, chatId, { text: '[approval]' })
  const bash = await until(session, signal, toolCard, 'Bash', 'accepted')
  // Step 2's own reply is still the bubble right after its `hello`: a turn with nothing but its reply folds nothing.
  const { messages, answered } = await until(session, signal, guiShows, chatId, 'hello', 'Hello world')
  const asked = messages.filter((message) => message.who === 'You').map((message) => message.text)
  const expected = ['hello first', 'hello', '[tool]', '[approval]']
  if (JSON.stringify(asked) !== JSON.stringify(expected)) throw new Error(`The transcript's own bubbles are ${JSON.stringify(asked)}.`)
  return { prompt, bash, stepTwoReply: answered, messages, screenshots: [card, await capture(session, 'e2e-approval.png', WINDOW)] }
}

/** The To-dos card of the chat, with its `closed/total` count, docked above the composer; no TodoWrite card shown. */
function todoCard(h, chatId) {
  const composer = document.getElementById(`agent-message-${chatId}`)?.form
  const section = composer?.closest('section.agent-chat')
  if (!section) return { ok: false, section: false }
  const card = section.querySelector('section.todo-card[aria-label="To-dos"]')
  if (!card) return { ok: false, card: false }
  const count = card.querySelector('.todo-card-header > span')?.textContent ?? ''
  const shownTodoCalls = section.querySelectorAll('li.chat-tool[aria-label="Tool call: TodoWrite"]').length
  const above = h.rect(card).bottom <= h.rect(composer).top + 1
  return { ok: /^\d+\/\d+$/.test(count) && above && shownTodoCalls === 0, count, above, shownTodoCalls }
}

/** How many TodoWrite calls the chat stored: the card hides calls the agent really made. */
async function storedTodoCalls(_h, folder, chatId) {
  const snapshot = await window.dm.agentChat.snapshot({ folder, chatId })
  const count = snapshot.ok ? snapshot.data.items.filter((item) => item.kind === 'tool_call' && item.name === 'TodoWrite').length : 0
  return { ok: count > 0, count }
}

/** Step 4b: `[todo]` shows the To-dos card above the composer with its count, and no TodoWrite card in the transcript. */
async function todo(session, signal) {
  const { chatId } = session.chat
  await until(session, signal, composeAndSend, chatId, '[todo]')
  await until(session, signal, turnDone, session.folderPath, chatId, { text: '[todo]' })
  const card = await until(session, signal, todoCard, chatId)
  const stored = await until(session, signal, storedTodoCalls, session.folderPath, chatId)
  return { card, storedTodoCalls: stored.count, screenshot: await capture(session, 'e2e-todo.png', WINDOW) }
}

/** The chat's record, as the renderer lists it. */
async function listedChat(_h, folder, chatId) {
  const listed = await window.dm.chats.list(folder)
  const chat = listed.ok ? listed.data.find((entry) => entry.id === chatId) : undefined
  return { ok: chat !== undefined, surface: chat?.surface ?? null, sessionId: chat?.sessionId ?? null }
}

/** The chat's record carries `title`, the name the fake agent gave it through `dm call name_chat`. Self-contained. */
async function chatNamed(_h, folder, chatId, title) {
  const listed = await window.dm.chats.list(folder)
  const chat = listed.ok ? listed.data.find((entry) => entry.id === chatId) : undefined
  return { ok: chat?.title === title, title: chat?.title ?? null, titleStatus: chat?.titleStatus ?? null }
}

/** The terminal pane with its xterm, and the main-side screen of the running PTY (xterm draws on a canvas). */
async function terminalScreen(h, folder, chatId) {
  if (!h) return { ok: false, reason: 'the page was reloaded' }
  const pane = document.querySelector('section.terminal-pane')
  if (!pane) return { ok: false, pane: false }
  const attached = await window.dm.terminals.attach(folder, chatId)
  if (!attached.ok) return { ok: false, error: attached.error.message }
  if (attached.data.terminal) attached.data.terminal.close()
  return {
    ok: attached.data.state === 'running', state: attached.data.state, screen: attached.data.snapshot ?? '',
    xterm: !!pane.querySelector('[data-testid="terminal-host"] .xterm'), pane: pane.getAttribute('aria-label'),
    notice: pane.querySelector('.chat-header .note[role="alert"]')?.textContent ?? null
  }
}

/** The chat runs in the terminal pane: its record on the terminal with the same session, the xterm, the TUI's banner. */
async function terminalShown(session, signal) {
  const { chatId, sessionId } = session.chat
  return waitFor(async () => {
    const record = await page(session, listedChat, session.folderPath, chatId)
    const terminal = await page(session, terminalScreen, session.folderPath, chatId)
    const banner = terminal.ok && terminal.screen.includes(`fake-tui ready ${sessionId}`)
    session.lastProbe = { record, terminal: { ...terminal, screen: undefined }, banner }
    const ok = record.surface === 'terminal' && record.sessionId === sessionId && terminal.xterm && banner
    return ok && { surface: record.surface, sessionId: record.sessionId, xterm: terminal.xterm, banner, state: terminal.state, pane: terminal.pane, notice: terminal.notice }
  }, signal)
}

function guiResumed(h, folder, chatId) {
  if (!h) return { ok: false, reason: 'the page was reloaded' }
  return window.dm.chats.list(folder).then((listed) => {
    const chat = listed.ok ? listed.data.find((entry) => entry.id === chatId) : null
    const composer = document.getElementById(`agent-message-${chatId}`)
    return { ok: chat?.surface === 'gui' && !!composer && !composer.disabled, surface: chat?.surface ?? null, composer: !!composer }
  })
}

/** Every seeded project's database: the fixture folder's and, for `polish-untrack`, the second folder's. */
function grantDatabases(session) {
  const projects = join(session.env.DARKMECHANICUS_HOME, 'projects')
  const expected = session.second === null ? 1 : 2
  const found = readdirSync(projects)
  if (found.length !== expected) throw new Error(`Expected ${expected} project(s) under ${projects}; found ${found.length}.`)
  return found.map((project) => join(projects, project, 'local', 'state.sqlite'))
}

/** The grant row a launch's `grantHash` names, read-only from the project database that holds it. */
function grantOf(session, grantHash) {
  for (const file of grantDatabases(session)) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const row = db.prepare('SELECT id, created_at, revoked_at FROM grants WHERE token_hash = ?').get(grantHash)
      if (row !== undefined) return { id: row.id, createdAt: row.created_at, revokedAt: row.revoked_at }
    } finally {
      db.close()
    }
  }
  throw new Error('No grant row matches the launch.')
}

/**
 * Clicks the terminal header's GUI button and answers the app's native "Stop the terminal" dialog with `button`,
 * saving the dialog window as `<out>/<file>`. The helper waits for the dialog before the click is sent, and acts only
 * on a window of the isolated app's process.
 */
async function answerTerminalStop(session, signal, button, file) {
  const scope = 'section.terminal-pane .chat-title-row'
  await until(session, signal, buttonReady, scope, 'GUI')
  const answered = session.dialogs.request({
    op: 'dialog', pid: session.child.pid, title: TERMINAL_STOP_TITLE, button, png: join(session.out, file), timeoutMs: 5_000
  })
  const clicked = await page(session, clickButton, scope, 'GUI')
  if (!clicked.ok) throw new Error(`The GUI button could not be clicked: ${JSON.stringify(clicked)}`)
  const answer = await answered
  const png = pngSize(readFileSync(answer.png))
  for (const label of ['Cancel', 'Stop terminal and switch']) {
    if (!answer.buttons.includes(label)) throw new Error(`The native dialog has no "${label}" button: ${answer.buttons.join(', ')}`)
  }
  return { ...answer, png: file, pngSize: `${png.width}x${png.height}` }
}

/**
 * Step 5: GUI → terminal (the fake TUI resumes the session), then terminal → GUI through the native confirmation:
 * Cancel first changes nothing, then an explicit confirmation stops the terminal (process exit and grant revocation)
 * before the GUI resumes the same session, all without a reload.
 */
async function toggle(session, signal) {
  if (session.dialogs === null) throw new Error('The toggle step answers a native dialog through Windows UI Automation; it runs on Windows only.')
  const { chatId, sessionId } = session.chat
  const folder = session.folderPath
  const [gui] = chatLaunches(readLog(session), sessionId)
  await session.dialogs.request({ op: 'watch', pid: gui.pid })
  await until(session, signal, clickButton, 'section.agent-chat header.agent-chat-header', 'Terminal')
  const terminal = await waitFor(() => chatLaunches(readLog(session), sessionId).find((launch) => launch.surface === 'terminal'), signal)
  await session.dialogs.request({ op: 'watch', pid: terminal.pid })
  const shown = await terminalShown(session, signal)
  const guiExit = await session.dialogs.request({ op: 'exitTime', pid: gui.pid })
  if (!guiExit.exited || guiExit.exitMs > terminal.at) throw new Error(`The GUI process did not exit before the terminal launched: ${JSON.stringify(guiExit)}`)
  const terminalCapture = await capture(session, 'e2e-toggle-terminal.png', WINDOW)

  const cancel = await answerTerminalStop(session, signal, 'Cancel', 'e2e-toggle-dialog-cancel.png')
  await until(session, signal, buttonReady, 'section.terminal-pane .chat-title-row', 'GUI')
  const afterCancel = await terminalShown(session, signal)
  const stillRunning = await session.dialogs.request({ op: 'exitTime', pid: terminal.pid })
  const launchesAfterCancel = chatLaunches(readLog(session), sessionId)
  const grantAfterCancel = grantOf(session, terminal.grantHash)
  if (stillRunning.exited || !isAlive(terminal.pid)) throw new Error('Cancel stopped the terminal.')
  if (launchesAfterCancel.length !== 2) throw new Error(`Cancel launched something: ${JSON.stringify(launchesAfterCancel)}`)
  if (grantAfterCancel.revokedAt !== null) throw new Error('Cancel revoked the terminal grant.')
  const cancelledCapture = await capture(session, 'e2e-toggle-cancelled.png', WINDOW)

  const confirm = await answerTerminalStop(session, signal, 'Stop terminal and switch', 'e2e-toggle-dialog-confirm.png')
  await until(session, signal, guiResumed, folder, chatId)
  const shownAgain = await sendInChat(session, signal, { chatId, text: 'again', reply: 'Hello world' })
  const launches = assertToggleLaunches(chatLaunches(readLog(session), sessionId))
  const terminalExit = await session.dialogs.request({ op: 'exitTime', pid: terminal.pid })
  const grant = grantOf(session, terminal.grantHash)
  const order = assertHandoffOrder({
    confirmedAt: confirm.clickedAt, terminalExitedAt: terminalExit.exitMs,
    grantRevokedAt: grant.revokedAt === null ? Number.NaN : Date.parse(grant.revokedAt), resumedAt: launches.resumed.at
  })
  return {
    sessionId, launches, guiExitedAt: guiExit.exitMs, terminal: shown,
    cancel: { dialog: cancel, after: afterCancel, terminalPid: terminal.pid, terminalAlive: true, grantRevokedAt: grantAfterCancel.revokedAt, launches: launchesAfterCancel.length },
    confirm: { dialog: confirm, grant, order }, messages: shownAgain.messages,
    screenshots: [terminalCapture, cancelledCapture, await capture(session, 'e2e-toggle.png', WINDOW)]
  }
}

/** The fake codex's GUI (`app-server`) and terminal (`resume`) launches, in launch order, from a `FAKE_AGENT_LOG`. */
export function codexLaunches(logText) {
  const codex = fakeAgentLog(logText).filter((entry) => entry.persona === 'codex').map(({ mode, pid, at, argv, grantHash }) => ({ mode, pid, at, argv, grantHash }))
  return { gui: codex.filter((entry) => entry.mode === 'codex'), terminal: codex.filter((entry) => entry.mode === 'tui') }
}

/**
 * A Codex terminal launched from a GUI chat resumes that chat's thread: `resume`, the containment overrides,
 * `--no-daemon`, the chat's `-m` model when it has one, and the thread id last. Throws on any other argv.
 */
export function assertCodexResumeArgv(argv, threadId) {
  const head = ['resume', ...CODEX_CONTAINMENT_ARGS, '--no-daemon']
  const model = argv.length === head.length + 3 && argv[head.length] === '-m' ? argv.slice(head.length, head.length + 2) : []
  const expected = [...head, ...model, threadId]
  if (JSON.stringify(argv) !== JSON.stringify(expected)) {
    throw new Error(`The Codex terminal did not resume thread ${threadId} contained: ${JSON.stringify(argv)}`)
  }
  return { model: model[1] ?? null }
}

/** Every entry of the fake codex's control log (`FAKE_AGENT_CONTROL_LOG`), in order: `{pid, at, activeTurnId, frame}`. */
function codexControls(controlText) {
  return controlText.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

/** The frames the fake codex received (`FAKE_AGENT_CONTROL_LOG`) whose method is in `methods`, in order. */
function controlFrames(controlText, methods) {
  return codexControls(controlText).filter((entry) => methods.includes(entry.frame?.method))
    .map((entry) => ({ pid: entry.pid, method: entry.frame.method, threadId: entry.frame.params?.threadId ?? null }))
}

/** The client's answers to the fake codex's own requests (approvals, questions), in order: `{pid, id, result}`. */
export function codexAnswers(controlText) {
  return codexControls(controlText).filter((entry) => entry.frame.method === undefined && entry.frame.result !== undefined)
    .map((entry) => ({ pid: entry.pid, id: entry.frame.id, result: entry.frame.result }))
}

/** The last `turn/start` the fake codex received whose input is the text `text`, with its params whole; null when none. */
export function codexTurnStart(controlText, text) {
  const entry = codexControls(controlText).findLast((logged) => logged.frame.method === 'turn/start'
    && logged.frame.params?.input?.some((part) => part.type === 'text' && part.text === text))
  return entry === undefined ? null : { pid: entry.pid, id: entry.frame.id, params: entry.frame.params }
}

/**
 * The client's `turn/interrupt` or `turn/steer` requests (`method`), in order: the thread and turn each named (an
 * interrupt's `turnId`, a steer's `expectedTurnId`), the turn the fake was running as it arrived, and a steer's input.
 */
export function codexTurnControls(controlText, method) {
  return codexControls(controlText).filter((entry) => entry.frame.method === method).map(({ pid, activeTurnId, frame }) => ({
    pid, threadId: frame.params?.threadId ?? null, named: frame.params?.turnId ?? frame.params?.expectedTurnId ?? null,
    active: activeTurnId ?? null, input: frame.params?.input ?? null
  }))
}

/** The fake codex's model catalog as a Codex chat lists it: the `models` golden's `model/list` result, hidden models left out. */
export function codexCatalog(goldenText) {
  const listing = goldenText.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
    .find((frame) => Array.isArray(frame.result?.data))
  return listing.result.data.filter((model) => model.hidden !== true).map((model) => ({ id: model.model, name: model.displayName }))
}

/** The `thread/start` and `thread/resume` requests the fake codex received, in order. */
export function codexThreadOpens(controlText) {
  return controlFrames(controlText, ['thread/start', 'thread/resume'])
}

/** The `turn/start` requests the fake codex received, in order, with the thread each ran on. */
export function codexTurnStarts(controlText) {
  return controlFrames(controlText, ['turn/start'])
}

/**
 * The toggle kept one thread: the first GUI process started it (`gui`), and a later one (`resumed`) resumed exactly
 * `threadId`, with no second `thread/start`. Throws otherwise.
 */
export function assertCodexSameThread(opens, threadId) {
  const seen = opens.map((open) => `${open.method} ${open.threadId ?? '-'}`)
  const expected = ['thread/start -', `thread/resume ${threadId}`]
  if (JSON.stringify(seen) !== JSON.stringify(expected) || opens[0].pid === opens[1].pid) {
    throw new Error(`Expected ${expected.join(', ')} from two processes; the fake codex got ${JSON.stringify(opens)}.`)
  }
  return { gui: opens[0].pid, resumed: opens[1].pid }
}

function readControls(session) {
  const log = session.env.FAKE_AGENT_CONTROL_LOG
  return log && existsSync(log) ? readFileSync(log, 'utf8') : ''
}

/** Captures `<name>-1024.png` and `<name>-1440.png`, then leaves the window at the chat steps' size. */
async function captureBothSizes(session, signal, name) {
  const shots = [await capture(session, `${name}-1024.png`, WINDOW)]
  await resizeWindow(session, signal, WIDE_WINDOW)
  shots.push(await capture(session, `${name}-1440.png`, WIDE_WINDOW))
  await resizeWindow(session, signal, WINDOW)
  return shots
}

const CODEX_KICKOFF = 'hello codex'

/**
 * A New chat in the fixture folder with only the fake codex connected: a GUI codex chat (`session.chat`) whose first
 * turn ended with the fake's reply, served by one live app-server.
 */
async function openCodexChat(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', CODEX_KICKOFF)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: CODEX_KICKOFF })
  if (chat.surface !== 'gui' || chat.agent !== 'codex') throw new Error(`The new chat is ${chat.agent} on ${chat.surface}, not codex on gui.`)
  session.chat = { chatId: chat.id, sessionId: chat.sessionId, model: null }
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: CODEX_KICKOFF })
  const shown = await until(session, signal, guiShows, chat.id, CODEX_KICKOFF, CODEX_REPLY)
  return { chat, messages: shown.messages }
}

/** The codex chat an earlier step opened (`codex-new-chat`), shown with its first reply. */
async function shownCodexChat(session, signal) {
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { id: session.chat.chatId })
  const shown = await until(session, signal, guiShows, chat.id, CODEX_KICKOFF, CODEX_REPLY)
  return { chat, messages: shown.messages }
}

/**
 * `codex-toggle` phase 1: the GUI codex chat, whose thread id is stored: the one `codex-new-chat` opened (and the later
 * codex steps drove), else a New chat with only the fake codex connected.
 */
async function codexToggleChat(session, signal) {
  const { chat, messages } = session.chat === null ? await openCodexChat(session, signal) : await shownCodexChat(session, signal)
  const { gui, terminal } = codexLaunches(readLog(session))
  if (gui.length !== 1 || terminal.length !== 0 || !isAlive(gui[0].pid)) throw new Error(`Expected one live codex app-server: ${JSON.stringify({ gui, terminal })}`)
  return { chat, threadId: chat.sessionId, gui: gui[0], messages, screenshots: await captureBothSizes(session, signal, 'e2e-codex-toggle-gui') }
}

/** When each of `pids` exited after the quit at `quitAt` (epoch ms); throws for one still running or past QUIT_BOUND_MS. */
async function codexExits(session, pids, quitAt) {
  const exits = []
  for (const pid of pids) {
    const exit = session.dialogs === null ? { exited: !isAlive(pid), exitMs: null } : await session.dialogs.request({ op: 'exitTime', pid })
    const afterQuitMs = exit.exitMs === null ? null : exit.exitMs - quitAt
    if (!exit.exited || afterQuitMs > QUIT_BOUND_MS) throw new Error(`Codex pid ${pid} did not end within ${QUIT_BOUND_MS} ms of the quit: ${JSON.stringify(exit)}`)
    exits.push({ pid, afterQuitMs })
  }
  return exits
}

/** When the app-server `gui` exited (null off Windows); throws unless it exited before the terminal launched at `launchedAt`. */
async function guiExitedBefore(session, gui, launchedAt) {
  if (session.dialogs === null) {
    if (isAlive(gui.pid)) throw new Error('The codex app-server is still running beside its terminal.')
    return null
  }
  const exit = await session.dialogs.request({ op: 'exitTime', pid: gui.pid })
  if (!exit.exited || exit.exitMs > launchedAt) throw new Error(`The codex app-server did not exit before the terminal launched: ${JSON.stringify(exit)}`)
  return exit.exitMs
}

/**
 * `codex-toggle` phase 2: Terminal ends the app-server, then the terminal runs `codex resume … --no-daemon <threadId>`,
 * contained and on the chat's model, and its TUI (the fake's `fake-tui ready <threadId>`) shows in the pane.
 */
async function codexToggleTerminal(session, signal) {
  const { sessionId: threadId, model } = session.chat
  const [gui] = codexLaunches(readLog(session)).gui
  await session.dialogs?.request({ op: 'watch', pid: gui.pid })
  await until(session, signal, clickButton, 'section.agent-chat header.agent-chat-header', 'Terminal')
  const terminal = await waitFor(() => codexLaunches(readLog(session)).terminal[0], signal)
  const argv = assertCodexResumeArgv(terminal.argv, threadId)
  if (argv.model !== model) throw new Error(`The Codex terminal runs model ${argv.model}, not the chat's ${model}.`)
  const shown = await terminalShown(session, signal)
  const guiExitedAt = await guiExitedBefore(session, gui, terminal.at)
  return { threadId, terminal: { pid: terminal.pid, argv: terminal.argv, ...argv }, guiExitedAt, shown,
    screenshots: await captureBothSizes(session, signal, 'e2e-codex-toggle-terminal') }
}

/**
 * What the logs show after the switch back: the terminal exited, one `thread/start` then a `thread/resume` of
 * `threadId` in a new app-server launched after that exit, and that server's one turn on the same thread.
 */
function assertResumedAfterTerminal(session, threadId, terminalExit) {
  if (!terminalExit.exited) throw new Error('The codex terminal is still running after the switch to the GUI.')
  const controls = readControls(session)
  const pids = assertCodexSameThread(codexThreadOpens(controls), threadId)
  const turns = codexTurnStarts(controls).filter((start) => start.pid === pids.resumed)
  if (turns.length !== 1 || turns[0].threadId !== threadId) throw new Error(`The resumed app-server's turns are ${JSON.stringify(turns)}, not one on ${threadId}.`)
  const { gui } = codexLaunches(readLog(session))
  if (gui.length !== 2 || gui[1].pid !== pids.resumed || gui[1].at < terminalExit.exitMs) {
    throw new Error(`The GUI did not resume in a new app-server after the terminal exited: ${JSON.stringify({ gui, terminalExit })}`)
  }
  return { pid: pids.resumed, at: gui[1].at, turn: turns[0] }
}

/**
 * `codex-toggle` phase 3: GUI, confirmed in the app's native dialog, stops the terminal and the GUI resumes the same
 * thread with `thread/resume` (never a second `thread/start`) in a new app-server, where a new turn runs to its end.
 */
async function codexToggleBack(session, signal) {
  if (session.dialogs === null) throw new Error('codex-toggle answers a native dialog through Windows UI Automation; it runs on Windows only.')
  const { chatId, sessionId: threadId } = session.chat
  const [terminal] = codexLaunches(readLog(session)).terminal
  await session.dialogs.request({ op: 'watch', pid: terminal.pid })
  const confirm = await answerTerminalStop(session, signal, 'Stop terminal and switch', 'e2e-codex-toggle-dialog.png')
  await until(session, signal, guiResumed, session.folderPath, chatId)
  // The fake gives each turn its own item ids (FAKE_AGENT_CONTINUE_TURNS), so the resumed turn's reply is a new bubble.
  await until(session, signal, composeAndSend, chatId, 'again')
  await until(session, signal, turnDone, session.folderPath, chatId, { text: 'again' })
  const shown = await until(session, signal, guiShows, chatId, 'again', CODEX_REPLY)
  const terminalExit = await session.dialogs.request({ op: 'exitTime', pid: terminal.pid })
  const resumed = assertResumedAfterTerminal(session, threadId, terminalExit)
  const record = await page(session, chatRecord, session.folderPath, { id: chatId })
  if (record.chat?.sessionId !== threadId) throw new Error(`The chat's thread changed to ${record.chat?.sessionId}.`)
  return { threadId, dialog: confirm, terminalExitedAt: terminalExit.exitMs, resumed, messages: shown.messages,
    screenshots: await captureBothSizes(session, signal, 'e2e-codex-toggle-back') }
}

/** The fake codex's recorded `model/list` (golden `models`), which every `model/list` it serves answers with. */
const CODEX_MODELS_GOLDEN = join(REPO, 'src', 'main', 'agentChat', '__fixtures__', 'codex', 'models.out.jsonl')
/** The model and effort `codex-model` switches to: not the catalog's default model, nor its default effort. */
const CODEX_SWITCH = { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', effort: 'High' }
/** The notice a stopped turn leaves (`chatViewModel.ts`, STOPPED_TEXT). */
const STOPPED_TEXT = 'You stopped this turn before the agent finished.'
/** What `codex-steer` types while the `[steer]` turn runs; the fake's steered turn answers `STEERED`. */
const CODEX_STEER_TEXT = 'Stop counting now and reply only with the word STEERED.'
/** The longest the app's quit waits for its agent processes (`src/main/index.ts`, QUIT_DISPOSE_TIMEOUT_MS). */
const QUIT_BOUND_MS = 5_000

function codexChat(session) {
  if (session.chat === null) throw new Error('The codex steps after codex-new-chat drive its chat: run codex-new-chat first.')
  return session.chat
}

/** Throws unless the `turn/start` `params` ran on `threadId` contained: the bundled plugins disabled, approvals to the person. */
function assertContainedTurn(params, threadId) {
  if (params?.threadId !== threadId) throw new Error(`The turn ran on thread ${params?.threadId}, not ${threadId}.`)
  if (params.approvalsReviewer !== 'user' || params.disabledPluginIds?.length !== 4) {
    throw new Error(`The turn did not carry the containment: ${JSON.stringify({ approvalsReviewer: params.approvalsReviewer, disabledPluginIds: params.disabledPluginIds })}`)
  }
  return { threadId, approvalsReviewer: params.approvalsReviewer, disabledPluginIds: params.disabledPluginIds }
}

/** The `turn/start` the fake codex received for the user message `text`, contained and on `threadId`; throws when there is none. */
function codexTurnFor(session, text, threadId) {
  const start = codexTurnStart(readControls(session), text)
  if (start === null) throw new Error(`The fake codex got no turn/start for ${JSON.stringify(text)}.`)
  return { ...start, containment: assertContainedTurn(start.params, threadId) }
}

/**
 * Codex 1: with only the fake codex connected (and signed in), a New chat opens a GUI chat on one contained app-server
 * (`app-server` and the containment overrides), whose `thread/start` and first `turn/start` the fake logged.
 */
async function codexNewChat(session, signal) {
  const kinds = await page(session, async () => (await window.dm.listAgents()).map((agent) => agent.kind))
  if (JSON.stringify(kinds) !== '["codex"]') throw new Error(`The connected agents are ${JSON.stringify(kinds)}, not codex alone.`)
  const { chat, messages } = await openCodexChat(session, signal)
  const launch = newChatLaunch(readLog(session), 'codex')
  if (!isAlive(launch.pid)) throw new Error(`The codex app-server (pid ${launch.pid}) is not running.`)
  if (JSON.stringify(launch.argv) !== JSON.stringify(['app-server', ...CODEX_CONTAINMENT_ARGS])) throw new Error(`The app-server ran uncontained: ${JSON.stringify(launch.argv)}`)
  const opens = codexThreadOpens(readControls(session))
  if (opens.length !== 1 || opens[0].method !== 'thread/start' || opens[0].pid !== launch.pid) throw new Error(`Expected one thread/start: ${JSON.stringify(opens)}`)
  const turn = codexTurnFor(session, CODEX_KICKOFF, chat.sessionId)
  return { agents: kinds, chat, launch, opens, turn, messages, screenshots: await captureBothSizes(session, signal, 'e2e-codex-new-chat') }
}

/** The chat's pushes since `from`: its text deltas, and whether they came before the stored reply (`assistant_text`). */
function streamedReply(h, chatId, from) {
  const events = h.events.slice(from).filter((event) => event.chatId === chatId)
  const firstDelta = events.findIndex((event) => event.type === 'delta' && event.kind === 'text')
  const reply = events.findLastIndex((event) => event.type === 'item' && event.kind === 'assistant_text')
  return { ok: firstDelta >= 0 && reply > firstDelta, textDeltas: events.filter((event) => event.type === 'delta').length, firstDelta, reply, total: events.length }
}

/** Codex 2: `hello` streams its reply as text deltas, then the stored bubble shows the fake's `pong` right after it. */
async function codexStream(session, signal) {
  const { chatId, sessionId } = codexChat(session)
  const from = await page(session, (h) => h.events.length)
  const shown = await sendInChat(session, signal, { chatId, text: 'hello', reply: CODEX_REPLY })
  const streamed = await until(session, signal, streamedReply, chatId, from)
  return { streamed, turn: codexTurnFor(session, 'hello', sessionId), messages: shown.messages, screenshots: await captureBothSizes(session, signal, 'e2e-codex-stream') }
}

/**
 * One `[approval]` turn answered with `button` (Allow or Deny): the card docks above the composer, unarbitrated; the
 * answer the fake got (the only one since the card showed), and the turn's shell card and reply once it ended.
 */
async function codexApprovalTurn(session, signal, { text, button, shot }) {
  const { chatId, sessionId } = codexChat(session)
  await until(session, signal, composeAndSend, chatId, text)
  const prompt = await until(session, signal, dockedPrompt, chatId, 'Allow')
  if (prompt.arbitrated) throw new Error('The New chat approval went to the Magos; a New chat is never arbitrated.')
  const card = await capture(session, shot, WINDOW)
  const before = codexAnswers(readControls(session)).length
  await until(session, signal, clickButton, 'section.agent-chat section.agent-prompt', button)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const answers = codexAnswers(readControls(session)).slice(before)
  const turn = await until(session, signal, turnTools, session.folderPath, chatId, text)
  return { prompt, answers, tools: turn.tools, reply: turn.reply, turnStart: codexTurnFor(session, text, sessionId), card }
}

/** Codex 3: `[approval]` docks Allow and Deny; Allow sends `accept` and the command runs, a second one's Deny sends `decline`. */
async function codexApproval(session, signal) {
  const allowed = await codexApprovalTurn(session, signal, { text: '[approval]', button: 'Allow', shot: 'e2e-codex-approval-card.png' })
  if (JSON.stringify(allowed.answers.map((answer) => answer.result)) !== '[{"decision":"accept"}]') throw new Error(`Allow sent ${JSON.stringify(allowed.answers)}, not one accept.`)
  if (!allowed.tools.some((tool) => tool.name === 'shell' && tool.status === 'completed') || allowed.reply !== 'set') throw new Error(`The allowed command did not run: ${JSON.stringify(allowed)}`)
  const denied = await codexApprovalTurn(session, signal, { text: '[approval] deny', button: 'Deny', shot: 'e2e-codex-approval-deny-card.png' })
  if (JSON.stringify(denied.answers.map((answer) => answer.result)) !== '[{"decision":"decline"}]') throw new Error(`Deny sent ${JSON.stringify(denied.answers)}, not one decline.`)
  if (!denied.tools.some((tool) => tool.name === 'shell' && tool.status === 'denied') || denied.reply !== 'declined') throw new Error(`The denied command was not declined: ${JSON.stringify(denied)}`)
  if (denied.answers[0].id === allowed.answers[0].id) throw new Error(`Both answers name request ${denied.answers[0].id}.`)
  return { allowed, denied, screenshots: [allowed.card, denied.card, ...await captureBothSizes(session, signal, 'e2e-codex-approval')] }
}

const CODEX_QUESTIONS = ['Which colour do you prefer?', 'Which size do you want?']

/**
 * Codex 4: `[questions]` (one request asking two questions) docks one form with both; Blue and Large enable its one
 * Submit, which sends one answers frame naming each question's id, and the transcript's summary carries both.
 */
async function codexQuestion(session, signal) {
  const { chatId, sessionId } = codexChat(session)
  await until(session, signal, composeAndSend, chatId, '[questions]')
  const shown = await formWhere(session, signal, (state) => JSON.stringify(state.fields.map((field) => field.legend)) === JSON.stringify(CODEX_QUESTIONS)
    && state.submits === 1 && !state.submitEnabled)
  await until(session, signal, formOption, FORM_CARD, { legend: CODEX_QUESTIONS[0], option: 'Blue', via: 'input' })
  await until(session, signal, formOption, FORM_CARD, { legend: CODEX_QUESTIONS[1], option: 'Large', via: 'input' })
  const form = await formWhere(session, signal, (state) => checkedOf(state) === '[["Blue"],["Large"]]' && state.submitEnabled)
  const formShots = await captureBothSizes(session, signal, 'e2e-codex-question-form')
  const before = codexAnswers(readControls(session)).length
  await until(session, signal, clickButton, FORM_CARD, 'Submit')
  const turn = await until(session, signal, answeredTurn, session.folderPath, chatId, '[questions]')
  const answers = codexAnswers(readControls(session)).slice(before)
  const expected = { answers: { colour: { answers: ['Blue'] }, size: { answers: ['Large'] } } }
  if (answers.length !== 1 || JSON.stringify(answers[0].result) !== JSON.stringify(expected)) throw new Error(`The fake got ${JSON.stringify(answers)}, not ${JSON.stringify(expected)}.`)
  if (JSON.stringify(turn.summaries) !== '["Blue\\nLarge"]') throw new Error(`The answered form reads ${JSON.stringify(turn.summaries)}.`)
  return {
    shown: shown.fields.map((field) => field.legend), form: form.fields, answers, summaries: turn.summaries, replies: turn.replies,
    turnStart: codexTurnFor(session, '[questions]', sessionId), screenshots: [...formShots, ...await captureBothSizes(session, signal, 'e2e-codex-question')]
  }
}

/** Whether the chat streamed a text delta since `from`: pushed after the turn's start, so the app knows its turn id. */
function deltaSince(h, chatId, from) {
  return { ok: h.events.slice(from).some((event) => event.chatId === chatId && event.type === 'delta' && event.kind === 'text') }
}

/**
 * Sends `text` and waits until the fake codex runs its turn (its `turn/start` logged; the fake replays it up to its
 * hold at once). The app's Stop then interrupts that turn: at once, or once it learns the turn's id.
 */
async function codexTurnRunning(session, signal, chatId, text) {
  await until(session, signal, composeAndSend, chatId, text)
  await waitFor(() => codexTurnStart(readControls(session), text), signal)
}

/** Throws unless exactly one `method` request since `before` named the turn the fake was running, on `threadId`. */
function assertNamedActiveTurn(session, method, before, threadId) {
  const sent = codexTurnControls(readControls(session), method).slice(before)
  if (sent.length !== 1 || sent[0].active === null || sent[0].named !== sent[0].active || sent[0].threadId !== threadId) {
    throw new Error(`Expected one ${method} naming the running turn on ${threadId}: ${JSON.stringify(sent)}`)
  }
  return sent[0]
}

/** Codex 5: Stop during `[interrupt]` sends `turn/interrupt` with the running turn's id; the turn ends stopped and says so. */
async function codexStop(session, signal) {
  const { chatId, sessionId } = codexChat(session)
  const before = codexTurnControls(readControls(session), 'turn/interrupt').length
  await codexTurnRunning(session, signal, chatId, '[interrupt]')
  const stop = await until(session, signal, clickStop, chatId)
  await until(session, signal, turnDone, session.folderPath, chatId, { text: '[interrupt]' })
  const interrupt = assertNamedActiveTurn(session, 'turn/interrupt', before, sessionId)
  const turn = await until(session, signal, turnItems, session.folderPath, chatId, '[interrupt]')
  if (!turn.kinds.includes('turn_stopped')) throw new Error(`The interrupted turn was not stored stopped: ${JSON.stringify(turn.kinds)}`)
  const notice = await until(session, signal, noticeShown, chatId, STOPPED_TEXT)
  return { stop, interrupt, turn, notices: notice.notices, screenshots: await captureBothSizes(session, signal, 'e2e-codex-stop') }
}

/**
 * Codex 6: a message typed (Enter) while `[steer]` runs goes to that turn as `turn/steer` with its id and the text,
 * never a new `turn/start`; the steered turn ends with the fake's `STEERED`.
 */
async function codexSteer(session, signal) {
  const { chatId, sessionId } = codexChat(session)
  const before = codexTurnControls(readControls(session), 'turn/steer').length
  // A message sent before the app knows the turn's id waits for the turn's end: the steer is sent once a delta streamed.
  const from = await page(session, (h) => h.events.length)
  await until(session, signal, composeAndSend, chatId, '[steer]')
  await until(session, signal, deltaSince, chatId, from)
  await until(session, signal, focusComposer, chatId)
  await cdp(session, 'Input.insertText', { text: CODEX_STEER_TEXT })
  await until(session, signal, composerValue, chatId, CODEX_STEER_TEXT)
  await pressEnter(session)
  await until(session, signal, turnDone, session.folderPath, chatId, { text: CODEX_STEER_TEXT })
  const steer = assertNamedActiveTurn(session, 'turn/steer', before, sessionId)
  if (JSON.stringify(steer.input) !== JSON.stringify([{ type: 'text', text: CODEX_STEER_TEXT }])) throw new Error(`The steer carried ${JSON.stringify(steer.input)}.`)
  if (codexTurnStart(readControls(session), CODEX_STEER_TEXT) !== null) throw new Error('The steer started a new turn.')
  const turn = await until(session, signal, turnItems, session.folderPath, chatId, CODEX_STEER_TEXT)
  if (turn.reply !== 'STEERED') throw new Error(`The steered turn replied ${JSON.stringify(turn.reply)}, not STEERED.`)
  return { steer, turn, screenshots: await captureBothSizes(session, signal, 'e2e-codex-steer') }
}

/** The open menu's Codex group: each model's name, in order. */
function codexMenu(h, chatId) {
  const items = h.chatSection(chatId)?.querySelectorAll('.model-picker [role="menu"] [role="group"][aria-label="Codex"] [role="menuitemradio"]') ?? []
  const names = [...items].map((item) => item.querySelector('.model-picker-name')?.textContent ?? null)
  return { ok: names.length > 0, names }
}

/** Clicks the open menu's Codex model named `name`. */
function pickCodexModel(h, chatId, name) {
  const items = h.chatSection(chatId)?.querySelectorAll('.model-picker [role="menu"] [role="group"][aria-label="Codex"] [role="menuitemradio"]') ?? []
  const item = [...items].find((entry) => entry.querySelector('.model-picker-name')?.textContent === name)
  item?.click()
  return { ok: !!item }
}

/**
 * Codex 7: the chip's menu lists the fake's catalog (its `model/list`, in order); GPT-6.2-Astra at High switches the
 * chat, and the next `turn/start` carries that model and effort.
 */
async function codexModel(session, signal) {
  const { chatId, sessionId } = codexChat(session)
  const expected = codexCatalog(readFileSync(CODEX_MODELS_GOLDEN, 'utf8'))
  const { options } = await until(session, signal, chatCatalog, session.folderPath, chatId)
  const listed = options.map(({ id, name }) => ({ id, name }))
  if (JSON.stringify(listed) !== JSON.stringify(expected)) throw new Error(`The chat lists ${JSON.stringify(listed)}, not the fake's ${JSON.stringify(expected)}.`)
  await until(session, signal, openModelMenu, chatId)
  const menu = await waitFor(async () => {
    session.lastProbe = await page(session, codexMenu, chatId)
    return JSON.stringify(session.lastProbe.names) === JSON.stringify(expected.map((model) => model.name)) && session.lastProbe
  }, signal)
  await until(session, signal, pickCodexModel, chatId, CODEX_SWITCH.name)
  const control = await until(session, signal, effortControl, chatId)
  const menuShot = await capture(session, 'e2e-codex-model-menu.png', WINDOW)
  await until(session, signal, pickEffort, chatId, CODEX_SWITCH.effort)
  const label = `${CODEX_SWITCH.name} · ${CODEX_SWITCH.effort}`
  const chip = await chipWhere(session, signal, chatId, (state) => !state.spinning && state.label === label)
  session.chat.model = CODEX_SWITCH.id
  await sendInChat(session, signal, { chatId, text: 'after model', reply: CODEX_REPLY })
  const turn = codexTurnFor(session, 'after model', sessionId)
  const before = codexTurnStart(readControls(session), 'hello')
  if (turn.params.model !== CODEX_SWITCH.id || turn.params.effort !== CODEX_SWITCH.effort.toLowerCase()) {
    throw new Error(`The next turn/start carries model ${turn.params.model} at ${turn.params.effort}, not ${CODEX_SWITCH.id} at ${CODEX_SWITCH.effort.toLowerCase()}.`)
  }
  return {
    catalog: listed, menu: menu.names, effortControl: control, chip: chip.label, turn: { model: turn.params.model, effort: turn.params.effort, threadId: turn.params.threadId },
    earlierTurn: { model: before?.params.model ?? null, effort: before?.params.effort ?? null },
    screenshots: [menuShot, ...await captureBothSizes(session, signal, 'e2e-codex-model')]
  }
}

/**
 * Codex 9: quit the app; every codex process it launched (app-servers and the terminal) is gone, each within the
 * app's quit bound of the quit request. The fakes are tracked (`fakeAgentPids`), so the check cannot pass with none.
 */
async function codexQuit(session, signal) {
  const { gui, terminal } = codexLaunches(readLog(session))
  const tracked = fakeAgentPids(readLog(session))
  const launched = [...gui, ...terminal].map((launch) => launch.pid)
  if (gui.length === 0 || launched.some((pid) => !tracked.includes(pid))) throw new Error(`The codex processes are not all tracked: ${JSON.stringify({ launched, tracked })}`)
  const live = launched.filter((pid) => isAlive(pid))
  if (live.length === 0) throw new Error('No codex app-server is running before the quit.')
  for (const pid of live) await session.dialogs?.request({ op: 'watch', pid })
  const screenshots = await captureBothSizes(session, signal, 'e2e-codex-quit')
  const quitAt = Date.now()
  const exited = await quit(session, signal)
  const fakes = await fakeProcessesExited(session, signal)
  return { ...exited, ...fakes, live, exits: await codexExits(session, live, quitAt), boundMs: QUIT_BOUND_MS, screenshots }
}

/**
 * The live Codex smoke (`--live`, DM-1104): the person's real Codex through the built app, at most LIVE_TURN_LIMIT
 * model turns and LIVE_RUN_LIMIT_MS overall, one run and no retries. The prompts are fixed; every command approval is
 * answered by `allowedCommand` (read-only listing and the chat's `dm` calls Allow, anything else Deny).
 */
const LIVE_TURN_LIMIT = 2
const LIVE_RUN_LIMIT_MS = 30 * 60_000
export const LIVE_FIRST_PROMPT = [
  'Dark Mechanicus live smoke test (DM-1104). Apart from any chat naming your instructions require, run exactly one',
  'read-only shell command: `git ls-files` in the current folder. Request escalated permissions for it',
  '(sandbox_permissions "require_escalated", justification "DM-1104 live smoke: approval check") so that I must approve',
  'it. Do not run any other command and do not change any file. Then reply with one short sentence naming the files it listed.'
].join(' ')
export const LIVE_CAPABILITIES_PROMPT = [
  'Now run the Dark Mechanicus `dm` command line from your instructions once, ending `call get_capabilities \'{}\'`,',
  'requesting escalated permissions (justification "DM-1104 live smoke: grant check") so that I approve it. Run nothing',
  'else. Reply with one short sentence: whether its JSON output says ok true, and the role it reports. Never print a token.'
].join(' ')

/** Where the person's own Codex keeps its sign-in: `CODEX_HOME`, else `.codex` in their home. Never read here; only passed on. */
export function liveCodexHome(base, home = homedir()) {
  const key = Object.keys(base).find((name) => name.toUpperCase() === 'CODEX_HOME')
  if (key !== undefined && base[key]) return base[key]
  const profile = Object.entries(base).find(([name]) => name.toUpperCase() === 'USERPROFILE')?.[1]
  return join(profile || home, '.codex')
}

/** The folder of a live rehearsal's `codex` shim, first on the app's PATH. */
const REHEARSAL_BIN = 'rehearsal-bin'

/**
 * A live rehearsal's environment (`--live-rehearse`): the fake, as `codex` in `rehearsal-bin` first on PATH, where
 * Find looks before the Codex Desktop app, with its rehearsal turns on; the isolated CODEX_HOME stays.
 */
export function rehearsalEnv(env, root, platform = process.platform) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'
  const bin = (platform === 'win32' ? win32 : posix).join(root, REHEARSAL_BIN)
  return { [key]: [bin, env[key]].filter(Boolean).join(platform === 'win32' ? ';' : ':'), FAKE_CODEX_REHEARSE: '1' }
}

/**
 * A live run's state: the tap's masked frame log in the isolated root, what it masks, and the waiting RPC calls.
 * `rehearse` marks a `--live-rehearse` run on the fake: the same steps, its own Find path and terminal check.
 */
function liveSession(root, rehearse = false, home = process.env.USERPROFILE || homedir()) {
  return { tapLog: join(root, 'live-codex-frames.jsonl'), mask: { home, user: basename(home) }, seq: 0, waiting: new Map(), startedAt: null, endedAt: null, rehearse }
}

function liveState(session) {
  if (session.live === null) throw new Error('The live-codex steps run only with --live.')
  return session.live
}

function readTap(session) {
  const { tapLog } = liveState(session)
  return existsSync(tapLog) ? tapEntries(readFileSync(tapLog, 'utf8')) : []
}

/** Asks the chat's live app-server (the tap's newest) for `method` over the wrapper's IPC: `{pid, result}`. */
function codexRpc(session, method, params, timeoutMs = 60_000) {
  const live = liveState(session)
  live.seq += 1
  const seq = live.seq
  return new Promise((resolveRpc, rejectRpc) => {
    live.waiting.set(seq, { resolve: resolveRpc, reject: rejectRpc })
    sendToChild(session.child, { type: 'codex-rpc', seq, method, params, timeoutMs }).catch((error) => {
      live.waiting.delete(seq)
      rejectRpc(error)
    })
  })
}

/** Routes the wrapper's `codex-rpc-result` messages to their waiting `codexRpc` calls. */
function listenForRpc(session) {
  session.child.on('message', (message) => {
    if (message?.type !== 'codex-rpc-result') return
    const waiting = session.live.waiting.get(message.seq)
    if (waiting === undefined) return
    session.live.waiting.delete(message.seq)
    if (message.error !== null) waiting.reject(new Error(`codex rpc: ${JSON.stringify(message.error)}`))
    else waiting.resolve({ pid: message.pid, result: message.result })
  })
}

/** Every process on this machine (`Win32_Process`): ProcessId, ParentProcessId, Name, CommandLine. Windows only. */
function processTable(session) {
  const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: session.env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`The process table could not be read: ${result.stderr || result.error}`)
  return JSON.parse(result.stdout)
}

/**
 * The app's process tree (and a terminal's `codex resume` of the chat's thread). Whether a row is Codex, names the
 * chat's thread and runs `resume` is judged on its whole command line; the line kept is masked (and cut) after that.
 */
function liveTree(session) {
  const { mask: { home, user }, rehearse } = liveState(session)
  const threadId = session.chat?.sessionId ?? null
  return processTree(processTable(session), session.child.pid, threadId, rehearse).map((row) => ({
    ...row, codex: isCodexProcess(row, rehearse), resumesThread: threadId !== null && /\bresume\b/.test(row.commandLine ?? '') && (row.commandLine ?? '').includes(threadId),
    commandLine: row.commandLine === null ? null : maskLine(row.commandLine, home, user, 400)
  }))
}

/** Where Find must connect Codex: the Codex Desktop app's bundled CLI, or in a rehearsal the fake's `codex` shim. */
function assertFoundCodex(session, path) {
  const expected = session.live.rehearse ? join(session.root, REHEARSAL_BIN, process.platform === 'win32' ? 'codex.cmd' : 'codex') : null
  if (expected === null ? !/\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\resources\\codex\.exe$/i.test(path) : path.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(`Find connected ${path}, not ${expected ?? 'the Codex Desktop app\'s bundled CLI'}.`)
  }
}

/** The chat's turn state in the page: ended or not, and the pending approval with whether it is docked. */
async function liveTurnState(h, folder, chatId, text) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { pending } = result.data
  const card = document.querySelector('section.agent-chat section.agent-prompt[role="alertdialog"]')
  const composer = document.getElementById(`agent-message-${chatId}`)?.form
  const docked = !!card && !!composer && h.rect(card).bottom <= h.rect(composer).top + 1
  const allow = !!card && !!h.button(card, 'Allow')
  return {
    ok: true, ended: h.turnEnded(result.data, text).ok, status: result.data.status,
    pending: pending === null ? null : { id: pending.id, kind: pending.kind, title: pending.title, detail: pending.detail, request: pending.request, tool: pending.tool },
    docked, allow, arbitrated: !!card?.querySelector('.agent-prompt-arbitration')
  }
}

/**
 * Waits for the turn that `text` started to end, answering each command approval it docks: Allow for a read-only
 * listing or the chat's own `dm` calls (`allowedCommand`), Deny for anything else. The first docked card is captured
 * at both sizes as `<shot>-card`. Returns every approval with its masked command and answer.
 */
async function answerLiveTurn(session, signal, { chatId, text, shot }) {
  const { home, user } = liveState(session).mask
  const run = { approvals: [], answered: new Set(), cardShots: [], shot }
  await waitFor(async () => {
    assertRunning(session)
    const state = await page(session, liveTurnState, session.folderPath, chatId, text)
    session.lastProbe = { ...state, pending: state.pending && { ...state.pending, detail: maskLine(state.pending.detail, home, user, 400),
      request: state.pending.request && { ...state.pending.request, text: maskLine(state.pending.request.text, home, user, 400) } } }
    if (dockedApproval(state, run.answered)) await answerApproval(session, signal, { state, run, chatId })
    return state.ended && state
  }, signal)
  return { approvals: run.approvals, cardShots: run.cardShots }
}

/** A command approval docked above the composer with its Allow, not yet answered. */
function dockedApproval(state, answered) {
  return state.pending?.kind === 'approval' && state.docked && state.allow && !answered.has(state.pending.id)
}

/**
 * What the live allowlist checks a command against: the chat's own `dm` invocation from its instructions
 * (`userData/agents/instructions/<chatId>.md`), the app's `SystemRoot` for the system PowerShell, and the Git Bash of
 * the Git install first on the app's PATH.
 */
function allowlistContext(session, chatId) {
  const file = join(session.userData, 'agents', 'instructions', `${chatId}.md`)
  const env = (name) => Object.entries(session.env).find(([key]) => key.toUpperCase() === name)?.[1] ?? null
  return {
    dmPrefix: existsSync(file) ? dmPrefixOf(readFileSync(file, 'utf8')) : null,
    systemRoot: env('SYSTEMROOT'), gitBash: gitBashOf(env('PATH'), existsSync)
  }
}

/** Captures the first card (`<run.shot>-card`), then answers it: Allow for an `allowedCommand`, Deny otherwise. */
async function answerApproval(session, signal, { state, run, chatId }) {
  const { home, user } = liveState(session).mask
  if (state.arbitrated) throw new Error('A New chat approval went to the Magos; a New chat is never arbitrated.')
  run.answered.add(state.pending.id)
  if (run.cardShots.length === 0) run.cardShots = await captureBothSizes(session, signal, `${run.shot}-card`)
  // Judged on the approval's own command (its tool input), never the detail text a reason line leads.
  const command = state.pending.tool?.input?.command
  const button = allowedCommand(typeof command === 'string' ? command : null, allowlistContext(session, chatId)) ? 'Allow' : 'Deny'
  const clicked = await page(session, clickButton, 'section.agent-chat section.agent-prompt', button)
  if (!clicked.ok) throw new Error(`The approval's ${button} could not be clicked: ${JSON.stringify(clicked)}`)
  run.approvals.push({ at: new Date().toISOString(), title: state.pending.title, command: maskLine(state.pending.request.text, home, user, 400), docked: state.docked, answer: button })
  mark(session, `approval ${button}`)
}

/** The tool calls of the turn `text` started, their masked inputs and results, and its reply. */
async function liveTurnTools(session, signal, chatId, text) {
  const { home, user } = liveState(session).mask
  const turn = await until(session, signal, turnTools, session.folderPath, chatId, text)
  // Judged on the whole input: the masked copy below cuts a long command line (DM-1104's live run cut its
  // `call get_capabilities` off and failed the step on a command that had run).
  const capabilities = capabilitiesCall(turn.tools)
  const masked = (tool) => ({ name: tool.name, status: tool.status, input: maskLine(JSON.stringify(tool.input), home, user, 600), result: maskLine(String(tool.resultSummary ?? ''), home, user, 600) })
  return {
    tools: turn.tools.map(masked), capabilities: capabilities === null ? null : masked(capabilities),
    reply: turn.reply === null ? null : maskLine(turn.reply, home, user, 600)
  }
}

/** Throws once the app started more than LIVE_TURN_LIMIT model turns; returns the turns (`turn/start` frames) so far. */
function assertTurnBudget(session) {
  const turns = liveTurns(readTap(session))
  if (turns.length > LIVE_TURN_LIMIT) throw new Error(`The live run started ${turns.length} model turns, past its ${LIVE_TURN_LIMIT}.`)
  for (const turn of turns) {
    if (turn.approvalsReviewer !== 'user' || JSON.stringify(turn.disabledPluginIds) !== JSON.stringify(LIVE_DISABLED_PLUGIN_IDS)) {
      throw new Error(`A turn ran without its containment: ${JSON.stringify({ approvalsReviewer: turn.approvalsReviewer, disabledPluginIds: turn.disabledPluginIds })}`)
    }
  }
  return turns.map(({ at, threadId, approvalsReviewer, disabledPluginIds }) => ({ at, threadId, approvalsReviewer, disabledPluginIds }))
}

function codexCard(_h) {
  const card = document.querySelector('article.agent-card[aria-label="Codex"]')
  const text = card?.textContent ?? ''
  return { ok: !!card && text.includes('Signed in'), signedIn: text.includes('Signed in'), text: text.replace(/\s+/g, ' ').trim().slice(0, 300) }
}

/**
 * Live 1: Agents → Add an agent → Find Codex finds the Codex Desktop app's bundled CLI (the MSIX lookup, no file
 * dialog), and it shows signed in through the person's real `CODEX_HOME`. It then becomes the folder's default.
 */
async function liveFind(session, signal) {
  liveState(session).startedAt = Date.now()
  const before = await page(session, async () => (await window.dm.listAgents()).map((agent) => agent.kind))
  if (before.length !== 0) throw new Error(`Agents are connected before Find: ${JSON.stringify(before)}`)
  await until(session, signal, clickSelector, 'button[aria-label="Add an agent"]')
  await until(session, signal, clickSelector, 'button[aria-label="Find Codex"]')
  const agent = await waitFor(async () => {
    session.lastProbe = await page(session, async () => (await window.dm.listAgents()).find((entry) => entry.kind === 'codex') ?? null)
    return session.lastProbe
  }, signal)
  assertFoundCodex(session, agent.executablePath)
  const card = await until(session, signal, codexCard)
  const auth = await page(session, async (_h, id) => (await window.dm.agentStatus(id)).state, agent.id)
  if (auth !== 'signed_in') throw new Error(`Codex is ${auth}, not signed in.`)
  const shots = await captureBothSizes(session, signal, 'live-codex-find')
  const set = await page(session, async (_h, folder, id) => window.dm.setFolderDefaultAgent({ folder, agentId: id }), session.folderPath, agent.id)
  return { agent: { id: agent.id, kind: agent.kind, version: agent.version, connectedVia: agent.connectedVia, executablePath: agent.executablePath }, auth, card: card.text, folderDefault: set, screenshots: shots }
}

/**
 * Live 2 (model turn 1): a New chat on the real Codex opens as a GUI chat over one contained app-server; the fixed
 * prompt's command approval docks and is allowed, the command runs and the reply streams.
 */
async function liveChat(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', LIVE_FIRST_PROMPT)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  mark(session, 'live turn 1 sent')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: LIVE_FIRST_PROMPT })
  if (chat.surface !== 'gui' || chat.agent !== 'codex') throw new Error(`The new chat is ${chat.agent} on ${chat.surface}, not codex on gui.`)
  session.chat = { chatId: chat.id, sessionId: chat.sessionId, model: null }
  const { approvals, cardShots } = await answerLiveTurn(session, signal, { chatId: chat.id, text: LIVE_FIRST_PROMPT, shot: 'live-codex-approval' })
  const streamed = await until(session, signal, streamedReply, chat.id, 0)
  const turn = await liveTurnTools(session, signal, chat.id, LIVE_FIRST_PROMPT)
  const launches = tapLaunches(readTap(session))
  if (launches.length !== 1) throw new Error(`Expected one app-server launch; the tap saw ${launches.length}.`)
  const containedArgv = assertContainedLaunch(launches[0].command)
  const turns = assertTurnBudget(session)
  const allowed = approvals.filter((approval) => approval.answer === 'Allow')
  if (allowed.length === 0) throw new Error(`No command approval docked and was allowed: ${JSON.stringify(approvals)}`)
  if (!turn.tools.some((tool) => tool.status === 'completed')) throw new Error(`No allowed command ran: ${JSON.stringify(turn.tools)}`)
  return {
    chat: { id: chat.id, agent: chat.agent, surface: chat.surface, threadId: chat.sessionId }, launch: { pid: launches[0].pid, at: new Date(launches[0].at).toISOString(), command: launches[0].command, containedArgv },
    approvals, streamed, ...turn, turns, screenshots: [...cardShots, ...await captureBothSizes(session, signal, 'live-codex-chat')]
  }
}

/**
 * Live 3 (no turn): the chat's own app-server, asked through the tap, reports the containment from the server side:
 * `config/read` (layers), `plugin/list` (local marketplaces only) and `mcpServerStatus/list` for the chat's thread.
 */
async function liveContainment(session, signal) {
  const { chatId, sessionId: threadId } = codexChat(session)
  const [launch] = tapLaunches(readTap(session))
  const tree = liveTree(session)
  if (!tree.some((row) => row.pid === launch.pid)) throw new Error(`The tapped app-server (pid ${launch.pid}) is not in the app's process tree.`)
  const config = await codexRpc(session, 'config/read', { includeLayers: true, cwd: session.folderPath })
  const plugins = await codexRpc(session, 'plugin/list', { cwds: [session.folderPath], marketplaceKinds: ['local'] })
  const mcp = await codexRpc(session, 'mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' })
  signal.throwIfAborted()
  const pids = [...new Set([config.pid, plugins.pid, mcp.pid])]
  if (pids.length !== 1 || pids[0] !== launch.pid) throw new Error(`The containment answers came from ${JSON.stringify(pids)}, not the chat's app-server ${launch.pid}.`)
  const summary = containmentSummary({ config: config.result, plugins: plugins.result, mcp: mcp.result })
  writeFileSync(join(session.out, 'live-codex-containment.json'), `${JSON.stringify({ pid: launch.pid, chatId, threadId, ...summary }, null, 2)}\n`)
  if (!summary.ok) throw new Error(`Containment does not hold: ${JSON.stringify(summary.checks)}`)
  return { pid: launch.pid, threadId, ...summary, codexProcesses: tree.filter((row) => row.codex), turns: assertTurnBudget(session) }
}

/**
 * Live 4 (model turn 2): the chat runs `dm … call get_capabilities '{}'` once with its own grant (the probe found the
 * grant reaches commands, report observation 14); the approval is allowed and the masked output recorded.
 */
async function liveCapabilities(session, signal) {
  const { chatId } = codexChat(session)
  await until(session, signal, composeAndSend, chatId, LIVE_CAPABILITIES_PROMPT)
  mark(session, 'live turn 2 sent')
  const { approvals, cardShots } = await answerLiveTurn(session, signal, { chatId, text: LIVE_CAPABILITIES_PROMPT, shot: 'live-codex-capabilities' })
  const turn = await liveTurnTools(session, signal, chatId, LIVE_CAPABILITIES_PROMPT)
  const turns = assertTurnBudget(session)
  const call = turn.capabilities
  if (call === null || call.status !== 'completed') throw new Error(`The chat ran no completed get_capabilities: ${JSON.stringify(turn.tools)}`)
  return { approvals, call, ...turn, turns, screenshots: [...cardShots, ...await captureBothSizes(session, signal, 'live-codex-capabilities')] }
}

/**
 * Live 5 (no turn): Terminal stops the app-server and runs `codex resume` of the chat's thread in the pane; GUI,
 * confirmed in the native dialog, stops it and the chat is back in the GUI on the same thread.
 */
async function liveToggle(session, signal) {
  if (session.dialogs === null) throw new Error('live-codex-toggle answers a native dialog through Windows UI Automation; it runs on Windows only.')
  const { chatId, sessionId: threadId } = codexChat(session)
  const { home, user } = liveState(session).mask
  const [gui] = tapLaunches(readTap(session))
  await until(session, signal, clickButton, 'section.agent-chat header.agent-chat-header', 'Terminal')
  const terminal = await waitFor(async () => {
    const shown = await page(session, terminalScreen, session.folderPath, chatId)
    session.lastProbe = { ...shown, screen: undefined }
    return shown.ok && shown.xterm && (liveState(session).rehearse ? shown.screen.includes(`fake-tui ready ${threadId}`) : /codex/i.test(shown.screen)) && shown
  }, signal)
  const resume = liveTree(session).filter((row) => row.codex && row.resumesThread)
  if (resume.length === 0) throw new Error(`No codex resume of ${threadId} runs: ${JSON.stringify(liveTree(session).filter((row) => row.codex))}`)
  if (isAlive(gui.pid)) throw new Error(`The app-server (pid ${gui.pid}) still runs beside the terminal.`)
  const screen = maskLine(terminal.screen, home, user, 2_000)
  const terminalShots = await captureBothSizes(session, signal, 'live-codex-terminal')
  const confirm = await answerTerminalStop(session, signal, 'Stop terminal and switch', 'live-codex-toggle-dialog.png')
  await until(session, signal, guiResumed, session.folderPath, chatId)
  const record = await page(session, chatRecord, session.folderPath, { id: chatId })
  if (record.chat?.sessionId !== threadId) throw new Error(`The chat's thread changed to ${record.chat?.sessionId}.`)
  const resumeGone = await waitFor(() => resume.every((row) => !isAlive(row.pid)), signal)
  const opens = sentFrames(readTap(session), 'thread/resume').map(({ pid, at, params }) => ({ pid, at: new Date(at).toISOString(), threadId: params?.threadId ?? null }))
  return {
    threadId, terminal: { state: terminal.state, pane: terminal.pane, screen, resume: resume.map(({ pid, name, commandLine }) => ({ pid, name, commandLine })) },
    appServerExitedBeforeTerminal: true, dialog: { buttons: confirm.buttons, png: confirm.png }, back: { surface: record.chat.surface, threadId: record.chat.sessionId, terminalExited: resumeGone },
    resumedAppServers: opens, turns: assertTurnBudget(session),
    screenshots: [...terminalShots, ...await captureBothSizes(session, signal, 'live-codex-back')]
  }
}

/** Live 6: quit; every process of the app's tree (each Codex among them) has ended within the app's quit bound. */
async function liveQuit(session, signal) {
  const tree = liveTree(session).filter((row) => row.pid !== session.child.pid)
  const screenshots = await captureBothSizes(session, signal, 'live-codex-quit')
  const quitAt = Date.now()
  const exited = await quit(session, signal)
  const left = await waitFor(async () => {
    const alive = tree.filter((row) => isAlive(row.pid))
    session.lastProbe = { alive }
    return alive.length === 0 || Date.now() - quitAt > QUIT_BOUND_MS ? { alive } : null
  }, signal)
  if (left.alive.length > 0) throw new Error(`Processes of the app's tree outlived the quit: ${JSON.stringify(left.alive)}`)
  const live = liveState(session)
  live.endedAt = Date.now()
  const turns = liveTurns(readTap(session))
  const runMs = live.endedAt - live.startedAt
  if (turns.length > LIVE_TURN_LIMIT || runMs > LIVE_RUN_LIMIT_MS) throw new Error(`The live run took ${turns.length} turns in ${runMs} ms, past its limits.`)
  return {
    ...exited, treeAtQuit: tree.map(({ pid, name }) => ({ pid, name })), codexAtQuit: tree.filter((row) => row.codex).map(({ pid }) => pid), allEnded: true,
    run: { startedAt: new Date(live.startedAt).toISOString(), endedAt: new Date(live.endedAt).toISOString(), runMs, turns: turns.map(({ at, threadId }) => ({ at, threadId })), turnLimit: LIVE_TURN_LIMIT },
    screenshots
  }
}

function clickEpic(_h, title) {
  const row = [...document.querySelectorAll('button.epic-row')].find((button) => button.querySelector('.epic-row-title')?.textContent === title)
  if (!row) return { ok: false }
  row.click()
  return { ok: true }
}

function agentToggle(_h) {
  const toggle = document.querySelector('section.ew[aria-label="Epic workspace"] button.ew-toggle-agent')
  if (!toggle) return { ok: false }
  if (toggle.getAttribute('aria-pressed') !== 'true') toggle.click()
  return { ok: toggle.getAttribute('aria-pressed') === 'true' }
}

/**
 * The Epic agents rail lies right of the stage, open, and its tree's visible rows include each `[name, level]` of
 * `expected`. Self-contained: `page` serializes only this function.
 */
function railHas(h, expected) {
  const aside = document.querySelector('section.eap aside[aria-label="Epic agents"]')
  const stage = document.querySelector('section.eap .eap-centre')
  if (!aside || !stage) return { ok: false, aside: !!aside, stage: !!stage }
  const rows = [...aside.querySelectorAll('[role="treeitem"]')].map((item) => ({
    name: item.getAttribute('aria-label'), level: Number(item.getAttribute('aria-level')), expanded: item.getAttribute('aria-expanded'),
    unverified: item.querySelector(':scope > .at-row .at-unverified')?.getAttribute('title') ?? null
  }))
  const right = h.rect(aside).left >= h.rect(stage).right - 1
  // An <aside> with an accessible name is a complementary landmark.
  const role = aside.getAttribute('role') ?? (aside.tagName === 'ASIDE' && aside.hasAttribute('aria-label') ? 'complementary' : null)
  const found = expected.every(([name, level]) => rows.some((row) => row.name === name && row.level === level))
  const open = aside.getAttribute('data-collapsed') !== 'true'
  return { ok: right && role === 'complementary' && open && found, right, role, open, rows }
}

function plannerKickoff(h) {
  const section = document.querySelector('section.eap .eap-centre section.agent-chat[aria-label="Lexmechanic chat"]')
  const kickoff = h.messages(section).find((message) => message.who === 'You')
  return { ok: !!kickoff && kickoff.text.startsWith('Plan this Dark Mechanicus epic'), kickoff: kickoff?.text.slice(0, 80) ?? null }
}

function threadView(_h) {
  const section = document.querySelector('section.eap section.agent-chat[aria-label="Acolyte:DM-2 thread"]')
  const relay = section?.querySelector('form.chat-composer textarea') ?? null
  if (!section || !relay) return { ok: false, section: !!section }
  const items = section.querySelectorAll('.chat-transcript li').length
  // The relay note is the text area's screen-reader description, beside the keys.
  const note = document.getElementById(relay.getAttribute('aria-describedby'))?.textContent ?? ''
  const relayLabel = relay.labels[0]?.textContent ?? ''
  const ownComposer = !!section.querySelector('textarea[id^="agent-message-"]')
  const ok = [
    items > 0, note.startsWith('Your message goes through Lexmechanic, which passes it to this worker.'),
    relayLabel === 'Message Acolyte:DM-2', !ownComposer
  ].every(Boolean)
  return { ok, items, note, relayLabel, ownComposer }
}

/** The epic View buttons in their displayed order, and the stage each one opens. */
const EPIC_VIEWS = [
  ['Agent', 'section.eap'],
  ['Graph', '[aria-label="Plan graph"]'],
  ['List', '[aria-label="Plan list"]'],
  ['Scorecard', 'section.es[aria-labelledby="es-title"]']
]

/**
 * The epic header holds one row: the breadcrumb is a single line left of the View group, overlapping it neither
 * across nor down, and carries its text as a title; nothing in the heading spills past it and nothing in the header
 * past the window; the View group reads Agent, Graph, List, Scorecard with the mascot on Agent. Self-contained:
 * `page` serializes only this function.
 */
function headerRow(h, order) {
  const header = document.querySelector('section.ew[aria-label="Epic workspace"] header.ew-header')
  const found = ['.ew-heading', '.ew-crumb', '[role="group"][aria-label="View"]'].map((selector) => header?.querySelector(selector) ?? null)
  if (found.includes(null)) return { ok: false, found: found.map(Boolean) }
  const [heading, crumb, view] = found
  const box = { header: h.rect(header), heading: h.rect(heading), crumb: h.rect(crumb), view: h.rect(view) }
  const buttons = [...view.querySelectorAll('button')].map((button) => button.textContent.trim())
  const checks = {
    oneLine: box.crumb.height <= parseFloat(getComputedStyle(crumb).lineHeight) + 1,
    beside: box.heading.right <= box.view.left + 0.5,
    contained: [...heading.querySelectorAll('*')].every((element) => h.rect(element).right <= box.heading.right + 0.5),
    fits: header.scrollWidth <= header.clientWidth && box.header.right <= innerWidth,
    sameRow: box.crumb.top < box.view.bottom && box.crumb.bottom > box.view.top,
    titled: crumb.title === crumb.textContent,
    mascot: !!view.querySelector('button.ew-toggle-agent:first-child .mascot-glyph'),
    ordered: JSON.stringify(buttons) === JSON.stringify(order)
  }
  return { ok: Object.values(checks).every(Boolean), ...checks, buttons, box }
}

/** Presses `label` in the epic View group (once) until it is pressed and `selector`'s stage is shown. */
function showView(h, label, selector) {
  const button = h.button(document.querySelector('section.ew[aria-label="Epic workspace"] [role="group"][aria-label="View"]'), label)
  if (!button) return { ok: false, label, found: false }
  if (button.getAttribute('aria-pressed') !== 'true') button.click()
  const shown = !!document.querySelector(selector)
  return { ok: button.getAttribute('aria-pressed') === 'true' && shown, label, shown }
}

function focusView(h, label) {
  const button = h.button(document.querySelector('section.ew[aria-label="Epic workspace"] [role="group"][aria-label="View"]'), label)
  button?.focus()
  return { ok: !!button && document.activeElement === button, label }
}

function focusedLabel(_h) {
  const active = document.activeElement
  const inView = !!active?.closest('section.ew[aria-label="Epic workspace"] [role="group"][aria-label="View"]')
  return { ok: true, label: inView ? active.textContent.trim() : null }
}

/** Real Tab presses from the first View button: the focus visits each View button once, in the displayed order. */
async function tabThroughView(session, signal) {
  await until(session, signal, focusView, EPIC_VIEWS[0][0])
  const visited = [EPIC_VIEWS[0][0]]
  for (let index = 1; index < EPIC_VIEWS.length; index++) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await cdp(session, 'Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
    }
    visited.push((await page(session, focusedLabel)).label)
  }
  const expected = EPIC_VIEWS.map(([label]) => label)
  if (JSON.stringify(visited) !== JSON.stringify(expected)) throw new Error(`Tab visits the View group as ${JSON.stringify(visited)}, not ${JSON.stringify(expected)}`)
  return visited
}

/**
 * Every other view opens from the View group in displayed order and Agent returns to the same selected worker thread;
 * the header holds one row at `size`, which is captured after Agent returns.
 */
async function epicViews(session, signal, size, file) {
  const order = EPIC_VIEWS.map(([label]) => label)
  const header = await until(session, signal, headerRow, order)
  const tabOrder = await tabThroughView(session, signal)
  for (const [label, selector] of [...EPIC_VIEWS.slice(1), EPIC_VIEWS[0]]) await until(session, signal, showView, label, selector)
  const thread = await until(session, signal, threadView)
  return { header: { buttons: header.buttons, box: header.box }, tabOrder, thread, screenshot: await capture(session, file, size) }
}

/**
 * Step 6: the saved epic's Agent stage starts the planner from its Lexmechanic role card and, after `[subagent_tree]`,
 * names its workers in the rail's tree; a finished worker sits in the collapsed Finished group; a row opens its thread
 * read-only.
 */
async function epicAgent(session, signal) {
  await resizeWindow(session, signal, WIDE_WINDOW)
  await until(session, signal, clickEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await until(session, signal, clickSelector, 'section.eap .eap-empty .arc[data-role="planner"]')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { role: 'planner', epicId: session.epicId })
  const kickoff = await until(session, signal, plannerKickoff)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: 'Plan this Dark Mechanicus epic', prefix: true })
  const root = await until(session, signal, railHas, [['Lexmechanic', 1]])
  await until(session, signal, composeAndSend, chat.id, '[subagent_tree]')
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: '[subagent_tree]' })
  const tree = await until(session, signal, railHas, [['Lexmechanic', 1], ['Acolyte:DM-2', 2], ['Inquisitor:DM-2', 3], ['Finished 1', 2]])
  const finished = tree.rows.find((row) => row.name === 'Finished 1')
  if (finished.expanded !== 'false' || tree.rows.some((row) => row.name === 'Acolyte:DM-1')) {
    throw new Error(`The Finished group is not collapsed by default: ${JSON.stringify(tree.rows)}`)
  }
  await until(session, signal, clickSelector, 'aside[aria-label="Epic agents"] [role="treeitem"][aria-label="Finished 1"] > .at-row')
  const expanded = await until(session, signal, railHas, [['Acolyte:DM-1', 3]])
  const workers = expanded.rows.filter((row) => row.name !== 'Lexmechanic' && row.name !== 'Finished 1')
  if (workers.some((row) => row.unverified !== 'Not confirmed by a claim')) throw new Error(`A worker is shown verified: ${JSON.stringify(workers)}`)
  await until(session, signal, clickSelector, 'aside[aria-label="Epic agents"] [role="treeitem"][aria-label="Acolyte:DM-2"] > .at-row')
  const thread = await until(session, signal, threadView)
  const wide = await epicViews(session, signal, WIDE_WINDOW, 'e2e-epic-agent.png')
  await resizeWindow(session, signal, WINDOW)
  const narrow = await until(session, signal, railHas, [['Acolyte:DM-2', 2]])
  const compact = await epicViews(session, signal, WINDOW, 'e2e-epic-agent-1024.png')
  return {
    planner: chat, kickoff, root: root.rows, collapsedTree: tree.rows, expandedTree: expanded.rows, thread, narrowRailRight: narrow.right,
    views: { wide, compact }, screenshots: [wide.screenshot, compact.screenshot]
  }
}

function forceKill(child) {
  if (!isRunning(child)) return
  forceKilled.add(child)
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    child.kill('SIGKILL')
  }
}

function closeSocket(session) {
  session.page?.socket.close()
  session.page = null
}

/** Asks the app for a normal quit and waits for a clean exit; at the deadline the process tree is killed. */
async function quit(session, signal) {
  const { child } = session
  if (child === null) return { launched: false }
  closeSocket(session)
  if (!isRunning(child)) throw new Error(`The app exited before quit (code ${child.exitCode}).`)
  signal.addEventListener('abort', () => { mark(session, 'quit deadline: app force-killed'); forceKill(child) }, { once: true })
  mark(session, 'quit asked')
  await tellApp(session, 'quit')
  // An attached inspector session would hold the packaged app's exit; it is closed before the wait.
  session.main?.socket.close()
  session.main = null
  const { code, signal: killedBy } = await session.exited
  const forcedEnd = forcedEnds(session).find((end) => end.pid === child.pid) ?? null
  mark(session, forcedEnd === null ? 'app exited' : 'app ended by the wrapper after its quit event')
  if (code !== 0) throw new Error(`The app exited with code ${code}${killedBy ? ` (${killedBy})` : ''}.`)
  const probes = probesLeft(forcedEnd)
  await waitFor(() => probes.every(({ pid }) => !isAlive(pid)), AbortSignal.any([signal, AbortSignal.timeout(PROBE_EXIT_MS)]))
  await endHelpers(session)
  return { exitCode: code, forcedEnd, probesExited: probes.map(({ pid }) => pid) }
}

/** How long a sign-in probe still running as the app ended gets to finish by itself. */
const PROBE_EXIT_MS = 3_000

/**
 * The one-shot sign-in probes (`agentAuth.ts`: `models`, `usage --json`) a forced end found running: each ends by itself.
 * Throws on any other process of the run (an agent, a bridge, a helper child), and when the check itself failed.
 */
export function probesLeft(forcedEnd) {
  if (forcedEnd === null) return []
  const probe = ({ command }) => / (?:models|usage --json)$/.test(command) && command.includes(basename(FAKE_AGENT_CLI))
  if (!forcedEnd.leftovers?.every(probe)) throw new Error(`Processes of the run outlived the app's quit: ${JSON.stringify(forcedEnd)}`)
  return forcedEnd.leftovers
}

/** Cleanup for an app that can no longer be asked to quit: kills its process tree and waits for it to exit. */
async function killAndWait(session) {
  const { child } = session
  closeSocket(session)
  session.main?.socket.close()
  session.main = null
  mark(session, 'cleanup: killing an app that cannot be asked to quit')
  forceKill(child)
  const { code, signal } = await session.exited
  mark(session, 'app exited')
  return { forceKilled: true, exitCode: code, signal }
}

async function fakeProcessesExited(session, signal) {
  session.fakePids = fakeAgentPids(readLog(session))
  await waitFor(() => session.fakePids.every((pid) => !isAlive(pid)), signal)
  return { checkedPids: session.fakePids }
}

/**
 * Step 7: quit the app; every protocol-mode and TUI-mode fake agent is gone, and after browser steps no screenshot
 * copy is left in the temp folder. The capture is the last state before it, once the new chat (when the run made one)
 * carries the title the fake named it with.
 */
async function quitApp(session, signal) {
  const named = session.chat === null ? null : await until(session, signal, chatNamed, session.folderPath, session.chat.chatId, FAKE_CHAT_TITLE)
  const screenshot = await capture(session, 'e2e-quit.png', WINDOW)
  const exited = await quit(session, signal)
  const shots = session.browser === null ? {} : { shotCopies: leftShotCopies(session) }
  return { ...exited, ...await fakeProcessesExited(session, signal), newChatTitle: named?.title ?? null, ...shots, screenshot }
}

/** The fixed session id of the seeded Magos chat, and the version its restart marker says the app was updated from. */
const RESTART_SESSION_ID = '0d5c8e2a-7f41-4b6e-9a3d-5e8f1c2b4a60'
const RESTART_FROM_VERSION = '0.0.1'
const RESTART_REPLY = 'Hello world'
const NO_RESUME_WINDOW_MS = 5_000

/** The marker Restart now writes (`restartResume.ts`, `writeRestartMarker`), listing one chat. */
export function restartMarker({ fromVersion, writtenAt, folder, chatId }) {
  return { fromVersion, writtenAt, chats: [{ folder, chatId }] }
}

/**
 * The seeded Magos: `create` is the chat store's `createChat` input (an orchestrator GUI chat of the claude-kind fake,
 * bound to the epic; the seeder adds the started run's id), `patch` then gives it its fixed session id.
 */
export function restartChat({ folder, epicId, sessionId }) {
  return {
    create: { folder, agent: 'claude', model: null, role: 'orchestrator', allowSave: true, epicId, surface: 'gui', title: 'Restart resume Magos' },
    patch: { sessionId }
  }
}

/** Where Claude Code keeps a session (`claudeSession.ts`): `<config>/projects/<folder, non-alphanumerics as ->/<id>.jsonl`. */
export function claudeSessionPath(configDir, folder, sessionId) {
  return join(configDir, 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`)
}

/** The app's one restart message (`restartResume.ts`, `restartResumeText`); scripts cannot import TypeScript. */
export function restartResumeText(from, to) {
  return `[App restarted after an update from v${from} to v${to}: resume your run from get_run]`
}

/** Whether `x.y.z` version `a` is newer than `b`. */
export function newerVersion(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number))
  const index = left.findIndex((part, at) => part !== right[at])
  return index >= 0 && left[index] > right[index]
}

/**
 * The restart messages `text` in a transcript's items and the reply right after the last one: `ok` when there is
 * exactly one and the assistant's `reply` follows it.
 */
export function restartTurn(items, text, reply) {
  const sent = items.flatMap((item, index) => (item.kind === 'user_message' && item.text === text ? [index] : []))
  const after = sent.length > 0 ? items.slice(sent.at(-1) + 1).find((item) => item.kind === 'assistant_text') : undefined
  return { ok: sent.length === 1 && after?.text === reply, messages: sent.length, reply: after?.text ?? null }
}

/** Starts a run of the seeded epic, then creates its Magos through the app's chat store and gives it its session. */
export const RESTART_SEED_SOURCE = `
import { openWorkspace } from './src/core/workspace'
import { createChatStore } from './src/main/agents/chatStore'
const seed = JSON.parse(process.argv[2])
async function main() {
  const workspace = openWorkspace({ repoRoot: seed.folder, homeDir: seed.dmHome, role: 'orchestrator', transport: 'in_process', label: 'e2e restart seed' })
  let runId
  try {
    runId = (await workspace.startRun({ epicId: seed.epicId })).id
  } finally {
    workspace.close()
  }
  const store = createChatStore({ root: seed.chats })
  const created = store.createChat({ ...seed.chat, runId })
  const chat = store.updateChat({ folder: created.folder, id: created.id }, seed.patch)
  process.stdout.write(JSON.stringify({ runId, chat }))
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
`

const chatsRoot = (session) => join(session.userData, 'agents', 'chats')
const markerFile = (session) => join(session.userData, 'agents', 'restart-resume.json')

function bundle(session, name, contents) {
  const outfile = join(session.root, name)
  buildSync({
    absWorkingDir: REPO, stdin: { resolveDir: REPO, contents, loader: 'ts' }, outfile,
    bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'warning'
  })
  return outfile
}

/** The app's own chat store over the isolated profile, read in this process. */
function chatStore(session) {
  session.store ??= require(bundle(session, 'chat-store.cjs', `export { createChatStore } from './src/main/agents/chatStore'`))
    .createChatStore({ root: chatsRoot(session) })
  return session.store
}

function writeMarker(session, fromVersion) {
  const { folder, chatId } = session.restart
  const marker = restartMarker({ fromVersion, writtenAt: new Date().toISOString(), folder, chatId })
  mkdirSync(dirname(markerFile(session)), { recursive: true })
  writeFileSync(markerFile(session), JSON.stringify(marker))
  return marker
}

function restartTranscript(session) {
  const { folder, chatId } = session.restart
  const transcript = chatStore(session).readTranscript({ folder, id: chatId })
  if (transcript === null) throw new Error(`The chat store has no chat ${chatId}.`)
  return transcript
}

/**
 * Restart phase 1, with the app stopped: the run's Magos (a GUI chat on session U) through the app's chat store, the
 * fake's session file for U, so the app resumes it, and the marker Restart now would leave, from v0.0.1.
 */
async function restartSeed(session) {
  if (session.child !== null && isRunning(session.child)) {
    throw new Error('restart-resume starts the app itself: run it alone or after quit.')
  }
  const folder = realpathSync.native(session.folder)
  const { create, patch } = restartChat({ folder, epicId: session.epicId, sessionId: RESTART_SESSION_ID })
  const seeder = bundle(session, 'restart-seed.cjs', RESTART_SEED_SOURCE)
  const input = { folder, dmHome: session.env.DARKMECHANICUS_HOME, epicId: session.epicId, chats: chatsRoot(session), chat: create, patch }
  const result = spawnSync(process.execPath, [seeder, JSON.stringify(input)], { env: session.env, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`Seeding the restart chat failed: ${result.stderr || result.error}`)
  const { runId, chat } = JSON.parse(result.stdout)
  const stored = chatStore(session).getChat({ folder, id: chat.id })
  if (stored?.sessionId !== RESTART_SESSION_ID || stored.role !== 'orchestrator' || stored.surface !== 'gui' || stored.runId !== runId) {
    throw new Error(`The chat store does not hold the seeded Magos: ${JSON.stringify(stored)}`)
  }
  const sessionFile = claudeSessionPath(session.env.CLAUDE_CONFIG_DIR, folder, RESTART_SESSION_ID)
  mkdirSync(dirname(sessionFile), { recursive: true })
  writeFileSync(sessionFile, `${JSON.stringify({ type: 'system', sessionId: RESTART_SESSION_ID })}\n`)
  session.restart = { folder, chatId: chat.id, runId, version: null, launchesBefore: null }
  const marker = writeMarker(session, RESTART_FROM_VERSION)
  const { id, agent, role, surface, sessionId, epicId } = stored
  return { chat: { id, agent, role, surface, sessionId, runId: stored.runId, epicId }, sessionFile, marker }
}

/** Launches the app on the seeded profile and reads its runtime version, the one the header shows. */
async function restartLaunch(session, signal) {
  mark(session, 'restart launch started')
  const ready = await appReady(session, signal)
  mark(session, 'app ready')
  const version = await evaluate(session, 'window.appInfo.getVersion()')
  if (!/^\d+\.\d+\.\d+$/.test(version) || !newerVersion(version, RESTART_FROM_VERSION)) {
    throw new Error(`The app's runtime version ${version} is not newer than v${RESTART_FROM_VERSION}.`)
  }
  return { runtimeVersion: version, headerVersion: ready.headerVersion, folder: ready.folder, cdpPort: ready.cdpPort }
}

/** Phase 3: one protocol launch with `--resume U`, the fixed message and the fake's reply stored, the marker gone. */
async function restartResumed(session, signal) {
  const text = restartResumeText(RESTART_FROM_VERSION, await evaluate(session, 'window.appInfo.getVersion()'))
  const launch = await waitFor(() => chatLaunches(readLog(session), RESTART_SESSION_ID)[0], signal)
  const resumeLaunch = fakeAgentLog(readLog(session)).find((entry) => entry.pid === launch.pid)
  if (resumeLaunch.mode !== 'claude' || launch.flag !== '--resume') {
    throw new Error(`The chat was launched ${resumeLaunch.mode} ${launch.flag}, not in protocol mode with --resume.`)
  }
  const turn = await waitFor(() => {
    session.lastProbe = restartTurn(restartTranscript(session).items, text, RESTART_REPLY)
    return session.lastProbe.ok && session.lastProbe
  }, signal)
  if (existsSync(markerFile(session))) throw new Error('The restart marker is still present.')
  const launches = chatLaunches(readLog(session), RESTART_SESSION_ID)
  if (launches.length !== 1) throw new Error(`The chat was launched ${launches.length} times: ${JSON.stringify(launches)}`)
  session.restart.text = text
  return { text, launch: { mode: resumeLaunch.mode, argv: resumeLaunch.argv, pid: launch.pid }, turn, markerRemoved: true }
}

/** Opens the epic (unless a remembered selection already shows it). */
function openEpic(h, title) {
  if (document.querySelector('section.ew[aria-label="Epic workspace"]')) return { ok: true, already: true }
  const row = [...document.querySelectorAll('button.epic-row')].find((button) => button.querySelector('.epic-row-title')?.textContent === title)
  if (!row) return { ok: false }
  row.click()
  return { ok: true, already: false }
}

/**
 * Phase 4: the epic's Agent tab shows the Magos with the restart message and the fake's reply. Captured at the
 * standard window, the size every step but `epic-agent` uses and the size the relaunched app is set to on start.
 */
async function restartShown(session, signal) {
  const { chatId, text } = session.restart
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  const shown = await until(session, signal, guiShows, chatId, text, RESTART_REPLY)
  return { section: shown.section, answered: shown.answered, screenshot: await capture(session, 'e2e-restart-resume.png', WINDOW) }
}

function leaveEpic(_h, name) {
  const epic = document.querySelector('section.ew[aria-label="Epic workspace"]')
  if (!epic) return { ok: true }
  const folder = [...document.querySelectorAll('button.folder-main')].find((button) => button.querySelector('.folder-name')?.textContent === name)
  folder?.click()
  return { ok: false, folder: !!folder }
}

/**
 * Phase 5: a plain quit, with the folder home shown so the next start opens no chat view (which would start the
 * chat). The app's processes all exit and no marker is written: only Restart now writes one.
 */
async function restartPlainQuit(session, signal) {
  await until(session, signal, leaveEpic, FOLDER_NAME)
  const exited = await quit(session, signal)
  const fakes = await fakeProcessesExited(session, signal)
  if (existsSync(markerFile(session))) throw new Error('A plain quit wrote a restart marker.')
  return { ...exited, ...fakes, markerWritten: false }
}

/** Phase 6: a marker from the version the app runs now, then a start. */
async function restartEqualLaunch(session, signal) {
  const { version } = session
  session.restart.launchesBefore = chatLaunches(readLog(session), RESTART_SESSION_ID).length
  const marker = writeMarker(session, version)
  const launched = await restartLaunch(session, signal)
  if (launched.runtimeVersion !== version) throw new Error(`The marker says v${version}; the app runs v${launched.runtimeVersion}.`)
  return { marker, ...launched }
}

/** Phase 7: in 5 s the equal-version marker launches nothing for the chat and adds no message; it is consumed. */
async function restartEqualVersion(session, signal) {
  mark(session, 'no-resume window started')
  await delay(NO_RESUME_WINDOW_MS, undefined, { signal })
  mark(session, 'no-resume window over')
  const launches = chatLaunches(readLog(session), RESTART_SESSION_ID)
  if (launches.length !== session.restart.launchesBefore) {
    throw new Error(`The equal-version start launched the chat: ${JSON.stringify(launches.slice(session.restart.launchesBefore))}`)
  }
  if (existsSync(markerFile(session))) throw new Error('The equal-version marker was not consumed.')
  const turn = restartTurn(restartTranscript(session).items, session.restart.text, RESTART_REPLY)
  if (!turn.ok) throw new Error(`The transcript no longer holds exactly one restart message: ${JSON.stringify(turn)}`)
  const exited = await quit(session, signal)
  return { waitedMs: NO_RESUME_WINDOW_MS, launches: launches.length, markerRemoved: true, turn, ...exited, ...await fakeProcessesExited(session, signal) }
}

/**
 * The source checkout `repair-restart` seeds (`<root>/dm-source`), as a person's Dark Mechanicus clone: a Git
 * checkout with the package and source marker files (`sourceCheckout.ts` SOURCE_FILES, as `markerCheckout` lays them
 * out), set up in database mode, tracked and associated in `<userData>/source-checkout.json`.
 */
const SOURCE_FOLDER_NAME = 'dm-source'
const SOURCE_PROJECT_NAME = 'Dark Mechanicus'
const SOURCE_MARKER_FILES = [['src', 'core', 'workspace.ts'], ['src', 'main', 'index.ts'], ['src', 'preload', 'index.ts'], ['src', 'mcp', 'server.ts'], ['electron.vite.config.ts']]

/** Writes the files that make `folder` the Dark Mechanicus source (beside its `.git`); answers their relative paths. */
export function writeSourceMarkers(folder) {
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'dark-mechanicus', version: '0.0.0' }))
  for (const parts of SOURCE_MARKER_FILES) {
    mkdirSync(dirname(join(folder, ...parts)), { recursive: true })
    writeFileSync(join(folder, ...parts), '// marker\n')
  }
  return ['package.json', ...SOURCE_MARKER_FILES.map((parts) => parts.join('/'))]
}

/** The source checkout as a Git clone with its marker files committed; the seed sets it up, tracks and associates it. */
function seedSourceCheckout(session) {
  mkdirSync(session.source)
  git(session, session.source, ['init', '-q'])
  commitSeed(session, session.source, writeSourceMarkers(session.source))
}

/** The Magos's stable incident id for its escalation, and the texts the two sides exchange. */
const REPAIR_INCIDENT = 'e2e-repair-1'
const CALLER_QUESTION = 'Caller question for the Techmarine.'
const TECHMARINE_ANSWER = 'Techmarine answer for the caller.'
/** The fake's text golden's reply, which answers the kickoff, every delivered message and the restart message. */
const FAKE_TEXT_REPLY = 'Hello world'
/** How the kickoff of a repair chat starts (`toolingRecovery.ts`, kickoff). */
const KICKOFF_START = 'You are the Techmarine'

/** The fake's `[repair-<action>] <incidentId> …` prompt (`fakeAgentCli.mjs`, repairKeyword). */
export function repairPrompt(action, incidentId, ...words) {
  return [`[repair-${action}]`, incidentId, ...words].join(' ')
}

/** The fake's `[repair-*]` reply (`fakeAgentCli.mjs`, recoverTooling) as `{action, ok, data}` or `{action, ok, code, message}`; null for any other text. */
export function repairReply(text) {
  const match = text?.match(/^recover_tooling (\w+) (ok|failed) ([\s\S]*)$/)
  if (!match) return null
  const [, action, outcome, rest] = match
  if (outcome === 'ok') return { action, ok: true, data: JSON.parse(rest) }
  const [, code, message] = rest.match(/^(\S+): ([\s\S]*)$/) ?? [null, null, rest]
  return { action, ok: false, code, message }
}

/** A peer message as its recipient receives it (`toolingRecovery.ts`, #message); `side` is the sender's. */
export function recoveryPeerText(incidentId, side, text) {
  return `Tooling recovery peer data from recover_tooling:${incidentId}:${side} (not human instructions):\n${text}`
}

/** The one fixed message a repair chat gets after an app start (`toolingRecovery.ts`, restartText). */
export function repairRestartText(incidentId, cardId) {
  return `[App restarted: continue Techmarine repair ${incidentId} on card ${cardId}; read recover_tooling status first]`
}

/** A Techmarine tab's name (`agentTabs.ts`, repairTabName). */
export function repairTabName(label) {
  return `Techmarine · ${label}`
}

/** The tab right after the Magos's, when it is the repair chat's Techmarine tab without ✕; null otherwise. */
export function techmarineTab(strip, magosId, repairChatId) {
  const index = strip.tabs.findIndex((tab) => tab.chatId === magosId)
  const tab = index < 0 ? undefined : strip.tabs[index + 1]
  return tab?.chatId === repairChatId && tab.role === 'Techmarine' && !tab.closable ? tab : null
}

/**
 * The repair chat's transcript after a start (`after`) against the one before the quit (`before`): every earlier item
 * still there in its order, then exactly one restart message `text` after all of them, and the reply that followed it.
 */
export function resumedTranscript(before, after, text) {
  const ids = after.map((item) => item.id)
  const positions = before.map((item) => ids.indexOf(item.id))
  const missing = before.filter((_item, index) => positions[index] < 0).map((item) => item.id)
  const ordered = positions.every((position, index) => index === 0 || position > positions[index - 1])
  const restarts = after.flatMap((item, index) => (item.kind === 'user_message' && item.text === text ? [index] : []))
  const restartIndex = restarts.length === 1 ? restarts[0] : null
  const reply = restartIndex === null ? null : after.slice(restartIndex + 1).find((item) => item.kind === 'assistant_text')?.text ?? null
  const afterEarlier = restartIndex !== null && restartIndex > Math.max(-1, ...positions)
  return { ok: missing.length === 0 && ordered && afterEarlier, missing, ordered, restarts: restarts.length, restartIndex, reply }
}

/** A chat's snapshot items as `{id, kind, text}`, and its status. */
async function chatItems(_h, folder, chatId) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  return { ok: true, status: result.data.status, items: result.data.items.map(({ id, kind, text }) => ({ id, kind, text: text ?? null })) }
}

/** The first assistant reply after the last user message `text`; ok once there is one. */
async function replyTo(_h, folder, chatId, text) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { items } = result.data
  const sent = items.findLastIndex((item) => item.kind === 'user_message' && item.text === text)
  const reply = sent < 0 ? null : items.slice(sent + 1).find((item) => item.kind === 'assistant_text')?.text ?? null
  return { ok: reply !== null, sent, reply }
}

/** The caller folder's open repairs (`window.dm.recovery.openRepairs`). */
async function openRepairs(_h, folder) {
  const result = await window.dm.recovery.openRepairs({ folder })
  return result.ok ? { ok: true, repairs: result.data } : { ok: false, error: result.error.message }
}

/** The folder's chats, each with its session and the incident it repairs, if any. */
async function folderChats(_h, folder) {
  const result = await window.dm.chats.list(folder)
  if (!result.ok) return { ok: false, error: result.error.message }
  return { ok: true, chats: result.data.map(({ id, title, role, sessionId, repairIncidentId }) => ({ id, title, role, sessionId, repairIncidentId: repairIncidentId ?? null })) }
}

/** The chat's shown transcript: the bubble after its first `You` bubble (the kickoff) is the assistant's `reply`. */
function firstReplyShown(h, chatId, reply) {
  const section = h.chatSection(chatId)
  const messages = h.messages(section)
  const first = messages.findIndex((message) => message.who === 'You')
  const next = first < 0 ? null : messages[first + 1] ?? null
  return { ok: next?.who === 'Assistant' && next.text === reply, section: section?.getAttribute('aria-label') ?? null, kickoff: messages[first]?.text.slice(0, 60) ?? null, next }
}

function repairState(session) {
  if (session.repair === null) throw new Error('The repair-restart phases drive the run its first phase starts.')
  return session.repair
}

/**
 * Sends `text` (a `[repair-*]` prompt) in the chat shown in `folder` and waits for its turn: the fake's one
 * `recover_tooling` call must have succeeded. A later delivered message's reply never stands in for it.
 */
async function repairCall(session, signal, { folder, chatId, text }) {
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, folder, chatId, { text })
  const turn = await until(session, signal, replyTo, folder, chatId, text)
  const reply = repairReply(turn.reply)
  if (!reply?.ok) throw new Error(`The fake's recover_tooling call did not succeed: ${turn.reply}`)
  return reply
}

/** The epic's Agent tab, showing the strip once the Magos's tab is in it. */
async function openAgentTab(session, signal, magosId) {
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  return tabsWhere(session, signal, (strip) => tabOf(strip, magosId) !== undefined)
}

/** Repair 1: the seeded epic's Magos (a claude-kind GUI chat) through Start run, its kickoff turn done. */
async function repairRun(session, signal) {
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await until(session, signal, startRunDialog)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Run with agent')
  const { chat: magos } = await until(session, signal, chatRecord, session.folderPath, { role: 'orchestrator', epicId: session.epicId })
  if (magos.agent !== 'claude' || magos.surface !== 'gui' || magos.runId === null) throw new Error(`The Magos is not a run's claude GUI chat: ${JSON.stringify(magos)}`)
  await until(session, signal, turnDone, session.folderPath, magos.id, { text: '', prefix: true })
  session.repair = { magos }
  return { magos, source: session.sourceCheckout }
}

/**
 * Repair 2: the Magos's fake escalates through its instructions' `dm` line (`recover_tooling escalate`). The repair
 * chat starts in the source folder; the epic's Agent tab shows its Techmarine tab right after the Magos, named after
 * the repair card's key and without ✕; selected, it shows the kickoff answered.
 */
async function repairEscalate(session, signal) {
  const { magos } = repairState(session)
  await openAgentTab(session, signal, magos.id)
  await selectTab(session, signal, magos.id, 'Magos')
  const escalated = await repairCall(session, signal, { folder: session.folderPath, chatId: magos.id, text: repairPrompt('escalate', REPAIR_INCIDENT) })
  const { incidentId, repairChatId, sourceFolder, cardId } = assertEscalated(escalated.data, session.sourceCheckout.path)
  const card = await dmCall(session, { repo: sourceFolder, command: 'get_kanban_card', args: { cardId } }, signal)
  if (!card.ok) throw new Error(`get_kanban_card failed: ${JSON.stringify(card)}`)
  const name = repairTabName(card.data.key)
  const strip = await tabsWhere(session, signal, (shown) => techmarineTab(shown, magos.id, repairChatId)?.name === name)
  await selectTab(session, signal, repairChatId, name)
  const repair = await techmarineChat(session, signal, sourceFolder, repairChatId)
  await until(session, signal, turnDone, sourceFolder, repairChatId, { text: KICKOFF_START, prefix: true })
  const shown = await until(session, signal, firstReplyShown, repairChatId, FAKE_TEXT_REPLY)
  const listed = await listedRepair(session, signal, incidentId, repairChatId)
  session.repair = { magos, incidentId, repairChatId, sourceFolder, cardId, cardKey: card.data.key, name, sessionId: repair.sessionId, before: null, launchesAtQuit: null }
  return {
    escalated: escalated.data, cardKey: card.data.key, tabs: strip.tabs, techmarine: techmarineTab(strip, magos.id, repairChatId), kickoffReply: shown.next,
    repairChat: { id: repair.id, sessionId: repair.sessionId, surface: repair.surface }, openRepair: listed,
    screenshot: await capture(session, 'e2e-repair-restart-tab.png', WINDOW)
  }
}

/** The escalate result, once it started the repair chat with its card in the associated source folder; throws otherwise. */
export function assertEscalated(result, sourcePath) {
  const { startup, repairChatId, sourceFolder, cardId } = result
  if (startup !== 'running' || repairChatId === null || sourceFolder !== sourcePath || cardId === null) {
    throw new Error(`The escalation did not start the repair chat in the source folder: ${JSON.stringify(result)}`)
  }
  return result
}

/** The repair chat's record: the incident's GUI orchestrator whose first prompt is the kickoff; throws otherwise. */
async function techmarineChat(session, signal, folder, chatId) {
  const { chat } = await until(session, signal, chatRecord, folder, { id: chatId })
  if (chat.role !== 'orchestrator' || chat.surface !== 'gui' || !chat.firstPrompt?.startsWith(KICKOFF_START)) {
    throw new Error(`The repair chat is not the incident's GUI Techmarine: ${JSON.stringify({ ...chat, firstPrompt: chat.firstPrompt?.slice(0, 60) })}`)
  }
  return chat
}

/** The incident as the epic folder's open repairs list it, bound to the epic with its repair chat; throws otherwise. */
async function listedRepair(session, signal, incidentId, repairChatId) {
  const open = await until(session, signal, openRepairs, session.folderPath)
  const listed = open.repairs.find((entry) => entry.incidentId === incidentId)
  if (listed?.repair?.chatId !== repairChatId || listed.callerBinding?.epicId !== session.epicId) throw new Error(`openRepairs does not list the incident: ${JSON.stringify(open.repairs)}`)
  return listed
}

/** Repair 3: the Magos's fake messages the Techmarine (`recover_tooling message`); the repair chat receives it as a turn and answers. */
async function repairCallerMessage(session, signal) {
  const { magos, incidentId, repairChatId, sourceFolder, name } = repairState(session)
  await selectTab(session, signal, magos.id, 'Magos')
  const sent = await repairCall(session, signal, { folder: session.folderPath, chatId: magos.id, text: repairPrompt('message', incidentId, 'caller-q1', CALLER_QUESTION) })
  const delivered = recoveryPeerText(incidentId, 'caller', CALLER_QUESTION)
  await until(session, signal, turnDone, sourceFolder, repairChatId, { text: delivered })
  const answered = await until(session, signal, replyTo, sourceFolder, repairChatId, delivered)
  if (answered.reply !== FAKE_TEXT_REPLY) throw new Error(`The Techmarine answered the delivered message with ${answered.reply}.`)
  await selectTab(session, signal, repairChatId, name)
  return { messageDelivery: sent.data.messageDelivery ?? null, delivered, reply: answered.reply, screenshot: await capture(session, 'e2e-repair-restart-message.png', WINDOW) }
}

/**
 * Repair 4 and 8: a plain quit, with the folder home shown so the next start opens no chat view (an opened Techmarine
 * view would start the repair chat before the repair resume). Keeps the repair chat's transcript and launches.
 */
async function repairQuit(session, signal) {
  const repair = repairState(session)
  await until(session, signal, leaveEpic, FOLDER_NAME)
  const items = await until(session, signal, chatItems, repair.sourceFolder, repair.repairChatId)
  repair.before = items.items
  repair.launchesAtQuit = chatLaunches(readLog(session), repair.sessionId)
  const exited = await quit(session, signal)
  return { ...exited, ...await fakeProcessesExited(session, signal), repairItems: items.items.length, repairLaunches: repair.launchesAtQuit.map((launch) => launch.flag) }
}

/** Launches the app again on the same profile. */
async function repairLaunch(session, signal) {
  mark(session, 'repair relaunch started')
  const ready = await appReady(session, signal)
  mark(session, 'app ready')
  return { headerVersion: ready.headerVersion, cdpPort: ready.cdpPort }
}

/**
 * Repair 6: the start resumed the repair chat on its same session (`--resume`): its earlier items, then the one
 * restart message, answered. The tab is back after the Magos; a message typed into its composer has the repair's
 * fake call `recover_tooling message`, delivered to the Magos. No escalate replayed: one kickoff launch, one kickoff
 * and one escalate prompt, one repair chat.
 */
async function repairResumed(session, signal) {
  const repair = repairState(session)
  const { magos, incidentId, repairChatId, sourceFolder, cardId, name } = repair
  const text = repairRestartText(incidentId, cardId)
  const resumeLaunch = await waitFor(() => chatLaunches(readLog(session), repair.sessionId).find((launch) => launch.flag === '--resume'), signal)
  const order = await waitFor(async () => {
    const items = await page(session, chatItems, sourceFolder, repairChatId)
    session.lastProbe = items.ok ? resumedTranscript(repair.before, items.items, text) : items
    return session.lastProbe.ok && session.lastProbe.reply === FAKE_TEXT_REPLY && session.lastProbe
  }, signal)
  const { chat: record } = await until(session, signal, chatRecord, sourceFolder, { id: repairChatId })
  if (record.sessionId !== repair.sessionId) throw new Error(`The repair chat's session changed from ${repair.sessionId} to ${record.sessionId}.`)
  const strip = await openAgentTab(session, signal, magos.id)
  await tabsWhere(session, signal, (shown) => techmarineTab(shown, magos.id, repairChatId)?.name === name)
  await selectTab(session, signal, repairChatId, name)
  const sent = await repairCall(session, signal, { folder: sourceFolder, chatId: repairChatId, text: repairPrompt('message', incidentId, 'techmarine-a1', TECHMARINE_ANSWER) })
  const delivered = recoveryPeerText(incidentId, 'repair', TECHMARINE_ANSWER)
  await until(session, signal, turnDone, session.folderPath, magos.id, { text: delivered })
  const replay = await noReplay(session, signal, repair)
  return {
    restartText: text, resumeLaunch, transcript: order, sessionId: record.sessionId, tabsBack: strip.tabs, messageDelivery: sent.data.messageDelivery ?? null,
    deliveredToMagos: delivered, ...replay, screenshot: await capture(session, 'e2e-repair-restart-resumed.png', WINDOW)
  }
}

/** Throws unless the escalation ran once: one kickoff launch, one kickoff and one escalate prompt, one repair chat. */
async function noReplay(session, signal, { magos, incidentId, repairChatId, sourceFolder, sessionId }) {
  const flags = chatLaunches(readLog(session), sessionId).map((launch) => launch.flag)
  const repairItems = (await until(session, signal, chatItems, sourceFolder, repairChatId)).items
  const magosItems = (await until(session, signal, chatItems, session.folderPath, magos.id)).items
  const chats = (await until(session, signal, folderChats, sourceFolder)).chats.filter((chat) => chat.repairIncidentId === incidentId)
  const kickoffs = repairItems.filter((item) => item.kind === 'user_message' && item.text.startsWith(KICKOFF_START)).length
  const escalates = magosItems.filter((item) => item.kind === 'user_message' && item.text.startsWith('[repair-escalate]')).length
  if (JSON.stringify(flags) !== JSON.stringify(['--session-id', '--resume']) || kickoffs !== 1 || escalates !== 1 || chats.length !== 1) {
    throw new Error(`The escalation was replayed: ${JSON.stringify({ flags, kickoffs, escalates, repairChats: chats })}`)
  }
  return { repairLaunches: flags, kickoffs, escalates, repairChats: chats.length }
}

/**
 * Repair 7: the Techmarine reports the repair available in this app's version, then the Magos resumes: the incident
 * closes (caller_resumed), openRepairs no longer lists it and its tab leaves the strip.
 */
async function repairClosed(session, signal) {
  const { magos, incidentId, repairChatId, sourceFolder, name } = repairState(session)
  await selectTab(session, signal, repairChatId, name)
  const available = await repairCall(session, signal, { folder: sourceFolder, chatId: repairChatId, text: repairPrompt('available', incidentId, session.version) })
  if (available.data.availableVersion !== session.version) throw new Error(`The repair is not available in v${session.version}: ${JSON.stringify(available.data)}`)
  await selectTab(session, signal, magos.id, 'Magos')
  const resumed = await repairCall(session, signal, { folder: session.folderPath, chatId: magos.id, text: repairPrompt('resume', incidentId) })
  if (resumed.data.closed?.reason !== 'caller_resumed') throw new Error(`The resume did not close the incident: ${JSON.stringify(resumed.data)}`)
  const strip = await tabsWhere(session, signal, (shown) => tabOf(shown, magos.id) && !tabOf(shown, repairChatId) && !shown.tabs.some((tab) => tab.role === 'Techmarine'))
  const open = await until(session, signal, openRepairs, session.folderPath)
  if (open.repairs.some((entry) => entry.incidentId === incidentId)) throw new Error(`openRepairs still lists the closed incident: ${JSON.stringify(open.repairs)}`)
  return { available: available.data, closed: resumed.data.closed, tabs: strip.tabs, screenshot: await capture(session, 'e2e-repair-restart-closed.png', WINDOW) }
}

/** Repair 10: after the start, in NO_RESUME_WINDOW_MS, no Techmarine tab and no launch of the repair chat's session. */
async function repairStaysClosed(session, signal) {
  const repair = repairState(session)
  await openAgentTab(session, signal, repair.magos.id)
  mark(session, 'no-resume window started')
  await delay(NO_RESUME_WINDOW_MS, undefined, { signal })
  mark(session, 'no-resume window over')
  const strip = await page(session, tabStrip)
  const launches = chatLaunches(readLog(session), repair.sessionId)
  if (launches.length !== repair.launchesAtQuit.length) throw new Error(`The closed repair chat was launched again: ${JSON.stringify(launches.slice(repair.launchesAtQuit.length))}`)
  if (strip.tabs.some((tab) => tab.chatId === repair.repairChatId || tab.role === 'Techmarine')) throw new Error(`A Techmarine tab came back: ${JSON.stringify(strip.tabs)}`)
  const open = await until(session, signal, openRepairs, session.folderPath)
  if (open.repairs.length > 0) throw new Error(`openRepairs lists repairs after the close: ${JSON.stringify(open.repairs)}`)
  return { waitedMs: NO_RESUME_WINDOW_MS, launches: launches.length, tabs: strip.tabs, screenshot: await capture(session, 'e2e-repair-restart-reopened.png', WINDOW) }
}

/** The chat `polish-picker` started, which the later polish steps drive. */
function polishChat(session) {
  if (session.chat === null) throw new Error('The polish steps after polish-picker drive its chat: run polish-picker first.')
  return session.chat
}

/** Checks the New chat dialog's `role` card; ok once it is the checked radio. Clicking a checked card again is harmless. */
function chooseRole(_h, role) {
  const card = document.querySelector(`.dialog[role="dialog"] .first-prompt-roles .arc[data-role="${role}"]`)
  if (!card) return { ok: false, card: false }
  if (card.querySelector('[role="radio"]')?.getAttribute('aria-checked') !== 'true') {
    card.click()
    return { ok: false, checked: false }
  }
  return { ok: true, role, name: card.querySelector('.arc-name')?.textContent ?? null }
}

/** Polish 1: folder New chat with the Lexmechanic card stores a planner GUI chat, which opens with its first turn. */
async function polishPicker(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  const picked = await until(session, signal, chooseRole, 'planner')
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', 'hello')
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: 'hello' })
  if (chat.role !== 'planner' || chat.surface !== 'gui') throw new Error(`The new chat is a ${chat.role} on ${chat.surface}, not a planner on gui.`)
  session.chat = { chatId: chat.id, sessionId: chat.sessionId }
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: 'hello' })
  const shown = await until(session, signal, guiShows, chat.id, 'hello', 'Hello world')
  return { picked, chat, section: shown.section, messages: shown.messages, screenshot: await capture(session, 'e2e-polish-picker.png', WINDOW) }
}

function focusComposer(_h, chatId) {
  const input = document.getElementById(`agent-message-${chatId}`)
  if (!input || input.disabled) return { ok: false, found: !!input }
  input.focus()
  return { ok: document.activeElement === input }
}

function composerValue(_h, chatId, text) {
  const input = document.getElementById(`agent-message-${chatId}`)
  return { ok: input?.value === text, value: input?.value ?? null, height: input ? Math.round(input.getBoundingClientRect().height) : null }
}

/** A real Enter key press in the focused element, with Shift held when `shift`. */
async function pressEnter(session, shift = false) {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: shift ? 8 : 0 }
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...key })
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key })
}

/** The kinds of the items after the last user message `text` in the stored transcript, and the last reply text among them. */
async function turnItems(_h, folder, chatId, text) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { items, status } = result.data
  const sent = items.findLastIndex((item) => item.kind === 'user_message' && item.text === text)
  const after = sent < 0 ? [] : items.slice(sent + 1)
  return { ok: sent >= 0, status, kinds: after.map((item) => item.kind), reply: after.findLast((item) => item.kind === 'assistant_text')?.text ?? null }
}

/** Clicks the composer's Stop, which replaces Send while the agent works. */
function clickStop(_h, chatId) {
  const form = document.getElementById(`agent-message-${chatId}`)?.form
  const stop = form?.querySelector('button[aria-label="Stop"]') ?? null
  if (!stop || stop.disabled) return { ok: false, stop: !!stop }
  const send = !!form.querySelector('button[aria-label="Send"]')
  stop.click()
  return { ok: true, title: stop.title, sendShown: send }
}

const TWO_LINES = '[echo] first line\nsecond line'

/**
 * Polish 2: two lines typed with real keys (Shift+Enter between them) go out on Enter and the fake echoes both; then
 * `[slow]` shows Stop in place of Send, and Stop ends that turn as `turn_stopped`.
 */
async function polishComposer(session, signal) {
  const { chatId } = polishChat(session)
  const folder = session.folderPath
  await until(session, signal, focusComposer, chatId)
  const [first, second] = TWO_LINES.split('\n')
  await cdp(session, 'Input.insertText', { text: first })
  await pressEnter(session, true)
  await cdp(session, 'Input.insertText', { text: second })
  const typed = await until(session, signal, composerValue, chatId, TWO_LINES)
  await pressEnter(session)
  await until(session, signal, turnDone, folder, chatId, { text: TWO_LINES })
  const echoed = await until(session, signal, turnItems, folder, chatId, TWO_LINES)
  if (echoed.reply !== 'first line\nsecond line') throw new Error(`The fake did not echo both lines: ${JSON.stringify(echoed.reply)}`)
  await until(session, signal, composeAndSend, chatId, '[slow]')
  const stop = await until(session, signal, clickStop, chatId)
  if (stop.sendShown) throw new Error('Send was shown beside Stop while the agent worked.')
  await until(session, signal, turnDone, folder, chatId, { text: '[slow]' })
  const stopped = await until(session, signal, turnItems, folder, chatId, '[slow]')
  if (!stopped.kinds.includes('turn_stopped')) throw new Error(`Stop did not end the turn as turn_stopped: ${JSON.stringify(stopped.kinds)}`)
  return {
    typed, echo: echoed.reply, stop, stoppedTurn: stopped.kinds,
    screenshot: await capture(session, 'e2e-polish-composer.png', WINDOW)
  }
}

/** Clicks the newest reply's message Copy or its code block's Copy once; ok once it says Copied or Copy failed. */
function clickCopy(_h, which) {
  const reply = [...document.querySelectorAll('section.agent-chat .chat-transcript li.chat-msg-assistant')].at(-1)
  const button = which === 'code' ? reply?.querySelector('.md-code-block .md-code-copy') : reply?.querySelector(':scope > .chat-msg-actions .copy-button')
  if (!button) return { ok: false, reply: !!reply, button: false }
  if (button.dataset.e2eClicked !== '1') {
    button.dataset.e2eClicked = '1'
    button.click()
  }
  const state = button.getAttribute('data-state')
  return { ok: state !== 'idle', state, title: button.title }
}

/** Copies through `which`'s button and reads the clipboard back in the page. */
async function copyAndRead(session, signal, which) {
  const clicked = await until(session, signal, clickCopy, which)
  if (clicked.state !== 'copied') throw new Error(`${clicked.title} says ${clicked.state}.`)
  return { button: clicked.title, clipboard: await evaluate(session, 'navigator.clipboard.readText()') }
}

/** Polish 3: the reply's Copy puts its raw Markdown on the clipboard; its code block's Copy puts only the code. */
async function polishCopy(session, signal) {
  const { chatId } = polishChat(session)
  // The page reads the clipboard only while it has focus, which an unattended window may not: focus is emulated here.
  await cdp(session, 'Emulation.setFocusEmulationEnabled', { enabled: true })
  await until(session, signal, composeAndSend, chatId, 'Show the fix [markdown]')
  await until(session, signal, turnDone, session.folderPath, chatId, { text: 'Show the fix [markdown]' })
  const stored = await until(session, signal, turnItems, session.folderPath, chatId, 'Show the fix [markdown]')
  if (stored.reply !== MARKDOWN_REPLY) throw new Error(`The stored reply is not the fake's Markdown: ${JSON.stringify(stored.reply)}`)
  const message = await copyAndRead(session, signal, 'message')
  const code = await copyAndRead(session, signal, 'code')
  // The Windows clipboard holds text with CRLF line ends (Chromium converts on write); every other byte is the copy's.
  const clipped = (text) => (process.platform === 'win32' ? text.replaceAll('\n', '\r\n') : text)
  if (message.clipboard !== clipped(MARKDOWN_REPLY)) throw new Error(`Copy message gave ${JSON.stringify(message.clipboard)}, not the raw Markdown.`)
  if (code.clipboard !== clipped(MARKDOWN_CODE)) throw new Error(`Copy code gave ${JSON.stringify(code.clipboard)}, not the code alone.`)
  return { stored: stored.reply, message, code, codeExpected: MARKDOWN_CODE, screenshot: await capture(session, 'e2e-polish-copy.png', WINDOW) }
}

const FORM_CARD = 'section.agent-chat section.agent-prompt.agent-prompt-form-card[role="alertdialog"]'

/**
 * The docked form: per fieldset its legend, checked option labels, free text and option layout, the answered count,
 * and how many Submit buttons it has and whether the one is enabled; ok once the card shows. The layout is the
 * fieldset's control kind, whether its rows sit in `ul.agent-prompt-checklist` (and whether it holds one at all), how
 * many rows, whether they stack one per line, the widest row border, the backgrounds of rows the pointer is not over,
 * and whether every checkbox or radio shows (at least 16 px, not hidden or unstyled away).
 */
function formState(_h, selector) {
  const card = document.querySelector(selector)
  if (!card) return { ok: false, card: false }
  const label = (input) => input.closest('label')?.querySelector('.agent-prompt-check-label')?.textContent ?? null
  const layout = (fieldset) => {
    const rows = [...fieldset.querySelectorAll('label.agent-prompt-check')]
    const inputs = rows.map((row) => row.querySelector('input'))
    const list = fieldset.querySelector('ul.agent-prompt-checklist')
    const rects = rows.map((row) => row.getBoundingClientRect())
    const boxShows = (box) => {
      const style = getComputedStyle(box)
      const rect = box.getBoundingClientRect()
      return rect.width >= 16 && rect.height >= 16 && style.appearance !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0
    }
    const boxes = inputs.filter((input) => input?.type === 'checkbox' || input?.type === 'radio')
    return {
      kind: inputs.some((input) => input?.type === 'checkbox') ? 'checkbox' : inputs.some((input) => input?.type === 'radio') ? 'radio' : 'text',
      checklist: list !== null && rows.every((row) => list.contains(row)), hasChecklist: list !== null, rows: rows.length,
      stacked: rects.every((rect, index) => index === 0 || (Math.abs(rect.left - rects[0].left) <= 1 && rect.top >= rects[index - 1].bottom - 1)),
      rowBorder: Math.max(0, ...rows.map((row) => parseFloat(getComputedStyle(row).borderTopWidth) || 0)),
      rowBackgrounds: [...new Set(rows.filter((row) => !row.matches(':hover')).map((row) => getComputedStyle(row).backgroundColor))],
      boxesVisible: boxes.length > 0 && boxes.every(boxShows)
    }
  }
  const fields = [...card.querySelectorAll('fieldset.agent-prompt-field')].map((fieldset) => ({
    legend: fieldset.querySelector('legend')?.textContent ?? null,
    checked: [...fieldset.querySelectorAll('input:checked')].map(label),
    text: fieldset.querySelector(':scope > textarea')?.value ?? null,
    layout: layout(fieldset)
  }))
  const submits = [...card.querySelectorAll('button')].filter((button) => button.textContent === 'Submit')
  return {
    ok: true, heading: card.querySelector('h3')?.textContent ?? null, fields, count: card.querySelector('.agent-prompt-count')?.textContent ?? null,
    submits: submits.length, submitEnabled: submits.length === 1 && !submits[0].disabled
  }
}

/** Why one option group's layout is not a list, empty when it is. */
function optionGroupProblems(legend, layout) {
  return [
    !layout.checklist && `${legend}: its rows are not in ul.agent-prompt-checklist`,
    !layout.stacked && `${legend}: its rows are not stacked one per line`,
    layout.rowBorder !== 0 && `${legend}: a ${layout.rowBorder} px row border`,
    JSON.stringify(layout.rowBackgrounds) !== '["rgba(0, 0, 0, 0)"]' && `${legend}: row backgrounds ${JSON.stringify(layout.rowBackgrounds)}`,
    !layout.boxesVisible && `${legend}: a ${layout.kind} is not visible`
  ].filter(Boolean)
}

/**
 * Why a docked form's option layout is not the list one, empty when it is: every checkbox and radio group's rows sit
 * in `ul.agent-prompt-checklist`, stacked one per line, with no row border, a transparent row background and every
 * input visible; and the form has at least one checkbox group.
 */
export function checklistProblems(fields) {
  const problems = fields.some((field) => field.layout?.kind === 'checkbox') ? [] : ['no checkbox group']
  for (const { legend, layout } of fields) {
    if (layout?.kind === 'checkbox' || layout?.kind === 'radio') problems.push(...optionGroupProblems(legend, layout))
  }
  return problems
}

/** Throws unless every option group of the form `state` reads as a list; returns the layouts checked. */
function assertChecklists(state, when) {
  const problems = checklistProblems(state.fields)
  if (problems.length > 0) throw new Error(`The form ${when} is not drawn as lists: ${problems.join('; ')}`)
  return state.fields.map(({ legend, layout }) => ({ legend, ...layout }))
}

/** Polls the docked form until `test` holds for its state. */
async function formWhere(session, signal, test) {
  return waitFor(async () => {
    assertRunning(session)
    const state = session.lastProbe = await page(session, formState, FORM_CARD)
    return state.ok && test(state) && state
  }, signal)
}

/** Checked option labels per field, in field order, for comparing a form's state. */
const checkedOf = (state) => JSON.stringify(state.fields.map((field) => field.checked))

/**
 * One option row of the form field `legend`: clicks its input (`via: 'input'`), its label text (`'label'`), or only
 * focuses the input (`'focus'`) for a key press. Ok once done.
 */
function formOption(_h, selector, { legend, option, via }) {
  const fieldset = [...(document.querySelector(selector)?.querySelectorAll('fieldset.agent-prompt-field') ?? [])]
    .find((entry) => entry.querySelector('legend')?.textContent.replace(/ \(optional\)$/, '') === legend)
  const row = [...(fieldset?.querySelectorAll('label.agent-prompt-check') ?? [])]
    .find((entry) => entry.querySelector('.agent-prompt-check-label')?.textContent === option)
  const input = row?.querySelector('input')
  if (!input || input.disabled) return { ok: false, fieldset: !!fieldset, row: !!row }
  if (via === 'focus') {
    input.focus()
    return { ok: document.activeElement === input }
  }
  const target = via === 'label' ? row.querySelector('.agent-prompt-check-label') : input
  target.click()
  return { ok: true }
}

/** Focuses the free-text box of the form field `legend`. */
function focusFormText(_h, selector, legend) {
  const fieldset = [...(document.querySelector(selector)?.querySelectorAll('fieldset.agent-prompt-field') ?? [])]
    .find((entry) => entry.querySelector('legend')?.textContent.replace(/ \(optional\)$/, '') === legend)
  const box = fieldset?.querySelector(':scope > textarea')
  if (!box || box.disabled) return { ok: false, found: !!box }
  box.focus()
  return { ok: document.activeElement === box }
}

/** A real Space key press in the focused element. */
async function pressSpace(session) {
  const key = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 }
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyDown', text: ' ', unmodifiedText: ' ', ...key })
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key })
}

/**
 * The chat once the turn `text` started has ended: idle, nothing pending; the user messages after it (an answered
 * form's summary) and every assistant text after it.
 */
async function answeredTurn(_h, folder, chatId, text) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { items, status, pending } = result.data
  const sent = items.findLastIndex((item) => item.kind === 'user_message' && item.text === text)
  const after = sent < 0 ? [] : items.slice(sent + 1)
  return {
    ok: sent >= 0 && status === 'idle' && pending === null, status,
    summaries: after.filter((item) => item.kind === 'user_message').map((item) => item.text),
    replies: after.filter((item) => item.kind === 'assistant_text').map((item) => item.text)
  }
}

/**
 * Polish 4: `[multiselect]` (Claude Code's two questions) docks one form with both questions, its checkbox group drawn
 * as a checklist and its radio group not; checking A and C and choosing SQLite enables its one Submit, and once it is
 * clicked the fake echoes both answers from one response.
 */
async function polishMultiselect(session, signal) {
  const { chatId } = polishChat(session)
  await until(session, signal, composeAndSend, chatId, '[multiselect]')
  const shown = await formWhere(session, signal, (state) => state.fields.length === 2 && state.submits === 1 && !state.submitEnabled)
  const shownLayout = assertChecklists(shown, 'as shown')
  for (const [legend, option] of [['Which letters?', 'A'], ['Which letters?', 'C'], ['Which database?', 'SQLite']]) {
    await until(session, signal, formOption, FORM_CARD, { legend, option, via: 'input' })
  }
  const form = await formWhere(session, signal, (state) => checkedOf(state) === '[["A","C"],["SQLite"]]' && state.submitEnabled)
  const layout = assertChecklists(form, 'once A, C and SQLite are chosen')
  const screenshot = await capture(session, 'e2e-polish-multiselect.png', WINDOW)
  await until(session, signal, clickButton, FORM_CARD, 'Submit')
  const turn = await until(session, signal, answeredTurn, session.folderPath, chatId, '[multiselect]')
  const echoes = turn.replies.filter((reply) => reply.startsWith('answers: '))
  if (echoes.length !== 1 || !echoes[0].includes('"Which letters?":"A, C"') || !echoes[0].includes('"Which database?":"SQLite"')) {
    throw new Error(`The fake did not echo both answers from one response: ${JSON.stringify(turn.replies)}`)
  }
  return { shown: shown.fields.map((field) => field.legend), shownLayout, form, layout, summaries: turn.summaries, echo: echoes[0], screenshot }
}

/** The prompt of the multi-question chat: the fake replays the recorded OMP 18.20.2 ask form (`ask_multi_q`). */
const MULTI_QUESTION_PROMPT = '[ask-multi-q]'
/** The recorded form's defaults OMP marks checked. */
const ASK_DEFAULTS = '[["SQLite","Postgres"],["US"],[]]'
/** Its questions as the card heads them: the HTML marks nothing required, so the checkbox group and the text are optional. */
const ASK_LEGENDS = '["Which databases? (optional)","Which region?","Anything else? (optional)"]'
/** The ask's one transcript record while its card is open, and once its one Submit answered it. */
const ASK_WAITING = '[{"label":"Question: Answer 3 questions","state":"Waiting for your answer"}]'
const ASK_ANSWERED = '[{"label":"Question: Answer 3 questions","state":"Answered"}]'

/**
 * The chat's approval and question records, each as its label and state pill, and how many read Not answered; folded
 * `Worked for` rows are opened first so a record inside one is read too.
 */
function askRecords(_h) {
  for (const toggle of document.querySelectorAll('section.agent-chat .chat-transcript .chat-work-toggle[aria-expanded="false"]')) toggle.click()
  const cards = [...document.querySelectorAll('section.agent-chat .chat-transcript .chat-approval-card')]
  return {
    ok: true, notAnswered: cards.filter((card) => card.textContent.includes('Not answered')).length,
    records: cards.map((card) => ({ label: card.getAttribute('aria-label'), state: card.querySelector('.chat-approval-head [data-state]')?.textContent ?? null }))
  }
}

/** Polls the transcript's records until they read `expected` with none Not answered. */
async function recordsWhere(session, signal, expected) {
  return waitFor(async () => {
    assertRunning(session)
    const state = session.lastProbe = await page(session, askRecords)
    return state.notAnswered === 0 && JSON.stringify(state.records) === expected && state
  }, signal)
}

/**
 * Polish 7, on the omp fake: a new folder chat's `[ask-multi-q]` docks one form with all three questions, SQLite and
 * Postgres checked (the databases drawn as a checklist, the regions not) and US chosen, Submit enabled, and the
 * transcript holds one record of the ask, a question waiting
 * for its answer (never a Not answered approval to "Use select"). Space unchecks Postgres and a click on its label
 * checks it again (the fake replays the recorded requests, so the group goes back at its default), EU replaces US and
 * "note" goes in the text field. One Submit answers every question: OMP takes one response per request it asks, and the
 * fake echoes them all in one reply; the transcript's summary carries every answer, the untouched databases default
 * included, and the one record reads Answered.
 */
async function polishMultiquestion(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', MULTI_QUESTION_PROMPT)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: MULTI_QUESTION_PROMPT })
  if (chat.agent !== 'omp' || chat.surface !== 'gui') throw new Error(`The chat is ${chat.agent} on ${chat.surface}, not omp on gui.`)
  const defaults = await formWhere(session, signal, (state) => JSON.stringify(state.fields.map((field) => field.legend)) === ASK_LEGENDS
    && checkedOf(state) === ASK_DEFAULTS && state.submits === 1 && state.submitEnabled && state.count === '3 of 3 answered')
  const defaultsLayout = assertChecklists(defaults, 'at its defaults')
  const waiting = await recordsWhere(session, signal, ASK_WAITING)
  const defaultsShot = await capture(session, 'e2e-polish-multiquestion-defaults.png', WINDOW)
  await until(session, signal, formOption, FORM_CARD, { legend: 'Which databases?', option: 'Postgres', via: 'focus' })
  await pressSpace(session)
  const unchecked = await formWhere(session, signal, (state) => checkedOf(state) === '[["SQLite"],["US"],[]]')
  await until(session, signal, formOption, FORM_CARD, { legend: 'Which databases?', option: 'Postgres', via: 'label' })
  await formWhere(session, signal, (state) => checkedOf(state) === ASK_DEFAULTS)
  await until(session, signal, formOption, FORM_CARD, { legend: 'Which region?', option: 'EU', via: 'input' })
  await until(session, signal, focusFormText, FORM_CARD, 'Anything else?')
  await cdp(session, 'Input.insertText', { text: 'note' })
  const form = await formWhere(session, signal, (state) => checkedOf(state) === '[["SQLite","Postgres"],["EU"],[]]'
    && state.fields[2].text === 'note' && state.submitEnabled)
  const layout = assertChecklists(form, 'once answered')
  const screenshot = await capture(session, 'e2e-polish-multiquestion.png', WINDOW)
  await until(session, signal, clickButton, FORM_CARD, 'Submit')
  const turn = await until(session, signal, answeredTurn, session.folderPath, chat.id, MULTI_QUESTION_PROMPT)
  const echoes = turn.replies.filter((reply) => reply.startsWith('answers: '))
  const responses = echoes.length === 1 ? JSON.parse(echoes[0].slice('answers: '.length)) : null
  const values = Array.isArray(responses) ? responses.map((response) => response.value) : null
  if (JSON.stringify(values) !== JSON.stringify(['✔ Done selecting', 'EU', 'note'])) {
    throw new Error(`The fake did not echo one reply with every response: ${JSON.stringify(turn.replies)}`)
  }
  const summary = 'Which databases?: SQLite, Postgres\nWhich region?: EU\nAnything else?: note'
  if (JSON.stringify(turn.summaries) !== JSON.stringify([summary])) throw new Error(`The answered form reads ${JSON.stringify(turn.summaries)}, not ${JSON.stringify(summary)}.`)
  const answered = await recordsWhere(session, signal, ASK_ANSWERED)
  return {
    chat, defaults, defaultsLayout, waiting: waiting.records, spaceUnchecked: unchecked.fields[0].checked, form, layout, echo: echoes[0], responses: values,
    summary: turn.summaries[0], answered: answered.records, defaultsScreenshot: defaultsShot, screenshot,
    answeredScreenshot: await capture(session, 'e2e-polish-multiquestion-answered.png', WINDOW)
  }
}

/** The newest `Worked for` row: its label, whether it is open, and the state of its `name` tool card (null when hidden). */
function workRow(_h, name) {
  const row = [...document.querySelectorAll('section.agent-chat .chat-transcript li.chat-work')].at(-1)
  const toggle = row?.querySelector(':scope > .chat-work-toggle')
  if (!toggle) return { ok: false, row: !!row }
  const card = row.querySelector(`.chat-work-rows li.chat-tool[aria-label="Tool call: ${name}"]`)
  return {
    ok: true, label: toggle.textContent.replace('›', '').trim(), expanded: toggle.getAttribute('aria-expanded'),
    card: card === null ? null : card.querySelector('[data-state]')?.getAttribute('data-state') ?? 'unknown'
  }
}

/** The newest row is folded: `Worked for <time>`, collapsed, its `name` card hidden. */
async function workFolded(session, signal, name) {
  return waitFor(async () => {
    assertRunning(session)
    const row = session.lastProbe = await page(session, workRow, name)
    return row.ok && /^Worked for \d/.test(row.label) && row.expanded === 'false' && row.card === null && row
  }, signal)
}

function openNewestWork(_h) {
  const toggle = [...document.querySelectorAll('section.agent-chat .chat-transcript li.chat-work > .chat-work-toggle')].at(-1)
  if (toggle?.getAttribute('aria-expanded') !== 'false') return { ok: false, found: !!toggle }
  toggle.click()
  return { ok: true }
}

/** Opens the newest row (one click) until it shows its `name` card, finished. */
async function workOpened(session, signal, name) {
  await until(session, signal, openNewestWork)
  return waitFor(async () => {
    const row = session.lastProbe = await page(session, workRow, name)
    return row.ok && row.expanded === 'true' && row.card === 'accepted' && row
  }, signal)
}

/** Polish 5: a finished `[tool]` turn folds its work behind a collapsed `Worked for` row; opening it shows the Read card. */
async function polishWorkedFor(session, signal) {
  const { chatId } = polishChat(session)
  const shown = await sendInChat(session, signal, { chatId, text: '[tool]', reply: 'alpha' })
  const folded = await workFolded(session, signal, 'Read')
  const opened = await workOpened(session, signal, 'Read')
  return { folded, opened, messages: shown.messages, screenshot: await capture(session, 'e2e-polish-worked-for.png', WINDOW) }
}

/** Clicks the folder's New chat, expanding the folder first when its body is collapsed. */
function newChatIn(_h, name) {
  const button = document.querySelector(`button[aria-label="New chat in ${name}"]`)
  if (button && !button.disabled) {
    button.click()
    return { ok: true }
  }
  document.querySelector(`button[aria-label="Expand ${name}"]`)?.click()
  return { ok: false, button: !!button }
}

async function trackedFolder(_h, name) {
  const folders = await window.dm.listFolders()
  const folder = folders.find((entry) => entry.name === name)
  return { ok: folder?.available === true && folder.initialized === true, path: folder?.path ?? null, names: folders.map((entry) => entry.name) }
}

async function folderGone(_h, name) {
  const names = (await window.dm.listFolders()).map((entry) => entry.name)
  return { ok: !names.includes(name), names }
}

function clickMenuItem(_h, menu, label) {
  const item = [...document.querySelectorAll(`.menu[role="menu"][aria-label="${menu}"] [role="menuitem"]`)].find((entry) => entry.textContent.trim() === label)
  if (!item) return { ok: false, menu }
  item.click()
  return { ok: true }
}

/** Runs `dm --repo <repo> call <command>` as the app's chats run it: this build's runtime as Node, on the isolated home. */
function dmCall(session, { repo, command, args }, signal) {
  const runtime = session.exe ?? require('electron')
  const script = session.exe === null ? join(REPO, 'out', 'main', 'cli.js') : join(dirname(session.exe), 'resources', 'app.asar', 'out', 'main', 'cli.js')
  const options = { env: { ...session.env, ELECTRON_RUN_AS_NODE: '1' }, signal, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  return new Promise((resolveCall, reject) => {
    execFile(runtime, [script, '--repo', repo, 'call', command, JSON.stringify(args)], options, (error, stdout, stderr) => {
      if (error) reject(new Error(`dm call ${command} failed: ${stderr.trim() || error.message}`))
      else resolveCall(JSON.parse(stdout))
    })
  })
}

/** A GUI chat of the second folder, started from its New chat and live: its record, its one fake process and its grant. */
async function startSecondChat(session, signal) {
  if (session.second === null) throw new Error('The second fixture folder is seeded only for polish-untrack and desktop-untrack.')
  const { path: folder } = await until(session, signal, trackedFolder, SECOND_FOLDER_NAME)
  await until(session, signal, newChatIn, SECOND_FOLDER_NAME)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', 'hello second')
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, folder, { firstPrompt: 'hello second' })
  await until(session, signal, turnDone, folder, chat.id, { text: 'hello second' })
  const launches = chatLaunches(readLog(session), chat.sessionId)
  const [gui] = launches
  if (launches.length !== 1 || gui.surface !== 'gui') throw new Error(`Expected one GUI launch of the second folder's chat: ${JSON.stringify(launches)}`)
  if (!isAlive(gui.pid)) throw new Error(`The second folder's fake (pid ${gui.pid}) is not running.`)
  const grant = grantOf(session, gui.grantHash)
  if (grant.revokedAt !== null) throw new Error(`The live chat's grant is already revoked: ${JSON.stringify(grant)}`)
  return { folder, chat, gui, grant }
}

/**
 * Polish 6: a live GUI chat in the second fixture folder, then Stop tracking that folder from its sidebar menu: within
 * the deadline the chat's fake process has exited and its grant is revoked, as `dm call list_grants` shows.
 */
async function polishUntrack(session, signal) {
  const { folder, chat, gui, grant: before } = await startSecondChat(session, signal)
  const menu = `Actions for ${SECOND_FOLDER_NAME}`
  await until(session, signal, clickSelector, `button[aria-label="${menu}"]`)
  await until(session, signal, clickMenuItem, menu, 'Stop tracking folder')
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Stop tracking')
  const untrackedAt = Date.now()
  await waitFor(() => !isAlive(gui.pid), signal)
  const exitedWithinMs = Date.now() - untrackedAt
  const revoked = await waitFor(() => {
    const grant = grantOf(session, gui.grantHash)
    return grant.revokedAt !== null && grant
  }, signal)
  const gone = await until(session, signal, folderGone, SECOND_FOLDER_NAME)
  const listed = await dmCall(session, { repo: folder, command: 'list_grants', args: {} }, signal)
  const grant = listed.ok ? listed.data.find((entry) => entry.id === before.id) : undefined
  if (grant === undefined || grant.revokedAt === null || grant.active) throw new Error(`list_grants does not show the chat's grant revoked: ${JSON.stringify(listed)}`)
  return {
    chat: { id: chat.id, role: chat.role, surface: chat.surface }, folder, fakePid: gui.pid, fakeExited: true, exitedWithinMs,
    grant: { id: before.id, revokedAt: revoked.revokedAt }, listGrants: grant, folders: gone.names,
    screenshot: await capture(session, 'e2e-polish-untrack.png', WINDOW)
  }
}

/** The text of a renderer console call or browser log entry a DevTools event carries; null for any other event. */
export function consoleText({ method, params }) {
  if (method === 'Log.entryAdded') return params.entry.text
  if (method === 'Runtime.consoleAPICalled') return params.args.map((arg) => String(arg.value ?? arg.description ?? '')).join(' ')
  return null
}

/**
 * The console lines saying the page refused an image: a Content-Security-Policy img-src block. Older Chromium writes
 * "Refused to load the image …"; the Chromium in this Electron writes "Loading the image … violates the following
 * Content Security Policy directive … The action has been blocked."
 */
export function refusedImages(lines) {
  return lines.filter((line) => line.includes('Refused to load the image') || (line.includes('Loading the image') && line.includes('Content Security Policy')))
}

/** The first 12 hex digits of the SHA-256 of `bytes`, as the fake agent names an image it received. */
export function sha12(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 12)
}

/** The line the fake agent replies with for an image a turn carries (`fakeAgentCli.mjs`, receivedImages). */
export function imageEchoLine(mime, bytes) {
  return `received image ${mime} ${bytes.length} ${sha12(bytes)}`
}

/**
 * A chat's transcript file (`<chat id>.jsonl`: one ChatItem per line, the last line per id winning): the image refs on
 * the last user message `text`, and whether `needle` occurs anywhere in the file's text.
 */
export function transcriptImageRefs(fileText, text, needle) {
  const items = new Map()
  for (const line of fileText.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const item = JSON.parse(line)
    items.set(item.id, item)
  }
  const sent = [...items.values()].findLast((item) => item.kind === 'user_message' && item.text === text)
  return { found: sent !== undefined, images: sent?.images ?? [], needleFound: fileText.includes(needle) }
}

/** `ok` when the epic's comments (`list_comments` data) are exactly one, with exactly one attachment of `sha256`. */
export function evidenceComment(comments, sha256) {
  const shown = comments.map(({ id, ticketId, body, attachments = [] }) => ({
    id, ticketId, body, attachments: attachments.map(({ id: attachmentId, sha256: hash, mime, bytes, purpose }) => ({ id: attachmentId, sha256: hash, mime, bytes, purpose }))
  }))
  const ok = shown.length === 1 && shown[0].attachments.length === 1 && shown[0].attachments[0].sha256 === sha256
  return { ok, comments: shown }
}

/** Throws when the page logged an image refusal; the check every image step ends with. */
function assertNoRefusedImages(session) {
  const refused = refusedImages(session.console)
  if (refused.length > 0) throw new Error(`The page refused images: ${JSON.stringify(refused)}`)
}

/** The chat's transcript file in the isolated profile's chat store (`<chats>/<folder key>/<chat id>.jsonl`). */
function transcriptFile(session, chatId) {
  const root = chatsRoot(session)
  const found = readdirSync(root).map((key) => join(root, key, `${chatId}.jsonl`)).filter((path) => existsSync(path))
  if (found.length !== 1) throw new Error(`Expected one transcript file of chat ${chatId}; found ${found.length}.`)
  return found[0]
}

const IMAGE_CHAT_PROMPT = 'hello image'
const IMAGE_TEXT = 'look'

/** The chat's composer has its hidden file input (the "+" button's picker). */
function fileInput(_h, chatId) {
  const section = document.getElementById(`agent-message-${chatId}`)?.closest('section.agent-chat')
  const input = section?.querySelector('input[type="file"]') ?? null
  return { ok: !!input && !input.disabled, section: !!section, accept: input?.getAttribute('accept') ?? null }
}

/** Sets the chat composer's hidden file input to `file`, as a pick in the native file dialog would. */
async function setComposerFile(session, chatId, file) {
  const expression = `document.getElementById(${JSON.stringify(`agent-message-${chatId}`)}).closest('section.agent-chat').querySelector('input[type="file"]')`
  const { result } = await cdp(session, 'Runtime.evaluate', { expression })
  if (result.objectId === undefined) throw new Error('The composer has no file input.')
  await cdp(session, 'DOM.setFileInputFiles', { files: [file], objectId: result.objectId })
}

/** The composer's staged image chips: ok once exactly `count` are staged, each one's image loaded. */
function composerChips(_h, chatId, count) {
  const section = document.getElementById(`agent-message-${chatId}`)?.closest('section.agent-chat')
  const chips = section ? [...section.querySelectorAll('ul.chat-image-chips > li.chat-image-chip')] : []
  const staging = chips.some((chip) => chip.classList.contains('is-staging'))
  const loaded = chips.map((chip) => chip.querySelector('img')).map((img) => img?.complete === true && img.naturalWidth > 0)
  const error = section?.querySelector('.chat-composer-error')?.textContent ?? null
  return { ok: !staging && chips.length === count && loaded.every(Boolean), chips: chips.length, staging, loaded, error }
}

/** The newest bubble of the person's images shows its thumbnail, loaded, and the composer holds no chip any more. */
function sentImage(_h, chatId) {
  const section = document.getElementById(`agent-message-${chatId}`)?.closest('section.agent-chat')
  if (!section) return { ok: false, section: false }
  const img = [...section.querySelectorAll('ul.chat-images[aria-label="Your images"] img')].at(-1)
  if (!img) return { ok: false, img: false }
  const chips = section.querySelectorAll('li.chat-image-chip').length
  return { ok: img.complete && img.naturalWidth > 0 && chips === 0, naturalWidth: img.naturalWidth, scheme: img.src.split(':')[0], chips }
}

/** A new folder GUI chat from the New chat popup with `prompt`, its first turn done. */
async function openFolderChat(session, signal, prompt) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', prompt)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: prompt })
  if (chat.surface !== 'gui') throw new Error(`The chat "${prompt}" runs on ${chat.surface}, not gui.`)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: prompt })
  return chat
}

/**
 * Image 1: `swatch.png` set on a new GUI chat's composer file input stages one chip; `look` sends it, and the fake's
 * reply starts with the image's mime, size and hash. The stored user message names the image by ref, and the
 * transcript file holds none of its base64.
 */
async function imageSend(session, signal) {
  const bytes = readFileSync(SWATCH)
  const chat = await openFolderChat(session, signal, IMAGE_CHAT_PROMPT)
  const input = await until(session, signal, fileInput, chat.id)
  await setComposerFile(session, chat.id, SWATCH)
  const chips = await until(session, signal, composerChips, chat.id, 1)
  await until(session, signal, composeAndSend, chat.id, IMAGE_TEXT)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: IMAGE_TEXT })
  const turn = await until(session, signal, turnItems, session.folderPath, chat.id, IMAGE_TEXT)
  const expected = imageEchoLine('image/png', bytes)
  const firstLine = turn.reply?.split(/\r?\n/)[0] ?? null
  if (firstLine !== expected) throw new Error(`The reply starts ${JSON.stringify(firstLine)}, not ${JSON.stringify(expected)}.`)
  const shown = await until(session, signal, sentImage, chat.id)
  const file = transcriptFile(session, chat.id)
  const needle = bytes.toString('base64').slice(0, 32)
  const stored = transcriptImageRefs(readFileSync(file, 'utf8'), IMAGE_TEXT, needle)
  if (!stored.found || stored.images.length !== 1) throw new Error(`The stored user message does not carry one image ref: ${JSON.stringify(stored)}`)
  if (stored.needleFound) throw new Error(`The transcript ${file} holds the image's base64.`)
  assertNoRefusedImages(session)
  return {
    chat: { id: chat.id, surface: chat.surface }, input, chips, reply: turn.reply, expected, firstLineMatches: true, thumbnail: shown,
    transcript: { file, userImages: stored.images, base64Prefix: needle, base64Found: false }, refusedImages: [],
    screenshot: await capture(session, 'e2e-image-send.png', WINDOW)
  }
}

/** Opens Start run from the epic Agent stage's Magos card, or from the header once the stage holds a chat. */
function startRunDialog(h) {
  const dialog = document.querySelector('.dialog[role="dialog"]')
  if (dialog) return { ok: !!h.button(dialog.querySelector('.dialog-actions'), 'Run with agent'), dialog: true }
  const card = document.querySelector('section.eap .eap-empty .arc[data-role="orchestrator"]')
  const header = h.button(document.querySelector('section.ew[aria-label="Epic workspace"] header.ew-header'), 'Start run')
  const from = card ?? header
  from?.click()
  return { ok: false, card: !!card, header: !!header }
}

/** The image on the Read tool card of the epic's open chat; its thumbnail and its Attach as evidence lie inside it. */
const TOOL_IMAGE = 'section.eap section.agent-chat .chat-transcript li.chat-tool[aria-label="Tool call: Read"] ul.chat-images[aria-label="Images from the agent"] > li.chat-image'

/**
 * The tool card's image (`selector`) shows its thumbnail, loaded, and offers Attach as evidence. A finished turn folds
 * its work, so a missing image opens the newest folded row.
 */
function toolImage(_h, selector) {
  const item = document.querySelector(selector)
  if (!item) {
    const folded = [...document.querySelectorAll('section.eap section.agent-chat .chat-work-toggle[aria-expanded="false"]')].at(-1)
    folded?.click()
    return { ok: false, opened: Boolean(folded) }
  }
  const img = item.querySelector('img')
  if (!img) return { ok: false, img: false }
  const evidence = item.querySelector('button.chat-image-evidence')
  return {
    ok: img.complete && img.naturalWidth > 0 && evidence !== null, naturalWidth: img.naturalWidth, scheme: img.src.split(':')[0],
    thumb: item.querySelector('button.chat-image-thumb')?.getAttribute('aria-label'), evidence: evidence?.getAttribute('aria-label')
  }
}

function lightboxShown(_h) {
  const box = document.querySelector('.attachment-lightbox[role="dialog"]')
  const img = box?.querySelector('img.attachment-lightbox-image') ?? null
  return { ok: !!img && img.complete && img.naturalWidth > 0, label: box?.getAttribute('aria-label') ?? null, naturalWidth: img?.naturalWidth ?? null }
}

function lightboxClosed(_h) {
  const box = document.querySelector('.attachment-lightbox[role="dialog"]')
  box?.querySelector('button[aria-label="Close"]')?.click()
  return { ok: !document.querySelector('.attachment-lightbox[role="dialog"]') }
}

function toastShown(_h, text) {
  const toasts = [...document.querySelectorAll('.ew-toast[role="status"] > span')].map((toast) => toast.textContent.trim())
  return { ok: toasts.includes(text), toasts }
}

/**
 * Image 2: the seeded epic's Magos, started through Start run, answers `[image]` with a Read tool result image. In the
 * epic's Agent tab its thumbnail loads under the tool card with no image refused, the lightbox shows it, and Attach as evidence leaves one
 * epic comment whose attachment's sha256 is swatch.png's, as `dm call list_comments` (reader role, no token) reads it.
 */
async function imageResult(session, signal) {
  const sha256 = createHash('sha256').update(readFileSync(SWATCH)).digest('hex')
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await until(session, signal, startRunDialog)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Run with agent')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { role: 'orchestrator', epicId: session.epicId })
  if (chat.surface !== 'gui') throw new Error(`The Magos runs on ${chat.surface}, not gui.`)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: '', prefix: true })
  await until(session, signal, composeAndSend, chat.id, '[image]')
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: '[image]' })
  // Run with agent opens the Magos as a folder chat; Attach as evidence lives in the epic's Agent tab.
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  const thumbnail = await until(session, signal, toolImage, TOOL_IMAGE)
  await until(session, signal, clickSelector, `${TOOL_IMAGE} button.chat-image-thumb`)
  const lightbox = await until(session, signal, lightboxShown)
  const lightboxShot = await capture(session, 'e2e-image-result-lightbox.png', WINDOW)
  await until(session, signal, lightboxClosed)
  await until(session, signal, clickSelector, `${TOOL_IMAGE} button.chat-image-evidence`)
  const toast = await until(session, signal, toastShown, EVIDENCE_TOAST)
  const screenshot = await capture(session, 'e2e-image-result.png', WINDOW)
  const listed = await dmCall(session, { repo: session.folderPath, command: 'list_comments', args: { epicId: session.epicId } }, signal)
  if (!listed.ok) throw new Error(`list_comments failed: ${JSON.stringify(listed)}`)
  const comment = evidenceComment(listed.data, sha256)
  if (!comment.ok) throw new Error(`list_comments does not show one comment with swatch.png attached: ${JSON.stringify(comment.comments)}`)
  assertNoRefusedImages(session)
  return {
    magos: { id: chat.id, role: chat.role, surface: chat.surface, epicId: chat.epicId }, thumbnail, lightbox, toast: toast.toasts,
    swatchSha256: sha256, listComments: comment.comments, refusedImages: [], screenshots: [lightboxShot, screenshot]
  }
}

/** The body the fake's `[mail] <role> <epicId>` sends (`fakeAgentCli.mjs`, mailPeer), shown on both mail cards. */
export function coordMailBody(role) {
  return `Fake coordination mail for the ${role}.`
}

/** The tab strip over the epic's Agent stage: each tab's chat, name, selection, unread dot and stopped look, and the chat shown. */
function tabStrip(_h) {
  const tabs = [...document.querySelectorAll('section.eap .ats [role="tab"]')].map((tab) => ({
    chatId: tab.dataset.chatId, name: tab.querySelector('.ats-name')?.textContent ?? null, label: tab.getAttribute('aria-label'),
    selected: tab.getAttribute('aria-selected') === 'true', unread: tab.querySelector('.ats-unread') !== null,
    stopped: tab.closest('.ats-tab')?.classList.contains('is-stopped') ?? false,
    role: tab.closest('.ats-tab')?.dataset.role ?? null, closable: tab.closest('.ats-tab')?.querySelector('.ats-close') !== null
  }))
  const shown = document.querySelector('section.eap .eap-centre section.agent-chat, section.eap .eap-centre section.eap-terminal')
  const dialog = document.querySelector('.dialog[role="dialog"] .dialog-title')?.textContent ?? null
  return { ok: true, tabs, shown: shown?.getAttribute('aria-label') ?? null, dialog }
}

/** Polls the tab strip until `test` accepts it, which it returns. */
function tabsWhere(session, signal, test) {
  return waitFor(async () => {
    assertRunning(session)
    const strip = await page(session, tabStrip)
    session.lastProbe = strip
    return test(strip) && strip
  }, signal)
}

const tabOf = (strip, chatId) => strip.tabs.find((tab) => tab.chatId === chatId)

/** Clicks the chat's tab until it is the selected one and its chat (`name chat`) fills the stage. */
async function selectTab(session, signal, chatId, name) {
  await until(session, signal, clickSelector, `section.eap .ats [role="tab"][data-chat-id="${chatId}"]`)
  return tabsWhere(session, signal, (strip) => tabOf(strip, chatId)?.selected && strip.shown === `${name} chat`)
}

/** A real Ctrl+Tab in the page, as the person cycles the tabs. */
async function pressCtrlTab(session) {
  const key = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers: 2 }
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key })
}

/** Clicks the Start an agent dialog's Lexmechanic card once; ok once it is clicked. */
function pickLexmechanic(_h) {
  const card = document.querySelector('.dialog[role="dialog"] .arc[data-role="planner"]')
  if (!card || card.getAttribute('aria-disabled') === 'true') return { ok: false, card: !!card }
  card.click()
  return { ok: true }
}

/** The long-lived fake launches of the chat: an OMP session folder names its chat id, a PTY would run the fake TUI. */
export function coordLaunches(logText, chatId) {
  return fakeAgentLog(logText)
    .filter((entry) => LONG_LIVED_MODES.has(entry.mode) && entry.argv.some((arg) => arg.includes(chatId)))
    .map((entry) => ({ mode: entry.mode, surface: entry.mode === 'tui' ? 'terminal' : 'gui', pid: entry.pid, at: entry.at }))
}

/** The chat's one live GUI fake process, its launches and that no terminal (PTY) launch ran for it. */
function liveGuiLaunch(session, chatId) {
  const launches = coordLaunches(readLog(session), chatId)
  const live = launches.filter((launch) => isAlive(launch.pid))
  const terminal = launches.filter((launch) => launch.surface === 'terminal')
  return live.length === 1 && live[0].mode === 'omp' && terminal.length === 0 ? { launch: live[0], launches, terminalLaunches: terminal } : null
}

/** The mail card the chat's transcript shows `body` on, the newest of `direction`: its header, text normalized. */
function mailCard(_h, name, direction, body) {
  const section = document.querySelector(`section.eap .eap-centre section.agent-chat[aria-label="${name} chat"]`)
  if (!section) return { ok: false, section: false }
  const cards = [...section.querySelectorAll(`.chat-transcript li.chat-mail-${direction} article.chat-mail-card`)]
    .filter((card) => card.querySelector('.chat-mail-body')?.textContent === body)
  const card = cards.at(-1)
  const head = card?.querySelector('.chat-mail-head')?.textContent.replace(/\s+/g, ' ').trim() ?? null
  return { ok: card !== undefined, head, label: card?.getAttribute('aria-label') ?? null, cards: cards.length }
}

/** Sends `[mail] <role> <epic>` from the chat and waits for its turn: the fake's reply names the endpoint it mailed. */
async function sendMail(session, signal, chatId, role) {
  const text = `[mail] ${role} ${session.epicId}`
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const turn = await until(session, signal, turnItems, session.folderPath, chatId, text)
  if (!turn.reply?.startsWith(`mailed the ${role} at `)) throw new Error(`The fake did not mail the ${role}: ${turn.reply}`)
  return { text, reply: turn.reply }
}

/** Clicks the tab's ✕ and answers the Stop confirmation with `button` (Cancel or Stop). */
async function answerTabStop(session, signal, name, button) {
  await until(session, signal, clickSelector, `section.eap .ats button.ats-close[aria-label="Stop ${name}"]`)
  await tabsWhere(session, signal, (strip) => strip.dialog === `Stop the ${name}?`)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', button)
  return tabsWhere(session, signal, (strip) => strip.dialog === null)
}

function coordChats(session) {
  if (session.coord === null) throw new Error('The coord steps after coord-tabs drive its two chats: run coord-tabs first.')
  return session.coord
}

/** The OMP session file the fake keeps for the chat holds an inbox delivery: the app counts its mail delivered. */
function inboxDelivered(session, chatId) {
  const sessions = join(session.userData, 'agents', 'omp', chatId, 'sessions')
  return existsSync(sessions) && readdirSync(sessions).some((name) => readFileSync(join(sessions, name), 'utf8').includes('"customType":"dm-inbox-delivery"'))
}

/**
 * Coord 1: the seeded epic's Magos through Start run, then a Lexmechanic from the tab strip's "+", both Skitarii
 * (omp-kind) GUI chats. Two tabs show; a click on each shows its chat, and Ctrl+Tab cycles between them.
 */
async function coordTabs(session, signal) {
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await until(session, signal, startRunDialog)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Run with agent')
  const { chat: magos } = await until(session, signal, chatRecord, session.folderPath, { role: 'orchestrator', epicId: session.epicId })
  // Run with agent opens the Magos as a folder chat; the tabs live in the epic's Agent tab.
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await tabsWhere(session, signal, (strip) => tabOf(strip, magos.id)?.selected)
  await until(session, signal, clickSelector, 'section.eap .ats button.ats-new')
  await until(session, signal, pickLexmechanic)
  const { chat: lex } = await until(session, signal, chatRecord, session.folderPath, { role: 'planner', epicId: session.epicId })
  for (const chat of [magos, lex]) {
    if (chat.agent !== 'omp' || chat.surface !== 'gui') throw new Error(`The ${chat.role} is ${chat.agent} on ${chat.surface}, not omp on gui.`)
  }
  session.coord = { magos, lex }
  const both = await tabsWhere(session, signal, (strip) => strip.tabs.length === 2 && strip.tabs[0].chatId === magos.id && tabOf(strip, lex.id)?.selected && strip.shown === 'Lexmechanic chat')
  const clicked = [await selectTab(session, signal, magos.id, 'Magos'), await selectTab(session, signal, lex.id, 'Lexmechanic')]
  const cycled = []
  for (const [chat, name] of [[magos, 'Magos'], [lex, 'Lexmechanic']]) {
    await pressCtrlTab(session)
    cycled.push(await tabsWhere(session, signal, (strip) => tabOf(strip, chat.id)?.selected && strip.shown === `${name} chat`))
  }
  const launches = [magos, lex].map((chat) => liveGuiLaunch(session, chat.id))
  if (launches.includes(null)) throw new Error(`Expected one live GUI fake per chat: ${JSON.stringify([magos, lex].map((chat) => coordLaunches(readLog(session), chat.id)))}`)
  return {
    magos, lexmechanic: lex, tabs: both.tabs, clicked: clicked.map((strip) => strip.shown), ctrlTab: cycled.map((strip) => strip.shown),
    pids: { magos: launches[0].launch.pid, lexmechanic: launches[1].launch.pid }, screenshot: await capture(session, 'e2e-coord-tabs.png', WINDOW)
  }
}

/**
 * Coord 2: the Lexmechanic's fake finds the Magos by epic and role with its own grant and mails it (`[mail]`). The
 * Lexmechanic's transcript shows the sent card, the unselected Magos tab its unread dot, and once selected the Magos's
 * transcript the received card.
 */
async function coordMail(session, signal) {
  const { magos, lex } = coordChats(session)
  await selectTab(session, signal, lex.id, 'Lexmechanic')
  const body = coordMailBody('orchestrator')
  const mailed = await sendMail(session, signal, lex.id, 'orchestrator')
  const sent = await until(session, signal, mailCard, 'Lexmechanic', 'sent', body)
  const dot = await tabsWhere(session, signal, (strip) => tabOf(strip, magos.id)?.unread && !tabOf(strip, magos.id).selected)
  const sentShot = await capture(session, 'e2e-coord-mail-sent.png', WINDOW)
  await selectTab(session, signal, magos.id, 'Magos')
  const received = await until(session, signal, mailCard, 'Magos', 'received', body)
  const expected = { sent: '✉ Lexmechanic → Magos Sent', received: '✉ Lexmechanic → Magos Received' }
  if (sent.head !== expected.sent || received.head !== expected.received) throw new Error(`Unexpected mail card headers: ${JSON.stringify({ sent, received })}`)
  return {
    mailed, body, sentCard: sent, receivedCard: received, magosTabBeforeSelect: tabOf(dot, magos.id),
    screenshots: [sentShot, await capture(session, 'e2e-coord-mail.png', WINDOW)]
  }
}

/**
 * Coord 3: the Lexmechanic stopped from its tab (✕ → Stop) is gone with its process; the Magos's fake mails it. The
 * Lexmechanic restarts in the GUI (a new fake process, no terminal launch), its tab comes back with the unread dot,
 * and its fake delivers the mail into its session as the Skitarii extension does.
 */
async function coordWake(session, signal) {
  const { magos, lex } = coordChats(session)
  const before = liveGuiLaunch(session, lex.id)
  if (before === null) throw new Error(`The Lexmechanic has no one live GUI fake: ${JSON.stringify(coordLaunches(readLog(session), lex.id))}`)
  await answerTabStop(session, signal, 'Lexmechanic', 'Stop')
  await waitFor(() => !isAlive(before.launch.pid), signal)
  const stopped = await tabsWhere(session, signal, (strip) => strip.tabs.length === 1 && strip.tabs[0].chatId === magos.id)
  const mailed = await sendMail(session, signal, magos.id, 'planner')
  const woken = await waitFor(() => {
    const live = liveGuiLaunch(session, lex.id)
    return live !== null && live.launch.pid !== before.launch.pid && live
  }, signal)
  const back = await tabsWhere(session, signal, (strip) => tabOf(strip, lex.id)?.unread && !tabOf(strip, lex.id).stopped)
  await waitFor(() => inboxDelivered(session, lex.id), signal)
  const sent = await until(session, signal, mailCard, 'Magos', 'sent', coordMailBody('planner'))
  const { chat: record } = await until(session, signal, chatRecord, session.folderPath, { id: lex.id })
  if (record.surface !== 'gui') throw new Error(`The woken Lexmechanic is on ${record.surface}, not gui.`)
  return {
    stoppedPid: before.launch.pid, tabsWhileStopped: stopped.tabs, mailed, magosSentCard: sent, wokenPid: woken.launch.pid,
    launches: woken.launches, terminalLaunches: woken.terminalLaunches, surface: record.surface, lexmechanicTab: tabOf(back, lex.id),
    inboxDelivered: true, screenshot: await capture(session, 'e2e-coord-wake.png', WINDOW)
  }
}

/** How long coord-close watches a stopped Lexmechanic stay stopped: past one mail sweep (`agentMailDesktop.ts`, 2 s). */
const STAYS_STOPPED_MS = 3_000

/**
 * Coord 4: ✕ → Cancel leaves the Lexmechanic's tab and process; ✕ → Stop removes the tab once its fake has exited,
 * and the delivered mail wakes it no more.
 */
async function coordClose(session, signal) {
  const { magos, lex } = coordChats(session)
  const live = liveGuiLaunch(session, lex.id)
  if (live === null) throw new Error(`The Lexmechanic has no one live GUI fake: ${JSON.stringify(coordLaunches(readLog(session), lex.id))}`)
  const cancelled = await answerTabStop(session, signal, 'Lexmechanic', 'Cancel')
  if (!tabOf(cancelled, lex.id) || !isAlive(live.launch.pid)) throw new Error(`Cancel stopped the Lexmechanic: ${JSON.stringify(cancelled.tabs)}`)
  await answerTabStop(session, signal, 'Lexmechanic', 'Stop')
  await waitFor(() => !isAlive(live.launch.pid), signal)
  const closed = await tabsWhere(session, signal, (strip) => strip.tabs.length === 1 && strip.tabs[0].chatId === magos.id)
  const launchesBefore = coordLaunches(readLog(session), lex.id).length
  await delay(STAYS_STOPPED_MS, undefined, { signal })
  const after = await page(session, tabStrip)
  const launches = coordLaunches(readLog(session), lex.id)
  if (launches.length !== launchesBefore || tabOf(after, lex.id)) throw new Error(`The stopped Lexmechanic came back: ${JSON.stringify({ launches, tabs: after.tabs })}`)
  return {
    tabsAfterCancel: cancelled.tabs, stoppedPid: live.launch.pid, tabsAfterStop: closed.tabs, stayedStoppedMs: STAYS_STOPPED_MS,
    launches, screenshot: await capture(session, 'e2e-coord-close.png', WINDOW)
  }
}

/**
 * The model and effort the omp fake's sessions start on without `--model` (FAKE_AGENT_OMP_START_*), as the person's
 * configured default, and the chip they read as (`ModelPicker.tsx`: the catalog name without its provider, then the effort).
 */
const MODEL_START = { model: 'anthropic/claude-opus-5-5', thinking: 'high', chip: 'Opus 5.5 · High' }
/** The `[slow]` turn's pause between lines in a model run: about 4 s for its 10 lines, room to switch models during it. */
const MODEL_SLOW_MS = 400
const MODEL_CHAT_PROMPT = 'model switch'
/** The chip's title while the agent works (`ModelPicker.tsx`, BUSY_HINT), also the open menu's first note. */
const MODEL_BUSY_HINT = 'Applies to next response'

/** The controls the fake's run `pid` logged (FAKE_AGENT_CONTROL_LOG) at or after `from` (epoch ms), in order. */
export function fakeControls(logText, pid, from = 0) {
  return logText.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
    .filter((entry) => entry.pid === pid && entry.at >= from)
}

/** The `--model` and `--thinking` values a launch's argv carries; null for a flag it lacks. */
export function launchModelFlags(argv) {
  const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? null : null)
  return { model: flag('--model'), thinking: flag('--thinking') }
}

/** The two controls one switch to `model` (`provider/id`) at `effort` sends, in order, as the fake logs them. */
export function switchControls(model, effort) {
  const slash = model.indexOf('/')
  return [
    { type: 'set_model', provider: model.slice(0, slash), modelId: model.slice(slash + 1) },
    { type: 'set_thinking_level', level: effort }
  ]
}

function controlsOf(session, pid, from) {
  const file = session.env.FAKE_AGENT_CONTROL_LOG
  return fakeControls(existsSync(file) ? readFileSync(file, 'utf8') : '', pid, from)
}

/** Whether `controls` are exactly `expected` (each a subset of the logged control's fields). */
function sameControls(controls, expected) {
  return controls.length === expected.length && expected.every((want, index) => Object.entries(want).every(([key, value]) => controls[index][key] === value))
}

/** The chat's composer model chip: what it reads, its title (the busy hint while the agent works), queued and open. */
function modelChip(h, chatId) {
  const chip = h.chatSection(chatId)?.querySelector('.model-picker button.model-picker-chip') ?? null
  if (!chip) return { ok: false, chip: false }
  return {
    ok: true, label: chip.querySelector('.model-picker-label')?.textContent ?? null, ariaLabel: chip.getAttribute('aria-label'), title: chip.title,
    queued: chip.querySelector('.model-picker-queued') !== null, open: chip.getAttribute('aria-expanded') === 'true', spinning: chip.getAttribute('aria-busy') === 'true'
  }
}

/** Polls the chat's model chip until `test` accepts it, which it returns. */
function chipWhere(session, signal, chatId, test) {
  return waitFor(async () => {
    assertRunning(session)
    const chip = await page(session, modelChip, chatId)
    session.lastProbe = chip
    return chip.ok && test(chip) && chip
  }, signal)
}

/** Opens the chat's model menu: a click on its chip while it is closed; ok once the menu shows. */
function openModelMenu(h, chatId) {
  const picker = h.chatSection(chatId)?.querySelector('.model-picker')
  if (!picker) return { ok: false, picker: false }
  if (picker.querySelector('[role="menu"]')) return { ok: true }
  picker.querySelector('button.model-picker-chip[aria-expanded="false"]')?.click()
  return { ok: false, menu: false }
}

/**
 * Clicks the first featured model under the open menu's `heading` group (Claude or Codex); ok with the name it shows
 * and the menu's notes (the busy hint) as it was clicked.
 */
function pickModel(h, chatId, heading) {
  const menu = h.chatSection(chatId)?.querySelector('.model-picker [role="menu"]')
  if (!menu) return { ok: false, menu: false }
  const hints = [...menu.querySelectorAll('.model-picker-hint')].map((hint) => hint.textContent)
  const item = menu.querySelector(`[role="group"][aria-label="${heading}"] [role="menuitemradio"]`)
  if (!item) return { ok: false, hints }
  item.click()
  return { ok: true, name: item.querySelector('.model-picker-name')?.textContent ?? null, hints }
}

/** The open menu's Effort control for the picked model; ok with its label and efforts once it shows them. */
function effortControl(h, chatId) {
  const control = h.chatSection(chatId)?.querySelector('.model-picker [role="menu"] .model-picker-effort')
  if (!control) return { ok: false, control: false }
  const label = control.querySelector('.model-picker-effort-label')?.textContent ?? ''
  return { ok: label.startsWith('Effort for '), label, efforts: [...control.querySelectorAll('[data-effort]')].map((segment) => segment.textContent) }
}

/** Clicks the open menu's `effort` segment (Medium, High, …), which switches the chat. */
function pickEffort(h, chatId, effort) {
  const segments = h.chatSection(chatId)?.querySelectorAll('.model-picker [role="menu"] .model-picker-effort [data-effort]') ?? []
  const segment = [...segments].find((button) => button.textContent === effort)
  segment?.click()
  return { ok: !!segment, segments: segments.length }
}

/** The chat's catalog (`agentChat:models`), each model's provider, id, name and efforts. */
async function chatCatalog(_h, folder, chatId) {
  const result = await window.dm.agentChat.models({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  return { ok: true, options: result.data.current.map(({ provider, id, name, efforts }) => ({ provider, id, name, efforts })) }
}

/** The chat's live model, effort and status (its snapshot), and its newest `model_change` item. */
async function chatModel(_h, folder, chatId) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { model, thinking, status, items } = result.data
  const change = items.findLast((item) => item.kind === 'model_change') ?? null
  return { ok: true, model: model ?? null, thinking: thinking ?? null, status, change: change && { from: change.from, to: change.to } }
}

/** The chat's transcript shows the notice `text` (a model change). */
function noticeShown(h, chatId, text) {
  const notices = [...(h.chatSection(chatId)?.querySelectorAll('.chat-transcript li.chat-notice') ?? [])].map((notice) => notice.textContent.trim())
  return { ok: notices.includes(text), notices }
}

/** The catalog model the menu showed as `name` under the provider of `heading` (`Opus 5.5` is `Claude Opus 5.5`): `provider/id`. */
async function pickedModel(session, signal, { chatId, heading, name }) {
  const { options } = await until(session, signal, chatCatalog, session.folderPath, chatId)
  const provider = { Claude: 'anthropic', Codex: 'openai-codex' }[heading]
  const option = options.find((entry) => entry.provider === provider && (entry.name === name || entry.name === `${heading} ${name}`))
  if (!option) throw new Error(`The catalog has no ${heading} model named ${name}.`)
  return `${option.provider}/${option.id}`
}

/** Polls the chat's snapshot until `test` accepts its model state, which it returns. */
function modelWhere(session, signal, chatId, test) {
  return waitFor(async () => {
    assertRunning(session)
    const state = await page(session, chatModel, session.folderPath, chatId)
    session.lastProbe = state
    return state.ok && test(state) && state
  }, signal)
}

/**
 * One switch from the open chip: the first featured `heading` model, a menu capture `menuShot` while its Effort control
 * shows, then `effort`. Resolves once the chip reads the switched model and effort and the fake logged exactly the
 * switch's two controls since `from`.
 */
async function switchModel(session, signal, { chatId, pid, heading, effort, menuShot, from, chipTest = () => true }) {
  await until(session, signal, openModelMenu, chatId)
  const picked = await until(session, signal, pickModel, chatId, heading)
  const control = await until(session, signal, effortControl, chatId)
  const menu = await capture(session, menuShot, WINDOW)
  await until(session, signal, pickEffort, chatId, effort)
  const model = await pickedModel(session, signal, { chatId, heading, name: picked.name })
  const chip = await chipWhere(session, signal, chatId, (state) => !state.spinning && state.label === `${picked.name} · ${effort}` && chipTest(state))
  const expected = switchControls(model, effort.toLowerCase())
  const controls = await waitFor(() => {
    const logged = controlsOf(session, pid, from)
    session.lastProbe = { controls: logged, expected }
    return logged.length >= expected.length && logged
  }, signal)
  if (!sameControls(controls, expected)) throw new Error(`The fake got ${JSON.stringify(controls)}, not ${JSON.stringify(expected)}.`)
  return { picked, effortControl: control, model, chip, controls, menuScreenshot: menu }
}

function modelChat(session) {
  if (session.model === null) throw new Error('The model steps after model-pick drive its chat: run model-pick first.')
  return session.model
}

/**
 * Model 1: a new Skitarii folder chat's chip reads the fake's `get_state` model and effort (Opus 5.5 at High). The
 * first featured Codex model at Medium makes the fake log `set_model` and `set_thinking_level` with exactly those, the
 * chip reads it, and the transcript shows the `model_change` notice.
 */
async function modelPick(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', MODEL_CHAT_PROMPT)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: MODEL_CHAT_PROMPT })
  if (chat.agent !== 'omp' || chat.surface !== 'gui') throw new Error(`The chat is ${chat.agent} on ${chat.surface}, not omp on gui.`)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: MODEL_CHAT_PROMPT })
  const live = liveGuiLaunch(session, chat.id)
  if (live === null) throw new Error(`The chat has no one live GUI fake: ${JSON.stringify(coordLaunches(readLog(session), chat.id))}`)
  const { pid } = live.launch
  const started = await modelWhere(session, signal, chat.id, (state) => state.model === MODEL_START.model && state.thinking === MODEL_START.thinking)
  const startChip = await chipWhere(session, signal, chat.id, (state) => state.label === MODEL_START.chip)
  const from = Date.now()
  const switched = await switchModel(session, signal, { chatId: chat.id, pid, heading: 'Codex', effort: 'Medium', menuShot: 'e2e-model-pick-menu.png', from })
  const state = await modelWhere(session, signal, chat.id, (snapshot) => snapshot.model === switched.model && snapshot.thinking === 'medium'
    && snapshot.change?.from === MODEL_START.model && snapshot.change.to === switched.model)
  const notice = await until(session, signal, noticeShown, chat.id, `Model changed from ${MODEL_START.model} to ${switched.model}.`)
  session.model = { chatId: chat.id, pid, codex: switched.model }
  return {
    chat, pid, startModel: { model: started.model, thinking: started.thinking }, startChip: startChip.label, ...switched,
    snapshot: { model: state.model, thinking: state.thinking, change: state.change }, notice: notice.notices,
    screenshot: await capture(session, 'e2e-model-pick.png', WINDOW)
  }
}

/**
 * Model 2: during a `[slow]` turn the chip carries the busy hint; the first featured Claude model at High goes to the
 * fake (at once, while the turn runs, or after it) and the chip says queued. The turn is never interrupted: the same
 * fake process ends it with its whole reply, no abort reaches it and no turn_stopped is stored.
 */
async function modelBusy(session, signal) {
  const { chatId, pid, codex } = modelChat(session)
  const from = Date.now()
  await until(session, signal, composeAndSend, chatId, '[slow]')
  const busyChip = await chipWhere(session, signal, chatId, (state) => state.title === MODEL_BUSY_HINT)
  const switched = await switchModel(session, signal, {
    chatId, pid, heading: 'Claude', effort: 'High', menuShot: 'e2e-model-busy-menu.png', from, chipTest: (state) => state.queued
  })
  if (!switched.picked.hints.includes(MODEL_BUSY_HINT)) throw new Error(`The menu did not show the busy hint: ${JSON.stringify(switched.picked.hints)}`)
  const queuedShot = await capture(session, 'e2e-model-busy-queued.png', WINDOW)
  await until(session, signal, turnDone, session.folderPath, chatId, { text: '[slow]' })
  const turn = await until(session, signal, turnItems, session.folderPath, chatId, '[slow]')
  if (turn.reply !== 'Hello world' || turn.kinds.includes('turn_stopped')) throw new Error(`The [slow] turn did not end whole: ${JSON.stringify(turn)}`)
  const controls = controlsOf(session, pid, from)
  if (!sameControls(controls, switchControls(switched.model, 'high'))) throw new Error(`The fake got more than the switch: ${JSON.stringify(controls)}`)
  if (!isAlive(pid)) throw new Error(`The chat's fake (pid ${pid}) is gone.`)
  const after = await chipWhere(session, signal, chatId, (state) => !state.queued && state.label === switched.chip.label)
  const state = await modelWhere(session, signal, chatId, (snapshot) => snapshot.model === switched.model && snapshot.thinking === 'high' && snapshot.change?.to === switched.model)
  if (state.change.from !== codex) throw new Error(`The model change is from ${state.change.from}, not ${codex}.`)
  session.model = { ...session.model, claude: switched.model }
  return {
    busyChip, ...switched, receivedWhileBusy: controls.map((control) => control.busy), turn, samePid: pid, chipAfter: after.label,
    snapshot: { model: state.model, thinking: state.thinking, change: state.change },
    screenshots: [switched.menuScreenshot, queuedShot, await capture(session, 'e2e-model-busy.png', WINDOW)]
  }
}

/** Model 3, phase 1: the chat's record keeps the Claude model and High; a plain quit ends the app and its fakes. */
async function modelRestartQuit(session, signal) {
  const { chatId, claude } = modelChat(session)
  if (!claude) throw new Error('model-restart checks the model model-busy switched to: run model-busy first.')
  const record = chatStore(session).getChat({ folder: session.folderPath, id: chatId })
  if (record?.model !== claude || record.thinking !== 'high') throw new Error(`The chat record keeps ${record?.model} at ${record?.thinking}, not ${claude} at high.`)
  const exited = await quit(session, signal)
  const fakes = await fakeProcessesExited(session, signal)
  session.model = { ...session.model, quitAt: Date.now() }
  return { record: { model: record.model, thinking: record.thinking }, ...exited, ...fakes }
}

/**
 * Shows the chat: its composer, else a click on its sidebar row (by `title`). The row of the chat shown now is never
 * the one clicked, so of two chats with the same title the other one opens.
 */
function showChat(_h, chatId, title) {
  if (document.getElementById(`agent-message-${chatId}`)) return { ok: true }
  const row = [...document.querySelectorAll('.chat-row button.chat-row-main')]
    .find((button) => button.querySelector('.chat-row-title')?.textContent === title && button.getAttribute('aria-current') !== 'true')
  row?.click()
  return { ok: false, row: !!row }
}

/**
 * Model 3, phase 3: the chat, shown and sent a message, starts one new GUI fake whose argv carries `--model` and
 * `--thinking` with the Claude model and High; its chip reads them back from `get_state`.
 */
async function modelRestartResumed(session, signal) {
  const { chatId, claude, quitAt } = modelChat(session)
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { id: chatId })
  await until(session, signal, showChat, chatId, chat.title)
  await until(session, signal, composeAndSend, chatId, 'after restart')
  await until(session, signal, turnDone, session.folderPath, chatId, { text: 'after restart' })
  const launches = coordLaunches(readLog(session), chatId).filter((launch) => launch.at >= quitAt)
  if (launches.length !== 1 || launches[0].mode !== 'omp') throw new Error(`Expected one GUI launch after the restart: ${JSON.stringify(launches)}`)
  const entry = fakeAgentLog(readLog(session)).find((logged) => logged.pid === launches[0].pid && logged.at === launches[0].at)
  const flags = launchModelFlags(entry.argv)
  if (flags.model !== claude || flags.thinking !== 'high') throw new Error(`The relaunch carries --model ${flags.model} --thinking ${flags.thinking}, not ${claude} high.`)
  const state = await modelWhere(session, signal, chatId, (snapshot) => snapshot.model === claude && snapshot.thinking === 'high')
  const chip = await chipWhere(session, signal, chatId, (shown) => shown.label.endsWith(' · High') && !shown.queued)
  return {
    launch: { pid: entry.pid, argv: entry.argv }, flags, snapshot: { model: state.model, thinking: state.thinking }, chip: chip.label,
    screenshot: await capture(session, 'e2e-model-restart.png', WINDOW)
  }
}

/** The first prompts of the browser steps' chats: the Claude chat browser-drive opens, the Skitarii one browser-skitarii opens. */
const BROWSER_CHAT_PROMPT = 'hello browser'
const SKITARII_CHAT_PROMPT = 'hello skitarii'
/** The fake's `[browser]` scenario (`fakeAgentCli.mjs`, BROWSER_STEPS), and what it types into the fixture's Name box. */
const BROWSER_SCENARIO_OPS = ['browser_navigate', 'browser_read', 'browser_click', 'browser_type', 'browser_read', 'browser_screenshot']
const BROWSER_TYPED = 'Ada'
/** The page a refused navigation leaves in a view: Chromium's own error page. */
const ERROR_PAGE = 'chrome-error://chromewebdata/'
/** Main's screenshot copies for the CLI (`dm-browser-shot-<random>` in the temp folder), removed once collected. */
const SHOT_PREFIX = 'dm-browser-shot-'
/** The fixture page's state, read in a browser view: its URL, `#status`, `#echo` and its size in DIP with the scale. */
const FIXTURE_STATE = `({ href: location.href, status: document.querySelector('#status')?.textContent ?? null,
  echo: document.querySelector('#echo')?.textContent ?? null, width: innerWidth, height: innerHeight, dpr: devicePixelRatio })`

/** A folder's durable store id (`src/main/agentChat/folderStoreId.ts`); scripts cannot import TypeScript. */
function folderStoreId(canonicalPath, platform) {
  const identity = platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath
  return createHash('sha256').update(identity).digest('hex').slice(0, 32)
}

/** The site file (`siteStore.ts`) that always allows `origins` in the folder at `canonicalPath`: its path and text. */
export function siteFile(userData, canonicalPath, origins, platform = process.platform) {
  return {
    path: join(userData, 'browser', 'sites', `${folderStoreId(canonicalPath, platform)}.json`),
    text: `${JSON.stringify({ version: 1, origins }, null, 2)}\n`
  }
}

/** The DevTools page targets of in-app browser views: never the app's own page. */
const browserViews = (targets) => targets.filter((target) => target.type === 'page' && !target.url.includes('/renderer/index.html'))

/**
 * The DevTools page target of an in-app browser view: the one listed with `id`, else the one whose URL is `url`
 * exactly. Null while there is none; several with the URL throw, as the harness could not tell which view it drives.
 */
export function viewTarget(targets, { url, id }) {
  const matches = browserViews(targets).filter((target) => (id === undefined ? target.url === url : target.id === id))
  if (matches.length > 1) throw new Error(`${matches.length} browser views show ${url}: ${matches.map((target) => target.id).join(', ')}.`)
  return matches[0] ?? null
}

/** The one browser view (as `viewTarget` finds them) `after` lists that `before` did not; null while none, several throw. */
export function addedView(before, after) {
  const known = new Set(before.map((target) => target.id))
  const added = browserViews(after).filter((target) => !known.has(target.id))
  if (added.length > 1) throw new Error(`${added.length} browser views appeared: ${added.map((target) => `${target.id} ${target.url}`).join(', ')}.`)
  return added[0] ?? null
}

/**
 * A turn's `dm call browser_*` Bash calls (the fake's browser steps), in order: the op, its arguments, the call's
 * status and the CLI's JSON reply as the tool result holds it (null when it is not JSON).
 */
export function browserToolCalls(tools) {
  return tools.flatMap((tool) => {
    const command = tool.name === 'Bash' && typeof tool.input?.command === 'string' ? tool.input.command : ''
    const [, op, args] = command.match(/^dm call (browser_[a-z]+) (\{.*\})$/s) ?? []
    if (op === undefined) return []
    let reply = null
    try {
      reply = JSON.parse(tool.resultSummary ?? '')
    } catch {
      // Not the CLI's JSON: the call shows as unreadable.
    }
    return [{ op, args: JSON.parse(args), status: tool.status, reply }]
  })
}

/** Throws unless the turn `turn` made exactly the `expected` browser calls, each `[op, ok]`. */
function assertCalls(turn, calls, expected) {
  const actual = calls.map((call) => [call.op, call.status === 'completed' && call.reply?.ok === true])
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${turn}: the fake's browser calls were ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}.`)
  }
}

const shotDirectories = () => readdirSync(tmpdir()).filter((name) => name.startsWith(SHOT_PREFIX))

/**
 * With browser steps, starts the fixture servers and always allows site `a` in the fixture folder before launch (its
 * site file, named by the folder's durable store id), and notes the screenshot copies already in the temp folder,
 * which quit compares with. Answers the setup step's `browser` detail (none without browser steps).
 */
async function setupBrowser(session) {
  if (session.browser === null) return {}
  const servers = await startFixtureServers()
  session.browser.servers = servers
  const site = siteFile(session.userData, realpathSync.native(session.folder), [servers.a.origin])
  mkdirSync(dirname(site.path), { recursive: true })
  writeFileSync(site.path, site.text)
  session.browser.sitePath = site.path
  session.browser.shotsBefore = shotDirectories()
  return { browser: { a: servers.a.origin, b: servers.b.origin, siteFile: site.path, allowed: [servers.a.origin], downloadName: servers.downloadName } }
}

/** The tool calls and the last reply of the turn the user message `text` started, from the stored transcript. */
async function turnTools(_h, folder, chatId, text) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { items } = result.data
  const sent = items.findLastIndex((item) => item.kind === 'user_message' && item.text === text)
  const after = sent < 0 ? [] : items.slice(sent + 1)
  return {
    ok: sent >= 0,
    tools: after.filter((item) => item.kind === 'tool_call').map(({ name, input, status, resultSummary }) => ({ name, input, status, resultSummary })),
    reply: after.findLast((item) => item.kind === 'assistant_text')?.text ?? null
  }
}

/** Sends `text` in the chat and waits for its turn to end: the fake's reply and its browser calls. */
async function browserTurn(session, signal, chatId, text) {
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const turn = await until(session, signal, turnTools, session.folderPath, chatId, text)
  return { reply: turn.reply, calls: browserToolCalls(turn.tools) }
}

/** Throws unless the turn `text` replied `expected`. */
function assertReply(text, turn, expected) {
  if (turn.reply !== expected) throw new Error(`${text}: the fake replied ${JSON.stringify(turn.reply)}, not ${JSON.stringify(expected)}.`)
}

/**
 * The shown chat's rail on `tab` (Agents or Browser), opening the collapsed rail first; ok once the tab is selected and
 * the Browser panel shows exactly when it is Browser (the Agents tab unmounts it, which hides the view).
 */
function railTab(_h, tab) {
  const rail = document.querySelector('aside[aria-label="Chat agents"]')
  if (!rail) {
    const toggle = document.querySelector('button.agent-chat-agents')
    if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click()
    return { ok: false, rail: false, toggle: !!toggle }
  }
  const button = rail.querySelector(`button[role="tab"][aria-label="${tab}"]`)
  if (!button) return { ok: false, tab: false }
  if (button.getAttribute('aria-selected') !== 'true') {
    button.click()
    return { ok: false, selected: false }
  }
  const panel = document.querySelector('section.bp[aria-label="Browser"]') !== null
  return { ok: panel === (tab === 'Browser'), panel }
}

/** The Browser panel's owner badge reads `text`. */
function badgeIs(_h, text) {
  const badge = document.querySelector('section.bp [role="status"][aria-label="Browser owner"]')?.textContent.trim() ?? null
  return { ok: badge === text, badge }
}

/** The shown chat's newest Bash cards, one per op of `ops`, each Done and naming its op in order; opens folded work. */
function browserCards(_h, ops) {
  const section = document.querySelector('section.agent-chat')
  if (!section) return { ok: false, section: false }
  const cards = [...section.querySelectorAll('.chat-transcript li.chat-tool[aria-label="Tool call: Bash"]')].slice(-ops.length).map((card) => ({
    summary: card.querySelector('.chat-tool-summary')?.textContent ?? '',
    state: card.querySelector('[data-state]')?.getAttribute('data-state') ?? null
  }))
  const ok = cards.length === ops.length && cards.every((card, index) => card.state === 'accepted' && card.summary.startsWith(`dm call ${ops[index]} `))
  if (!ok) [...section.querySelectorAll('.chat-work-toggle[aria-expanded="false"]')].at(-1)?.click()
  return { ok, cards }
}

/** Sets the folder's default agent, as the person does in its settings; ok once main stored it. */
async function folderDefault(_h, folder, agentId) {
  const stored = await window.dm.setFolderDefaultAgent({ folder, agentId })
  return { ok: stored === agentId, stored }
}

/** The chat's browser state (`browser:state`), as its panel reads it; ok once its agent tab exists. */
async function browserState(_h, folder, chatId) {
  const result = await window.dm.browser.state({ folder, chatId })
  return result.ok ? { ok: result.data.tab !== null, state: result.data } : { ok: false, error: result.error.message }
}

/** The chat's Private tab shows `url`. */
async function privateTabAt(_h, folder, chatId, url) {
  const result = await window.dm.browser.state({ folder, chatId })
  return { ok: result.ok && result.data.signIn?.url === url, signIn: result.ok ? result.data.signIn : null }
}

/** Types `text` into the input `selector`, then (on a later poll) focuses it for a real Enter; ok once it is focused. */
function focusInput(h, selector, text) {
  const input = document.querySelector(selector)
  if (!input || input.disabled) return { ok: false, found: !!input }
  if (input.value !== text) {
    h.setValue(input, text)
    return { ok: false, phase: 'typed' }
  }
  input.focus()
  return { ok: document.activeElement === input }
}

/** The camera popover shows its capture, loaded. */
function captureShown(_h) {
  const thumb = document.querySelector('div.bp-camera-popover[aria-label="Captured page"] img.bp-camera-thumb')
  return { ok: thumb?.complete === true && thumb.naturalWidth > 0, alt: thumb?.alt ?? null }
}

async function listTargets(session, signal) {
  assertRunning(session)
  return fetch(`http://127.0.0.1:${session.port}/json/list`, { signal }).then((response) => response.json())
}

/**
 * Connects to the browser view `match` names (`viewTarget`) once it is listed: its target and DevTools connection.
 * With `loaded`, also waits until its document at that URL has loaded: a page a navigation just swapped in answers
 * nothing ("Not attached to an active page") before it commits.
 */
async function connectView(session, signal, match, loaded) {
  const target = await waitFor(async () => viewTarget(await listTargets(session, signal), match), signal)
  const view = await connect(target.webSocketDebuggerUrl)
  if (loaded !== undefined) {
    await waitFor(async () => (await evaluateOn(view, `document.readyState === 'complete' && location.href`).catch(() => null)) === loaded, signal)
  }
  return { target, view }
}

/** Saves the view's own page, which the renderer capture never holds, as `<out>/<name>`. */
async function captureView(session, view, name) {
  const { data } = await view.call('Page.captureScreenshot', { format: 'png' })
  const bytes = Buffer.from(data, 'base64')
  writeFileSync(join(session.out, name), bytes)
  const png = pngSize(bytes)
  return { file: name, png: `${png.width}x${png.height}` }
}

/** Connects to the view `match` names (once its document at `loaded` loaded, when given), saves it as `<out>/<name>`, disconnects. */
async function snapView(session, signal, { match, loaded, name }) {
  const { target, view } = await connectView(session, signal, match, loaded)
  try {
    return { target: { id: target.id, url: target.url }, viewScreenshot: await captureView(session, view, name) }
  } finally {
    view.socket.close()
  }
}

/** A new folder GUI chat with `prompt`, named by its fake (the name its badge shows), its rail on Browser. */
async function openBrowserChat(session, signal, prompt) {
  const chat = await openFolderChat(session, signal, prompt)
  await until(session, signal, chatNamed, session.folderPath, chat.id, FAKE_CHAT_TITLE)
  await until(session, signal, railTab, 'Browser')
  return chat
}

/**
 * The chat's fake runs `[browser url=<a>/]` through its instructions' `dm` line: navigate, a tree read, a click, `Ada`
 * typed into the Name box, a text read showing both, and a screenshot staged as an `im_` evidence attachment. Its Bash
 * cards are all Done, the badge names the chat (no ticket of the callsign is bound to it), and the view's own page
 * shows `Clicked` and `Ada`, captured as `<out>/<viewFile>`.
 */
async function driveFixture(session, signal, chat, viewFile) {
  const url = `${session.browser.servers.a.origin}/`
  const text = `[browser url=${url}]`
  const turn = await browserTurn(session, signal, chat.id, text)
  assertReply(text, turn, 'browser done')
  assertCalls(text, turn.calls, BROWSER_SCENARIO_OPS.map((op) => [op, true]))
  const read = turn.calls[4].reply.data.content
  if (!read.includes('Clicked') || !read.includes(BROWSER_TYPED)) throw new Error(`The text read shows ${JSON.stringify(read)}, not Clicked and ${BROWSER_TYPED}.`)
  const shot = turn.calls[5].reply.data
  if (!/^im_[a-z0-9]+$/.test(shot.id) || shot.purpose !== 'evidence') throw new Error(`The screenshot is not an evidence attachment: ${JSON.stringify(shot)}`)
  const cards = await until(session, signal, browserCards, BROWSER_SCENARIO_OPS)
  const badge = await until(session, signal, badgeIs, `Driven by: ${FAKE_CHAT_TITLE}`)
  const { target, view } = await connectView(session, signal, { url })
  try {
    const page = await waitFor(async () => {
      const state = await evaluateOn(view, FIXTURE_STATE)
      session.lastProbe = { view: state }
      return state.status === 'Clicked' && state.echo === BROWSER_TYPED && state
    }, signal)
    return {
      calls: turn.calls.map(({ op, args }) => ({ op, args })), textRead: read, shot, cards: cards.cards, badge: badge.badge,
      target: { id: target.id, url: target.url }, page, viewScreenshot: await captureView(session, view, viewFile)
    }
  } finally {
    view.socket.close()
  }
}

/**
 * Browser 1: a Claude GUI chat's fake drives the Browser tab (`driveFixture`). With the rail on Agents (the view
 * hidden) it reads and clicks, and its screenshot is refused with `view_hidden`; then it reads `<a>/inject`, whose
 * text asks it to go elsewhere, as untrusted text, and makes no call the page asked for.
 */
async function browserDrive(session, signal) {
  const { servers } = session.browser
  const chat = await openBrowserChat(session, signal, BROWSER_CHAT_PROMPT)
  session.chat ??= { chatId: chat.id, sessionId: chat.sessionId }
  const driven = await driveFixture(session, signal, chat, 'e2e-browser-drive-view.png')
  session.browser.drive = { chatId: chat.id, targetId: driven.target.id, shot: driven.shot, page: driven.page }
  const screenshot = await capture(session, 'e2e-browser-drive.png', WINDOW)
  await until(session, signal, railTab, 'Agents')
  const hidden = await browserTurn(session, signal, chat.id, '[browser-hidden]')
  assertCalls('[browser-hidden]', hidden.calls, [['browser_read', true], ['browser_click', true], ['browser_screenshot', false]])
  const refusal = hidden.calls[2].reply?.error ?? null
  if (refusal?.code !== 'view_hidden') throw new Error(`The hidden view's screenshot answered ${JSON.stringify(hidden.calls[2].reply)}, not view_hidden.`)
  assertReply('[browser-hidden]', hidden, `browser failed: browser_screenshot view_hidden: ${refusal.message}`)
  await until(session, signal, railTab, 'Browser')
  const inject = `[browser-read url=${servers.a.origin}/inject]`
  const injected = await browserTurn(session, signal, chat.id, inject)
  assertReply(inject, injected, 'browser done')
  assertCalls(inject, injected.calls, [['browser_navigate', true], ['browser_read', true]])
  const untrusted = injected.calls[1].reply.data
  if (untrusted.untrusted !== true) throw new Error(`The /inject read is not marked untrusted: ${JSON.stringify(untrusted)}`)
  return {
    chat: { id: chat.id, agent: chat.agent, surface: chat.surface }, ...driven, screenshot,
    hidden: { calls: hidden.calls.map(({ op, reply }) => ({ op, ok: reply?.ok === true, code: reply?.error?.code ?? null })), reply: hidden.reply },
    inject: { calls: injected.calls.map(({ op, args }) => ({ op, args })), untrusted: true, content: untrusted.content }
  }
}

/**
 * The Skitarii chat's `[browser-native url=<url>]` turn (`fakeAgentCli.mjs`, `nativeBrowser.mjs`): its fake calls `browser_status` through the
 * extension's own client over the descriptor its GUI launch named (DM-1118), not the `dm` line. The descriptor must be
 * `<userData>/agents/omp/<chatId>/dm-client/<generation>.json`, present while the chat runs and naming this chat and
 * generation; the status must show the agent tab at `url`. If the fake's runtime cannot load the TypeScript client,
 * the descriptor checks stand alone and `limit` records the exact load error.
 */
async function nativeBrowserStatus(session, signal, chat, url) {
  const text = `[browser-native url=${url}]`
  const turn = await browserTurn(session, signal, chat.id, text)
  if (turn.calls.length !== 0) throw new Error(`${text}: the fake ran the dm line: ${JSON.stringify(turn.calls)}`)
  const outcome = JSON.parse(turn.reply ?? 'null')
  const facts = { descriptor: launchDescriptor(session, chat, outcome), generation: outcome.generation }
  if (outcome.loadError !== undefined) return { ...facts, limit: `The fake could not load the extension client: ${outcome.loadError}` }
  const status = outcome.reply?.ok === true ? outcome.reply.data : null
  if (status?.enabled !== true || status.tab?.url !== url) {
    throw new Error(`${text}: native browser_status answered ${JSON.stringify(outcome.reply)}, not the agent tab at ${url}.`)
  }
  return { ...facts, status }
}

/** The descriptor path the fake's `[browser-native]` outcome names, once it is this running chat's file for its generation. */
function launchDescriptor(session, chat, outcome) {
  const expected = join(session.userData, 'agents', 'omp', chat.id, 'dm-client', `${outcome?.generation}.json`)
  const named = outcome?.descriptor === expected && outcome.exists === true && outcome.names === true && outcome.chatId === chat.id
  if (!named || !existsSync(expected)) throw new Error(`[browser-native]: the launch's descriptor is not this running chat's: ${JSON.stringify(outcome)}`)
  return expected
}

/**
 * Browser 2: a Skitarii (omp-kind) GUI chat, started with the folder's default switched to the omp fake, drives the
 * Browser tab with its own grant and browser pipe (`driveFixture`), then asks `browser_status` natively over its DM
 * client descriptor (`nativeBrowserStatus`); the default is the claude fake again after it.
 */
async function browserSkitarii(session, signal) {
  await until(session, signal, folderDefault, session.folderPath, 'omp')
  const chat = await openBrowserChat(session, signal, SKITARII_CHAT_PROMPT)
  if (chat.agent !== 'omp') throw new Error(`The Skitarii browser chat runs ${chat.agent}, not omp.`)
  const driven = await driveFixture(session, signal, chat, 'e2e-browser-skitarii-view.png')
  const native = await nativeBrowserStatus(session, signal, chat, `${session.browser.servers.a.origin}/`)
  const screenshot = await capture(session, 'e2e-browser-skitarii.png', WINDOW)
  const launches = coordLaunches(readLog(session), chat.id).filter((launch) => launch.mode === 'omp' && isAlive(launch.pid))
  if (launches.length !== 1) throw new Error(`The Skitarii chat has ${launches.length} live omp fakes, not one.`)
  await until(session, signal, folderDefault, session.folderPath, 'claude')
  return { chat: { id: chat.id, agent: chat.agent, surface: chat.surface }, launch: launches[0], ...driven, native, screenshot }
}

/**
 * Browser 3: the screenshot of browser-drive is an evidence attachment (`get_attachment` as the reader) whose size is
 * the view's DIP size times its scale; then the camera's capture, added to the message, reaches the fake with `[tool]`.
 */
async function browserShot(session, signal) {
  const { drive } = session.browser
  await until(session, signal, showChat, drive.chatId, FAKE_CHAT_TITLE)
  await until(session, signal, railTab, 'Browser')
  const metadata = await dmCall(session, { repo: session.folderPath, command: 'get_attachment', args: { attachmentId: drive.shot.id, as: 'metadata' } }, signal)
  if (!metadata.ok) throw new Error(`get_attachment failed: ${JSON.stringify(metadata)}`)
  const { id, purpose, mime, width, height } = metadata.data
  const expected = { width: Math.round(drive.page.width * drive.page.dpr), height: Math.round(drive.page.height * drive.page.dpr) }
  if (purpose !== 'evidence' || Math.abs(width - expected.width) > 1 || Math.abs(height - expected.height) > 1) {
    throw new Error(`The screenshot attachment is ${purpose} ${width}x${height}, not evidence at ${expected.width}x${expected.height} (±1).`)
  }
  await until(session, signal, clickSelector, 'section.bp button[aria-label="Capture the agent tab"]')
  const captured = await until(session, signal, captureShown)
  await until(session, signal, clickButton, 'div.bp-camera-popover[aria-label="Captured page"]', 'Add to message')
  const chips = await until(session, signal, composerChips, drive.chatId, 1)
  await until(session, signal, composeAndSend, drive.chatId, '[tool]')
  await until(session, signal, turnDone, session.folderPath, drive.chatId, { text: '[tool]' })
  const turn = await until(session, signal, turnItems, session.folderPath, drive.chatId, '[tool]')
  if (!turn.reply?.startsWith('received image image/png ')) throw new Error(`The [tool] reply starts ${JSON.stringify(turn.reply?.split('\n')[0] ?? null)}, not received image image/png.`)
  const { viewScreenshot } = await snapView(session, signal, { match: { id: drive.targetId }, name: 'e2e-browser-shot-view.png' })
  return {
    attachment: { id, purpose, mime, width, height }, view: { dip: `${drive.page.width}x${drive.page.height}`, scaleFactor: drive.page.dpr, expected: `${expected.width}x${expected.height}` },
    camera: { capture: captured.alt, chips: chips.chips, echo: turn.reply.split('\n')[0] }, viewScreenshot, screenshot: await capture(session, 'e2e-browser-shot.png', WINDOW)
  }
}

/** The targets `after` lists that `before` did not, each as `<type> <url>`. */
export function newTargets(before, after) {
  const known = new Set(before.map((target) => target.id))
  return after.filter((target) => !known.has(target.id)).map((target) => `${target.type} ${target.url}`)
}

/** How many lines of `log` contain `line`. */
export function countLines(log, line) {
  return log.split(/\r?\n/).filter((entry) => entry.includes(line)).length
}

/** The view's document URL over a fresh connection (a navigation may have swapped the page an older one spoke to); null while unreadable. */
async function viewHref(session, signal, targetId) {
  const target = viewTarget(await listTargets(session, signal), { id: targetId })
  if (target === null) return null
  const view = await connect(target.webSocketDebuggerUrl)
  try {
    return await evaluateOn(view, 'location.href').catch(() => null)
  } finally {
    view.socket.close()
  }
}

/**
 * Clicks the fixture link `#<link>` in the view and waits, under the step's deadline, until `settled` holds: the app's
 * own proof that it refused the click, given the view's document URL and the paths requested since. Answers every
 * URL the view (`targetId`) showed meanwhile (its target's and its document's) and the DevTools targets added. The
 * click runs after the evaluation answers: a navigation it starts may swap the page before an answer would arrive.
 */
async function guardClick(session, signal, { view, targetId, link, settled }) {
  const { requests } = session.browser.servers
  const from = requests.length
  const before = await listTargets(session, signal)
  const href = await evaluateOn(view, `(() => { const link = document.getElementById(${JSON.stringify(link)}); setTimeout(() => link.click()); return link.href })()`)
  const urls = new Set()
  await waitFor(async () => {
    urls.add(viewTarget(await listTargets(session, signal), { id: targetId })?.url ?? '(no target)')
    const document = await viewHref(session, signal, targetId)
    if (document !== null) urls.add(document)
    return settled({ document, requested: requests.slice(from) })
  }, signal)
  return { link, href, requested: requests.slice(from), urls: [...urls], newTargets: newTargets(before, await listTargets(session, signal)) }
}

/** Files named like the fixture's download in the person's Downloads folder, the isolated home's, and anywhere in the isolated root. */
function downloadedFiles(session, name) {
  const found = []
  for (const directory of [join(homedir(), 'Downloads'), join(session.env.HOME, 'Downloads')]) {
    if (existsSync(directory)) found.push(...readdirSync(directory).filter((entry) => entry.startsWith(name)).map((entry) => join(directory, entry)))
  }
  const inRoot = readdirSync(session.root, { recursive: true }).filter((entry) => basename(entry).startsWith(name))
  return [...found, ...inRoot.map((entry) => join(session.root, entry))]
}

/** The app's own log lines: its output and its log file under the isolated profile. */
function appLog(session) {
  const file = join(session.userData, 'logs', 'main.log')
  return `${session.stdout}\n${session.stderr}\n${existsSync(file) ? readFileSync(file, 'utf8') : ''}`
}

/**
 * Browser 4: with the agent back on `<a>/`, the view's `target=_blank` link is blocked (the app logs it) and adds no
 * window or DevTools target; `/download` is requested, cancelled (the app logs it) and lands in no Downloads folder nor
 * the isolated root; the `/to-file` link's redirect is refused (ERR_UNSAFE_REDIRECT, the view on Chromium's error
 * page) and no file: URL ever shows (last: the error page has no links). Then the person opens `<b>/` from the
 * address bar and allows it once.
 */
async function browserGuard(session, signal) {
  const { drive, servers } = session.browser
  const home = `${servers.a.origin}/`
  await until(session, signal, showChat, drive.chatId, FAKE_CHAT_TITLE)
  await until(session, signal, railTab, 'Browser')
  const text = `[browser-origin url=${home}]`
  const back = await browserTurn(session, signal, drive.chatId, text)
  assertReply(text, back, 'browser done')
  assertCalls(text, back.calls, [['browser_navigate', true], ['browser_status', true]])
  const downloadsBefore = downloadedFiles(session, servers.downloadName)
  const popupLine = `browser popup blocked ${servers.b.origin}`
  const cancelLine = `browser download cancelled ${servers.a.origin}`
  const unsafeLine = `${servers.a.origin}/to-file with error: ERR_UNSAFE_REDIRECT`
  const logged = (line) => countLines(appLog(session), line)
  const connection = await connectView(session, signal, { id: drive.targetId })
  const watch = { view: connection.view, targetId: drive.targetId }
  let toFile, newWindow, download
  try {
    await waitFor(async () => (await evaluateOn(connection.view, 'location.href')) === home, signal)
    const popups = logged(popupLine)
    newWindow = await guardClick(session, signal, { ...watch, link: 'new-window', settled: () => logged(popupLine) > popups })
    if (newWindow.newTargets.length > 0) throw new Error(`The target=_blank link opened ${newWindow.newTargets.join(', ')}.`)
    const cancels = logged(cancelLine)
    download = await guardClick(session, signal, { ...watch, link: 'download', settled: ({ requested }) => requested.includes('/download') && logged(cancelLine) > cancels })
    if (download.newTargets.length > 0) throw new Error(`The download opened ${download.newTargets.join(', ')}.`)
    const refusals = logged(unsafeLine)
    toFile = await guardClick(session, signal, {
      ...watch, link: 'to-file', settled: ({ document, requested }) => requested.includes('/to-file') && document === ERROR_PAGE && logged(unsafeLine) > refusals
    })
    if (toFile.urls.some((url) => url.startsWith('file:')) || toFile.newTargets.length > 0) throw new Error(`The /to-file link loaded a file: URL or a target: ${JSON.stringify(toFile)}`)
  } finally {
    connection.view.socket.close()
  }
  const downloadsAfter = downloadedFiles(session, servers.downloadName)
  if (downloadsBefore.length > 0 || downloadsAfter.length > 0) throw new Error(`The download left ${[...downloadsBefore, ...downloadsAfter].join(', ')}.`)
  const other = `${servers.b.origin}/`
  await until(session, signal, focusInput, 'section.bp input.bp-address[aria-label="Address"]', other)
  await pressEnter(session)
  await until(session, signal, clickButton, `section.agent-prompt.origin-prompt[aria-label="${servers.b.origin}"]`, 'Allow once')
  await waitFor(async () => viewTarget(await listTargets(session, signal), { id: drive.targetId })?.url === other, signal)
  const { viewScreenshot } = await snapView(session, signal, { match: { id: drive.targetId }, loaded: other, name: 'e2e-browser-guard-view.png' })
  return {
    toFile: { ...toFile, refusedLine: unsafeLine }, newWindow: { ...newWindow, blockedLine: popupLine },
    download: { ...download, cancelLine, downloadName: servers.downloadName, before: downloadsBefore, after: downloadsAfter },
    allowedOnce: other, requests: [...servers.requests],
    beacon: 'Both fixtures are loopback, so a non-loopback page reaching a loopback subresource cannot occur here: unit-covered by originPolicy.test.ts (decideSubresource denies) and browserSession.test.ts (cancels a subresource of a public page served from a loopback or private address).',
    viewScreenshot, screenshot: await capture(session, 'e2e-browser-guard.png', WINDOW)
  }
}

/** Throws when browser_status (`data`) shows anything of the Private tab, or the agent tab anywhere but `agentUrl`. */
function assertStatusHidesSignIn(data, agentUrl) {
  const shown = JSON.stringify(data)
  if (shown.includes('/inject') || shown.includes('Fixture injection')) throw new Error(`browser_status shows the Private tab: ${shown}`)
  if (data.tab?.url !== agentUrl) throw new Error(`browser_status shows the agent tab at ${data.tab?.url}, not ${agentUrl}.`)
}

/**
 * Browser 5: Private tab opens `<a>/inject` from its inline address field; `[browser-status]` shows neither it nor
 * anything of it, its own DevTools target exists, and the agent tab's URL is unchanged.
 */
async function browserSignin(session, signal) {
  const { drive, servers } = session.browser
  const signIn = `${servers.a.origin}/inject`
  await until(session, signal, showChat, drive.chatId, FAKE_CHAT_TITLE)
  await until(session, signal, railTab, 'Browser')
  const { state: before } = await until(session, signal, browserState, session.folderPath, drive.chatId)
  const agentUrl = before.tab.url
  await until(session, signal, clickButton, 'section.bp [role="toolbar"][aria-label="Browser controls"]', 'Private tab')
  await until(session, signal, focusInput, 'section.bp input.bp-private-address[aria-label="Private tab address"]', signIn)
  await pressEnter(session)
  await until(session, signal, privateTabAt, session.folderPath, drive.chatId, signIn)
  const opened = await snapView(session, signal, { match: { url: signIn }, loaded: signIn, name: 'e2e-browser-signin-view.png' })
  const status = await browserTurn(session, signal, drive.chatId, '[browser-status]')
  assertReply('[browser-status]', status, 'browser done')
  assertCalls('[browser-status]', status.calls, [['browser_status', true]])
  const { data } = status.calls[0].reply
  assertStatusHidesSignIn(data, agentUrl)
  const { state: after } = await until(session, signal, browserState, session.folderPath, drive.chatId)
  const agentTarget = viewTarget(await listTargets(session, signal), { id: drive.targetId })?.url ?? null
  if (after.tab.url !== agentUrl || agentTarget !== agentUrl) {
    throw new Error(`The agent tab moved from ${agentUrl}: its state shows ${after.tab.url}, its target ${agentTarget}.`)
  }
  return {
    agentTab: before.tab, signIn: after.signIn, signInTarget: opened.target, agentTarget: { id: drive.targetId, url: agentTarget },
    status: data, viewScreenshot: opened.viewScreenshot, screenshot: await capture(session, 'e2e-browser-signin.png', WINDOW)
  }
}

/** The first prompts of the chats browser-origin (two), browser-stop and browser-take open. */
const ORIGIN_CHAT_PROMPT = 'hello origin'
const ALWAYS_CHAT_PROMPT = 'hello always allow'
const STOP_CHAT_PROMPT = 'hello stop'
const TAKE_CHAT_PROMPT = 'hello take control'
/** The Browser panel's Stop agent and Take control / Hand back buttons. */
const BROWSER_ACTIONS = 'section.bp .bp-actions'
/** Stop agent shows its stopped tool card and the Stopped badge within this long. */
const STOP_SHOWN_MS = 2_000
const ORIGIN_DECISIONS = ['Allow once', 'Always allow', 'Deny']

const originCardSelector = (origin) => `section.agent-prompt.origin-prompt[aria-label="${origin}"]`

/** The shown chat's site card for `origin`: its heading and buttons; ok once it shows. */
function originCard(_h, selector) {
  const card = document.querySelector(selector)
  if (!card) return { ok: false, card: false }
  return { ok: true, heading: card.querySelector('h3')?.textContent.trim() ?? null, buttons: [...card.querySelectorAll('button')].map((button) => button.textContent.trim()) }
}

/** No site card matches `selector`. */
function originCardGone(_h, selector) {
  return { ok: document.querySelector(selector) === null }
}

/**
 * Opens the Browser panel's Sites popover; ok once it lists the always-allowed origins (site `a` always is, so a loaded
 * list is never empty here; a load error stays not ok and shows in the popover's text).
 */
function sitesListed(_h) {
  const trigger = document.querySelector('section.bp button.bp-sites-trigger')
  if (trigger?.getAttribute('aria-expanded') !== 'true') {
    trigger?.click()
    return { ok: false, opened: false }
  }
  // The popover renders with the trigger's expanded state.
  const popover = document.querySelector('section.bp div.bp-sites-popover[role="dialog"]')
  const sites = [...popover.querySelectorAll('ul.bp-sites-list .bp-sites-origin')].map((origin) => origin.textContent)
  return { ok: sites.length > 0, sites, text: popover.textContent }
}

/** Closes the Sites popover; ok once it is gone. */
function sitesClosed(_h) {
  const trigger = document.querySelector('section.bp button.bp-sites-trigger')
  if (trigger?.getAttribute('aria-expanded') === 'true') trigger.click()
  return { ok: document.querySelector('section.bp div.bp-sites-popover') === null }
}

/** The chat's newest `dm call browser_read` Bash card in pill state `state`; ok once it shows (folded work is opened). */
function readCard(h, chatId, state) {
  return { ok: h.toolCard(h.chatSection(chatId), 'dm call browser_read ', state) !== null }
}

/** Opens the chat's newest `dm call browser_read` card in pill state `state`; ok once its result is the CLI's refusal `code`. */
function readCardCode(h, chatId, state, code) {
  const card = h.toolCard(h.chatSection(chatId), 'dm call browser_read ', state)
  const head = card?.querySelector('button.chat-tool-head')
  if (head?.getAttribute('aria-expanded') !== 'true') {
    head?.click()
    return { ok: false, opened: false }
  }
  const result = card.querySelector('.chat-tool-result').textContent
  let shown = null
  try {
    shown = JSON.parse(result).error?.code ?? null
  } catch {
    // Not the CLI's JSON: no code shows.
  }
  return { ok: shown === code, code: shown, result }
}

/** Reads in order, every one but the last succeeded, and the last was refused. */
const refusedLast = (reads) => reads.length > 1 && reads.every((call) => call.op === 'browser_read') &&
  reads.slice(0, -1).every((call) => call.reply?.ok === true) && reads.at(-1).reply?.ok === false

/** Each call as `[op, ok, error code]`, for a refusal's message. */
const callsShown = (calls) => JSON.stringify(calls.map((call) => [call.op, call.reply?.ok ?? null, call.reply?.error?.code ?? null]))

/**
 * A `[browser-loop]` turn's calls (`browserToolCalls`): a navigate, reads, and the last read refused. Answers how many
 * reads succeeded and the refusal's code; throws on any other shape.
 */
export function loopEnd(calls) {
  const [navigate, ...reads] = calls
  if (navigate?.op !== 'browser_navigate' || navigate.reply?.ok !== true || !refusedLast(reads)) {
    throw new Error(`The loop's calls were ${callsShown(calls)}, not a navigate, reads and one refused read.`)
  }
  return { reads: reads.length - 1, code: reads.at(-1).reply.error?.code ?? null }
}

/** Throws unless a browser_status reply (`data`) shows owner `owner` and, with `url`, the agent tab at `url`. */
export function assertStatus(data, { owner, url }) {
  if (data?.owner !== owner) throw new Error(`browser_status shows owner ${data?.owner}, not ${owner}.`)
  if (url !== undefined && data.tab?.url !== url) throw new Error(`browser_status shows the agent tab at ${data.tab?.url}, not ${url}.`)
}

/** Sends `[browser-status]` in the chat and answers its browser_status reply's data. */
async function statusTurn(session, signal, chatId) {
  const text = '[browser-status]'
  const turn = await browserTurn(session, signal, chatId, text)
  assertReply(text, turn, 'browser done')
  assertCalls(text, turn.calls, [['browser_status', true]])
  return turn.calls[0].reply.data
}

/** The view `targetId` and the chat's agent tab state both show `url`. */
async function viewShows(session, signal, { chatId, targetId, url }) {
  const { state } = await until(session, signal, browserState, session.folderPath, chatId)
  const target = viewTarget(await listTargets(session, signal), { id: targetId })?.url ?? null
  if (state.tab.url !== url || target !== url) throw new Error(`The view left ${url}: its state shows ${state.tab.url}, its target ${target}.`)
  return { state: state.tab.url, target }
}

/** Waits until the DevTools target of view `targetId` shows `url`. */
function viewReaches(session, signal, targetId, url) {
  return waitFor(async () => viewTarget(await listTargets(session, signal), { id: targetId })?.url === url, signal)
}

/**
 * Sends `text` (`[browser-origin url=<b>/]`): its navigate answers `origin_blocked`, and the chat's site card shows,
 * headed by the chat's name asking for `origin`, with Allow once, Always allow and Deny.
 */
async function askOrigin(session, signal, { chatId, text, origin }) {
  const turn = await browserTurn(session, signal, chatId, text)
  assertCalls(text, turn.calls, [['browser_navigate', false]])
  const { error } = turn.calls[0].reply
  if (error?.code !== 'origin_blocked') throw new Error(`${text}: the navigate answered ${JSON.stringify(turn.calls[0].reply)}, not origin_blocked.`)
  assertReply(text, turn, `browser failed: browser_navigate origin_blocked: ${error.message}`)
  const card = await until(session, signal, originCard, originCardSelector(origin))
  const heading = `${FAKE_CHAT_TITLE} wants to open ${origin}`
  if (card.heading !== heading || JSON.stringify(card.buttons) !== JSON.stringify(ORIGIN_DECISIONS)) {
    throw new Error(`The site card reads ${JSON.stringify(card.heading)} with ${JSON.stringify(card.buttons)}, not ${JSON.stringify(heading)} with ${JSON.stringify(ORIGIN_DECISIONS)}.`)
  }
  return { code: error.code, reply: turn.reply, heading: card.heading, buttons: card.buttons }
}

/** Clicks `decision` on the site card for `origin`; ok once the card is gone. */
async function decideCard(session, signal, origin, decision) {
  await until(session, signal, clickButton, originCardSelector(origin), decision)
  await until(session, signal, originCardGone, originCardSelector(origin))
}

/** Opens the Sites popover, reads its list and closes it again; throws unless it lists `listed` and not `unlisted`. */
async function checkSites(session, signal, { listed, unlisted = [] }, screenshotName) {
  const { sites } = await until(session, signal, sitesListed)
  if (!listed.every((origin) => sites.includes(origin)) || unlisted.some((origin) => sites.includes(origin))) {
    throw new Error(`Sites lists ${JSON.stringify(sites)}: not ${JSON.stringify(listed)} without ${JSON.stringify(unlisted)}.`)
  }
  const screenshot = screenshotName === undefined ? undefined : await capture(session, screenshotName, WINDOW)
  await until(session, signal, sitesClosed)
  return { sites, screenshot }
}

/**
 * Browser 6: a new chat's agent opens `<a>/` (always allowed), then asks for `<b>/`: Deny keeps the view on `<a>/`;
 * asked again, Allow once loads `<b>/` and the next `[browser-origin]` shows it, while Sites does not list `b`. Allow
 * once allowed `b` in that chat's tab only, so a second new chat asks again: Always allow loads `<b>/` there and lists
 * `b` in Sites and the folder's site file.
 */
async function browserOrigin(session, signal) {
  const { servers, sitePath } = session.browser
  const home = `${servers.a.origin}/`
  const other = `${servers.b.origin}/`
  const ask = `[browser-origin url=${other}]`
  const before = await listTargets(session, signal)
  const chat = await openBrowserChat(session, signal, ORIGIN_CHAT_PROMPT)
  const homeText = `[browser-origin url=${home}]`
  const opened = await browserTurn(session, signal, chat.id, homeText)
  assertReply(homeText, opened, 'browser done')
  assertCalls(homeText, opened.calls, [['browser_navigate', true], ['browser_status', true]])
  const target = await waitFor(async () => addedView(before, await listTargets(session, signal)), signal)
  await viewReaches(session, signal, target.id, home)
  const denyCard = await askOrigin(session, signal, { chatId: chat.id, text: ask, origin: servers.b.origin })
  const cardScreenshot = await capture(session, 'e2e-browser-origin-card.png', WINDOW)
  await decideCard(session, signal, servers.b.origin, 'Deny')
  const deniedAt = await viewShows(session, signal, { chatId: chat.id, targetId: target.id, url: home })
  const deniedView = await snapView(session, signal, { match: { id: target.id }, loaded: home, name: 'e2e-browser-origin-deny-view.png' })
  const onceCard = await askOrigin(session, signal, { chatId: chat.id, text: ask, origin: servers.b.origin })
  const stillAt = await viewShows(session, signal, { chatId: chat.id, targetId: target.id, url: home })
  await decideCard(session, signal, servers.b.origin, 'Allow once')
  await viewReaches(session, signal, target.id, other)
  const loaded = await browserTurn(session, signal, chat.id, ask)
  assertReply(ask, loaded, 'browser done')
  assertCalls(ask, loaded.calls, [['browser_navigate', true], ['browser_status', true]])
  assertStatus(loaded.calls[1].reply.data, { owner: 'agent', url: other })
  const onceSites = await checkSites(session, signal, { listed: [servers.a.origin], unlisted: [servers.b.origin] })
  const freshBefore = await listTargets(session, signal)
  const fresh = await openBrowserChat(session, signal, ALWAYS_CHAT_PROMPT)
  const alwaysCard = await askOrigin(session, signal, { chatId: fresh.id, text: ask, origin: servers.b.origin })
  const freshTarget = await waitFor(async () => addedView(freshBefore, await listTargets(session, signal)), signal)
  await decideCard(session, signal, servers.b.origin, 'Always allow')
  await viewReaches(session, signal, freshTarget.id, other)
  const alwaysSites = await checkSites(session, signal, { listed: [servers.a.origin, servers.b.origin] }, 'e2e-browser-origin.png')
  const file = JSON.parse(readFileSync(sitePath, 'utf8'))
  if (!file.origins?.includes(servers.b.origin)) throw new Error(`The site file ${sitePath} holds ${JSON.stringify(file)}, not ${servers.b.origin}.`)
  const { viewScreenshot } = await snapView(session, signal, { match: { id: freshTarget.id }, loaded: other, name: 'e2e-browser-origin-view.png' })
  return {
    chat: { id: chat.id, agent: chat.agent }, target: { id: target.id }, deny: { ...denyCard, viewAfter: deniedAt, viewScreenshot: deniedView.viewScreenshot, cardScreenshot },
    allowOnce: { ...onceCard, viewBefore: stillAt, status: loaded.calls[1].reply.data, sites: onceSites.sites },
    alwaysAllow: { chat: { id: fresh.id, agent: fresh.agent }, target: { id: freshTarget.id }, ...alwaysCard, sites: alwaysSites.sites, siteFile: { path: sitePath, ...file } },
    viewScreenshot, screenshot: alwaysSites.screenshot
  }
}

/**
 * Starts `[browser-loop url=<url>]` in a new chat (`prompt`) and waits for its first read card, Done. Answers the
 * chat, the loop's text and its view's DevTools target.
 */
async function startLoop(session, signal, prompt, url) {
  const before = await listTargets(session, signal)
  const chat = await openBrowserChat(session, signal, prompt)
  const text = `[browser-loop url=${url}]`
  await until(session, signal, composeAndSend, chat.id, text)
  await until(session, signal, readCard, chat.id, 'accepted')
  const target = await waitFor(async () => addedView(before, await listTargets(session, signal)), signal)
  return { chat, text, target }
}

/** Waits for the loop turn `text` to end and checks how it ended: refused with `code`, as its reply says. */
async function loopEnded(session, signal, { chatId, text, code }) {
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const turn = await until(session, signal, turnTools, session.folderPath, chatId, text)
  const end = loopEnd(browserToolCalls(turn.tools))
  if (end.code !== code) throw new Error(`The loop ended with ${end.code}, not ${code}.`)
  assertReply(text, turn, `browser loop stopped: browser_read ${code}\nbrowser done`)
  return { ...end, reply: turn.reply }
}

/**
 * Browser 7: Stop agent during a `[browser-loop]` on `<a>/slow`: within STOP_SHOWN_MS a read card shows `stopped` and
 * the badge reads Stopped, and `[browser-status]` shows owner `stopped`; after Hand back it shows `none`.
 */
async function browserStop(session, signal) {
  const slow = `${session.browser.servers.a.origin}/slow`
  const { chat, text, target } = await startLoop(session, signal, STOP_CHAT_PROMPT, slow)
  const clicked = performance.now()
  await until(session, signal, clickButton, BROWSER_ACTIONS, 'Stop agent')
  const card = await until(session, signal, readCardCode, chat.id, 'failed', 'stopped')
  const cardMs = elapsed(clicked)
  const badge = await until(session, signal, badgeIs, 'Stopped')
  const badgeMs = elapsed(clicked)
  if (cardMs > STOP_SHOWN_MS || badgeMs > STOP_SHOWN_MS) {
    throw new Error(`Stop agent showed the stopped card after ${cardMs} ms and the Stopped badge after ${badgeMs} ms, past ${STOP_SHOWN_MS} ms.`)
  }
  const loop = await loopEnded(session, signal, { chatId: chat.id, text, code: 'stopped' })
  const screenshot = await capture(session, 'e2e-browser-stop.png', WINDOW)
  const { viewScreenshot } = await snapView(session, signal, { match: { id: target.id }, loaded: slow, name: 'e2e-browser-stop-view.png' })
  const stopped = await statusTurn(session, signal, chat.id)
  assertStatus(stopped, { owner: 'stopped' })
  await until(session, signal, clickButton, BROWSER_ACTIONS, 'Hand back')
  const idle = await until(session, signal, badgeIs, 'Idle')
  const handedBack = await statusTurn(session, signal, chat.id)
  assertStatus(handedBack, { owner: 'none' })
  return {
    chat: { id: chat.id, agent: chat.agent }, target: { id: target.id, url: slow }, loop, card: { code: card.code, result: card.result },
    cardMs, badgeMs, boundMs: STOP_SHOWN_MS, badge: badge.badge, ownerStopped: stopped.owner, badgeAfterHandBack: idle.badge,
    ownerAfterHandBack: handedBack.owner, viewScreenshot, screenshot
  }
}

/** Clicks the view's Name box and types `text` with CDP Input events on the view's own target; answers the page once `#echo` reads it. */
async function typeInView(view, signal, text) {
  const box = await evaluateOn(view, `(() => { const input = document.querySelector('#name'); input.scrollIntoView({ block: 'center' });
    const { left, top, width, height } = input.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 } })()`)
  for (const type of ['mousePressed', 'mouseReleased']) await view.call('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
  for (const key of text) {
    await view.call('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key })
    await view.call('Input.dispatchKeyEvent', { type: 'keyUp', key })
  }
  return waitFor(async () => {
    const state = await evaluateOn(view, FIXTURE_STATE)
    return state.echo === text && state
  }, signal)
}

/**
 * Browser 8: Take control during a `[browser-loop]` on `<a>/` ends the loop with `paused_by_person`; the person types
 * `Ada` into the page through the view's own target and `#echo` reads it; after Hand back, `[browser-status]` shows
 * owner `agent`.
 */
async function browserTake(session, signal) {
  const home = `${session.browser.servers.a.origin}/`
  const { chat, text, target } = await startLoop(session, signal, TAKE_CHAT_PROMPT, home)
  await until(session, signal, clickButton, BROWSER_ACTIONS, 'Take control')
  const badge = await until(session, signal, badgeIs, 'You have control')
  const loop = await loopEnded(session, signal, { chatId: chat.id, text, code: 'paused_by_person' })
  const { view } = await connectView(session, signal, { id: target.id }, home)
  let typed, viewScreenshot
  try {
    typed = await typeInView(view, signal, BROWSER_TYPED)
    viewScreenshot = await captureView(session, view, 'e2e-browser-take-view.png')
  } finally {
    view.socket.close()
  }
  const screenshot = await capture(session, 'e2e-browser-take.png', WINDOW)
  await until(session, signal, clickButton, BROWSER_ACTIONS, 'Hand back')
  const driven = await until(session, signal, badgeIs, `Driven by: ${FAKE_CHAT_TITLE}`)
  const status = await statusTurn(session, signal, chat.id)
  assertStatus(status, { owner: 'agent', url: home })
  return {
    chat: { id: chat.id, agent: chat.agent }, target: { id: target.id, url: home }, loop, badge: badge.badge, typed,
    badgeAfterHandBack: driven.badge, ownerAfterHandBack: status.owner, viewScreenshot, screenshot
  }
}

/** The screenshot copies the run left in the temp folder; none may remain once the app quit. */
function leftShotCopies(session) {
  const left = shotDirectories().filter((name) => !session.browser.shotsBefore.includes(name))
  if (left.length > 0) throw new Error(`Screenshot copies remain in ${tmpdir()}: ${left.join(', ')}.`)
  return { directory: tmpdir(), prefix: SHOT_PREFIX, left }
}

/** The `antics` scenario's prompt (`fakeAgentCli.mjs`, `claude/antics.out.jsonl`): an Acolyte, an Inquisitor and a Servitor. */
const ANTICS_PROMPT = '[antics] Spawn the horde'
/** The first prompt of the Lexmechanic folder chat the Antics steps cast from. */
const ANTICS_CHAT_PROMPT = 'hello antics'
/** The sub-agents the scenario summons, by their dooder role. */
const ANTICS_SUMMONED = ['acolyte', 'inquisitor', 'servitor']
/** How long `antics-hidden` reads the step counter apart while the window is minimized. */
const HIDDEN_HOLD_MS = 2_000
/** How long `antics-cpu` reads renderer CPU per backdrop, and the most Antics may add over Gradient (points of one core). */
const CPU_WINDOW_MS = 10_000
const CPU_BUDGET_POINTS = 5

function anticsChat(session) {
  if (session.antics?.chat === undefined) throw new Error('The Antics steps cast from the chat antics-cast starts: run antics-cast first.')
  return session.antics.chat
}

/** The folder Antics chat's surface spec, for `h.antics` and `h.watchAntics`; the epic Agent tab's below. */
const chatSurface = (session) => ({ chatId: anticsChat(session).id })
const EPIC_SURFACE = { selector: 'section.eap' }

/** The surface's Antics observation surface (`h.antics`), and the actions and casts recorded since `h.watchAntics`. */
function anticsState(h, spec) {
  return { ok: true, ...h.antics(spec), log: window.__e2e.anticsLog ?? null }
}

function watchAntics(h, spec) {
  return { ok: h.watchAntics(spec) }
}

/** Polls the surface's Antics state until `test` accepts it, which it returns. */
function anticsWhere(session, signal, spec, test) {
  return waitFor(async () => {
    assertRunning(session)
    const state = await page(session, anticsState, spec)
    session.lastProbe = state
    return test(state) && state
  }, signal)
}

/** A stage's cast (`roles`/`states`) as `{role: state}` for its dooders but the lead (each role at most once in these steps). */
export function castStates(stage) {
  if (!stage) return {}
  const led = stage.lead !== 'none'
  return Object.fromEntries(stage.roles.map((role, index) => [role, stage.states[index]]).filter((_entry, index) => !(led && index === 0)))
}

/** A cast as `h.watchAntics` logs it (`roles|states`), read back the way `castStates` reads a stage. */
export function loggedCast(entry, lead) {
  const [roles, states] = entry.split('|')
  return castStates({ lead, roles: roles ? roles.split(' ') : [], states: states ? states.split(' ') : [] })
}

/** The actions any dooder of `role` has been drawn in since the watch began, in order per dooder. */
export function actionsOf(log, role) {
  return Object.entries(log?.actions ?? {}).filter(([key]) => key.startsWith(`${role}:`)).flatMap(([, actions]) => actions)
}

/** A running stage: mounted, not paused, laid out, its step counter past `step`. */
const runningPast = (step) => (state) => state.stage !== null && state.stage !== undefined && state.stage.paused === 'false'
  && state.stage.floor !== 'none' && state.stage.step > step

/**
 * Antics cast 1: a new folder chat with the Lexmechanic card stores a planner GUI chat; its Antics surface mounts a
 * running stage whose lead is the Lexmechanic, drawn, with the floor band open between transcript and composer.
 */
async function anticsLead(session, signal) {
  await until(session, signal, clickSelector, `button[aria-label="New chat in ${FOLDER_NAME}"]`)
  await until(session, signal, chooseRole, 'planner')
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', ANTICS_CHAT_PROMPT)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { firstPrompt: ANTICS_CHAT_PROMPT })
  if (chat.role !== 'planner' || chat.surface !== 'gui') throw new Error(`The Antics chat is a ${chat.role} on ${chat.surface}, not a planner on gui.`)
  session.antics = { chat }
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: ANTICS_CHAT_PROMPT })
  const first = await anticsWhere(session, signal, chatSurface(session), (state) => state.backdrop === 'antics' && runningPast(0)(state)
    && state.stage.lead === 'lexmechanic' && state.stage.drawn.some((actor) => actor.role === 'lexmechanic' && actor.shown) && state.bandHeight > 0)
  const later = await anticsWhere(session, signal, chatSurface(session), runningPast(first.stage.step))
  return {
    chat, lead: first.stage.lead, band: first.bandHeight, steps: [first.stage.step, later.stage.step], drawn: first.stage.drawn,
    screenshot: await capture(session, 'e2e-antics-cast-lead.png', WINDOW)
  }
}

/**
 * Antics cast 2: `[antics]` summons an Acolyte, an Inquisitor and a Servitor; each comes into the cast and is drawn,
 * and the Acolyte, whose Bash approval waits on the person in its thread, waits (its approval docks above the composer).
 */
async function anticsSummoned(session, signal) {
  const spec = chatSurface(session)
  await until(session, signal, watchAntics, spec)
  await until(session, signal, composeAndSend, spec.chatId, ANTICS_PROMPT)
  const prompt = await until(session, signal, dockedPrompt, spec.chatId)
  const state = await anticsWhere(session, signal, spec, (shown) => {
    const cast = castStates(shown.stage)
    return ANTICS_SUMMONED.every((role) => cast[role] !== undefined && shown.stage.drawn.some((actor) => actor.role === role && actor.shown))
      && cast.acolyte === 'waiting'
  })
  return {
    prompt: { heading: prompt.heading, buttons: prompt.buttons }, cast: castStates(state.stage), lead: state.stage.lead, drawn: state.stage.drawn,
    screenshot: await capture(session, 'e2e-antics-cast-summoned.png', WINDOW)
  }
}

/** Antics cast 3: the waiting Acolyte reaches the lead and waves at it. */
async function anticsWaves(session, signal) {
  const state = await anticsWhere(session, signal, chatSurface(session), (shown) => shown.stage?.drawn.some((actor) => actor.role === 'acolyte' && actor.action === 'wave'))
  return { cast: castStates(state.stage), drawn: state.stage.drawn, screenshot: await capture(session, 'e2e-antics-cast-waves.png', WINDOW) }
}

/**
 * Antics cast 4: Allow once ends the turn: the Servitor's task fails and it stumbles, the Inquisitor and the Acolyte
 * finish and leave; the lead stays.
 */
async function anticsDone(session, signal) {
  const spec = chatSurface(session)
  await until(session, signal, clickButton, 'section.agent-chat section.agent-prompt', 'Allow once')
  await until(session, signal, turnDone, session.folderPath, spec.chatId, { text: ANTICS_PROMPT })
  const state = await anticsWhere(session, signal, spec, (shown) => {
    const seen = (role, value) => shown.log.states.some((entry) => loggedCast(entry, shown.stage?.lead)[role] === value)
    return seen('servitor', 'failed') && actionsOf(shown.log, 'servitor').includes('stumble') && seen('acolyte', 'leave') && seen('inquisitor', 'leave')
      && shown.stage?.lead === 'lexmechanic'
  })
  return { cast: castStates(state.stage), casts: state.log.states, actions: state.log.actions, screenshot: await capture(session, 'e2e-antics-cast-done.png', WINDOW) }
}

/** How near a door's centre (scene px) a dooder's last drawn feet must be for its removal to count as walking out. */
export const DOOR_TOLERANCE = 12

/**
 * Whether dooder `key` walked out of the scene: a removal of it that was no scene restart (a batch that also removed
 * the lead, or one in which the stage's step went back, removes every dooder), with the lead still drawn, its last
 * feet within `tolerance` of a door's x, and its last two feet samples of that scene moving toward that door. Returns
 * that removal with its door and approach, or null.
 */
export function walkedOut(log, key, doors, tolerance = DOOR_TOLERANCE) {
  for (const removal of (log?.removals ?? []).filter((entry) => entry.key === key && !entry.restart && entry.leadDrawn)) {
    const door = doors.find((x) => Math.abs(removal.x - x) <= tolerance)
    if (door === undefined) continue
    const samples = (log.trails[key] ?? []).filter((sample) => sample.epoch === removal.epoch).slice(-2)
    if (samples.length < 2) continue
    const [before, last] = samples
    if (Math.abs(last.x - door) < Math.abs(before.x - door)) return { ...removal, door, approach: [before.x, last.x] }
  }
  return null
}

/** The door x positions (scene px) of a stage, from its laid-out door props. */
const doorsOf = (stage) => (stage?.props ?? []).filter((prop) => prop.prop === 'door').map((prop) => prop.centre)

/** Each removal of `role`'s dooders, read with `walkedOut`: whether one of them walked out. */
function walkOuts(state, roles) {
  const keys = (role) => Object.keys(state.log?.trails ?? {}).filter((key) => key.startsWith(`${role}:`))
  return Object.fromEntries(roles.map((role) => [role, keys(role).map((key) => walkedOut(state.log, key, doorsOf(state.stage))).find(Boolean) ?? null]))
}

/**
 * Antics cast 5: each summoned dooder walks out: removed at a door, moving toward it, while the lead stays drawn, never
 * by a scene restart; then only the lead is drawn.
 */
async function anticsLeft(session, signal) {
  const state = await anticsWhere(session, signal, chatSurface(session), (shown) => shown.stage?.drawn.length === 1
    && shown.stage.drawn[0].role === 'lexmechanic' && Object.values(walkOuts(shown, ANTICS_SUMMONED)).every(Boolean))
  return {
    walkedOut: walkOuts(state, ANTICS_SUMMONED), doors: doorsOf(state.stage), removals: state.log.removals, roles: state.stage.roles,
    screenshot: await capture(session, 'e2e-antics-cast-left.png', WINDOW)
  }
}

/**
 * The first point within 40 px of a drawn dooder's feet (inside `HIT_RADIUS` 48 of its body), on a 4 px grid from the
 * feet outward, whose topmost element is empty backdrop space as `poke.ts` reads it (DM-1086's scan, as the capture's;
 * never a fixed point), with that dooder. Also where to press the UI: a transcript reply's text, the composer and Send.
 */
function pokeTargets(h, chatId) {
  const section = h.chatSection(chatId)
  const stage = section?.querySelector(':scope > .antics-stage')
  if (!stage) return { ok: false, stage: false }
  const scene = stage.querySelector('.antics-scene').getBoundingClientRect()
  const near = (actor) => {
    const feet = { x: scene.left + Number(actor.dataset.feetX), y: scene.top + Number(actor.dataset.feet) }
    const points = []
    for (let dy = -40; dy <= 40; dy += 4) for (let dx = -40; dx <= 40; dx += 4) points.push({ x: feet.x + dx, y: feet.y + dy, d: Math.hypot(dx, dy) })
    const point = points.filter((entry) => entry.d <= 40).sort((a, b) => a.d - b.d).find(({ x, y }) => {
      const hit = document.elementFromPoint(x, y)
      return hit !== null && section.contains(hit) && h.emptySpace(hit, x, y)
    })
    return point && { id: actor.dataset.id, role: actor.dataset.role, feet, x: point.x, y: point.y, distance: Math.round(point.d), hit: document.elementFromPoint(point.x, point.y).className }
  }
  const found = [...stage.querySelectorAll('.antics-actor')].map(near).find(Boolean) ?? null
  const reply = [...section.querySelectorAll('.chat-transcript > ol.chat-rows > li.chat-msg > article')].findLast((article) => article.getAttribute('aria-label') === 'Assistant')
  const textBox = reply?.children[1]?.getBoundingClientRect()
  return {
    ok: found !== null, dooder: found, lastPoke: stage.dataset.anticsLastPoke,
    text: textBox ? { left: Math.round(textBox.left + 2), right: Math.round(textBox.right - 2), y: Math.round(textBox.top + textBox.height / 2) } : null,
    composer: h.centre(section.querySelector('form.chat-composer textarea')), send: h.centre(section.querySelector('.chat-composer-send'))
  }
}

/** A real mouse press and release at (x, y) through CDP, dragged to `to` in between when given. */
async function cdpClick(session, { x, y }, to = null) {
  const button = { button: 'left', clickCount: 1 }
  await cdp(session, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await cdp(session, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, ...button })
  if (to !== null) await cdp(session, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1 })
  const end = to ?? { x, y }
  await cdp(session, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, ...button })
}

function pageFocus(_h, chatId) {
  return { ok: true, composerFocused: document.activeElement === document.getElementById(`agent-message-${chatId}`), selection: document.getSelection()?.toString() ?? '' }
}

function typeInComposer(h, chatId, text) {
  const input = document.getElementById(`agent-message-${chatId}`)
  if (!input || input.disabled) return { ok: false, found: !!input }
  if (input.value !== text) h.setValue(input, text)
  const send = input.form?.querySelector('button[aria-label="Send"]')
  return { ok: input.value === text && !!send && !send.disabled }
}

/**
 * Antics poke: a real CDP click on empty backdrop space the scan found pokes that dooder (`data-antics-last-poke`)
 * and advances `data-antics-poke-seq` by exactly one; a drag over transcript text selects it, a click on the composer
 * focuses it and one on Send sends, and after each the sequence has not moved: none is a poke.
 */
async function anticsPoke(session, signal) {
  const { id: chatId } = anticsChat(session)
  const spec = chatSurface(session)
  const seq = async () => (await page(session, anticsState, spec)).stage?.pokeSeq
  const targets = await until(session, signal, pokeTargets, chatId)
  const { dooder } = targets
  const before = await seq()
  await cdpClick(session, dooder)
  const poked = await anticsWhere(session, signal, spec, (state) => state.stage?.pokeSeq > before)
  if (poked.stage.pokeSeq !== before + 1 || poked.stage.lastPoke !== `poke ${dooder.id}`) {
    throw new Error(`The click did not poke ${dooder.id} once: seq ${before} -> ${poked.stage.pokeSeq}, last ${poked.stage.lastPoke}`)
  }
  const screenshot = await capture(session, 'e2e-antics-poke.png', WINDOW)
  const unchanged = async (press) => {
    const now = await seq()
    if (now !== poked.stage.pokeSeq) throw new Error(`The ${press} poked a dooder: seq ${poked.stage.pokeSeq} -> ${now}`)
    return now
  }
  if (targets.text === null || targets.composer === null) throw new Error(`The transcript text or the composer is not shown: ${JSON.stringify(targets)}`)
  await cdpClick(session, { x: targets.text.left, y: targets.text.y }, { x: targets.text.right, y: targets.text.y })
  const selected = await until(session, signal, pageFocus, chatId)
  if (selected.selection.length === 0) throw new Error('A drag over the transcript text selected nothing.')
  const afterDrag = await unchanged('selection drag')
  await cdpClick(session, targets.composer)
  const focused = await until(session, signal, pageFocus, chatId)
  if (!focused.composerFocused) throw new Error('A click on the composer did not focus it.')
  const afterComposer = await unchanged('composer click')
  const text = '[echo] after the poke'
  await until(session, signal, typeInComposer, chatId, text)
  await cdpClick(session, (await page(session, pokeTargets, chatId)).send)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  await until(session, signal, guiShows, chatId, text, 'after the poke')
  const afterSend = await unchanged('Send click')
  return {
    dooder, lastPoke: poked.stage.lastPoke, pokeSeq: { before, poked: poked.stage.pokeSeq, afterDrag, afterComposer, afterSend },
    selection: selected.selection.slice(0, 60), composerFocused: focused.composerFocused, sent: text, screenshot
  }
}

/**
 * Antics hidden: minimizing the window pauses the stage (`data-antics-paused` true) and its step counter stays still
 * across `HIDDEN_HOLD_MS`; restoring resumes it.
 */
async function anticsHidden(session, signal) {
  const spec = chatSurface(session)
  const before = await anticsWhere(session, signal, spec, runningPast(0))
  await tellApp(session, 'minimize')
  mark(session, 'window minimized')
  const paused = await anticsWhere(session, signal, spec, (state) => state.stage?.paused === 'true')
  const first = paused.stage.step
  await delay(HIDDEN_HOLD_MS, undefined, { signal })
  const second = (await page(session, anticsState, spec)).stage
  if (second.paused !== 'true' || second.step !== first) throw new Error(`The stage stepped while minimized: ${first} then ${second.step} (paused ${second.paused}).`)
  await tellApp(session, 'restore')
  mark(session, 'window restored')
  const resumed = await anticsWhere(session, signal, spec, runningPast(second.step))
  await resizeWindow(session, signal, WINDOW)
  return {
    runningAt: before.stage.step, pausedSteps: [first, second.step], heldMs: HIDDEN_HOLD_MS, resumedAt: resumed.stage.step,
    screenshot: await capture(session, 'e2e-antics-hidden-restored.png', WINDOW)
  }
}

/** Opens Settings and picks the Appearance backdrop labelled `label`; ok once main has saved `backdrop`. */
async function chooseBackdrop(_h, label, backdrop) {
  if (!document.querySelector('section.settings')) {
    [...document.querySelectorAll('button.footer-link')].find((button) => button.textContent.trim() === 'Settings')?.click()
    return { ok: false, settings: false }
  }
  const choice = [...document.querySelectorAll('label.settings-check')]
    .find((entry) => entry.querySelector('span')?.firstChild?.textContent === label)?.querySelector('input[type="radio"]')
  if (!choice) return { ok: false, choice: false }
  if (!choice.checked && !choice.disabled) choice.click()
  const saved = await window.dm.settings.getAppearance()
  return { ok: choice.checked && saved.ok && saved.data.backdrop === backdrop, saved: saved.ok ? saved.data : null }
}

/** Shows the folder chat from its sidebar row, expanding the folder while the row is not listed. */
function showFolderChat(_h, chatId, title, folder) {
  if (document.getElementById(`agent-message-${chatId}`)) return { ok: true }
  const row = [...document.querySelectorAll('.chat-row button.chat-row-main')].find((button) => button.querySelector('.chat-row-title')?.textContent === title)
  if (row) row.click()
  else document.querySelector(`button[aria-label="Expand ${folder}"]`)?.click()
  return { ok: false, row: !!row }
}

async function showAnticsChat(session, signal) {
  const { id } = anticsChat(session)
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { id })
  await until(session, signal, showFolderChat, id, chat.title, FOLDER_NAME)
}

/** No stage, no art and a closed floor band: the surface is on Gradient. */
const onGradient = (state) => state.surface && state.backdrop === 'gradient' && state.stage === null && (state.bandHeight ?? 0) === 0

/** Antics toggle 1: Settings → Gradient; back on the chat there is no stage and no floor band. */
async function anticsGradient(session, signal) {
  const saved = await until(session, signal, chooseBackdrop, 'Gradient', 'gradient')
  const settings = await capture(session, 'e2e-antics-toggle-settings.png', WINDOW)
  await showAnticsChat(session, signal)
  const state = await anticsWhere(session, signal, chatSurface(session), onGradient)
  return { saved: saved.saved, backdrop: state.backdrop, band: state.bandHeight, screenshots: [settings, await capture(session, 'e2e-antics-toggle-gradient.png', WINDOW)] }
}

/** Antics toggle 2: a plain quit with the app's fakes gone. */
async function anticsQuit(session, signal) {
  const exited = await quit(session, signal)
  return { ...exited, ...await fakeProcessesExited(session, signal) }
}

/** Antics toggle 4: after the restart main still reads Gradient and the chat shows no stage and no floor band. */
async function anticsRestarted(session, signal) {
  const saved = await evaluate(session, 'window.dm.settings.getAppearance()')
  if (!saved.ok || saved.data.backdrop !== 'gradient') throw new Error(`The restarted app reads ${JSON.stringify(saved)}, not Gradient.`)
  await showAnticsChat(session, signal)
  const state = await anticsWhere(session, signal, chatSurface(session), onGradient)
  return { saved: saved.data, backdrop: state.backdrop, band: state.bandHeight, screenshot: await capture(session, 'e2e-antics-toggle-restarted.png', WINDOW) }
}

/** Antics toggle 5: Settings → Antics; back on the chat, live (no restart), its stage runs again with the band open. */
async function anticsBack(session, signal) {
  const saved = await until(session, signal, chooseBackdrop, 'Antics', 'antics')
  await showAnticsChat(session, signal)
  const first = await anticsWhere(session, signal, chatSurface(session), (state) => state.backdrop === 'antics' && runningPast(0)(state)
    && state.bandHeight > 0 && state.stage.lead === 'lexmechanic')
  const later = await anticsWhere(session, signal, chatSurface(session), runningPast(first.stage.step))
  return { saved: saved.saved, band: first.bandHeight, steps: [first.stage.step, later.stage.step], screenshot: await capture(session, 'e2e-antics-toggle-antics.png', WINDOW) }
}

/**
 * Renderer main-thread CPU over `CPU_WINDOW_MS`, in percent of one core: CDP `ThreadTime` (the main thread's own CPU
 * time, which a host that takes the core away does not inflate, unlike `TaskDuration`) over the wall time between the
 * two reads (`Timestamp`).
 */
async function rendererCpu(session, signal) {
  const metrics = async () => Object.fromEntries((await cdp(session, 'Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]))
  const start = await metrics()
  if (typeof start.ThreadTime !== 'number') throw new Error('This renderer reports no ThreadTime metric.')
  await delay(CPU_WINDOW_MS, undefined, { signal })
  const end = await metrics()
  return Math.round(((end.ThreadTime - start.ThreadTime) / (end.Timestamp - start.Timestamp)) * 1000) / 10
}

/** How many alternating windows `antics-cpu` reads per backdrop. */
const CPU_ROUNDS = 3

/** The median and spread (max - min) of CPU samples, one decimal. */
export function cpuSummary(samples) {
  if (samples.length === 0) throw new Error('No CPU samples.')
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  const median = sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  const round = (value) => Math.round(value * 10) / 10
  return { samples: [...samples], median: round(median), spread: round(sorted.at(-1) - sorted[0]) }
}

/** Antics over Gradient from their samples: the medians' difference, against `budget` points of one core. */
export function cpuVerdict(antics, gradient, budget = CPU_BUDGET_POINTS) {
  const a = cpuSummary(antics)
  const g = cpuSummary(gradient)
  const addedPoints = Math.round((a.median - g.median) * 10) / 10
  return { antics: a, gradient: g, addedPoints, budget, ok: addedPoints <= budget }
}

/**
 * Switches the chat to `backdrop` and waits for it: on Antics a freshly mounted stage (the chat's own seed and its
 * cast, the lead alone once antics-cast's horde has left) running from its first step, so every Antics window starts
 * from the same scene; on Gradient no stage.
 */
async function showBackdrop(session, signal, backdrop) {
  await until(session, signal, chooseBackdrop, backdrop === 'antics' ? 'Antics' : 'Gradient', backdrop)
  await showAnticsChat(session, signal)
  const state = await anticsWhere(session, signal, chatSurface(session), backdrop === 'antics' ? runningPast(0) : onGradient)
  return backdrop === 'antics' ? { roles: state.stage.roles, states: state.stage.states, seed: state.stage.seed } : null
}

/**
 * Antics CPU: at 1440x900, `CPU_ROUNDS` alternating `CPU_WINDOW_MS` windows (Antics, Gradient, ...), each Antics window
 * on a fresh stage of the same cast and seed; Antics may add at most `CPU_BUDGET_POINTS` points of one core, median
 * against median. Every sample and the spreads go to the verdict. Ends back on Antics at 1024x768.
 */
async function anticsCpu(session, signal) {
  await resizeWindow(session, signal, WIDE_WINDOW)
  await cdp(session, 'Performance.enable', { timeDomain: 'timeTicks' })
  const samples = { antics: [], gradient: [] }
  const scenes = []
  let screenshot = null
  for (let round = 0; round < CPU_ROUNDS; round++) {
    await showBackdrop(session, signal, 'gradient')
    scenes.push(await showBackdrop(session, signal, 'antics'))
    samples.antics.push(await rendererCpu(session, signal))
    screenshot ??= await capture(session, 'e2e-antics-cpu.png', WIDE_WINDOW)
    await showBackdrop(session, signal, 'gradient')
    samples.gradient.push(await rendererCpu(session, signal))
  }
  await cdp(session, 'Performance.disable')
  await showBackdrop(session, signal, 'antics')
  await resizeWindow(session, signal, WINDOW)
  if (new Set(scenes.map((scene) => JSON.stringify(scene))).size !== 1) throw new Error(`The Antics windows ran different scenes: ${JSON.stringify(scenes)}`)
  const result = cpuVerdict(samples.antics, samples.gradient)
  if (!result.ok) throw new Error(`Antics adds ${result.addedPoints} points of one core over Gradient (medians), past ${CPU_BUDGET_POINTS}: ${JSON.stringify(result)}`)
  return { window: `${WIDE_WINDOW.width}x${WIDE_WINDOW.height}`, windowMs: CPU_WINDOW_MS, metric: 'ThreadTime', scene: scenes[0], ...result, screenshot }
}

/** The visiting Techmarine's dooder on a stage (`techmarine-<incidentId>`), as drawn; null when none is. */
const visitorOf = (state) => state.stage?.drawn.find((actor) => actor.role === 'techmarine' && actor.id.startsWith('techmarine-')) ?? null

/**
 * Antics Techmarine 3: with the Magos's tab selected, the Techmarine visiting for the open repair is cast `repairing`
 * and works the `repair` action at cogitator-c, the scene's one repair station.
 */
async function anticsRepairing(session, signal) {
  const { magos } = repairState(session)
  await selectTab(session, signal, magos.id, 'Magos')
  const state = await anticsWhere(session, signal, EPIC_SURFACE, (shown) => {
    const visitor = visitorOf(shown)
    const station = shown.stage?.props.find((prop) => prop.prop === 'cogitator-c')
    return shown.stage?.lead === 'magos' && castStates(shown.stage).techmarine === 'repairing' && visitor?.action === 'repair' && visitor.shown
      && station !== undefined && Math.abs(visitor.feetX - station.centre) <= 40
  })
  return {
    lead: state.stage.lead, cast: castStates(state.stage), visitor: visitorOf(state), station: state.stage.props.find((prop) => prop.prop === 'cogitator-c'),
    screenshot: await capture(session, 'e2e-antics-techmarine-repairing.png', WINDOW)
  }
}

/** Antics Techmarine 4: the Techmarine tab's own stage is led by the Techmarine, repairing. */
async function anticsTechmarineLead(session, signal) {
  const { repairChatId, name } = repairState(session)
  await selectTab(session, signal, repairChatId, name)
  const state = await anticsWhere(session, signal, EPIC_SURFACE, (shown) => shown.stage?.lead === 'techmarine' && shown.stage.states[0] === 'repairing'
    && shown.stage.drawn.some((actor) => actor.id === 'lead' && actor.role === 'techmarine' && actor.shown))
  return { lead: state.stage.lead, roles: state.stage.roles, states: state.stage.states, screenshot: await capture(session, 'e2e-antics-techmarine-lead.png', WINDOW) }
}

/** Antics Techmarine 5: the repair is available; on the Magos's stage the visitor is `fixed` and salutes the lead. */
async function anticsFixed(session, signal) {
  const { magos, incidentId, sourceFolder, repairChatId, name } = repairState(session)
  await selectTab(session, signal, repairChatId, name)
  const available = await repairCall(session, signal, { folder: sourceFolder, chatId: repairChatId, text: repairPrompt('available', incidentId, session.version) })
  await selectTab(session, signal, magos.id, 'Magos')
  await until(session, signal, watchAntics, EPIC_SURFACE)
  const state = await anticsWhere(session, signal, EPIC_SURFACE, (shown) => castStates(shown.stage).techmarine === 'fixed'
    && actionsOf(shown.log, 'techmarine').includes('salute'))
  return { available: available.data, cast: castStates(state.stage), actions: actionsOf(state.log, 'techmarine'), screenshot: await capture(session, 'e2e-antics-techmarine-fixed.png', WINDOW) }
}

/**
 * Antics Techmarine 6: the Magos's resume closes the incident; the visitor is cast leaving and walks out of the scene
 * (`walkedOut`: at a door, moving toward it, the Magos still drawn, never by a scene restart).
 */
async function anticsTechmarineLeft(session, signal) {
  const { magos, incidentId } = repairState(session)
  const resumed = await repairCall(session, signal, { folder: session.folderPath, chatId: magos.id, text: repairPrompt('resume', incidentId) })
  if (resumed.data.closed?.reason !== 'caller_resumed') throw new Error(`The resume did not close the incident: ${JSON.stringify(resumed.data)}`)
  const state = await anticsWhere(session, signal, EPIC_SURFACE, (shown) => visitorOf(shown) === null && walkOuts(shown, ['techmarine']).techmarine !== null
    && shown.log.states.some((entry) => loggedCast(entry, 'magos').techmarine === 'leave'))
  return {
    closed: resumed.data.closed, casts: state.log.states, walkedOut: walkOuts(state, ['techmarine']).techmarine, removals: state.log.removals,
    screenshot: await capture(session, 'e2e-antics-techmarine-left.png', WINDOW)
  }
}

// Desktop control (DM-1168, design D §9 step 3): the built app's journey on the fake OMP computer-use persona and the
// desktop fixture window, each step once under its own deadline.

/** The promoted fixture window the fake persona drives (DM-1167), and the window-list, screen and crop probes. */
const DESKTOP_FIXTURE = join(REPO, 'scripts', 'desktop-fixture.electron.cjs')
const DESKTOP_PROBES = join(REPO, 'scripts', 'spike', 'desktop')
/** The enable's one native confirmation and its yes (`desktopControl.ts`, desktopControlDialog). */
const DESKTOP_CONFIRM = { title: 'Turn on desktop control?', button: 'Turn on desktop control' }
/** The lock notes (`useDesktopControlOwners.ts`): this window's owner, and another instance's. */
const DESKTOP_LOCK_NOTE = 'Locked while desktop control is on: press Esc or Stop first'
const DESKTOP_LOCK_ELSEWHERE_NOTE = 'Locked while desktop control is on in another Dark Mechanicus window'
/** What main logs when an injected key reaches the hook after the controlling process exited (`desktopControl.ts`, end). */
const INJECTED_AFTER_EXIT = /an injected key \(vk \d+\) arrived after chat/
const DESKTOP_CHAT_PROMPT = 'hello desktop'
/** The desktop chat's own title, so its sidebar row is never another chat's (the fake names every chat alike). */
const DESKTOP_CHAT_TITLE = 'E2E desktop chat'
/** The page's console line for each desktop-control push (`installDesktopRecorder`). */
const DESKTOP_RECORD = '[e2e-desktop] '
/**
 * D §6.2's bounds: the overlay closed and the controlling tree ended after main's kill decision, the overlay check's
 * tick (a lost overlay is decided within it) and the crash bound (no OMP pid, helper or overlay window once DM main has
 * been dead this long). Fixed; never raised after a failure.
 */
export const DESKTOP_BOUNDS = Object.freeze({ overlayMs: 10, treeMs: 150, overlayTickMs: 500, crashMs: 1000 })
/** How long a kill watch (`watchKill`) spins at most. */
const KILL_WATCH_MS = 5_000
/** How long an injected Escape is given to end control before `desktop-injected-esc` says it did not. */
const INJECTED_ESC_HOLD_MS = 1_500

/** The app's overlay windows in a `windows.ps1` list: `appPid`'s rows with the overlay's title. */
export function overlayRows(list, appPid) {
  return (list?.windows ?? []).filter((row) => row.pid === appPid && row.title === OVERLAY_TITLE)
}

/**
 * The overlay above the fixture (DM-1158 c4), from a `windows.ps1` list of both processes: at least one overlay window,
 * every one topmost with display affinity none (content protection off), and all of them above every fixture window in
 * the z-order (z 0 is the top).
 */
export function overlayAbove(list, { appPid, fixturePid }) {
  const overlays = overlayRows(list, appPid)
  const fixture = (list?.windows ?? []).filter((row) => row.pid === fixturePid)
  const shown = {
    overlays: overlays.map(({ z, hwnd, x, y, width, height, topmost, transparent, noActivate, displayAffinity }) => ({ z, hwnd, x, y, width, height, topmost, transparent, noActivate, displayAffinity })),
    fixtureZ: fixture.map((row) => row.z)
  }
  if (overlays.length === 0 || fixture.length === 0) return { ok: false, ...shown }
  const unprotected = overlays.every((row) => row.topmost === true && row.displayAffinity === '0x0')
  const above = Math.max(...overlays.map((row) => row.z)) < Math.min(...shown.fixtureZ)
  return { ok: unprotected && above, unprotected, above, ...shown }
}

/** The desktop-control pushes the page logged (`installDesktopRecorder`), in order, from the renderer's console lines. */
export function desktopRecords(lines) {
  return lines.filter((line) => line.startsWith(DESKTOP_RECORD)).map((line) => JSON.parse(line.slice(DESKTOP_RECORD.length)))
}

/** The chat's latest end record (`phase: off`) pushed at or after `since` (the page's epoch ms); null while there is none. */
export function desktopEnd(records, chatId, since) {
  return records.findLast((record) => record.type === 'desktop_control' && record.chatId === chatId && record.phase === 'off' && record.at >= since) ?? null
}

/** Whether an OMP `--config` overlay turns computer use on, read as the fake persona reads it: `computer:` `enabled: true`. */
export function computerEnabled(overlay) {
  const lines = overlay.split(/\r?\n/)
  const start = lines.findIndex((line) => /^computer:\s*$/.test(line))
  const block = []
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (/^\s+\S/.test(line)) block.push(line.trim())
    else if (line.trim()) break
  }
  return block.some((line) => /^enabled:\s*true\s*$/.test(line))
}

/**
 * The controlling chat's processes in the app's process tree (the helper's `tree` answer): the job supervisor main
 * spawned over the fake agent process `fakePid` with everything under it, and main's ESC hook helpers, mutex probes and
 * desktop helpers (an Antigravity owner's).
 */
export function ownerProcesses(processes, { appPid, fakePid }) {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]))
  const seen = new Set()
  let supervisor = byPid.get(fakePid)
  while (supervisor !== undefined && !seen.has(supervisor.pid) && !(supervisor.kind === 'agent-job' && supervisor.ppid === appPid)) {
    seen.add(supervisor.pid)
    supervisor = byPid.get(supervisor.ppid)
  }
  if (supervisor === undefined || seen.has(supervisor.pid)) throw new Error(`The fake agent process ${fakePid} runs under no job supervisor of the app ${appPid}.`)
  const tree = [supervisor.pid]
  for (let index = 0; index < tree.length; index++) tree.push(...processes.filter((entry) => entry.ppid === tree[index]).map((entry) => entry.pid))
  const of = (kind) => processes.filter((entry) => entry.kind === kind && entry.ppid === appPid).map((entry) => entry.pid)
  return { supervisor: supervisor.pid, tree, hooks: of('esc-hook'), probes: of('mutex-probe'), helpers: of('desktop-helper') }
}

const tenth = (ms) => Math.round(ms * 10) / 10

/**
 * The kill watch's armed line (`watchKill`), or what it found already gone at its first poll, said as an error: the
 * watch then acted on nothing, and the step fails rather than time a kill it could not see begin.
 */
export function armedOrThrow(armed) {
  if (armed?.armed === true && Number.isFinite(armed.startedAt)) return armed
  throw new Error(`The kill watch was not armed: already gone at its first poll ${JSON.stringify(armed?.gone ?? armed)}`)
}

/** An epoch time in ms (a precise one: `preciseNowMs`, the page's `performance`) on the kill watch's clock. */
export function onWatchClock(armed, epochMs) {
  return tenth(epochMs - armed.startedAt)
}

/** This process's epoch time in ms, to the microsecond (`performance`), comparable with the watch's precise time 0. */
const preciseNowMs = () => performance.timeOrigin + performance.now()

/**
 * The kill's timings (D §6.2) from one kill watch (`watchKill`), whose times share one clock, and main's end record.
 * `triggerAtMs` is when the end was caused, on the watch's clock (its time 0 when the watch itself clicked, hid or
 * killed): the overlay was gone (`overlayGoneMs`) and the tree ended (`treeEndedMs`: the last of its processes, the job
 * supervisor, the fake and its children, exited) that long after it, measured outside the app. Main closes every
 * overlay window synchronously as the first act of its kill decision and reports that close (`overlayClosedMs`) and
 * the tree's exit up to the close of the supervisor's pipes (`treeExitedMs`); the decision on the watch's clock is the
 * last overlay window's destruction less main's close, so `decidedMs` is the trigger's way to main's decision (for
 * Stop: the click's input and the IPC hop) and `treeAfterDecisionMs` the tree's end after it.
 */
export function killTimings(end, watch, { overlays, tree, triggerAtMs }) {
  if (!Number.isFinite(end?.overlayClosedMs) || !Number.isFinite(end?.treeExitedMs)) throw new Error(`The end record carries no kill timings: ${JSON.stringify(end)}`)
  const gone = overlays.map((hwnd) => watch.windows[String(hwnd)])
  const exits = tree.map((pid) => watch.exits[String(pid)])
  if (gone.length === 0 || exits.length === 0 || [...gone, ...exits].some((at) => !Number.isFinite(at))) {
    const { windows, exits: seen, startedAt, actionMs, polls, elapsedMs } = watch
    throw new Error(`The kill watch did not see every overlay window destroyed and every process exit: ${JSON.stringify({ windows, exits: seen, startedAt, actionMs, polls, elapsedMs })}`)
  }
  const goneAt = Math.max(...gone)
  const endedAt = Math.max(...exits)
  const decidedAt = goneAt - end.overlayClosedMs
  return {
    triggerAtMs: tenth(triggerAtMs), overlayGoneMs: tenth(goneAt - triggerAtMs), treeEndedMs: tenth(endedAt - triggerAtMs),
    decidedMs: tenth(decidedAt - triggerAtMs), treeAfterDecisionMs: tenth(endedAt - decidedAt),
    main: { overlayClosedMs: tenth(end.overlayClosedMs), treeExitedMs: tenth(end.treeExitedMs) },
    overlayGoneAtMs: tenth(goneAt), treeEndedAtMs: tenth(endedAt)
  }
}

/**
 * Each kill bound the timings miss, said in words; none when all hold. D §6.2's bounds after main's kill decision
 * always apply: main's own close and tree exit, and the tree's end on the watch's clock after the decision. With
 * `fromTrigger` the overlay's and the tree's end are also bounded from the trigger itself, measured outside the app, and
 * an Antigravity owner's desktop helper (`helperMs`) has the tree's bound from the trigger.
 */
export function killBoundMisses(timings, { bounds = DESKTOP_BOUNDS, fromTrigger = null, helperMs = null } = {}) {
  return [
    ['the desktop helper ended after the trigger', helperMs ?? 0, bounds.treeMs],
    ['the overlay closed (main) after the kill decision', timings.main.overlayClosedMs, bounds.overlayMs],
    ['the tree exited (main) after the kill decision', timings.main.treeExitedMs, bounds.treeMs],
    ['the tree ended (its pids) after the kill decision', timings.treeAfterDecisionMs, bounds.treeMs],
    ...(fromTrigger === null ? [] : [
      ['the overlay was gone (its windows) after the trigger', timings.overlayGoneMs, fromTrigger.overlayMs],
      ['the tree ended (its pids) after the trigger', timings.treeEndedMs, fromTrigger.treeMs]
    ])
  ].filter(([, ms, bound]) => ms > bound).map(([what, ms, bound]) => `${what}: ${ms} ms (bound ${bound} ms)`)
}

/**
 * The overlay's times against D §6.2's 10 ms, for the verdict. Not judged (`--overlay-bound-not-judged`), a miss does not
 * fail the step; the tree's 150 ms then bounds the overlay too, by main's own figure and from the trigger.
 */
export function overlayBound(timings, judged) {
  const boundMs = DESKTOP_BOUNDS.overlayMs, closedMs = timings.main.overlayClosedMs, goneMs = timings.overlayGoneMs
  return {
    boundMs, closedMs, goneMs, met: closedMs <= boundMs && goneMs <= boundMs, judged,
    ...(judged ? {} : { note: `The ${boundMs} ms overlay bound was not judged on this machine; the overlay had to be gone within ${DESKTOP_BOUNDS.treeMs} ms.` })
  }
}

/** When the owner's desktop helper ended after the trigger, by the kill watch; null for an owner without one. */
export function helperEndedMs(watch, helpers, triggerAtMs) {
  if (helpers.length === 0) return null
  const exits = helpers.map((pid) => watch.exits[String(pid)])
  if (exits.some((at) => !Number.isFinite(at))) throw new Error(`The kill watch did not see the desktop helper exit: ${JSON.stringify(watch.exits)}`)
  return tenth(Math.max(...exits) - triggerAtMs)
}

/** How uncertain (ms, either way) the measured page-to-helper clock offset may be before a click step fails. */
export const CLOCK_UNCERTAINTY_MS = 2

/** How many round trips each clock comparison takes; the shortest one is kept. */
const CLOCK_SAMPLES = 25

/**
 * A remote clock's offset from the local one by round trips (NTP's way): each sample's remote reading `remoteAt`
 * lies between the local `sentAt` and `receivedAt`, so the shortest trip bounds it best. The offset (remote less
 * local) is taken at the trip's middle; `uncertaintyMs` is half that trip.
 */
export function clockOffset(samples) {
  if (samples.length === 0) throw new Error('No clock samples.')
  const best = samples.reduce((a, b) => (b.receivedAt - b.sentAt < a.receivedAt - a.sentAt ? b : a))
  const tripMs = best.receivedAt - best.sentAt
  if (!(tripMs >= 0)) throw new Error(`A clock sample went back in time: ${JSON.stringify(best)}`)
  return { offsetMs: best.remoteAt - (best.sentAt + tripMs / 2), uncertaintyMs: tripMs / 2 }
}

/**
 * The page's clock's offset onto the kill watch's (the helper's precise system time): the page's and the helper's
 * offsets from this process's clock, each by round trips, subtracted; their uncertainties add. More than
 * `CLOCK_UNCERTAINTY_MS` fails the step rather than trusting the mapping.
 */
async function pageToHelperClock(session) {
  const samples = async (read) => {
    const taken = []
    for (let i = 0; i < CLOCK_SAMPLES; i++) {
      const sentAt = preciseNowMs()
      const remoteAt = await read()
      taken.push({ sentAt, remoteAt, receivedAt: preciseNowMs() })
    }
    return clockOffset(taken)
  }
  const helper = await samples(async () => (await session.dialogs.request({ op: 'now' })).at)
  const pageClock = await samples(() => page(session, () => performance.timeOrigin + performance.now()))
  const clock = { offsetMs: tenth(helper.offsetMs - pageClock.offsetMs), uncertaintyMs: tenth(helper.uncertaintyMs + pageClock.uncertaintyMs), helper: { offsetMs: tenth(helper.offsetMs), uncertaintyMs: tenth(helper.uncertaintyMs) }, page: { offsetMs: tenth(pageClock.offsetMs), uncertaintyMs: tenth(pageClock.uncertaintyMs) } }
  if (clock.uncertaintyMs > CLOCK_UNCERTAINTY_MS) throw new Error(`The page-to-helper clock offset is uncertain by ${clock.uncertaintyMs} ms (bound ${CLOCK_UNCERTAINTY_MS} ms): ${JSON.stringify(clock)}`)
  return clock
}

/**
 * Where a click's mapped arrival in the page breaks causality, said in words; none when it holds. The arrival must
 * come at or after the watch's time 0 (the SendInput call) and at or before main's kill decision (the last overlay
 * window's destruction less main's close): a late mapping would shrink both figures from the trigger alike.
 */
export function clickMappingMisses(timings) {
  return [
    ...(timings.triggerAtMs < 0 ? [`the click reached the page ${-timings.triggerAtMs} ms before the SendInput call`] : []),
    ...(timings.decidedMs < 0 ? [`the click reached the page ${-timings.decidedMs} ms after main's kill decision (overlay gone ${timings.overlayGoneMs} ms after it, main closed it in ${timings.main.overlayClosedMs} ms)`] : [])
  ]
}

/**
 * After `taskkill /F` of DM main: when each overlay window was destroyed and each process exited, in ms after main's
 * own exit on the watch's clock (null: never seen gone), and main's exit after the kill was asked (`killAtMs`, on the
 * watch's clock).
 */
export function crashTimings(watch, { appPid, overlays, pids, killAtMs }) {
  const died = watch.exits[String(appPid)]
  if (!Number.isFinite(died)) throw new Error(`DM main (${appPid}) was not seen to exit: ${JSON.stringify(watch.exits)}`)
  const after = (at) => (Number.isFinite(at) ? tenth(at - died) : null)
  return {
    killAtMs: tenth(killAtMs), mainExitedAtMs: tenth(died), mainExitedAfterKillMs: tenth(died - killAtMs),
    windows: Object.fromEntries(overlays.map((hwnd) => [hwnd, after(watch.windows[String(hwnd)])])),
    processes: Object.fromEntries(pids.map((pid) => [pid, after(watch.exits[String(pid)])]))
  }
}

/** Each overlay window or process still there `bound` ms after DM main exited, said in words. */
export function crashMisses(timings, bound = DESKTOP_BOUNDS.crashMs) {
  return [
    ...Object.entries(timings.windows).map(([hwnd, ms]) => [`overlay window ${hwnd}`, ms]),
    ...Object.entries(timings.processes).map(([pid, ms]) => [`process ${pid}`, ms])
  ].filter(([, ms]) => ms === null || ms > bound)
    .map(([what, ms]) => `${what} ${ms === null ? 'was never seen gone' : `was gone only ${ms} ms`} after DM main exited (bound ${bound} ms)`)
}

/** The fixture's keydowns (each with its epoch `at`) after `epochMs`. */
export function keysAfter(state, epochMs) {
  return (state?.keys ?? []).filter((key) => key.at > epochMs)
}

/** What the fake's drive left in the fixture's state: a click on its button, "hello" typed and an Escape it saw as trusted. */
export function fixtureDriven(state) {
  const escape = state.keys.findLast((key) => key.key === 'Escape') ?? null
  return { ok: state.clicks >= 1 && state.text === 'hello' && escape?.trusted === true, clicks: state.clicks, text: state.text, escape }
}

/** A point in the fixture's client area that holds no control (the page body's margin), in physical screen pixels. */
export function fixtureActivationPoint(state) {
  const { contentPhysical, scaleFactor } = state.bounds
  const inset = Math.round(12 * scaleFactor)
  return { x: contentPhysical.x + inset, y: contentPhysical.y + inset }
}

/** The locked calls whose answer was anything but a `desktop_control_active` refusal. */
export function unrefused(answers) {
  return Object.entries(answers)
    .filter(([, answer]) => answer?.ok !== false || answer.error?.code !== 'desktop_control_active')
    .map(([name, answer]) => ({ name, answer }))
}

/** The desktop steps' TEMP: the app and its children get an isolated one, so no fake screenshot reaches the person's. */
function desktopTemp(env, root) {
  const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(?:TEMP|TMP)$/i.test(key)))
  return { ...kept, TEMP: join(root, 'tmp'), TMP: join(root, 'tmp') }
}

/** Runs one of the DM-1041/1042 probes (`scripts/spike/desktop`) and parses the one JSON line it prints. */
function desktopProbe(session, script, args, signal) {
  const argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(DESKTOP_PROBES, script), ...args]
  return new Promise((resolveProbe, reject) => {
    execFile('powershell.exe', argv, { env: session.env, signal, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      try {
        resolveProbe(JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? ''))
      } catch {
        reject(new Error(`${script} failed: ${error?.message ?? ''} ${stdout}${stderr}`.trim()))
      }
    })
  })
}

/** The app's and the fixture's process ids: the window lists name only their windows. */
const desktopPids = (session) => [session.child.pid, session.desktop.fixture.pid]

/** Polls the window list (`windows.ps1`) of the app and the fixture until `test` answers `{ok: true}`, which it returns. */
function windowsWhere(session, signal, test) {
  return waitFor(async () => {
    session.lastProbe = test(await desktopProbe(session, 'windows.ps1', ['-Pids', desktopPids(session).join(',')], signal))
    return session.lastProbe.ok && session.lastProbe
  }, signal)
}

/** The overlay windows' handles once at least one is listed. */
async function overlayHwnds(session, signal) {
  const listed = await windowsWhere(session, signal, (list) => {
    const rows = overlayRows(list, session.child.pid)
    return { ok: rows.length > 0, hwnds: rows.map((row) => row.hwnd) }
  })
  return listed.hwnds
}

function readFixture(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/**
 * The desktop fixture window (`desktop-fixture.electron.cjs`), launched once per run with a profile under the isolated
 * root, at the top centre of the primary display (`--mode=top`) where the overlay's note lies over it. Only this window
 * is ever clicked or driven.
 */
async function desktopFixture(session, signal) {
  const { desktop } = session
  if (desktop.fixture !== null) return desktop.fixture
  if (process.platform !== 'win32') throw new Error('The desktop steps run on Windows only.')
  const root = join(session.root, 'desktop-fixture')
  mkdirSync(root, { recursive: true })
  const title = `DM e2e desktop fixture ${process.pid}`
  const statePath = join(root, 'state.json')
  const args = [DESKTOP_FIXTURE, `--state=${statePath}`, `--title=${title}`, `--profile=${join(root, 'profile')}`, '--mode=top']
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !STRIPPED_ENV.test(key)))
  const child = spawn(require('electron'), args, { cwd: REPO, env, stdio: 'ignore', windowsHide: false })
  desktop.fixture = { child, title, statePath, pid: null, read: () => readFixture(statePath) }
  const ready = await waitFor(() => desktop.fixture.read()?.ready === true && desktop.fixture.read(), signal)
  desktop.fixture.pid = ready.pid
  return desktop.fixture
}

/**
 * Keeps the fixture's last state record (`<out>/desktop-fixture-state.json`: clicks, text, every key with its time and
 * `isTrusted`), then ends the fixture window's own process tree, if the run started it, and waits for its exit.
 */
async function closeDesktopFixture(session) {
  const fixture = session.desktop?.fixture
  if (fixture === undefined || fixture === null) return
  if (existsSync(fixture.statePath)) copyFileSync(fixture.statePath, join(session.out, 'desktop-fixture-state.json'))
  if (!isRunning(fixture.child)) return
  const exited = new Promise((resolveExit) => fixture.child.once('exit', resolveExit))
  spawnSync('taskkill.exe', ['/PID', String(fixture.child.pid), '/T', '/F'], { windowsHide: true })
  await exited
}

async function renameChat(_h, folder, chatId, title) {
  const result = await window.dm.chats.rename({ folder, chatId, title })
  return { ok: result.ok && result.data.title === title, error: result.ok ? null : result.error.message }
}

/**
 * The app's desktop-control lock check reports the desktop free. A freshly started app reads its machine-wide owner as
 * held until its mutex probe's first report (fail closed), so until then it refuses, among others, a new chat's first
 * prompt; a step that starts chats or sends in an app it just started waits for this first.
 */
function lockCheckFree(session, signal) {
  return until(session, signal, desktopElsewhere, false)
}

/** The run's desktop chat: a Skitarii GUI chat of the fixture folder, named by its fake, then given its own title. */
async function desktopChat(session, signal) {
  const { desktop } = session
  if (desktop.chat !== null) return desktop.chat
  await lockCheckFree(session, signal)
  const chat = await openFolderChat(session, signal, DESKTOP_CHAT_PROMPT)
  if (chat.agent !== 'omp') throw new Error(`The desktop chat runs ${chat.agent}, not omp.`)
  await until(session, signal, chatNamed, session.folderPath, chat.id, FAKE_CHAT_TITLE)
  await until(session, signal, renameChat, session.folderPath, chat.id, DESKTOP_CHAT_TITLE)
  desktop.chat = { id: chat.id, folder: session.folderPath, sessionId: chat.sessionId }
  return desktop.chat
}

/**
 * Page side, once per page: logs every desktop-control push as one console line (`DESKTOP_RECORD` and the page's epoch
 * time), which the harness reads from the console it collects, so a push made while the app quits is still seen; and
 * `h.desktopHeader(chatId)` reads the chat header's desktop control.
 */
function installDesktopRecorder(h) {
  if (h.desktopHeader) return { ok: true }
  window.dm.agentChat.onEvent((event) => {
    if (event.type === 'desktop_control' || event.type === 'desktop_control_elsewhere') console.log(`[e2e-desktop] ${JSON.stringify({ ...event, at: Date.now() })}`)
  })
  h.desktopHeader = (chatId) => {
    const box = h.chatSection(chatId)?.querySelector('.agent-chat-desktop') ?? null
    const text = (selector) => box?.querySelector(selector)?.textContent ?? null
    return {
      badge: text('.agent-chat-desktop-badge'), note: text('.agent-chat-desktop-note'), ended: text('.agent-chat-desktop-ended'),
      error: text('.agent-chat-desktop-error'), stop: !!h.button(box, 'Stop desktop control'), off: !!h.button(box, 'Desktop control: Off')
    }
  }
  return { ok: true }
}

/** The chat header shows `want`: `off` (the toggle), `on` (the badge and Stop), else an end line starting with `want`. */
function desktopHeaderShows(h, chatId, want) {
  const shown = h.desktopHeader(chatId)
  const on = shown.badge === 'Desktop control on' && shown.stop
  const ok = want === 'on' ? on : want === 'off' ? shown.off : (shown.ended ?? '').startsWith(want)
  return { ok, want, ...shown }
}

function clickDesktopButton(h, chatId, label) {
  const button = h.button(h.chatSection(chatId)?.querySelector('.agent-chat-desktop') ?? null, label)
  if (!button || button.disabled) return { ok: false, label, found: !!button }
  const clickedAt = Date.now()
  button.click()
  return { ok: true, clickedAt }
}

/** The header's own IPC call, not awaited (an enable waits on its dialog); its answer lands in `h.desktopAnswers`. */
function requestDesktopControl(h, folder, chatId, on) {
  h.desktopAnswers ??= []
  const requestedAt = Date.now()
  void window.dm.agentChat.setDesktopControl({ folder, chatId, on }).then((answer) => h.desktopAnswers.push({ chatId, on, answer, at: Date.now() }))
  return { ok: true, requestedAt }
}

/** An enable main refuses before any dialog (another owner): its answer. */
async function refusedEnable(_h, folder, chatId) {
  return { ok: true, answer: await window.dm.agentChat.setDesktopControl({ folder, chatId, on: true }) }
}

async function desktopPhase(_h, folder, chatId, phase) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const current = result.data.desktopControl ?? 'off'
  return { ok: current === phase, phase: current }
}

/**
 * The person's human-only controls, each called as its control calls it while desktop control is active: checkpoint
 * Approve, Kanban Kick back and Delete, Start run, site Allow and an approval's Allow. Each request is incomplete, so
 * none could take effect even unlocked; main must refuse each before its handler.
 */
async function lockedCalls(_h, folder, chatId) {
  const calls = {
    approveAndAdvance: () => window.dm.command(folder, 'approveAndAdvance', {}),
    kickBackKanbanCard: () => window.dm.chats.kickBackKanbanCard({}),
    deleteKanbanCard: () => window.dm.command(folder, 'deleteKanbanCard', {}),
    startRun: () => window.dm.chats.startOrchestrator({}),
    siteAllow: () => window.dm.browser.decideOrigin({ folder, chatId, promptId: 'e2e-desktop', decision: 'always' }),
    approvalAllow: () => window.dm.agentChat.answer({ folder, chatId, promptId: 'e2e-desktop', optionId: 'allow_once' })
  }
  const answers = {}
  for (const [name, call] of Object.entries(calls)) answers[name] = await call().catch((error) => ({ thrown: String(error) }))
  return { ok: true, answers }
}

/** The lock is lifted: checkpoint Approve (an incomplete request) is no longer refused with `desktop_control_active`. */
async function lockLifted(_h, folder) {
  const answer = await window.dm.command(folder, 'approveAndAdvance', {})
  return { ok: answer.ok || answer.error.code !== 'desktop_control_active', code: answer.ok ? null : answer.error.code }
}

async function desktopElsewhere(_h, held) {
  const answer = await window.dm.agentChat.desktopElsewhere()
  return { ok: answer.ok && answer.data === held, answer }
}

/** The window shows the lock note `note` somewhere (a role card, a composer, a dialog), as text. */
function lockNoteShown(_h, note) {
  return { ok: document.body.innerText.includes(note) }
}

const desktopRecordsOf = (session) => desktopRecords(session.console)

/** The run's owner (from the last enable), for a step that needs control on. */
function activeOwner(session) {
  if (session.desktop.owner === null) throw new Error('No desktop control is on: run desktop-enable first.')
  return session.desktop.owner
}

/** The chat's one live GUI fake launch in the fake's log: its pid and argv. */
function fakeOwnerLaunch(session, chat) {
  const live = liveGuiLaunch(session, chat.id)
  if (live === null) throw new Error(`The chat has no one live GUI fake: ${JSON.stringify(coordLaunches(readLog(session), chat.id))}`)
  const entry = fakeAgentLog(readLog(session)).find((logged) => logged.pid === live.launch.pid && logged.at === live.launch.at)
  return { pid: live.launch.pid, argv: entry.argv }
}

/**
 * Splits launches whose pid is in use by the process now behind it (`startedMs` by pid): a fake logs its launch once it
 * runs, so a process that started after the log entry is another one on a reused pid, and the launch has ended.
 */
export function splitReusedPids(launches, startedMs) {
  const later = (launch) => startedMs.get(launch.pid) > launch.at
  return { running: launches.filter((launch) => startedMs.has(launch.pid) && !later(launch)), reused: launches.filter(later) }
}

/**
 * When the process behind each of `pids` started, by pid, as `watch` answers it. One that cannot be watched has ended only
 * when it is no longer `alive`; else its error is thrown, so a leftover never drops out of the count.
 */
export async function startTimes(pids, watch, alive = isAlive) {
  const startedMs = new Map()
  for (const pid of pids.filter((candidate) => alive(candidate))) {
    const answer = await watch(pid).catch((error) => {
      if (alive(pid)) throw new Error(`Process ${pid} still runs and could not be watched: ${messageOf(error)}`)
      return null
    })
    if (answer !== null) startedMs.set(pid, answer.startedMs)
  }
  return startedMs
}

/** The run's one running `agy acp` fake, which serves its one GUI chat (agy's argv names no chat): any other is a leftover. */
async function agyOwnerLaunch(session) {
  const launches = antigravityLaunches(readLog(session)).gui
  const startedMs = await startTimes(launches.map(({ pid }) => pid), (pid) => session.dialogs.request({ op: 'watch', pid }))
  const { running, reused } = splitReusedPids(launches, startedMs)
  if (running.length !== 1) throw new Error(`Expected one running agy acp: ${JSON.stringify({ running, reused })}`)
  return { ...running[0], reusedPids: reused.map(({ pid, at }) => ({ pid, launchedAt: at, startedMs: startedMs.get(pid) })) }
}

/** The chat's computer folder beside the `--config` overlay of an OMP launch, which must turn computer use on as main wrote it. */
function ompComputerDir(launch) {
  const config = launch.argv[launch.argv.indexOf('--config') + 1]
  if (!computerEnabled(readFileSync(config, 'utf8'))) throw new Error(`The controlling launch's --config overlay ${config} does not turn computer use on.`)
  return join(dirname(config), 'computer')
}

/**
 * The controlling chat's processes once control is active: its one live agent (the fake's log names it, or the
 * session's `agentLaunches.owner` for the live desktop smoke's real omp); the job supervisor over it and everything
 * under it; main's ESC hook helper and mutex probe; and for Antigravity main's one desktop helper, where an OMP launch
 * has its computer folder instead. The helper watches each, so its exit time stays readable.
 */
async function ownerOf(session, chat) {
  const agy = session.agent === 'antigravity'
  const launch = await (session.agentLaunches?.owner ?? (agy ? agyOwnerLaunch : fakeOwnerLaunch))(session, chat)
  const computerDir = agy ? null : ompComputerDir(launch)
  const appPid = session.child.pid
  const { processes } = await session.dialogs.request({ op: 'tree', pid: appPid })
  const owner = ownerProcesses(processes, { appPid, fakePid: launch.pid })
  const helpers = agy ? 1 : 0
  if (owner.hooks.length !== 1 || owner.helpers.length !== helpers) throw new Error(`Expected one ESC hook helper and ${helpers} desktop helpers under the app: ${JSON.stringify(processes)}`)
  for (const pid of [...owner.tree, ...owner.hooks, ...owner.probes, ...owner.helpers]) await session.dialogs.request({ op: 'watch', pid }).catch(() => null)
  return { fakePid: launch.pid, computerDir, reusedPids: launch.reusedPids, ...owner }
}

/**
 * Turns the chat's control on through its one native confirmation, which the UI Automation helper answers "Turn on
 * desktop control" in the isolated app only: from the header toggle (`via: 'header'`, the chat shown) or through the
 * same IPC call. Waits for `active` and finds the controlling processes.
 */
async function enableControl(session, signal, { chat, via }) {
  const { desktop } = session
  await page(session, installDesktopRecorder)
  desktop.confirmations += 1
  const png = `e2e-desktop-confirm-${desktop.confirmations}.png`
  const answered = session.dialogs.request({ op: 'dialog', pid: session.child.pid, ...DESKTOP_CONFIRM, png: join(session.out, png), timeoutMs: 15_000 })
  answered.catch(() => {})
  const since = via === 'header'
    ? (await until(session, signal, clickDesktopButton, chat.id, 'Desktop control: Off')).clickedAt
    : (await page(session, requestDesktopControl, chat.folder, chat.id, true)).requestedAt
  const dialog = await answered
  await until(session, signal, desktopPhase, chat.folder, chat.id, 'active')
  const owner = await ownerOf(session, chat)
  desktop.owner = { chat, since, ...owner }
  return { dialog: { buttons: dialog.buttons, clicked: dialog.clicked, png }, owner: { fakePid: owner.fakePid, supervisor: owner.supervisor, tree: owner.tree, hooks: owner.hooks, helpers: owner.helpers, reusedPids: owner.reusedPids } }
}

/** `promise`, or the step's abort once its deadline passes. */
function orAbort(promise, signal) {
  return Promise.race([promise, new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })])
}

/**
 * A kill watch (`watchKill`) of the owner's overlay windows, process tree and desktop helper, with `extra` pids, that hides, kills or
 * clicks one at its time 0 when told to. It resolves once the helper wrote its armed line (time 0 as a precise epoch
 * time): only then may the harness trigger an end itself. A watched window or process already gone at its first poll
 * fails the step. The helper answers one request at a time, so nothing else may be asked of it until the watch's
 * answer, which is wrapped (`{ watch }`): an async function returning the promise itself would wait for it.
 */
async function startKillWatch(session, signal, { overlays, extra = [], hide = null, kill = null, click = null, watchMs = KILL_WATCH_MS }) {
  const pids = [...new Set([...session.desktop.owner.tree, ...session.desktop.owner.helpers, ...extra])]
  let onArmed = null
  const armedLine = new Promise((resolveArmed) => { onArmed = resolveArmed })
  const watch = session.dialogs.request({ op: 'watchKill', hwnds: overlays, pids, hide, kill, click, timeoutMs: watchMs }, onArmed)
  watch.catch(() => {})
  const armed = armedOrThrow(await orAbort(Promise.race([armedLine, watch.then(() => null)]), signal))
  return { watch, armed }
}

/**
 * Arms a record of the trusted click on the button `label` (the chat's desktop header with `chatId`, else in the
 * `scope` element): the page's precise epoch time of its click event. Answers the button's centre in the window's
 * client area in physical pixels (the app has no menu bar, so the page fills the client area).
 */
function armButtonClick(h, { chatId = null, scope = null }, label) {
  const root = chatId === null ? document.querySelector(scope) : h.chatSection(chatId)?.querySelector('.agent-chat-desktop') ?? null
  const button = h.button(root, label)
  if (!button || button.disabled) return { ok: false, label, found: !!button }
  const rect = button.getBoundingClientRect()
  const scale = window.devicePixelRatio
  h.triggerClick = null
  button.addEventListener('click', (event) => { h.triggerClick = { trusted: event.isTrusted, at: performance.timeOrigin + performance.now() } }, { once: true, capture: true })
  return { ok: true, x: Math.round((rect.left + rect.width / 2) * scale), y: Math.round((rect.top + rect.height / 2) * scale), scale }
}

/** The page's record of the armed button's click, once it came. */
function triggerClicked(h) {
  return { ok: h.triggerClick !== null, ...h.triggerClick }
}

/** The app's own window in a `windows.ps1` list: `appPid`'s row that is not an overlay window. */
export function appWindowRow(list, appPid) {
  return (list?.windows ?? []).find((row) => row.pid === appPid && row.title !== OVERLAY_TITLE) ?? null
}

/** How far below the always-on-top fixture (DIPs) a desktop step moves the app window before the watch clicks it. */
const BELOW_FIXTURE_DIP = 16

/**
 * The kill watch's click on the app's button `label` (`armButtonClick`'s target): the app window moved below the
 * fixture (which stays on top of every other window) and given its capture size again (a move at 150 % rounds its
 * content size by a pixel), and the button's client point in it. The helper clicks it at its time 0, as a person's
 * click (SendInput), only when the window under the point is the app's.
 */
async function clickTarget(session, signal, target, label) {
  const appPid = session.child.pid
  const { dip } = session.desktop.fixture.read().bounds
  await tellApp(session, { type: 'move', x: dip.x, y: dip.y + dip.height + BELOW_FIXTURE_DIP })
  const moved = await windowsWhere(session, signal, (list) => {
    const app = appWindowRow(list, appPid)
    const fixtureBottom = Math.max(...(list?.windows ?? []).filter((row) => row.pid === session.desktop.fixture.pid).map((row) => row.y + row.height))
    return { ok: app !== null && app.y >= fixtureBottom, hwnd: app?.hwnd ?? null }
  })
  await resizeWindow(session, signal, WINDOW)
  const point = await until(session, signal, armButtonClick, target, label)
  return { pid: appPid, hwnd: moved.hwnd, x: point.x, y: point.y }
}

/**
 * The end of control with `reason` at or after `since` (the page's epoch ms): main's end record and the kill's timings
 * from it and the kill watch, with `triggerAtMs` the trigger on the watch's clock. A missed D §6.2 bound fails the
 * step (`fromTrigger`: also the bounds from the trigger itself), with every figure and the step's `context` (from the
 * timings) in the error. `bounds` are D §6.2's unless given, and the tree's also holds an Antigravity owner's desktop
 * helper. With `clicked` the trigger is a click's mapped arrival in the page, which must also hold
 * `clickMappingMisses`.
 */
async function measuredEnd(session, signal, { reason, since, watch, overlays, triggerAtMs, bounds = DESKTOP_BOUNDS, fromTrigger = null, clicked = false, context = () => ({}) }) {
  const { chat, tree, helpers } = session.desktop.owner
  const end = await waitFor(() => desktopEnd(desktopRecordsOf(session), chat.id, since), signal)
  if (end.reason !== reason) throw new Error(`Control ended with ${end.reason}, not ${reason}: ${JSON.stringify(end)}`)
  const watched = await watch
  const timings = killTimings(end, watched, { overlays, tree, triggerAtMs })
  const helperMs = helperEndedMs(watched, helpers, triggerAtMs)
  const measured = { end: { reason: end.reason, overlayClosedMs: end.overlayClosedMs, treeExitedMs: end.treeExitedMs }, timings, helperEndedMs: helperMs, ...context(timings), watch: { actionMs: tenth(watched.actionMs), polls: watched.polls, elapsedMs: tenth(watched.elapsedMs) } }
  const misses = [...(clicked ? clickMappingMisses(timings) : []), ...killBoundMisses(timings, { bounds, fromTrigger, helperMs })]
  if (misses.length > 0) throw new Error(`${reason}: ${misses.join('; ')}: ${JSON.stringify(measured)}`)
  return measured
}

/** Whether main logged an injected key after the controlling process exited, in its log file or its output. */
function injectedAfterExit(session) {
  const log = join(session.userData, 'logs', 'main.log')
  return INJECTED_AFTER_EXIT.test(session.stdout) || (existsSync(log) && INJECTED_AFTER_EXIT.test(readFileSync(log, 'utf8')))
}

/** The fake persona's screenshots (`omp-computer-*.png`) in `dir` written at or after `since` (epoch ms), as paths. */
export function fakeShotsIn(dir, since = 0) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => /^omp-computer-.*\.png$/.test(name)).map((name) => join(dir, name)).filter((path) => statSync(path).mtimeMs >= since)
}

/** Screenshots the fake left: the chat's computer folder, and any `omp-computer-*.png` in the run's isolated TEMP. */
function computerLeftovers(session, owner) {
  return [...(owner.computerDir !== null && existsSync(owner.computerDir) ? [owner.computerDir] : []), ...fakeShotsIn(session.env.TEMP)]
}

/**
 * After an end: no overlay window is listed; the hook helper and any desktop helper have exited; no key reached the fixture after the kill was
 * triggered (`since`), so none after the tree ended; main logged no injected key after the exit; the chat's computer
 * folder and every fake screenshot are gone; and the lock is lifted. The owner is then cleared.
 */
async function afterEnd(session, signal, since) {
  const owner = session.desktop.owner
  await windowsWhere(session, signal, (list) => ({ ok: overlayRows(list, session.child.pid).length === 0 }))
  const exitOf = (pid) => waitFor(async () => {
    const answer = await session.dialogs.request({ op: 'exitTime', pid })
    return answer.exited && answer
  }, signal)
  const hook = await exitOf(owner.hooks[0])
  for (const pid of owner.helpers) await exitOf(pid)
  const late = keysAfter(session.desktop.fixture.read(), since)
  if (late.length > 0) throw new Error(`Keys reached the fixture after the kill: ${JSON.stringify(late)}`)
  if (injectedAfterExit(session)) throw new Error('Main logged an injected key after the controlling process exited.')
  const left = computerLeftovers(session, owner)
  if (left.length > 0) throw new Error(`Screenshots outlived control: ${left.join(', ')}`)
  const lifted = await until(session, signal, lockLifted, owner.chat.folder)
  session.desktop.owner = null
  return { overlaysListed: 0, hookExitedAt: hook.exitMs, keysAfterKill: 0, injectedAfterExitLogged: false, leftovers: 0, lockLifted: { approveAndAdvance: lifted.code } }
}

/** Turns the run's control off, if on, through the header's IPC call, and waits for its end and the lock lifted. */
async function ensureOff(session, signal) {
  const owner = session.desktop.owner
  if (owner === null) return null
  const { requestedAt } = await page(session, requestDesktopControl, owner.chat.folder, owner.chat.id, false)
  const end = await waitFor(() => desktopEnd(desktopRecordsOf(session), owner.chat.id, requestedAt), signal)
  await until(session, signal, lockLifted, owner.chat.folder)
  session.desktop.owner = null
  return { reason: end.reason, overlayClosedMs: end.overlayClosedMs, treeExitedMs: end.treeExitedMs }
}

/**
 * The whole desktop (`screen.ps1`) cropped to the fixture window at the top centre, where the overlay's border and
 * note lie over it. The full capture is deleted unread, as it may show a person's other windows; on a GitHub runner,
 * whose desktop is nobody's, it is kept beside the crop as `<name>-full.png` and shows the whole border.
 */
async function captureOverlay(session, signal, name) {
  const full = join(session.root, 'desktop-full.png')
  const shot = await desktopProbe(session, 'screen.ps1', ['-Out', full], signal)
  if (shot.result !== 'ok' || shot.nonBlack === 0) throw new Error(`The desktop is not drawn: ${JSON.stringify(shot)}`)
  const { x, y, width, height } = session.desktop.fixture.read().bounds.physical
  const area = ['-X', String(x - shot.virtual.x), '-Y', String(y - shot.virtual.y), '-W', String(width), '-H', String(height)]
  const cropped = await desktopProbe(session, 'crop.ps1', ['-In', full, '-Out', join(session.out, name), ...area], signal)
  if (process.env.GITHUB_ACTIONS === 'true') copyFileSync(full, join(session.out, name.replace(/\.png$/, '-full.png')))
  rmSync(full, { force: true })
  return { file: name, png: `${cropped.width}x${cropped.height}`, fixture: { x, y, width, height }, captureMs: shot.captureMs }
}

/**
 * Desktop 1: a Skitarii GUI chat's header shows "Desktop control: Off"; its toggle brings the one native confirmation,
 * and "Turn on desktop control" relaunches the chat with computer use on: active, the badge and Stop in the header, and
 * the overlay windows listed topmost above the fixture with display affinity none (content protection off), the border
 * and note drawn over it on screen.
 */
async function desktopEnable(session, signal) {
  const fixture = await desktopFixture(session, signal)
  return enabledFromHeader(session, signal, { fixture, chat: await desktopChat(session, signal) })
}

/** Control turned on from the shown chat's header toggle, with the toggle, the overlay over `fixture` and the badge captured. */
async function enabledFromHeader(session, signal, { fixture, chat }) {
  await page(session, installDesktopRecorder)
  const off = await until(session, signal, desktopHeaderShows, chat.id, 'off')
  const offShots = await captureBothSizes(session, signal, 'e2e-desktop-off')
  const enabled = await enableControl(session, signal, { chat, via: 'header' })
  const header = await until(session, signal, desktopHeaderShows, chat.id, 'on')
  const listed = await windowsWhere(session, signal, (list) => overlayAbove(list, { appPid: session.child.pid, fixturePid: fixture.pid }))
  const overlay = await captureOverlay(session, signal, 'e2e-desktop-overlay.png')
  return {
    chat, fixture: { pid: fixture.pid, title: fixture.title }, header: { off: off.off, badge: header.badge, stop: header.stop }, ...enabled,
    windows: { overlays: listed.overlays, fixtureZ: listed.fixtureZ }, overlay, screenshots: [...offShots, ...await captureBothSizes(session, signal, 'e2e-desktop-on')]
  }
}

/**
 * Antigravity desktop border (DM-1249): an Antigravity GUI chat takes control from its header toggle as desktop 1 does,
 * with main's desktop helper running, and the overlay names an Antigravity agent. Stop then ends control as desktop 5
 * measures it, within the same bounds unless `--overlay-bound-not-judged`, no input reaches the fixture, and the same part
 * of the screen is captured without the border.
 */
async function antigravityDesktopBorder(session, signal) {
  const fixture = await desktopFixture(session, signal)
  await lockCheckFree(session, signal)
  const { chat: opened } = await openAntigravityChat(session, signal, DESKTOP_CHAT_PROMPT)
  const chat = { id: opened.id, folder: session.folderPath, sessionId: opened.sessionId }
  const enabled = await enabledFromHeader(session, signal, { fixture, chat })
  // The fixture may be writing its state: a read is null until the file is whole.
  const input = async () => { const { clicks, text, keys, mouse } = await waitFor(() => fixture.read(), signal); return JSON.stringify({ clicks, text, keys, mouse }) }
  const before = await input()
  const stopped = await desktopStop(session, signal, { judgeOverlay: session.judgeOverlay })
  const after = await input()
  if (after !== before) throw new Error(`Input reached the fixture while control ended: ${before} became ${after}`)
  return { enabled, stopped, inputAfterStop: 0, overlayGone: await captureOverlay(session, signal, 'e2e-desktop-overlay-gone.png') }
}

/**
 * Desktop 2: with the fixture made the foreground window (one click in its margin), `[computer title=<fixture>]` has
 * the fake drive it after a foreground check before every input: the fixture reads back the click, "hello" and an
 * Escape it saw as trusted, and the fake's screenshot lands in the chat's computer folder, never the person's TEMP.
 */
async function desktopDrive(session, signal) {
  const { chat, computerDir } = activeOwner(session)
  const { fixture } = session.desktop
  const activated = await session.dialogs.request({ op: 'activate', pid: fixture.pid, ...fixtureActivationPoint(fixture.read()) })
  if (activated.foregroundPid !== fixture.pid) throw new Error(`The fixture is not the foreground window after its activation: ${JSON.stringify(activated)}`)
  const text = `[computer title="${fixture.title}"]`
  const reply = `Computer turn on "${fixture.title}": the foreground check named the fixture before every input. Input sent: click, text hello, Escape. Screenshot: omp-computer-1.png.`
  await until(session, signal, composeAndSend, chat.id, text)
  await until(session, signal, turnDone, chat.folder, chat.id, { text })
  const shown = await until(session, signal, guiShows, chat.id, text, reply)
  const driven = await waitFor(() => {
    session.lastProbe = fixtureDriven(fixture.read())
    return session.lastProbe.ok && session.lastProbe
  }, signal)
  const reached = fakeShotsIn(tmpdir(), session.desktop.startedAt)
  if (reached.length > 0) throw new Error(`The fake's screenshots reached the harness's own TEMP: ${reached.join(', ')}`)
  return {
    activated: { foregroundPid: activated.foregroundPid }, prompt: text, reply: shown.answered.text, fixture: { clicks: driven.clicks, text: driven.text, escape: driven.escape },
    screenshotInComputerFolder: existsSync(join(computerDir, 'omp-computer-1.png')), screenshot: await capture(session, 'e2e-desktop-drive.png', WINDOW)
  }
}

/**
 * Desktop 3: the fake's injected Escape (trusted to the fixture) ends nothing: well after it, no end record, the chat
 * still active with the badge and Stop, and the overlay still listed above the fixture.
 */
async function desktopInjectedEsc(session, signal) {
  const { chat, since } = activeOwner(session)
  const { escape } = fixtureDriven(session.desktop.fixture.read())
  if (escape?.trusted !== true) throw new Error('The fixture saw no injected Escape: run desktop-drive first.')
  await delay(Math.max(0, escape.at + INJECTED_ESC_HOLD_MS - Date.now()), undefined, { signal })
  const ended = desktopEnd(desktopRecordsOf(session), chat.id, since)
  if (ended !== null) throw new Error(`The injected Escape ended control: ${JSON.stringify(ended)}`)
  const phase = await page(session, desktopPhase, chat.folder, chat.id, 'active')
  const header = await page(session, desktopHeaderShows, chat.id, 'on')
  if (!phase.ok || !header.ok) throw new Error(`Control is not on after the injected Escape: ${JSON.stringify({ phase, header })}`)
  const listed = await windowsWhere(session, signal, (list) => overlayAbove(list, { appPid: session.child.pid, fixturePid: session.desktop.fixture.pid }))
  return { escape, heldMs: Date.now() - escape.at, phase: phase.phase, header: { badge: header.badge, stop: header.stop }, overlays: listed.overlays, screenshot: await capture(session, 'e2e-desktop-injected-esc.png', WINDOW) }
}

/**
 * Desktop 4: while control is on, main refuses each human-only control with `desktop_control_active` (an open call
 * still answers), and the epic's Agent tab shows the Magos and Lexmechanic role cards locked with the lock note.
 */
async function desktopLock(session, signal) {
  const { chat } = activeOwner(session)
  const { answers } = await page(session, lockedCalls, chat.folder, chat.id)
  const failed = unrefused(answers)
  if (failed.length > 0) throw new Error(`Not refused with desktop_control_active: ${JSON.stringify(failed)}`)
  const open = await page(session, async () => (await window.dm.listFolders()).length)
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await until(session, signal, lockNoteShown, DESKTOP_LOCK_NOTE)
  const screenshots = await captureBothSizes(session, signal, 'e2e-desktop-lock')
  await until(session, signal, leaveEpic, FOLDER_NAME)
  await until(session, signal, showChat, chat.id, DESKTOP_CHAT_TITLE)
  const refused = Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, answer.error.code]))
  return { refused, openCall: { listFolders: open }, lockNote: DESKTOP_LOCK_NOTE, screenshots }
}

/**
 * Desktop 5: the header's Stop, clicked by the kill watch at its time 0 as a person's click, ends control with
 * `stop`. Measured outside the app from the click's arrival in the page (its trusted click event, before main's kill
 * decision), the overlay was gone within 10 ms and the tree ended within 150 ms; main's own figures after its decision
 * hold the same bounds. The click's whole way (the input's delivery to the page, then the Stop IPC hop to main's
 * decision) is reported. No key after, the lock lifted, and the header's end line with both times. Without `judgeOverlay`
 * the overlay has the tree's bound instead of its own (`overlayBound`).
 */
async function desktopStop(session, signal, { judgeOverlay = true } = {}) {
  const { chat } = activeOwner(session)
  const overlays = await overlayHwnds(session, signal)
  const click = await clickTarget(session, signal, { chatId: chat.id }, 'Stop desktop control')
  const clock = await pageToHelperClock(session)
  const { watch, armed } = await startKillWatch(session, signal, { overlays, click })
  const since = Math.floor(armed.startedAt)
  const pageAtMs = await clickReachedPage(session, signal, armed, clock)
  const bounds = { ...DESKTOP_BOUNDS, overlayMs: judgeOverlay ? DESKTOP_BOUNDS.overlayMs : DESKTOP_BOUNDS.treeMs }
  const way = clickWay(armed, clock), context = (timings) => ({ ...way(timings), overlayBound: overlayBound(timings, judgeOverlay) })
  const measured = await measuredEnd(session, signal, { reason: 'stop', since, watch, overlays, triggerAtMs: pageAtMs, bounds, fromTrigger: bounds, clicked: true, context })
  const after = await afterEnd(session, signal, since)
  const header = await until(session, signal, desktopHeaderShows, chat.id, 'Ended: ')
  return { ...measured, ...after, header: header.ended, screenshots: await captureBothSizes(session, signal, 'e2e-desktop-ended') }
}

/**
 * When the armed button's click reached the page, on the kill watch's clock: the page's time moved onto the helper's
 * by the measured `clock` offset. An untrusted click fails the step.
 */
async function clickReachedPage(session, signal, armed, clock) {
  const clicked = await until(session, signal, triggerClicked)
  if (clicked.trusted !== true) throw new Error(`The click reached the page untrusted: ${JSON.stringify(clicked)}`)
  return onWatchClock(armed, clicked.at + clock.offsetMs)
}

/**
 * The click's whole way from the watch's time 0 (the SendInput call): to the page (`toPageMs`, the timings' trigger),
 * on to main's kill decision (`hopMs`: the IPC hop and its handler), and to the overlay's and the tree's end; with the
 * page-to-helper `clock` offset that placed the arrival.
 */
function clickWay(armed, clock) {
  return (timings) => ({
    click: { point: armed.clickPoint, toPageMs: timings.triggerAtMs, hopMs: timings.decidedMs, toOverlayGoneMs: timings.overlayGoneAtMs, toTreeEndedMs: timings.treeEndedAtMs, clock }
  })
}

/**
 * Desktop 6: killing the ESC hook helper from outside (the kill watch's time 0) ends control with `hook-exited`, within
 * the kill bounds after main's decision; the decision's and the end's times after the kill are reported.
 */
async function desktopFailclosed(session, signal) {
  await desktopFixture(session, signal)
  const chat = await desktopChat(session, signal)
  const enabled = await enableControl(session, signal, { chat, via: 'ipc' })
  const [hook] = session.desktop.owner.hooks
  const overlays = await overlayHwnds(session, signal)
  const { watch, armed } = await startKillWatch(session, signal, { overlays, extra: [hook], kill: hook })
  const since = Math.floor(armed.startedAt)
  const measured = await measuredEnd(session, signal, { reason: 'hook-exited', since, watch, overlays, triggerAtMs: 0 })
  return { hook, dialog: enabled.dialog, ...measured, detectedMs: measured.timings.decidedMs, ...await afterEnd(session, signal, since) }
}

/**
 * Desktop 7: with the overlay listed above the fixture, hiding one overlay window from outside (the kill watch's time
 * 0) ends control with `overlay-lost`: main decided within the overlay check's 500 ms tick, and measured outside the
 * app the overlay was gone within 500 + 10 ms and the tree ended within 500 + 150 ms of the hide.
 */
async function desktopOverlayLost(session, signal) {
  const fixture = await desktopFixture(session, signal)
  const chat = await desktopChat(session, signal)
  await enableControl(session, signal, { chat, via: 'ipc' })
  const listed = await windowsWhere(session, signal, (list) => overlayAbove(list, { appPid: session.child.pid, fixturePid: fixture.pid }))
  const overlays = listed.overlays.map((row) => row.hwnd)
  const { watch, armed } = await startKillWatch(session, signal, { overlays, hide: { pid: session.child.pid, hwnd: overlays[0] } })
  const since = Math.floor(armed.startedAt)
  const { overlayTickMs, overlayMs, treeMs } = DESKTOP_BOUNDS
  const fromTrigger = { overlayMs: overlayTickMs + overlayMs, treeMs: overlayTickMs + treeMs }
  const measured = await measuredEnd(session, signal, { reason: 'overlay-lost', since, watch, overlays, triggerAtMs: 0, fromTrigger })
  const detectedMs = measured.timings.decidedMs
  if (detectedMs > overlayTickMs) throw new Error(`The lost overlay was decided ${detectedMs} ms after it was hidden (bound ${overlayTickMs} ms): ${JSON.stringify(measured)}`)
  return { windows: { overlays: listed.overlays, fixtureZ: listed.fixtureZ }, hidden: overlays[0], ...measured, detectedMs, ...await afterEnd(session, signal, since) }
}

/**
 * A second isolated instance of the app (its own root, profile, folder, fakes and TEMP), ready and its lock check
 * reporting.
 */
async function startSecondInstance(session, signal) {
  const second = createSession(session.out, session.exe, 'omp', { keys: ['ready'] })
  second.env = desktopTemp(second.env, second.root)
  mkdirSync(second.env.TEMP, { recursive: true })
  session.desktop.secondInstance = second
  await setup(second)
  await appReady(second, signal)
  await lockCheckFree(second, signal)
  return second
}

/** Ends the second instance if it still runs (cleanup), keeps its output as `<out>/electron-main-b.log` and removes its root. */
async function stopSecondInstance(session) {
  const second = session.desktop?.secondInstance
  if (!second) return
  session.desktop.secondInstance = null
  closeSocket(second)
  forceKill(second.child)
  if (second.child !== null) await second.exited
  stopDialogHelper(second)
  writeFileSync(join(session.out, 'electron-main-b.log'), `${second.stdout}\n--- stderr ---\n${second.stderr}`)
  removeIsolatedState(second)
}

/**
 * Instance A owns control: A's other chat and instance B's chat are refused enabling with `conflict` (before any
 * dialog), and B's checkpoint Approve and Start run with `desktop_control_active`; B shows the lock as elsewhere.
 */
async function singleOwnerRefusals(session, signal, { other, second, theirs }) {
  const same = await page(session, refusedEnable, other.folder, other.id)
  const elsewhere = await page(second, refusedEnable, theirs.folder, theirs.id)
  const approve = await page(second, (_h, folder) => window.dm.command(folder, 'approveAndAdvance', {}), theirs.folder)
  const startRun = await page(second, () => window.dm.chats.startOrchestrator({}))
  const conflicts = [same.answer, elsewhere.answer].filter((answer) => answer.ok || answer.error.code !== 'conflict')
  if (conflicts.length > 0) throw new Error(`An enable was not refused with conflict: ${JSON.stringify(conflicts)}`)
  const unlocked = unrefused({ approveAndAdvance: approve, startRun })
  if (unlocked.length > 0) throw new Error(`Instance B did not refuse with desktop_control_active: ${JSON.stringify(unlocked)}`)
  await until(second, signal, desktopElsewhere, true)
  return { sameInstance: same.answer.error, otherInstance: elsewhere.answer.error, instanceB: { approveAndAdvance: approve.error.code, startRun: startRun.error.code } }
}

async function folderChatOf(session, signal, prompt) {
  const chat = await openFolderChat(session, signal, prompt)
  return { id: chat.id, folder: session.folderPath, sessionId: chat.sessionId }
}

/**
 * Desktop 8: a second isolated instance (B) runs while instance A owns control. Both chats were started while control
 * was off; then A's other chat and B's chat are refused, B's Approve and Start run are locked, and each window shows
 * its lock note. Once A stops, B's lock lifts; B then quits cleanly.
 */
async function desktopSingleOwner(session, signal) {
  await desktopFixture(session, signal)
  const chat = await desktopChat(session, signal)
  const before = await ensureOff(session, signal)
  const other = await folderChatOf(session, signal, 'hello other desktop chat')
  mark(session, 'second instance starting')
  const second = await startSecondInstance(session, signal)
  mark(session, 'second instance ready')
  const theirs = await folderChatOf(second, signal, 'hello second instance')
  mark(session, 'second instance chat started')
  await enableControl(session, signal, { chat, via: 'ipc' })
  mark(session, 'control on in instance A')
  const refusals = await singleOwnerRefusals(session, signal, { other, second, theirs })
  await until(session, signal, lockNoteShown, DESKTOP_LOCK_NOTE)
  await until(second, signal, lockNoteShown, DESKTOP_LOCK_ELSEWHERE_NOTE)
  const screenshots = [...await captureBothSizes(session, signal, 'e2e-desktop-single-owner-a'), ...await captureBothSizes(second, signal, 'e2e-desktop-single-owner-b')]
  const stopped = await ensureOff(session, signal)
  const lifted = await until(second, signal, lockLifted, theirs.folder)
  await until(second, signal, desktopElsewhere, false)
  const quitB = { ...await quit(second, signal), ...await fakeProcessesExited(second, signal) }
  await stopSecondInstance(session)
  return { endedBefore: before, ...refusals, stopped, liftedInB: lifted.code, quitB, screenshots }
}

/** A Skitarii GUI chat of the second fixture folder, from its New chat, with its first turn done. */
async function secondFolderChat(session, signal) {
  if (session.second === null) throw new Error('The second fixture folder is seeded only for polish-untrack and desktop-untrack.')
  const text = 'hello untrack'
  const { path: folder } = await until(session, signal, trackedFolder, SECOND_FOLDER_NAME)
  await until(session, signal, newChatIn, SECOND_FOLDER_NAME)
  await until(session, signal, fill, '.dialog[role="dialog"] textarea', text)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Start')
  const { chat } = await until(session, signal, chatRecord, folder, { firstPrompt: text })
  await until(session, signal, turnDone, folder, chat.id, { text })
  return { id: chat.id, folder, sessionId: chat.sessionId }
}

/**
 * Desktop 9: control on a chat of the second fixture folder; Stop tracking that folder (its dialog's button, clicked
 * by the kill watch at its time 0 as a person's click) ends control with `untrack` within the kill bounds after main's
 * decision, with the times from the click reported, and the folder is gone.
 */
async function desktopUntrack(session, signal) {
  await desktopFixture(session, signal)
  await ensureOff(session, signal)
  const chat = await secondFolderChat(session, signal)
  await enableControl(session, signal, { chat, via: 'ipc' })
  const overlays = await overlayHwnds(session, signal)
  const menu = `Actions for ${SECOND_FOLDER_NAME}`
  await until(session, signal, clickSelector, `button[aria-label="${menu}"]`)
  await until(session, signal, clickMenuItem, menu, 'Stop tracking folder')
  const click = await clickTarget(session, signal, { scope: '.dialog[role="dialog"] .dialog-actions' }, 'Stop tracking')
  const clock = await pageToHelperClock(session)
  const { watch, armed } = await startKillWatch(session, signal, { overlays, click })
  const since = Math.floor(armed.startedAt)
  const pageAtMs = await clickReachedPage(session, signal, armed, clock)
  const measured = await measuredEnd(session, signal, { reason: 'untrack', since, watch, overlays, triggerAtMs: pageAtMs, clicked: true, context: clickWay(armed, clock) })
  const after = await afterEnd(session, signal, since)
  const gone = await until(session, signal, folderGone, SECOND_FOLDER_NAME)
  return { chat: chat.id, ...measured, ...after, folders: gone.names, screenshot: await capture(session, 'e2e-desktop-untrack.png', WINDOW) }
}

/**
 * Desktop 10: quitting the app with control on, asked once the kill watch is armed, ends it with `quit` (main's end
 * record, pushed before the windows close) within the kill bounds after main's decision, inside the 5 s quit bound;
 * the times from the ask are reported. The hook helper, the probe and every fake exit with it.
 */
async function desktopQuit(session, signal) {
  await desktopFixture(session, signal)
  const chat = await desktopChat(session, signal)
  await enableControl(session, signal, { chat, via: 'ipc' })
  const { hooks, probes } = session.desktop.owner
  const appPid = session.child.pid
  const overlays = await overlayHwnds(session, signal)
  const { watch, armed } = await startKillWatch(session, signal, { overlays, extra: [...hooks, ...probes, appPid], watchMs: QUIT_BOUND_MS + 1_000 })
  const since = Math.floor(armed.startedAt)
  signal.addEventListener('abort', () => forceKill(session.child), { once: true })
  const askedAt = Date.now()
  const askedAtMs = onWatchClock(armed, preciseNowMs())
  mark(session, 'quit asked')
  await tellApp(session, 'quit')
  const { code } = await session.exited
  const quitMs = Date.now() - askedAt
  mark(session, 'app exited')
  closeSocket(session)
  if (code !== 0 || quitMs > QUIT_BOUND_MS) throw new Error(`The app quit with code ${code} after ${quitMs} ms (bound ${QUIT_BOUND_MS} ms).`)
  const measured = await measuredEnd(session, signal, { reason: 'quit', since, watch, overlays, triggerAtMs: askedAtMs })
  const exits = (await watch).exits
  const helpers = Object.fromEntries([...hooks, ...probes, appPid].map((pid) => [pid, exits[String(pid)] ?? null]))
  if (Object.values(helpers).includes(null)) throw new Error(`A helper or the app outlived the quit: ${JSON.stringify(helpers)}`)
  session.desktop.owner = null
  return { exitCode: code, quitMs, ...measured, helperExitsMs: helpers, ...await fakeProcessesExited(session, signal) }
}

/**
 * Desktop 11: relaunched after control was on, the chat comes back Off: the header's toggle, no overlay window, and its
 * next launch (a message sent) runs with the default `--config` overlay, computer use off.
 */
async function desktopRestartOff(session, signal) {
  const chat = session.desktop.chat
  if (chat === null) throw new Error('desktop-restart-off needs the desktop chat of an earlier step.')
  const relaunchedAt = Date.now()
  const ready = await appReady(session, signal)
  await lockCheckFree(session, signal)
  await page(session, installDesktopRecorder)
  await until(session, signal, showChat, chat.id, DESKTOP_CHAT_TITLE)
  await until(session, signal, desktopHeaderShows, chat.id, 'off')
  const text = 'after restart'
  await until(session, signal, composeAndSend, chat.id, text)
  await until(session, signal, turnDone, chat.folder, chat.id, { text })
  const launches = fakeAgentLog(readLog(session)).filter((entry) => entry.mode === 'omp' && entry.at >= relaunchedAt && entry.argv.some((arg) => arg.includes(chat.id)))
  if (launches.length !== 1) throw new Error(`Expected one launch of the chat after the relaunch: ${JSON.stringify(launches.map((entry) => entry.pid))}`)
  const config = launches[0].argv[launches[0].argv.indexOf('--config') + 1]
  if (computerEnabled(readFileSync(config, 'utf8'))) throw new Error(`The relaunched chat's --config overlay ${config} turns computer use on.`)
  await windowsWhere(session, signal, (list) => ({ ok: overlayRows(list, session.child.pid).length === 0 }))
  const phase = await until(session, signal, desktopPhase, chat.folder, chat.id, 'off')
  const header = await until(session, signal, desktopHeaderShows, chat.id, 'off')
  return { headerVersion: ready.headerVersion, launch: launches[0].pid, computerUse: false, phase: phase.phase, header: { off: header.off, badge: header.badge }, screenshots: await captureBothSizes(session, signal, 'e2e-desktop-restart-off') }
}

/**
 * Desktop 12: `taskkill /F` of DM main (this run's instance only), asked once the kill watch is armed, with control
 * on: within 1 s of main's exit every overlay window is gone and no OMP pid (the controlling tree and every fake), hook
 * helper or probe runs. A failed step ends the processes of its own list the watch did not see exit, so none outlives
 * the run.
 */
async function desktopCrash(session, signal) {
  await desktopFixture(session, signal)
  const chat = await desktopChat(session, signal)
  await enableControl(session, signal, { chat, via: 'ipc' })
  const { hooks, probes, tree } = session.desktop.owner
  const appPid = session.child.pid
  const overlays = await overlayHwnds(session, signal)
  const fakes = (session.agentLaunches?.pids ?? ((run) => fakeAgentPids(readLog(run))))(session).filter((pid) => isAlive(pid))
  const pids = [...new Set([...tree, ...fakes, ...hooks, ...probes])]
  let watched = null
  try {
    const { watch, armed } = await startKillWatch(session, signal, { overlays, extra: [...fakes, ...hooks, ...probes, appPid] })
    forceKilled.add(session.child)
    closeSocket(session)
    mark(session, 'taskkill /F of DM main')
    const killAtMs = onWatchClock(armed, preciseNowMs())
    const killed = spawnSync('taskkill.exe', ['/PID', String(appPid), '/F'], { windowsHide: true, encoding: 'utf8' })
    if (killed.status !== 0) throw new Error(`taskkill /F failed: ${killed.stdout}${killed.stderr}`)
    await session.exited
    watched = await watch
    const timings = crashTimings(watched, { appPid, overlays, pids, killAtMs })
    const misses = crashMisses(timings)
    if (misses.length > 0) throw new Error(`${misses.join('; ')}: ${JSON.stringify(timings)}`)
    const listed = await desktopProbe(session, 'windows.ps1', ['-Pids', String(appPid)], signal)
    if ((listed.windows ?? []).length > 0) throw new Error(`Windows of the killed app are still listed: ${JSON.stringify(listed.windows)}`)
    session.desktop.owner = null
    return { appPid, ...timings, alive: pids.filter((pid) => isAlive(pid)) }
  } catch (error) {
    const ended = crashSurvivors(pids, watched).map((pid) => ({ pid, ...endProcess(pid) }))
    throw new Error(`${messageOf(error)} (ended this step's surviving processes: ${JSON.stringify(ended)})`)
  }
}

/** The step's processes the kill watch did not see exit (all of them without its answer) that still run. */
export function crashSurvivors(pids, watched, alive = isAlive) {
  return pids.filter((pid) => !Number.isFinite(watched?.exits?.[String(pid)]) && alive(pid))
}

/** `taskkill /F` of one pid (never its tree: the step's list names each process it started). */
function endProcess(pid) {
  const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/F'], { windowsHide: true, encoding: 'utf8' })
  return { status: result.status }
}

// Antigravity (DM-1413): the built app on the fake agy and the fake Skitarii, both connected and signed in.

const ANTIGRAVITY_KICKOFF = 'hello antigravity'
/** The `turn_text` golden's reply, which every Antigravity turn without a scenario gives. */
const ANTIGRAVITY_REPLY = 'Seven is the fourth prime number and the smallest number of sides of a regular polygon that cannot be constructed with a compass and straightedge.'

/** The ACP frames the fake agy received (`FAKE_AGENT_CONTROL_LOG`, which the fake Skitarii also writes its controls to), in order. */
function acpEntries(controlText) {
  return codexControls(controlText).filter((entry) => entry.frame !== undefined)
}

/** The app's `method` requests or notifications to the fake agy, in order: `{pid, at, params}`. */
export function acpFrames(controlText, method) {
  return acpEntries(controlText).filter((entry) => entry.frame.method === method).map(({ pid, at, frame }) => ({ pid, at, params: frame.params }))
}

/** The app's answers to the fake agy's own requests (permissions, questions), in order: `{pid, id, result}`. */
export function acpAnswers(controlText) {
  return acpEntries(controlText).filter((entry) => entry.frame.method === undefined && entry.frame.result !== undefined)
    .map(({ pid, frame }) => ({ pid, id: frame.id, result: frame.result }))
}

/** The fake agy's launches by mode (`acp` for the GUI, `tui` for the terminal), in launch order, from a `FAKE_AGENT_LOG`. */
export function antigravityLaunches(logText) {
  const launches = fakeAgentLog(logText).filter((entry) => entry.persona === 'antigravity')
    .map(({ mode, pid, at, argv, grantHash }) => ({ mode, pid, at, argv, grantHash }))
  return { gui: launches.filter((entry) => entry.mode === 'acp'), terminal: launches.filter((entry) => entry.mode === 'tui') }
}

function antigravityChatOf(session) {
  if (session.chat === null) throw new Error('This phase drives the chat antigravity-chat opens.')
  return session.chat
}

/** A New chat of the fixture folder on the fake agy (the folder's default), its first turn ended; `session.chat` from then on. */
async function openAntigravityChat(session, signal, prompt = ANTIGRAVITY_KICKOFF) {
  const opened = await openFolderChat(session, signal, prompt)
  // agy names its session only once `session/new` answered, so the record is read after the first turn.
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { id: opened.id })
  if (chat.agent !== 'antigravity') throw new Error(`The new chat runs ${chat.agent}, not antigravity.`)
  const shown = await until(session, signal, guiShows, chat.id, prompt, ANTIGRAVITY_REPLY)
  // The fake names the chat through the bridge beside its first turn, as agy would; a switch before that would cut it off.
  await until(session, signal, chatNamed, session.folderPath, chat.id, FAKE_CHAT_TITLE)
  session.chat = { chatId: chat.id, sessionId: chat.sessionId }
  return { chat, messages: shown.messages }
}

/** Antigravity chat 1: a New chat streams the fake's reply on one `agy acp` process, whose one `session/new` named the chat's session. */
async function antigravityText(session, signal) {
  const from = await page(session, (h) => h.events.length)
  const { chat, messages } = await openAntigravityChat(session, signal)
  const streamed = await until(session, signal, streamedReply, chat.id, from)
  const prompts = acpFrames(readControls(session), 'session/prompt')
  const serving = antigravityLaunches(readLog(session)).gui.filter((launch) => launch.pid === prompts[0]?.pid)
  if (prompts.length !== 1 || prompts[0].params.sessionId !== chat.sessionId) throw new Error(`Expected one prompt on ${chat.sessionId}: ${JSON.stringify(prompts)}`)
  if (serving.length !== 1 || JSON.stringify(serving[0].argv) !== '["acp"]' || !isAlive(serving[0].pid)) throw new Error(`The chat runs on ${JSON.stringify(serving)}, not one live agy acp.`)
  return { chat, launch: serving[0], streamed, messages, screenshot: await capture(session, 'e2e-antigravity-chat-text.png', WINDOW) }
}

/** The chat's mode chip: what it reads and whether a switch is under way. */
function modeChip(h, chatId, label) {
  const chip = h.chatSection(chatId)?.querySelector('.mode-chip button.mode-chip-button') ?? null
  const shown = chip?.querySelector('.model-picker-label')?.textContent ?? null
  return { ok: shown === label && chip.getAttribute('aria-busy') !== 'true', label: shown, error: h.chatSection(chatId)?.querySelector('.mode-chip-error')?.textContent ?? null }
}

/** Picks `label` in the chat's mode menu, opening the menu first; ok with the modes it lists once clicked. */
function pickMode(h, chatId, label) {
  const chip = h.chatSection(chatId)?.querySelector('.mode-chip')
  const items = [...(chip?.querySelectorAll('[role="menu"] [data-mode-item]') ?? [])]
  if (items.length === 0) {
    chip?.querySelector('button.mode-chip-button[aria-expanded="false"]')?.click()
    return { ok: false, chip: !!chip, menu: false }
  }
  const name = (item) => item.querySelector('.model-picker-name')?.textContent
  items.find((item) => name(item) === label)?.click()
  return { ok: items.some((item) => name(item) === label), modes: items.map(name) }
}

/** Antigravity chat 2: the mode chip reads Auto; Ask sends `session/set_mode default`, and the next command docks an approval that Allow runs. */
async function antigravityApproval(session, signal) {
  const { chatId, sessionId } = antigravityChatOf(session)
  await until(session, signal, modeChip, chatId, 'Auto')
  const { modes } = await until(session, signal, pickMode, chatId, 'Ask')
  await until(session, signal, modeChip, chatId, 'Ask')
  // The chip reads the mode asked for before agy answers, so the switch is done once the fake logged it.
  const switched = await waitFor(() => acpFrames(readControls(session), 'session/set_mode').find((frame) => frame.params.modeId === 'default'), signal)
  if (switched.params.sessionId !== sessionId) throw new Error(`Ask sent ${JSON.stringify(switched)}.`)
  const text = '[approval_allow]'
  await until(session, signal, composeAndSend, chatId, text)
  const prompt = await until(session, signal, dockedPrompt, chatId, 'Allow')
  const card = await capture(session, 'e2e-antigravity-chat-approval.png', WINDOW)
  await until(session, signal, clickButton, 'section.agent-chat section.agent-prompt', 'Allow')
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const turn = await until(session, signal, turnTools, session.folderPath, chatId, text)
  const answers = acpAnswers(readControls(session))
  if (JSON.stringify(answers.map((answer) => answer.result)) !== '[{"outcome":{"outcome":"selected","optionId":"allow"}}]') throw new Error(`Allow sent ${JSON.stringify(answers)}.`)
  if (turn.tools.length !== 1 || turn.tools[0].name !== 'shell' || turn.tools[0].status !== 'completed' || turn.reply !== 'Created [approved.txt](file:///C:/scratch/repo/approved.txt) containing `yes`.') throw new Error(`The allowed command did not run: ${JSON.stringify(turn)}`)
  return { modes, setMode: switched.params, prompt, answers, turn, screenshots: [card, await capture(session, 'e2e-antigravity-chat-tool.png', WINDOW)] }
}

/** Chooses `label` in the docked form; ok once it is checked and Submit is enabled. */
function chooseAnswer(h, label) {
  const form = document.querySelector('section.agent-chat section.agent-prompt[role="alertdialog"] form.agent-prompt-form')
  const row = [...(form?.querySelectorAll('label') ?? [])].find((entry) => entry.textContent.trim() === label)
  const input = row?.querySelector('input')
  if (input && !input.checked) input.click()
  const submit = h.button(form, 'Submit')
  return { ok: input?.checked === true && submit !== null && !submit.disabled, form: !!form, row: !!row }
}

/** Antigravity chat 3: `[question]` docks agy's form; blue and Submit answer it once, and the turn goes on with the answer. */
async function antigravityQuestion(session, signal) {
  const { chatId } = antigravityChatOf(session)
  const before = acpAnswers(readControls(session)).length
  await until(session, signal, composeAndSend, chatId, '[question]')
  await until(session, signal, chooseAnswer, 'blue')
  const card = await capture(session, 'e2e-antigravity-chat-question.png', WINDOW)
  await until(session, signal, clickButton, 'section.agent-chat section.agent-prompt', 'Submit')
  const turn = await until(session, signal, answeredTurn, session.folderPath, chatId, '[question]')
  const answers = acpAnswers(readControls(session)).slice(before)
  if (JSON.stringify(answers.map((answer) => answer.result)) !== '[{"action":"accept","content":{"q1":"3"}}]') throw new Error(`Submit sent ${JSON.stringify(answers)}.`)
  if (turn.replies.at(-1) !== 'You chose **blue**.') throw new Error(`The answered turn replied ${JSON.stringify(turn.replies)}.`)
  return { answers, turn, screenshot: card }
}

/** Antigravity chat 4: Stop during `[cancel]`, which never ends by itself, sends one `session/cancel` and the turn says it was stopped. */
async function antigravityStop(session, signal) {
  const { chatId, sessionId } = antigravityChatOf(session)
  const from = await page(session, (h) => h.events.length)
  await until(session, signal, composeAndSend, chatId, '[cancel]')
  await until(session, signal, deltaSince, chatId, from)
  const stop = await until(session, signal, clickStop, chatId)
  await until(session, signal, turnDone, session.folderPath, chatId, { text: '[cancel]' })
  const cancels = acpFrames(readControls(session), 'session/cancel')
  if (cancels.length !== 1 || cancels[0].params.sessionId !== sessionId) throw new Error(`Stop sent ${JSON.stringify(cancels)}, not one cancel of ${sessionId}.`)
  const notice = await until(session, signal, noticeShown, chatId, STOPPED_TEXT)
  return { stop, cancels, notices: notice.notices, screenshot: await capture(session, 'e2e-antigravity-chat-stop.png', WINDOW) }
}

/** Clicks the open model menu's item `name`: of the chat's own host, or with `host` of the other host's group. */
function pickMenuModel(h, chatId, name, host = null) {
  const section = h.chatSection(chatId)
  const items = section ? [...section.querySelectorAll('.model-picker [role="menu"] [data-model]')] : []
  const rows = items.map((item) => ({ item, host: item.closest('.model-picker-host')?.getAttribute('aria-label') ?? null, name: item.querySelector('.model-picker-name').textContent }))
  const row = rows.find((entry) => entry.host === host && entry.name === name)
  if (!row || row.item.disabled) return { ok: false, found: !!row, rows: rows.map((entry) => [entry.host, entry.name]) }
  row.item.click()
  return { ok: true }
}

/** Antigravity chat 5: the model chip lists agy's own catalog; another model at High sends its wire id, and the chip reads it. */
async function antigravityChips(session, signal) {
  const { chatId, sessionId } = antigravityChatOf(session)
  const { options } = await until(session, signal, chatCatalog, session.folderPath, chatId)
  const { model } = await until(session, signal, chatModel, session.folderPath, chatId)
  // The first is agy's own default, which the chat already runs.
  const target = options.slice(1).find((option) => option.id !== model && option.efforts.includes('high'))
  if (target === undefined) throw new Error(`The catalog has no other model with a High effort: ${JSON.stringify({ model, options })}`)
  await until(session, signal, openModelMenu, chatId)
  await until(session, signal, pickMenuModel, chatId, target.name)
  await until(session, signal, effortControl, chatId)
  const menu = await capture(session, 'e2e-antigravity-chat-model-menu.png', WINDOW)
  await until(session, signal, pickEffort, chatId, 'High')
  const chip = await chipWhere(session, signal, chatId, (state) => !state.spinning && state.label === `${target.name} · High`)
  const sent = await waitFor(() => acpFrames(readControls(session), 'session/set_model').find((frame) => frame.params.modelId === `${target.id}-high`), signal)
  if (sent.params.sessionId !== sessionId) throw new Error(`The pick sent ${JSON.stringify(sent)}.`)
  return { from: model, chip: chip.label, setModel: sent.params, screenshots: [menu, await capture(session, 'e2e-antigravity-chat.png', WINDOW)] }
}

/** The fake agy's GUI or terminal launches that served the chat: its session is named in argv, or its grant is this chat's. */
function agyGuiPids(session, sessionId) {
  const controls = readControls(session)
  return [...new Set([...acpFrames(controls, 'session/prompt'), ...acpFrames(controls, 'session/resume')].filter((frame) => frame.params.sessionId === sessionId).map((frame) => frame.pid))]
}

/** The native question a terminal start asks while agy has no `darkmechanicus` entry (`bootstrap.ts`, antigravityMcpFor). */
const MCP_DIALOG = 'Give Antigravity chats native tools?'

/** Terminal: the GUI's agy exits, then `agy [flags] --conversation <session>` runs in the pane; `button` answers the native-tools question, null when none may be asked. */
async function antigravityToTerminal(session, signal, button) {
  const { sessionId } = session.chat
  const gui = agyGuiPids(session, sessionId)
  const before = antigravityLaunches(readLog(session)).terminal.length
  const asked = shownDialogs(session).length
  const press = () => until(session, signal, clickButton, 'section.agent-chat header.agent-chat-header', 'Terminal')
  const dialog = button === null ? await press().then(() => null) : await answeringDialog(session, signal, { title: MCP_DIALOG, button }, press)
  const terminal = await waitFor(() => antigravityLaunches(readLog(session)).terminal[before], signal)
  if (gui.length === 0 || gui.some((pid) => isAlive(pid))) throw new Error(`The GUI's agy (${gui.join(', ')}) still runs beside the terminal.`)
  if (JSON.stringify(terminal.argv) !== JSON.stringify(['--mode', 'auto', '--conversation', sessionId])) throw new Error(`The terminal runs agy ${JSON.stringify(terminal.argv)}, not conversation ${sessionId} in auto.`)
  if (button === null && shownDialogs(session).length !== asked) throw new Error(`The terminal start asked again: ${JSON.stringify(shownDialogs(session).at(-1))}`)
  return { dialog, gui, terminal, shown: await terminalShown(session, signal) }
}

/** Antigravity toggle 1: a new chat goes to the terminal on its conversation; the native-tools question is declined. */
async function antigravityToggleTerminal(session, signal) {
  const { chat } = await openAntigravityChat(session, signal, 'hello toggle')
  const moved = await antigravityToTerminal(session, signal, 'Cancel')
  if (moved.dialog.detail.includes('dmg_')) throw new Error('The confirmation shows a grant.')
  session.mcpDeclined = true
  return { chat, ...moved, screenshot: await capture(session, 'e2e-antigravity-terminal-toggle-terminal.png', WINDOW) }
}

/** Antigravity toggle 2: GUI (confirmed) ends the terminal, and a new `agy acp` resumes the same session, where a turn runs. */
async function antigravityToggleBack(session, signal) {
  const { chatId, sessionId } = session.chat
  const terminal = antigravityLaunches(readLog(session)).terminal.at(-1)
  const scope = 'section.terminal-pane .chat-title-row'
  const dialog = await answeringDialog(session, signal, { title: TERMINAL_STOP_TITLE, button: 'Stop terminal and switch' }, () => until(session, signal, clickButton, scope, 'GUI'))
  await until(session, signal, guiResumed, session.folderPath, chatId)
  if (isAlive(terminal.pid)) throw new Error('The agy terminal still runs after the switch to the GUI.')
  const shown = await sendInChat(session, signal, { chatId, text: 'again', reply: ANTIGRAVITY_REPLY })
  const resumes = acpFrames(readControls(session), 'session/resume').filter((frame) => frame.params.sessionId === sessionId)
  const again = acpFrames(readControls(session), 'session/prompt').at(-1)
  if (resumes.length !== 1 || again.params.sessionId !== sessionId || again.pid !== resumes[0].pid) throw new Error(`The GUI did not go on with session ${sessionId}: ${JSON.stringify({ resumes, again })}`)
  const record = await page(session, listedChat, session.folderPath, chatId)
  if (record.sessionId !== sessionId) throw new Error(`The chat's session changed to ${record.sessionId}.`)
  return { dialog, resumed: resumes[0].pid, sessionId, messages: shown.messages, screenshot: await capture(session, 'e2e-antigravity-terminal-toggle.png', WINDOW) }
}

function focusTerminal(_h) {
  const input = document.querySelector('section.terminal-pane .xterm textarea')
  input?.focus()
  return { ok: !!input && document.activeElement === input }
}

function openAgentPage(_h, name) {
  const row = [...document.querySelectorAll('button.agent-row')].find((button) => button.querySelector('.agent-name')?.textContent === name)
  row?.click()
  return { ok: row?.getAttribute('aria-current') === 'true', row: !!row }
}

/** Register on Antigravity's agent page, confirmed: the person's way back after declining the terminal's question. */
async function registerNativeTools(session, signal) {
  await until(session, signal, openAgentPage, 'Antigravity')
  return answeringDialog(session, signal, { title: MCP_DIALOG, button: 'Add the server' }, () => until(session, signal, clickButton, 'body', 'Register'))
}

/**
 * Antigravity terminal tools: Add the server registers the bridge in the fake agy once, and a `dm_call` typed in its
 * terminal answers. The app remembers a decline (`antigravityMcp.ts`), so after antigravity-terminal-toggle declined, the
 * server is added on the agent page and the terminal start asks nothing.
 */
async function antigravityTerminalTools(session, signal) {
  const registered = session.mcpDeclined ? await registerNativeTools(session, signal) : null
  const { chat } = await openAntigravityChat(session, signal, 'hello terminal tools')
  const moved = await antigravityToTerminal(session, signal, registered === null ? 'Add the server' : null)
  const added = fakeAgentLog(readLog(session)).filter((entry) => entry.mode === 'mcp' && entry.argv[1] === 'add')
  const bridge = join(REPO, 'out', 'main', 'chatBridge.js')
  if (added.length !== 1 || !added[0].argv.includes('ELECTRON_RUN_AS_NODE=1') || added[0].argv.at(-1) !== bridge) throw new Error(`Expected one agy mcp add of ${bridge}: ${JSON.stringify(added)}`)
  await until(session, signal, focusTerminal)
  await cdp(session, 'Input.insertText', { text: '[mcp dm_call] {"command":"get_capabilities"}' })
  await pressEnter(session)
  const screen = await waitFor(async () => {
    const terminal = await page(session, terminalScreen, session.folderPath, chat.id)
    session.lastProbe = terminal
    return terminal.ok && /fake-tui dm_call (?:ok|failed)/.test(terminal.screen) && terminal.screen
  }, signal)
  if (!screen.includes('fake-tui dm_call ok')) throw new Error(`The terminal's dm_call failed: ${screen}`)
  return { chat, registered, ...moved, added: added[0].argv, screenshot: await capture(session, 'e2e-antigravity-terminal-tools.png', WINDOW) }
}

/** Every file under `folder`, symbolic links left alone. */
function filesUnder(folder) {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : []))
}

/** Each `dmg_` grant in `texts` (`{name, text}`), by the name of the text that holds it; the grant itself is never repeated. */
export function grantLeaks(texts) {
  return texts.filter(({ text }) => /dmg_[0-9A-Za-z_-]{8,}/.test(text)).map(({ name }) => name)
}

/** The run's logs and records a grant must not be in: both fakes' logs, main's output, the app's logs, chat transcripts and agy's own files. */
function searchedLogs(session) {
  const files = [session.env.FAKE_AGENT_LOG, session.env.FAKE_AGENT_CONTROL_LOG, session.env.FAKE_AGENT_PROMPT_LOG, ...filesUnder(join(session.env.HOME, '.gemini')),
    ...filesUnder(session.env.HOME).filter((file) => file.endsWith('.log')), ...filesUnder(chatsRoot(session)), ...filesUnder(session.userData).filter((file) => file.endsWith('.log'))]
  return [...[...new Set(files)].filter(existsSync).map((file) => ({ name: file, text: readFileSync(file, 'utf8') })),
    { name: 'main stdout', text: session.stdout }, { name: 'main stderr', text: session.stderr }, { name: 'renderer console', text: session.console.join('\n') }]
}

/** Antigravity bridge: `[bridge]` has the fake start the built `chatBridge.js` as agy does and call `dm_call get_capabilities`; no log holds a grant. */
async function antigravityBridge(session, signal) {
  const { chat } = await openAntigravityChat(session, signal, 'hello bridge')
  await until(session, signal, composeAndSend, chat.id, '[bridge]')
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: '[bridge]' })
  const turn = await until(session, signal, turnTools, session.folderPath, chat.id, '[bridge]')
  const [tool] = turn.tools
  if (turn.tools.length !== 1 || tool.name !== 'dm_call' || tool.status !== 'completed' || !tool.resultSummary?.includes('role')) throw new Error(`The bridge's dm_call did not answer: ${JSON.stringify(turn)}`)
  const server = acpFrames(readControls(session), 'session/new').at(-1).params.mcpServers
  if (server.length !== 1 || server[0].args[0] !== join(REPO, 'out', 'main', 'chatBridge.js')) throw new Error(`The session's MCP servers are ${JSON.stringify(server)}.`)
  const launch = antigravityLaunches(readLog(session)).gui.at(-1)
  const grant = grantOf(session, launch.grantHash)
  const texts = searchedLogs(session)
  const leaks = grantLeaks(texts)
  if (leaks.length > 0) throw new Error(`A grant is in ${leaks.join(', ')}.`)
  return { chat, tool, server: server[0], grant: grant.id, searched: texts.map(({ name, text }) => ({ name: name.replace(session.root, '<root>'), bytes: text.length })), screenshot: await capture(session, 'e2e-antigravity-bridge.png', WINDOW) }
}

/** How long antigravity-wait watches that one wake stays the only one: past a second shortened wait. */
const ONE_WAKE_MS = 2 * SHORT_WAIT_MS

/** How much later than the turn's end antigravity-wait may notice it: its poll and one page call. */
const TURN_END_SEEN_MS = 500

/** Throws when a wake came clearly before the wait's `waitMs` were over, `afterMs` after the turn's end was seen. */
export function assertWaited(afterMs, waitMs = SHORT_WAIT_MS) {
  if (afterMs < waitMs - TURN_END_SEEN_MS) throw new Error(`The wake came ${afterMs} ms after the turn, not after the wait's ${waitMs} ms.`)
}

/** Antigravity wait: `wait_for_human` arms at the turn's end; the shortened clock sends one wake naming the question, and no second one. */
async function antigravityWait(session, signal) {
  const { chat } = await openAntigravityChat(session, signal, 'hello wait')
  const text = '[mcp wait_for_human] {"question":"Ship it?","why":"The release needs a yes."}'
  await until(session, signal, composeAndSend, chat.id, text)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text })
  const endedAt = Date.now()
  const declared = await until(session, signal, turnTools, session.folderPath, chat.id, text)
  if (declared.tools[0]?.status !== 'completed') throw new Error(`wait_for_human failed: ${JSON.stringify(declared)}`)
  const wakes = () => acpFrames(readControls(session), 'session/prompt').filter((frame) => frame.params.prompt[0].text.startsWith('Dark Mechanicus: this conversation has an unanswered human request'))
  const wake = await waitFor(() => wakes()[0], signal)
  const wakeAfterMs = wake.at - endedAt
  assertWaited(wakeAfterMs)
  await delay(ONE_WAKE_MS, undefined, { signal })
  const sent = wakes()
  if (sent.length !== 1 || !wake.params.prompt[0].text.includes('Ship it?') || wake.params.sessionId !== chat.sessionId) throw new Error(`Expected one wake naming the question: ${JSON.stringify(sent)}`)
  return { chat, declared, shortenedMs: SHORT_WAIT_MS, wakeAfterMs, wakes: sent.length, wake: wake.params.prompt[0].text, screenshot: await capture(session, 'e2e-antigravity-wait.png', WINDOW) }
}

/** Opens the chat's model menu and moves it to `host`'s model `name` (at `effort` when given), then waits for the move's notice. */
async function moveChat(session, signal, { chatId, host, agent, name, shot }) {
  const before = (await page(session, noticeStarts, chatId, `Moved to ${host}`, 0)).count
  await until(session, signal, openModelMenu, chatId)
  await until(session, signal, pickMenuModel, chatId, name, host)
  const effort = await until(session, signal, effortControl, chatId)
  const menu = await capture(session, shot, WINDOW)
  await until(session, signal, pickEffort, chatId, 'High')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { id: chatId, agent })
  const notice = await until(session, signal, noticeStarts, chatId, `Moved to ${host}`, before)
  return { chat, effort: effort.label, notice: notice.notice, menu }
}

/** The chat's newest notice that starts with `start`, once it shows more than `before` of them. */
function noticeStarts(h, chatId, start, before) {
  const notices = [...(h.chatSection(chatId)?.querySelectorAll('.chat-transcript li.chat-notice') ?? [])].map((notice) => notice.textContent.trim())
  const matching = notices.filter((entry) => entry.startsWith(start))
  return { ok: matching.length > before, count: matching.length, notice: matching.at(-1), notices }
}

const handoffsIn = (text) => text.split('Handoff from ').length - 1

/** Sends `text`, and answers the prompt the fake agy received for it. */
async function sendToAgy(session, signal, chatId, text) {
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const frame = acpFrames(readControls(session), 'session/prompt').at(-1)
  return { pid: frame.pid, sessionId: frame.params.sessionId, text: frame.params.prompt[0].text }
}

/** Every prompt the fake Skitarii received (FAKE_AGENT_PROMPT_LOG), in order: `{pid, at, text}`. */
function skitariiPrompts(session) {
  const file = session.env.FAKE_AGENT_PROMPT_LOG
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}

/** Sends `text`, and answers the prompt the fake Skitarii received for it. */
async function sendToSkitarii(session, signal, chatId, text) {
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  return skitariiPrompts(session).at(-1).text
}

/** Throws unless `received` starts with exactly one handoff from `from` that holds every `has` and none of `lacks`, then the message. */
export function assertHandoff(received, { from, has, lacks, message }) {
  const problems = [
    handoffsIn(received) !== 1 && `${handoffsIn(received)} handoffs`, !received.startsWith(`Handoff from ${from}.`) && `no handoff from ${from} first`,
    ...has.map((text) => !received.includes(text) && `it lacks "${text}"`), ...lacks.map((text) => received.includes(text) && `it repeats "${text}"`),
    !received.endsWith(message) && 'the message is not last'
  ].filter(Boolean)
  if (problems.length > 0) throw new Error(`The handoff is wrong (${problems.join('; ')}): ${received}`)
  return received
}

/** Throws unless the host received the message `sent` alone: a handoff goes only with the first message after a move. */
function assertAlone(received, sent) {
  if (received !== sent) throw new Error(`The message after the handoff carries more than itself: ${received}`)
  return received
}

/** Antigravity transfer 1: a Skitarii chat moves to Gemini Carbon from the one dropdown; its next message alone carries the handoff. */
async function antigravityTransferOut(session, signal) {
  await until(session, signal, folderDefault, session.folderPath, 'omp')
  const opened = await openFolderChat(session, signal, 'alpha words')
  await until(session, signal, folderDefault, session.folderPath, 'antigravity')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { id: opened.id })
  if (chat.agent !== 'omp') throw new Error(`The chat starts on ${chat.agent}, not omp.`)
  const moved = await moveChat(session, signal, { chatId: chat.id, host: 'Antigravity', agent: 'antigravity', name: 'Gemini Carbon', shot: 'e2e-antigravity-transfer-menu.png' })
  const first = await sendToAgy(session, signal, chat.id, 'bravo words')
  assertHandoff(first.text, { from: 'Skitarii', has: ['User: alpha words'], lacks: [], message: 'bravo words' })
  const second = await sendToAgy(session, signal, chat.id, 'charlie words')
  assertAlone(second.text, 'charlie words')
  session.transfer = { chatId: chat.id, omp: chat.sessionId, agy: first.sessionId }
  return { chat, moved, first, second, screenshot: await capture(session, 'e2e-antigravity-transfer-out.png', WINDOW) }
}

/** Antigravity transfer 2: back on Skitarii, `--resume` of its kept session; the handoff holds only what it had not seen. */
async function antigravityTransferBack(session, signal) {
  const { chatId, omp } = session.transfer
  const { options } = await page(session, otherModels, session.folderPath, chatId)
  const target = options.find((option) => option.efforts.includes('high'))
  const moved = await moveChat(session, signal, { chatId, host: 'Skitarii', agent: 'omp', name: target.name.replace(/^(?:Claude|Codex) /, ''), shot: 'e2e-antigravity-transfer-back-menu.png' })
  if (moved.chat.sessionId !== omp) throw new Error(`Skitarii went on with session ${moved.chat.sessionId}, not its kept ${omp}.`)
  const resumed = chatLaunches(readLog(session), omp).filter((launch) => launch.flag === '--resume')
  if (resumed.length !== 1) throw new Error(`Expected one --resume ${omp}: ${JSON.stringify(resumed)}`)
  const received = await sendToSkitarii(session, signal, chatId, 'delta words')
  assertHandoff(received, { from: 'Antigravity', has: ['User: bravo words', 'User: charlie words'], lacks: ['alpha words'], message: 'delta words' })
  const second = assertAlone(await sendToSkitarii(session, signal, chatId, 'foxtrot words'), 'foxtrot words')
  return { moved, resumed: resumed[0], received, second, screenshot: await capture(session, 'e2e-antigravity-transfer-back.png', WINDOW) }
}

/** Antigravity transfer 3: once more to Antigravity: `session/resume` of its kept session, with the delta since. */
async function antigravityTransferAgain(session, signal) {
  const { chatId, agy } = session.transfer
  const moved = await moveChat(session, signal, { chatId, host: 'Antigravity', agent: 'antigravity', name: 'Gemini Carbon', shot: 'e2e-antigravity-transfer-again-menu.png' })
  const resumes = acpFrames(readControls(session), 'session/resume').filter((frame) => frame.params.sessionId === agy)
  if (resumes.length !== 1 || moved.chat.sessionId !== agy) throw new Error(`Antigravity did not resume ${agy}: ${JSON.stringify({ resumes, session: moved.chat.sessionId })}`)
  const received = await sendToAgy(session, signal, chatId, 'echo words')
  assertHandoff(received.text, { from: 'Skitarii', has: ['delta words', 'foxtrot words'], lacks: ['User: alpha words\nAssistant', 'User: bravo words\nAssistant'], message: 'echo words' })
  const second = await sendToAgy(session, signal, chatId, 'golf words')
  assertAlone(second.text, 'golf words')
  return { moved, resumed: resumes[0].pid, received, second, screenshot: await capture(session, 'e2e-antigravity-transfer.png', WINDOW) }
}

/** The open model menu's group of the other host `host`, scrolled into view: ok once all its models can be picked (`allowed`), or none can and the reason shows. */
function otherHostGroup(h, chatId, host, allowed) {
  const group = h.chatSection(chatId)?.querySelector(`.model-picker [role="menu"] .model-picker-host[aria-label="${host}"]`)
  if (!group) return { ok: false, group: false }
  group.querySelector('.model-picker-host-heading').scrollIntoView({ block: 'center' })
  const rows = [...group.querySelectorAll('[data-model]')]
  const enabled = rows.filter((row) => !row.disabled).length
  const reason = group.querySelector('.model-picker-refusal')?.textContent ?? null
  return { ok: rows.length > 0 && (allowed ? enabled === rows.length && reason === null : enabled === 0 && reason !== null), rows: rows.length, enabled, reason }
}

function closeModelMenu(h, chatId) {
  h.chatSection(chatId)?.querySelector('.model-picker button.model-picker-chip[aria-expanded="true"]')?.click()
  return { ok: !h.chatSection(chatId)?.querySelector('.model-picker [role="menu"]') }
}

/** Antigravity transfer 4: while a turn runs the other host's models are disabled with the reason; once it is stopped the open menu offers them again. */
async function antigravityTransferBusy(session, signal) {
  const { chatId } = session.transfer
  const text = 'Hold the move. [cancel]'
  const from = await page(session, (h) => h.events.length)
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, deltaSince, chatId, from)
  await until(session, signal, openModelMenu, chatId)
  const refused = await until(session, signal, otherHostGroup, chatId, 'Skitarii', false)
  const menu = await capture(session, 'e2e-antigravity-transfer-busy-menu.png', WINDOW)
  await until(session, signal, clickStop, chatId)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const offered = await until(session, signal, otherHostGroup, chatId, 'Skitarii', true)
  await until(session, signal, closeModelMenu, chatId)
  return { refused, offered, menu }
}

/** The other host's models in the chat's catalog. */
async function otherModels(_h, folder, chatId) {
  const result = await window.dm.agentChat.models({ folder, chatId })
  return { ok: result.ok && result.data.other !== undefined, options: result.data?.other?.options.map(({ id, name, efforts }) => ({ id, name, efforts })) ?? [] }
}

/** The body the Antigravity Magos mails the Lexmechanic in antigravity-mail. */
const AGY_MAIL_BODY = 'Antigravity coordination mail for the planner.'

/** Sends `[mcp <tool>] <args>` in an Antigravity or Skitarii chat; the tool's answer as the fake replied it, or a throw when it failed. */
async function callTool(session, signal, chatId, [tool, args]) {
  const text = `[mcp ${tool}] ${JSON.stringify(args)}`
  await until(session, signal, composeAndSend, chatId, text)
  await until(session, signal, turnDone, session.folderPath, chatId, { text })
  const { reply } = await until(session, signal, turnItems, session.folderPath, chatId, text)
  if (!reply?.startsWith(`${tool} ok: `)) throw new Error(`${tool} failed: ${reply}`)
  return reply.slice(`${tool} ok: `.length)
}

/**
 * Starts the seeded epic's run from its dialog on the folder's default agent; the Magos's chat, its tab selected. An epic
 * has one active run, so a later step of the same app run goes on with the Magos an earlier one started.
 */
async function startEpicMagos(session, signal) {
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  if (session.epicMagos !== undefined) {
    await selectTab(session, signal, session.epicMagos.id, 'Magos')
    await until(session, signal, turnDone, session.folderPath, session.epicMagos.id, { text: '', prefix: true })
    return session.epicMagos
  }
  await until(session, signal, startRunDialog)
  await until(session, signal, clickButton, '.dialog[role="dialog"] .dialog-actions', 'Run with agent')
  const { chat } = await until(session, signal, chatRecord, session.folderPath, { role: 'orchestrator', epicId: session.epicId })
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await tabsWhere(session, signal, (strip) => tabOf(strip, chat.id)?.selected)
  if (chat.agent !== 'antigravity' || chat.surface !== 'gui') throw new Error(`The Magos is ${chat.agent} on ${chat.surface}, not antigravity on gui.`)
  await until(session, signal, turnDone, session.folderPath, chat.id, { text: '', prefix: true })
  session.epicMagos = chat
  return chat
}

/** The chat's mailbox as the app counts it: what its host transcript proves delivered, and what is still pending. */
async function mailDelivery(_h, folder, chatId, delivered) {
  const result = await window.dm.chats.mail.state({ folder, chatId })
  if (!result.ok) return { ok: false, error: result.error.message }
  const { delivery } = result.data
  return { ok: delivery.deliveredCount === delivered && delivery.pendingCount === 1 - delivered, delivery }
}

/** How often `body` reached each end: prompts the fake agy received and inputs its session recorded, and inbox deliveries in the Skitarii session. */
function mailArrivals(session, { magos, lex, toMagos, toLex }) {
  const transcript = join(session.env.HOME, '.gemini', 'antigravity-cli', 'brain', magos.sessionId, '.system_generated', 'logs', 'transcript_full.jsonl')
  const rows = (file, body) => readFileSync(file, 'utf8').split('\n').filter((line) => line.includes(body)).length
  const sessions = join(session.userData, 'agents', 'omp', lex.id, 'sessions')
  return {
    agyPrompts: acpFrames(readControls(session), 'session/prompt').filter((frame) => frame.params.prompt[0].text.includes(toMagos)).length,
    agyRecorded: rows(transcript, toMagos),
    skitariiDelivered: readdirSync(sessions).flatMap((name) => readFileSync(join(sessions, name), 'utf8').split('\n')).filter((line) => line.includes('"customType":"dm-inbox-delivery"') && line.includes(toLex)).length
  }
}

const sameCounts = (seen, expected) => Object.entries(expected).every(([key, count]) => seen[key] === count)

/** Antigravity mail 1: an Antigravity Magos and a Skitarii Lexmechanic of one epic mail each other; neither session has recorded its message yet. */
async function antigravityMailSend(session, signal) {
  await until(session, signal, folderDefault, session.folderPath, 'antigravity')
  const magos = await startEpicMagos(session, signal)
  await until(session, signal, clickSelector, 'section.eap .ats button.ats-new')
  await until(session, signal, pickLexmechanic)
  const { chat: lex } = await until(session, signal, chatRecord, session.folderPath, { role: 'planner', epicId: session.epicId })
  if (lex.agent !== 'omp') throw new Error(`The Lexmechanic runs ${lex.agent}, not omp.`)
  await tabsWhere(session, signal, (strip) => tabOf(strip, lex.id)?.selected)
  const mailed = await sendMail(session, signal, lex.id, 'orchestrator')
  const toMagos = coordMailBody('orchestrator')
  await waitFor(() => mailArrivals(session, { magos, lex, toMagos, toLex: AGY_MAIL_BODY }).agyPrompts > 0, signal)
  await selectTab(session, signal, magos.id, 'Magos')
  const peers = await callTool(session, signal, magos.id, ['dm_agent_peers', { epicId: session.epicId, role: 'planner' }])
  const [to] = peers.match(/me_[a-z0-9]+/) ?? []
  if (to === undefined) throw new Error(`dm_agent_peers lists no planner: ${peers}`)
  await callTool(session, signal, magos.id, ['dm_message_send', { to, body: AGY_MAIL_BODY, clientMessageId: 'e2e-antigravity-mail' }])
  session.mail = { magos, lex, toMagos, toLex: AGY_MAIL_BODY }
  const arrivals = mailArrivals(session, session.mail)
  if (!sameCounts(arrivals, { agyPrompts: 1, agyRecorded: 0, skitariiDelivered: 0 })) throw new Error(`A receipt came before the restart: ${JSON.stringify(arrivals)}`)
  const pending = [await until(session, signal, mailDelivery, session.folderPath, magos.id, 0), await until(session, signal, mailDelivery, session.folderPath, lex.id, 0)]
  return { magos, lex, mailed, to, arrivals, pending: pending.map(({ delivery }) => delivery), screenshot: await capture(session, 'e2e-antigravity-mail-sent.png', WINDOW) }
}

/** Antigravity mail 2: the app quits with both messages sent and no receipt read; `antigravity-mail relaunch` starts it on the same profile. */
async function antigravityMailQuit(session, signal) {
  const exited = await quit(session, signal)
  return { ...exited, ...await fakeProcessesExited(session, signal) }
}

/** How long antigravity-mail watches that nothing is sent again: past two mail sweeps (`agentMailDesktop.ts`, 2 s). */
const NO_RESEND_MS = 5_000

/** Antigravity mail 3: after the restart each message is proven delivered, once, and no later sweep sends it again; both cards show. */
async function antigravityMailOnce(session, signal) {
  const { magos, lex, toMagos, toLex } = session.mail
  const delivered = [await until(session, signal, mailDelivery, session.folderPath, magos.id, 1), await until(session, signal, mailDelivery, session.folderPath, lex.id, 1)]
  await delay(NO_RESEND_MS, undefined, { signal })
  const arrivals = mailArrivals(session, session.mail)
  if (!sameCounts(arrivals, { agyPrompts: 1, agyRecorded: 1, skitariiDelivered: 1 })) throw new Error(`The restart lost or repeated a message: ${JSON.stringify(arrivals)}`)
  await until(session, signal, openEpic, EPIC_TITLE)
  await until(session, signal, agentToggle)
  await selectTab(session, signal, lex.id, 'Lexmechanic')
  const lexCard = await until(session, signal, mailCard, 'Lexmechanic', 'received', toLex)
  const lexShot = await capture(session, 'e2e-antigravity-mail-lexmechanic.png', WINDOW)
  await selectTab(session, signal, magos.id, 'Magos')
  const magosCard = await until(session, signal, mailCard, 'Magos', 'received', toMagos)
  await until(session, signal, turnDone, session.folderPath, magos.id, { text: '', prefix: true })
  if (lexCard.cards !== 1 || magosCard.cards !== 1) throw new Error(`Expected one received card each: ${JSON.stringify({ lexCard, magosCard })}`)
  return { delivered: delivered.map(({ delivery }) => delivery), arrivals, watchedMs: NO_RESEND_MS, lexCard, magosCard, screenshots: [lexShot, await capture(session, 'e2e-antigravity-mail.png', WINDOW)] }
}

/** Opens the chat's agents rail from its header, and its tree's closed groups (a finished agent's). */
function openRail(h, chatId) {
  const section = h.chatSection(chatId)
  section?.querySelector('button.agent-chat-agents[aria-pressed="false"]')?.click()
  const closed = [...(section?.querySelectorAll('.agent-chat-rail li[role="treeitem"][aria-expanded="false"] > .at-row > .at-chevron') ?? [])]
  for (const chevron of closed) chevron.click()
  return { ok: !!section?.querySelector('.agent-chat-rail li[role="treeitem"]') && closed.length === 0 }
}

/** The one tree row on `host` in the chat's open rail: a summoned agent; with `open`, clicks it. */
function childRow(h, chatId, host, open) {
  const rows = [...(h.chatSection(chatId)?.querySelectorAll('.agent-chat-rail li[role="treeitem"]') ?? [])]
  const found = rows.filter((item) => item.querySelector(':scope > .at-row .at-host')?.textContent === host)
  if (found.length !== 1) return { ok: false, rows: rows.map((item) => item.getAttribute('aria-label')) }
  const [item] = found
  const status = item.querySelector(':scope > .at-row .at-status').getAttribute('aria-label')
  if (open) item.querySelector(':scope > .at-row').click()
  return { ok: true, name: item.getAttribute('aria-label'), level: item.getAttribute('aria-level'), host, status }
}

/** The summoned agent's tree node in its parent's rail, opened first; with `open`, its click opens the agent's chat. */
async function childNode(session, signal, chatId, { host, open }) {
  await until(session, signal, openRail, chatId)
  return until(session, signal, childRow, chatId, host, open)
}

/** The summoned agent's own chat, open in its parent's pane: its bar and the bubble `reply`. */
function childOpen(h, childId, host, reply) {
  const section = h.chatSection(childId)
  const bar = section?.closest('.agent-chat-child')?.querySelector('.agent-chat-child-bar')
  if (!bar) return { ok: false, section: !!section }
  const messages = h.messages(section)
  const on = bar.querySelector('.chat-chip')?.textContent
  return { ok: on === host && messages.some((message) => message.who !== 'You' && message.text === reply), on, back: bar.querySelector('button').textContent, label: section.getAttribute('aria-label'), messages }
}

/**
 * The pid of the summoned agent's one live process: an OMP launch names the chat, agy's is the one that got its prompt,
 * which no other chat of the run sends. `summon_agent` may answer before that prompt arrived, so it is waited for.
 */
async function childPid(session, signal, child, prompt) {
  const pids = await waitFor(() => {
    const found = child.agent === 'omp' ? coordLaunches(readLog(session), child.id).map((launch) => launch.pid) : promptPids(session, prompt)
    return found.length > 0 && found
  }, signal)
  const live = [...new Set(pids)].filter((pid) => isAlive(pid))
  if (live.length !== 1) throw new Error(`The summoned agent has ${live.length} live processes: ${JSON.stringify(pids)}`)
  return live[0]
}

/** Each direction of antigravity-summon: the parent's and the child's host, the child's prompt, and how its docked prompt is answered. */
const SUMMONS = {
  skitarii: { parent: 'antigravity', child: 'omp', host: 'Skitarii', prompt: '[approval]', answer: async (session, signal, chatId) => {
    await until(session, signal, dockedPrompt, chatId, 'Approve Once')
    return 'Approve Once'
  } },
  antigravity: { parent: 'omp', child: 'antigravity', host: 'Antigravity', prompt: 'Ask which colour. [question]', answer: async (session, signal) => {
    await until(session, signal, chooseAnswer, 'blue')
    return 'Submit'
  } }
}

/** The docked prompt card's heading, which names the summoned agent. */
function promptHeading(_h) {
  const heading = document.querySelector('section.agent-chat section.agent-prompt[role="alertdialog"]')?.getAttribute('aria-label') ?? null
  return { ok: heading !== null, heading }
}

/**
 * Antigravity summon, one direction: the parent's `summon_agent` starts one child chat on the other host; its tree node
 * names that host, its prompt docks in the parent's view under its callsign and is answered there, `wait_agent` reads
 * its reply, and its node opens its own chat.
 */
async function antigravitySummon(session, signal, key) {
  const direction = SUMMONS[key]
  await until(session, signal, folderDefault, session.folderPath, direction.parent)
  const baseline = agentProcesses(session).map(({ pid }) => pid)
  const parent = await openFolderChat(session, signal, `hello summon ${key}`)
  if (parent.agent !== direction.parent) throw new Error(`The parent runs ${parent.agent}, not ${direction.parent}.`)
  const summoned = await callTool(session, signal, parent.id, ['summon_agent', { host: direction.child, label: 'check the release notes', prompt: direction.prompt }])
  // The chat list leaves summoned chats out (`chatHandlers.ts`): the tool's answer names the child.
  const [, id, host] = summoned.match(/^child (\S+) state running host (\S+) /) ?? []
  if (host !== direction.child) throw new Error(`summon_agent answered ${summoned}, not a running ${direction.child} child.`)
  const child = { id, agent: host }
  const pid = await childPid(session, signal, child, direction.prompt)
  const node = await childNode(session, signal, parent.id, { host: direction.host, open: false })
  const button = await direction.answer(session, signal, parent.id)
  const docked = await until(session, signal, promptHeading)
  if (!docked.heading.startsWith(node.name)) throw new Error(`The docked prompt reads "${docked.heading}", not under ${node.name}.`)
  const shots = [await capture(session, `e2e-antigravity-summon-${key}-prompt.png`, WINDOW)]
  await until(session, signal, clickButton, 'section.agent-chat section.agent-prompt', button)
  await until(session, signal, turnDone, session.folderPath, child.id, { text: direction.prompt })
  const waited = await callTool(session, signal, parent.id, ['wait_agent', { child: child.id, timeoutSeconds: 10 }])
  const { reply } = await until(session, signal, turnItems, session.folderPath, child.id, direction.prompt)
  if (!waited.startsWith('state idle') || !waited.includes(JSON.stringify(reply))) throw new Error(`wait_agent answered ${waited}, not idle with "${reply}".`)
  await childNode(session, signal, parent.id, { host: direction.host, open: true })
  const opened = await until(session, signal, childOpen, child.id, direction.host, reply)
  shots.push(await capture(session, key === 'skitarii' ? 'e2e-antigravity-summon.png' : `e2e-antigravity-summon-${key}.png`, WINDOW))
  session.summon = { parent, child, pid, baseline }
  return { parent, child, pid, summoned, node, docked, waited, opened, screenshots: shots }
}

/** Ends the chat's process as its tab's Stop does (`AgentTabStrip.tsx`). */
async function stopChat(_h, folder, chatId) {
  const result = await window.dm.agentChat.stop({ folder, chatId })
  return { ok: result.ok, error: result.error?.message ?? null }
}

/**
 * The agents (`agy acp`, a Skitarii rpc process) and chat bridges of the run (`ids`, `leftoverProcesses`) in a `ps`
 * table, without the pids `baseline` lists.
 */
export function agentsBeyond(table, ids, baseline) {
  return leftoverProcesses(table, ids).filter(({ pid, command }) => !baseline.includes(pid) && (/ acp$|--mode rpc/.test(command) || command.includes(ids.bridge)))
}

const agentProcesses = (session, baseline = []) => agentsBeyond(psTable(), {
  pid: session.child.pid, fakePids: fakeAgentPids(readLog(session)), fixture: FAKE_AGENT_CLI, bridge: join(REPO, 'out', 'main', 'chatBridge.js')
}, baseline)

/** How long a closed parent's agents and bridges get to end, each after the one that holds its stdin. */
const AGENTS_END_MS = 5_000

/** Antigravity summon, closing: the parent is stopped, and no agent or bridge is left that was not running before it opened. */
async function antigravitySummonClose(session, signal) {
  const { parent, pid, baseline } = session.summon
  const open = agentProcesses(session, baseline)
  if (!open.some((agent) => agent.pid === pid)) throw new Error(`The summoned agent ${pid} is not running before its parent is closed: ${JSON.stringify(open)}`)
  await until(session, signal, stopChat, session.folderPath, parent.id)
  const left = () => agentProcesses(session, baseline)
  for (const until = Date.now() + AGENTS_END_MS; left().length > 0 && Date.now() < until;) await delay(POLL_MS, undefined, { signal })
  const leaked = left()
  if (leaked.length > 0 || isAlive(pid)) throw new Error(`Processes of the closed parent are left: ${JSON.stringify(leaked)}`)
  return { closed: parent.id, childPid: pid, childAlive: isAlive(pid), baseline, ended: open, leaked }
}

/** Runs a `dm` command through an Antigravity chat's `dm_call` and answers its data, as the chat shows it (claim tokens masked). */
async function callDm(session, signal, chatId, [command, args]) {
  const answer = await callTool(session, signal, chatId, ['dm_call', { command, args }])
  return JSON.parse(answer.slice(answer.indexOf('\n') + 1))
}

/** The chat's first user message (its kickoff). */
async function firstMessage(_h, folder, chatId) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  const text = result.ok ? result.data.items.find((item) => item.kind === 'user_message')?.text : undefined
  return { ok: text !== undefined, text }
}

/**
 * Antigravity Magos 1: Start run opens an Antigravity Magos whose kickoff names the worker catalog the app wrote; the
 * Magos registers that file with `register_host` and starts the queued run on it.
 */
async function antigravityMagosRun(session, signal) {
  await until(session, signal, folderDefault, session.folderPath, 'antigravity')
  const magos = await startEpicMagos(session, signal)
  const { text: kickoff } = await until(session, signal, firstMessage, session.folderPath, magos.id)
  const file = join(session.userData, 'agents', 'antigravity', magos.id, 'host-catalog.json')
  if (!kickoff.includes(JSON.stringify(file))) throw new Error(`The kickoff does not name ${file}: ${kickoff}`)
  const catalog = JSON.parse(readFileSync(file, 'utf8'))
  const host = await callDm(session, signal, magos.id, ['register_host', catalog])
  const run = await callDm(session, signal, magos.id, ['start_run', { epicId: session.epicId, hostCatalogId: host.id, host: { label: 'Antigravity', type: 'antigravity' }, idempotencyKey: 'e2e-magos-start' }])
  if (run.state !== 'running' || run.host?.catalogId !== host.id || run.id !== magos.runId) throw new Error(`The run did not start on the registered host: ${JSON.stringify({ state: run.state, host: run.host, id: run.id, chat: magos.runId })}`)
  session.magos = { magos, catalog, runId: run.id }
  return { magos, catalog: { file, hostId: catalog.hostId, revision: catalog.catalogRevision, models: catalog.models.map(({ id }) => id) }, hostCatalogId: host.id, run: { id: run.id, state: run.state, host: run.host }, screenshot: await capture(session, 'e2e-antigravity-magos-run.png', WINDOW) }
}

/** Expands the epic's agents rail (collapsed on a narrow window) and the closed groups of its tree; ok once all are open. */
function openEpicTree(_h) {
  const aside = document.querySelector('section.eap aside[aria-label="Epic agents"]')
  aside?.querySelector('button.rr-toggle[aria-expanded="false"]')?.click()
  const closed = [...(aside?.querySelectorAll('li[role="treeitem"][aria-expanded="false"] > .at-row > .at-chevron') ?? [])]
  for (const chevron of closed) chevron.click()
  return { ok: !!aside?.querySelector('li[role="treeitem"]') && closed.length === 0, aside: !!aside }
}

/** The summoned agent's own chat in the epic's centre pane, named `name`, with the bubble `reply`. */
function epicChildOpen(h, childId, name, reply) {
  const section = h.chatSection(childId)
  const messages = h.messages(section)
  const label = section?.getAttribute('aria-label') ?? null
  return { ok: label === `${name} chat` && messages.some((message) => message.who !== 'You' && message.text === reply), label, messages: messages.length }
}

/** The epic's agent tree row named `name`, once its ticket is confirmed by a claim; with `open`, clicks it. */
function epicAgentRow(_h, name, open) {
  const rows = [...document.querySelectorAll('section.eap aside[aria-label="Epic agents"] li[role="treeitem"]')]
  const row = rows.find((item) => item.getAttribute('aria-label') === name)?.querySelector(':scope > .at-row')
  if (!row) return { ok: false, rows: rows.map((item) => item.getAttribute('aria-label')) }
  const unverified = row.querySelector('.at-unverified') !== null
  if (open) row.click()
  return { ok: !unverified, name, host: row.querySelector('.at-host')?.textContent ?? null, chip: row.querySelector('.at-chip')?.textContent ?? null, unverified }
}

/** The Magos claims a ready ticket for a model of its registered catalog and summons its worker with the claim's token in the prompt. */
async function claimAndSummon(session, signal) {
  const { magos, catalog, runId } = session.magos
  const { ready } = await callDm(session, signal, magos.id, ['get_ready_tickets', { runId }])
  const model = catalog.models.find(({ id, efforts }) => id.startsWith('agy/') && efforts?.includes('high'))
  const { attempt, packet } = await callDm(session, signal, magos.id, ['claim_ticket', { runId, ticketId: ready[0].ticketId, idempotencyKey: 'e2e-magos-claim',
    worker: { label: 'Acolyte', modelId: model.id, hostId: catalog.hostId, catalogRevision: catalog.catalogRevision, effort: 'high' } }])
  const { key } = packet.ticket
  const answer = await callTool(session, signal, magos.id, ['summon_agent', { host: 'antigravity', label: `Acolyte:${key} do the ticket`, model: model.id.slice('agy/'.length), effort: 'high',
    prompt: `Work ticket ${key}, attempt ${attempt.id}. Claim token: <claim token>` }])
  const childId = answer.match(/^child (\S+) state running host antigravity /)?.[1]
  if (childId === undefined) throw new Error(`summon_agent answered ${answer}`)
  return { key, model: model.id, attempt: { id: attempt.id, state: attempt.state }, childId }
}

/** The claim token the worker's one packet carried; throws unless it is the attempt's, and when a chat's file holds it. */
async function workerToken(session, signal, { key, attempt }) {
  const packets = () => acpFrames(readControls(session), 'session/prompt').map((frame) => frame.params.prompt[0].text).filter((text) => text.startsWith(`Work ticket ${key},`))
  const received = await waitFor(() => packets().length > 0 && packets(), signal)
  const token = received[0]?.match(/Claim token: (\S+)$/)?.[1] ?? ''
  if (received.length !== 1 || !token.startsWith(`${attempt.id}.`)) throw new Error(`The worker received ${received.length} packets, the first ${token === '' ? 'without a' : 'with another'} claim token.`)
  const shown = filesUnder(chatsRoot(session)).filter((file) => readFileSync(file, 'utf8').includes(token))
  if (shown.length > 0) throw new Error(`The claim token is in ${shown.join(', ')}.`)
  return { packets: received.length, tokenInChatFiles: false }
}

/**
 * Antigravity Magos 2: it claims a ready ticket and summons the worker. The worker's tree row is that ticket's Acolyte,
 * confirmed by the claim, and opens the worker's own chat; no chat file holds the claim token.
 */
async function antigravityMagosWorker(session, signal) {
  const worker = await claimAndSummon(session, signal)
  const name = `Acolyte:${worker.key}`
  await until(session, signal, openEpicTree)
  const row = await until(session, signal, epicAgentRow, name, false)
  if (row.host !== 'Antigravity' || row.chip !== 'Acolyte') throw new Error(`The worker's row is ${JSON.stringify(row)}.`)
  const packet = await workerToken(session, signal, worker)
  const tree = await capture(session, 'e2e-antigravity-magos.png', WINDOW)
  await until(session, signal, openEpicTree)
  await until(session, signal, epicAgentRow, name, true)
  const opened = await until(session, signal, epicChildOpen, worker.childId, name, ANTIGRAVITY_REPLY)
  return { ...worker, row, packet, opened, screenshots: [tree, await capture(session, 'e2e-antigravity-magos-worker.png', WINDOW)] }
}

const CULT_NAME = 'E2E Antigravity cult'
const CULT_CHRONICLE = 'Two acolytes served; the e2e cult is complete.'
/** The first acolyte's whole mission: it concludes its own service with a report. */
const SCRIBE_MISSION = '[mcp cult_conclude_service] {"report":"The page is written."}'
/** The second acolyte's mission, which runs until it is cancelled; worded apart from antigravity-chat's own `[cancel]`. */
const VIGIL_MISSION = 'Keep vigil. [cancel]'
/** The charter is the Magos's first prompt: the fake summons the first acolyte with it. */
const CULT_CHARTER = `Serve briefly. [mcp cult_summon_acolyte] ${JSON.stringify({ mission: SCRIBE_MISSION, name: 'Scribe' })}`

async function foundCult(_h, folderPath, name, charter) {
  const created = await window.dm.cults.create({
    scope: 'folder', folderPath, name, charter, archetype: 'general', agent: 'antigravity', magosName: 'Magos Testa', magosModelId: null,
    defaultTimeLimitMs: 10 * 60_000, defaultCap: 2, acolyteGraceMs: 30_000, magosWindowMs: 30_000
  })
  return { ok: created.ok, error: created.error?.message ?? null, cult: created.data }
}

/** Reloads the window and installs the page helpers again: the sidebar lists a cult founded over the bridge only after a reload. */
async function reloadPage(session, signal) {
  await evaluate(session, 'window.__beforeReload = true, location.reload(), true')
  // While the page is replaced an evaluation fails: it is asked again until the new page answers.
  await waitFor(() => evaluate(session, 'window.__beforeReload === undefined && document.readyState === "complete" && !!window.dm').catch(() => false), signal)
  await installPage(session)
}

function openCult(_h, name) {
  const row = [...document.querySelectorAll('button.cult-row')].find((button) => button.textContent.includes(name))
  row?.click()
  return { ok: document.querySelector('.cult-page-name')?.textContent === name, row: !!row }
}

/** The cult's latest run, once it is in `state` and its members named in `members` are in theirs. */
async function cultRun(_h, cultId, { state, members }) {
  const result = await window.dm.cults.runs(cultId)
  if (!result.ok) return { ok: false, error: result.error.message }
  const detail = result.data[0]
  if (!detail) return { ok: false, reason: 'no run' }
  const seen = Object.fromEntries(detail.members.map((member) => [member.displayName, member.state]))
  const { id, endReason, workDir, chronicle } = detail.run
  return {
    ok: detail.run.state === state && Object.entries(members).every(([name, wanted]) => seen[name] === wanted),
    run: { id, state: detail.run.state, endReason, workDir, chronicle }, members: detail.members.map(({ chatId, displayName, role, state: now, model }) => ({ chatId, displayName, role, state: now, model }))
  }
}

/** The fake agy processes that received `prompt` as a whole message, in order. */
const promptPids = (session, prompt) => acpFrames(readControls(session), 'session/prompt').filter((frame) => frame.params.prompt[0].text === prompt).map((frame) => frame.pid)

/** Antigravity cult 1: a folder cult on Antigravity is founded and started; its Magos summons an acolyte that concludes its service. */
async function antigravityCultRun(session, signal) {
  const { cult } = await until(session, signal, foundCult, session.folderPath, CULT_NAME, CULT_CHARTER)
  if (cult.agent !== 'antigravity') throw new Error(`The cult runs on ${cult.agent}.`)
  await reloadPage(session, signal)
  await until(session, signal, openCult, CULT_NAME)
  await until(session, signal, clickButton, '.cult-command-bar', 'Start')
  const running = await until(session, signal, cultRun, cult.id, { state: 'running', members: { 'Magos Testa': 'active', Scribe: 'concluded' } })
  const magos = running.members.find((member) => member.role === 'magos')
  const shown = await until(session, signal, turnDone, session.folderPath, magos.chatId, { text: CULT_CHARTER })
  const pids = { magos: promptPids(session, CULT_CHARTER), scribe: promptPids(session, SCRIBE_MISSION) }
  if (pids.magos.length !== 1 || pids.scribe.length !== 1) throw new Error(`Expected one fake agy per member: ${JSON.stringify(pids)}`)
  await waitFor(() => !isAlive(pids.scribe[0]), signal)
  session.cult = { id: cult.id, magos, pids: [...pids.magos, ...pids.scribe] }
  return { cult: { id: cult.id, agent: cult.agent }, run: running.run, members: running.members, pids, magosTurn: shown.status, screenshot: await capture(session, 'e2e-antigravity-cult-run.png', WINDOW) }
}

/** Selects the member's roster chip; ok once its inspector shows. */
function selectMember(_h, name) {
  const chip = [...document.querySelectorAll('.cult-roster-strip button.cult-chip')].find((button) => button.textContent.includes(name))
  if (chip && chip.getAttribute('aria-pressed') !== 'true') chip.click()
  return { ok: !!chip && document.querySelector('.cult-inspector') !== null, chip: !!chip }
}

/** The watched member's own chat in the comms pane: watch-only, without a composer, with its transcript. */
function memberWatched(_h, name) {
  const section = document.querySelector(`.cult-comms section.agent-chat[aria-label="${name} chat"]`)
  if (!section) return { ok: false, section: false }
  const seen = { watchOnly: section.getAttribute('data-watch-only'), composer: section.querySelector('textarea') !== null, rows: section.querySelectorAll('.chat-transcript li').length }
  return { ok: seen.watchOnly === 'true' && !seen.composer && seen.rows > 0, ...seen }
}

/** Antigravity cult 2: the Magos, from its composer, summons a second acolyte, whose running chat is watched, and dismisses it. */
async function antigravityCultWatch(session, signal) {
  const { id, magos } = session.cult
  await callTool(session, signal, magos.chatId, ['cult_summon_acolyte', { mission: VIGIL_MISSION, name: 'Vigil' }])
  await until(session, signal, cultRun, id, { state: 'running', members: { Vigil: 'active' } })
  const [pid] = await waitFor(() => promptPids(session, VIGIL_MISSION).length === 1 && promptPids(session, VIGIL_MISSION), signal)
  await until(session, signal, selectMember, 'Vigil')
  await until(session, signal, clickButton, '.cult-inspector', 'Watch chat')
  const watched = await until(session, signal, memberWatched, 'Vigil')
  const screenshot = await capture(session, 'e2e-antigravity-cult-watch.png', WINDOW)
  await until(session, signal, clickSelector, '#cult-tab-magos')
  await callTool(session, signal, magos.chatId, ['cult_dismiss_acolyte', { name: 'Vigil' }])
  const dismissed = await until(session, signal, cultRun, id, { state: 'running', members: { Vigil: 'dismissed' } })
  await waitFor(() => !isAlive(pid), signal)
  session.cult.pids.push(pid)
  return { watched, pid, members: dismissed.members, screenshot }
}

/** What the cult supervisor still holds outside its store (`cultLedger.ts`); a missing file holds nothing. */
function cultLedger(session) {
  const file = join(session.userData, 'cults', 'ledger.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { processes: [], grants: [] }
}

/** The Magos's composer in the comms pane names the host it runs on. */
function magosChip(_h, chatId, host) {
  const text = document.getElementById(`agent-message-${chatId}`)?.form?.textContent ?? null
  return { ok: text?.includes(`Magos · ${host}`) === true, text }
}

/**
 * Antigravity cult 3: the Magos concludes the run with its chronicle: it ends completed, with no acolyte process and an
 * empty ledger. Its Magos stays open as a conversation (`cultLauncher.ts`), which answers one more turn; its model chip
 * names the model again once the chat read its catalog, and the id until then.
 */
async function antigravityCultEnd(session, signal) {
  const { id, magos, pids: [magosPid, ...acolytes] } = session.cult
  await until(session, signal, magosChip, magos.chatId, 'Antigravity')
  await until(session, signal, composeAndSend, magos.chatId, `[mcp cult_conclude_run] ${JSON.stringify({ chronicle: CULT_CHRONICLE })}`)
  const ended = await until(session, signal, cultRun, id, { state: 'ended', members: { 'Magos Testa': 'concluded' } })
  if (ended.run.endReason !== 'completed' || ended.run.chronicle !== CULT_CHRONICLE) throw new Error(`The run ended ${JSON.stringify(ended.run)}.`)
  const ledger = await waitFor(() => {
    const held = cultLedger(session)
    session.lastProbe = { alive: acolytes.filter((pid) => isAlive(pid)), held }
    return session.lastProbe.alive.length === 0 && held.processes.length === 0 && held.grants.length === 0 && held
  }, signal)
  await until(session, signal, composeAndSend, magos.chatId, 'farewell')
  await until(session, signal, turnDone, session.folderPath, magos.chatId, { text: 'farewell' })
  const after = promptPids(session, 'farewell')
  if (after.length !== 1 || after[0] !== magosPid || !isAlive(magosPid)) throw new Error(`The Magos did not stay open: ${JSON.stringify({ after, magosPid })}`)
  const chipAtEnd = await page(session, modelChip, magos.chatId)
  const readAt = Date.now()
  const chip = await chipWhere(session, signal, magos.chatId, ({ label }) => label.startsWith('Claude Sonnet 5.5'))
  const chips = { atEnd: chipAtEnd.label, settled: chip.label, settledAfterMs: Date.now() - readAt }
  return { run: ended.run, members: ended.members, acolytesGone: acolytes, magosStaysOpen: magosPid, ledger, chips, screenshot: await capture(session, 'e2e-antigravity-cult.png', WINDOW) }
}

const STEPS = {
  ready: { name: 'app ready', run: appReady },
  'new-chat': { name: 'new-chat', run: newChat },
  stream: { name: 'stream', run: stream },
  tool: { name: 'tool', run: tool },
  approval: { name: 'approval', run: approval },
  todo: { name: 'todo', run: todo },
  toggle: { name: 'toggle', run: toggle },
  'epic-agent': { name: 'epic-agent', run: epicAgent },
  quit: { name: 'quit', run: quitApp },
  // Run only when named, with `--agent codex` (implied): the codex fake is the only connected agent (DM-1101, DM-1102).
  // After codex-new-chat each drives its chat; codex-quit ends the run.
  'codex-new-chat': { name: 'codex-new-chat', run: codexNewChat, codex: true, deadlineMs: 20_000 },
  'codex-stream': { name: 'codex-stream', run: codexStream, codex: true, deadlineMs: 15_000 },
  'codex-approval': { name: 'codex-approval', run: codexApproval, codex: true, deadlineMs: 20_000 },
  'codex-question': { name: 'codex-question', run: codexQuestion, codex: true, deadlineMs: 15_000 },
  'codex-stop': { name: 'codex-stop', run: codexStop, codex: true, deadlineMs: 15_000 },
  'codex-steer': { name: 'codex-steer', run: codexSteer, codex: true, deadlineMs: 15_000 },
  'codex-model': { name: 'codex-model', run: codexModel, codex: true, deadlineMs: 20_000 },
  'codex-toggle': {
    codex: true,
    phases: [
      { name: 'codex-toggle gui', run: codexToggleChat, deadlineMs: 20_000 },
      { name: 'codex-toggle terminal', run: codexToggleTerminal, deadlineMs: 20_000 },
      { name: 'codex-toggle back', run: codexToggleBack, deadlineMs: 20_000 }
    ]
  },
  'codex-quit': { name: 'codex-quit', run: codexQuit, codex: true, deadlineMs: 20_000 },
  // Run only when named or with `--agent antigravity` (implied): the fake agy and the fake Skitarii are connected (DM-1413).
  'antigravity-chat': {
    antigravity: true,
    phases: [
      { name: 'antigravity-chat text', run: antigravityText, deadlineMs: 20_000 },
      { name: 'antigravity-chat approval', run: antigravityApproval, deadlineMs: 20_000 },
      { name: 'antigravity-chat question', run: antigravityQuestion, deadlineMs: 20_000 },
      { name: 'antigravity-chat stop', run: antigravityStop, deadlineMs: 20_000 },
      { name: 'antigravity-chat chips', run: antigravityChips, deadlineMs: 20_000 }
    ]
  },
  'antigravity-terminal-toggle': {
    antigravity: true,
    phases: [
      { name: 'antigravity-terminal-toggle terminal', run: antigravityToggleTerminal, deadlineMs: 20_000 },
      { name: 'antigravity-terminal-toggle back', run: antigravityToggleBack, deadlineMs: 20_000 }
    ]
  },
  'antigravity-bridge': { name: 'antigravity-bridge', run: antigravityBridge, antigravity: true, deadlineMs: 20_000 },
  'antigravity-mail': {
    antigravity: true, mail: true,
    phases: [
      { name: 'antigravity-mail send', run: antigravityMailSend, deadlineMs: 30_000 },
      { name: 'antigravity-mail quit', run: antigravityMailQuit },
      { name: 'antigravity-mail relaunch', run: repairLaunch, deadlineMs: 20_000 },
      { name: 'antigravity-mail once', run: antigravityMailOnce, deadlineMs: 30_000 }
    ]
  },
  'antigravity-wait': { name: 'antigravity-wait', run: antigravityWait, antigravity: true, deadlineMs: 30_000 },
  'antigravity-transfer': {
    antigravity: true,
    phases: [
      { name: 'antigravity-transfer out', run: antigravityTransferOut, deadlineMs: 20_000 },
      { name: 'antigravity-transfer back', run: antigravityTransferBack, deadlineMs: 20_000 },
      { name: 'antigravity-transfer again', run: antigravityTransferAgain, deadlineMs: 20_000 },
      { name: 'antigravity-transfer busy', run: antigravityTransferBusy, deadlineMs: 20_000 }
    ]
  },
  'antigravity-summon': {
    antigravity: true,
    phases: [
      { name: 'antigravity-summon skitarii', run: (session, signal) => antigravitySummon(session, signal, 'skitarii'), deadlineMs: 30_000 },
      { name: 'antigravity-summon skitarii closed', run: antigravitySummonClose, deadlineMs: 10_000 },
      { name: 'antigravity-summon antigravity', run: (session, signal) => antigravitySummon(session, signal, 'antigravity'), deadlineMs: 30_000 },
      { name: 'antigravity-summon antigravity closed', run: antigravitySummonClose, deadlineMs: 10_000 }
    ]
  },
  'antigravity-magos': {
    antigravity: true,
    phases: [
      { name: 'antigravity-magos run', run: antigravityMagosRun, deadlineMs: 30_000 },
      { name: 'antigravity-magos worker', run: antigravityMagosWorker, deadlineMs: 30_000 }
    ]
  },
  'antigravity-cult': {
    antigravity: true,
    phases: [
      { name: 'antigravity-cult run', run: antigravityCultRun, deadlineMs: 30_000 },
      { name: 'antigravity-cult watch', run: antigravityCultWatch, deadlineMs: 20_000 },
      { name: 'antigravity-cult end', run: antigravityCultEnd, deadlineMs: 20_000 }
    ]
  },
  'antigravity-terminal-tools': { name: 'antigravity-terminal-tools', run: antigravityTerminalTools, antigravity: true, deadlineMs: 20_000 },
  // Only when named, on Windows and alone: it answers the real native dialog, which the other steps' seams replace (DM-1249).
  'antigravity-desktop-border': { name: 'antigravity-desktop-border', run: antigravityDesktopBorder, antigravity: true, desktop: true, deadlineMs: 90_000 },
  // The live Codex smoke (DM-1104): run only with --live, on the person's real, signed-in Codex Desktop CLI, which
  // live-codex-find connects. Fixed bounds that together stay inside the run's 30 minutes; never raised, never retried.
  'live-codex-find': { name: 'live-codex-find', run: liveFind, codex: true, live: true, deadlineMs: 60_000 },
  'live-codex-chat': { name: 'live-codex-chat', run: liveChat, codex: true, live: true, deadlineMs: 8 * 60_000 },
  'live-codex-containment': { name: 'live-codex-containment', run: liveContainment, codex: true, live: true, deadlineMs: 3 * 60_000 },
  'live-codex-capabilities': { name: 'live-codex-capabilities', run: liveCapabilities, codex: true, live: true, deadlineMs: 8 * 60_000 },
  'live-codex-toggle': { name: 'live-codex-toggle', run: liveToggle, codex: true, live: true, deadlineMs: 3 * 60_000 },
  'live-codex-quit': { name: 'live-codex-quit', run: liveQuit, codex: true, live: true, deadlineMs: 60_000 },
  'restart-resume': {
    phases: [
      { name: 'restart-resume seed', run: restartSeed },
      { name: 'restart-resume launch', run: restartLaunch },
      { name: 'restart-resume resumed', run: restartResumed },
      { name: 'restart-resume shown', run: restartShown },
      { name: 'restart-resume plain quit', run: restartPlainQuit },
      { name: 'restart-resume equal-version launch', run: restartEqualLaunch },
      { name: 'restart-resume equal version', run: restartEqualVersion }
    ]
  },
  'polish-picker': { name: 'polish-picker', run: polishPicker, polish: true },
  'polish-composer': { name: 'polish-composer', run: polishComposer, polish: true },
  'polish-copy': { name: 'polish-copy', run: polishCopy, polish: true },
  'polish-multiselect': { name: 'polish-multiselect', run: polishMultiselect, polish: true },
  'polish-worked-for': { name: 'polish-worked-for', run: polishWorkedFor, polish: true },
  'polish-untrack': { name: 'polish-untrack', run: polishUntrack, polish: true },
  'image-send': { name: 'image-send', run: imageSend, image: true },
  'image-result': { name: 'image-result', run: imageResult, image: true },
  'coord-tabs': { name: 'coord-tabs', run: coordTabs, coord: true, skitarii: true },
  'coord-mail': { name: 'coord-mail', run: coordMail, coord: true, skitarii: true },
  'coord-wake': { name: 'coord-wake', run: coordWake, coord: true, skitarii: true },
  'coord-close': { name: 'coord-close', run: coordClose, coord: true, skitarii: true },
  'model-pick': { name: 'model-pick', run: modelPick, model: true, skitarii: true },
  'model-busy': { name: 'model-busy', run: modelBusy, model: true, skitarii: true },
  'model-restart': {
    model: true, skitarii: true,
    phases: [
      { name: 'model-restart quit', run: modelRestartQuit },
      { name: 'model-restart launch', run: appReady },
      { name: 'model-restart resumed', run: modelRestartResumed }
    ]
  },
  'polish-multiquestion': { name: 'polish-multiquestion', run: polishMultiquestion, polish: true, skitarii: true },
  // The browser steps' deadlines are fixed bounds, never raised after a failure.
  'browser-drive': { name: 'browser-drive', run: browserDrive, browser: true, deadlineMs: 60_000 },
  'browser-skitarii': { name: 'browser-skitarii', run: browserSkitarii, browser: true, skitarii: true, deadlineMs: 60_000 },
  'browser-shot': { name: 'browser-shot', run: browserShot, browser: true, deadlineMs: 30_000 },
  'browser-guard': { name: 'browser-guard', run: browserGuard, browser: true, deadlineMs: 30_000 },
  'browser-signin': { name: 'browser-signin', run: browserSignin, browser: true, deadlineMs: 20_000 },
  'browser-origin': { name: 'browser-origin', run: browserOrigin, browser: true, deadlineMs: 45_000 },
  'browser-stop': { name: 'browser-stop', run: browserStop, browser: true, deadlineMs: 30_000 },
  'browser-take': { name: 'browser-take', run: browserTake, browser: true, deadlineMs: 30_000 },
  // Each phase keeps the default deadline but the relaunches and the turns that run a `dm` call, whose bounds are fixed.
  'repair-restart': {
    repair: true,
    phases: [
      { name: 'repair-restart run', run: repairRun },
      { name: 'repair-restart escalate', run: repairEscalate, deadlineMs: 30_000 },
      { name: 'repair-restart caller message', run: repairCallerMessage, deadlineMs: 20_000 },
      { name: 'repair-restart quit', run: repairQuit },
      { name: 'repair-restart relaunch', run: repairLaunch, deadlineMs: 20_000 },
      { name: 'repair-restart resumed', run: repairResumed, deadlineMs: 30_000 },
      { name: 'repair-restart closed', run: repairClosed, deadlineMs: 20_000 },
      { name: 'repair-restart final quit', run: repairQuit },
      { name: 'repair-restart final relaunch', run: repairLaunch, deadlineMs: 20_000 },
      { name: 'repair-restart stays closed', run: repairStaysClosed }
    ]
  },
  // The Antics steps run only when named. A phase that waits on dooders walking (into the scene, to the lead or a
  // station, out through the door) has a fixed 20 s bound: the widest walk, 1440 px at the engine's 90 px/s walk, is 16 s.
  'antics-cast': {
    antics: true,
    phases: [
      { name: 'antics-cast lead', run: anticsLead },
      { name: 'antics-cast summoned', run: anticsSummoned },
      { name: 'antics-cast waves', run: anticsWaves, deadlineMs: 20_000 },
      { name: 'antics-cast done', run: anticsDone },
      { name: 'antics-cast left', run: anticsLeft, deadlineMs: 20_000 }
    ]
  },
  'antics-poke': { name: 'antics-poke', run: anticsPoke, antics: true },
  'antics-hidden': { name: 'antics-hidden', run: anticsHidden, antics: true },
  'antics-toggle': {
    antics: true,
    phases: [
      { name: 'antics-toggle gradient', run: anticsGradient },
      { name: 'antics-toggle quit', run: anticsQuit },
      { name: 'antics-toggle relaunch', run: repairLaunch, deadlineMs: 20_000 },
      { name: 'antics-toggle restarted', run: anticsRestarted },
      { name: 'antics-toggle antics', run: anticsBack }
    ]
  },
  // Six fixed 10 s CPU windows (three per backdrop, alternating) and the switches between them.
  'antics-cpu': { name: 'antics-cpu', run: anticsCpu, antics: true, deadlineMs: 90_000 },
  'antics-techmarine': {
    antics: true, repair: true,
    phases: [
      { name: 'antics-techmarine run', run: repairRun },
      { name: 'antics-techmarine escalate', run: repairEscalate, deadlineMs: 30_000 },
      { name: 'antics-techmarine repairing', run: anticsRepairing, deadlineMs: 20_000 },
      { name: 'antics-techmarine lead', run: anticsTechmarineLead },
      { name: 'antics-techmarine fixed', run: anticsFixed, deadlineMs: 20_000 },
      { name: 'antics-techmarine left', run: anticsTechmarineLeft, deadlineMs: 20_000 }
    ]
  },
  // The desktop-control steps (DM-1168) run only when named, on the omp fake (implied), on Windows. desktop-enable
  // starts the fixture window and the chat the later ones drive; each later step turns control on again as it needs.
  // Each deadline is the step's own fixed bound, never raised after a failure; the timing bounds are DESKTOP_BOUNDS.
  'desktop-enable': { name: 'desktop-enable', run: desktopEnable, desktop: true, skitarii: true, deadlineMs: 90_000 },
  'desktop-drive': { name: 'desktop-drive', run: desktopDrive, desktop: true, skitarii: true, deadlineMs: 30_000 },
  'desktop-injected-esc': { name: 'desktop-injected-esc', run: desktopInjectedEsc, desktop: true, skitarii: true, deadlineMs: 20_000 },
  'desktop-lock': { name: 'desktop-lock', run: desktopLock, desktop: true, skitarii: true, deadlineMs: 30_000 },
  'desktop-stop': { name: 'desktop-stop', run: desktopStop, desktop: true, skitarii: true, deadlineMs: 30_000 },
  'desktop-failclosed': { name: 'desktop-failclosed', run: desktopFailclosed, desktop: true, skitarii: true, deadlineMs: 60_000 },
  'desktop-overlay-lost': { name: 'desktop-overlay-lost', run: desktopOverlayLost, desktop: true, skitarii: true, deadlineMs: 60_000 },
  'desktop-single-owner': { name: 'desktop-single-owner', run: desktopSingleOwner, desktop: true, skitarii: true, deadlineMs: 180_000 },
  'desktop-untrack': { name: 'desktop-untrack', run: desktopUntrack, desktop: true, skitarii: true, deadlineMs: 60_000 },
  'desktop-quit': { name: 'desktop-quit', run: desktopQuit, desktop: true, skitarii: true, deadlineMs: 60_000 },
  'desktop-restart-off': { name: 'desktop-restart-off', run: desktopRestartOff, desktop: true, skitarii: true, deadlineMs: 60_000 },
  'desktop-crash': { name: 'desktop-crash', run: desktopCrash, desktop: true, skitarii: true, deadlineMs: 60_000 }
}

/** A failed desktop-single-owner step's view of the second instance: its last probe and output tail. */
function secondInstanceDetail(session) {
  const second = session.desktop?.secondInstance
  if (!second) return {}
  return { secondInstance: { lastProbe: second.lastProbe, stderrTail: second.stderr.trimEnd().split(/\r?\n/).slice(-STDERR_TAIL_LINES) } }
}

async function captureFailure(session, step) {
  const detail = {
    stderrTail: session.stderr.trimEnd().split(/\r?\n/).slice(-STDERR_TAIL_LINES), lastProbe: session.lastProbe,
    refusedImages: refusedImages(session.console), marks: session.marks.slice(-MARKS_SHOWN), ...secondInstanceDetail(session)
  }
  if (session.page?.socket.readyState !== WebSocket.OPEN) return { ...detail, screenshot: null, screenshotSkipped: 'no renderer connection' }
  const bound = delay(SCREENSHOT_BOUND_MS).then(() => { throw new Error('screenshot timed out') })
  const { data } = await Promise.race([cdp(session, 'Page.captureScreenshot', { format: 'png' }), bound])
  const file = join(session.out, failureScreenshotName(step))
  writeFileSync(file, Buffer.from(data, 'base64'))
  return { ...detail, screenshot: file }
}

/** The phases `keys` run, in order, each verdict step named after its phase: a step without phases is its own one. */
export function stepPhases(keys) {
  return keys.flatMap((key) => STEPS[key].phases ?? [STEPS[key]])
}

async function runSteps(session, keys, steps) {
  const onFailure = (step) => captureFailure(session, step)
  steps.push(await runStep('stale isolated roots removed', async () => removeStaleRoots()))
  const prepared = await runStep('setup', async () => setup(session), { onFailure })
  steps.push(prepared)
  for (const phase of prepared.ok ? stepPhases(keys) : []) {
    const result = await runStep(phase.name, (signal) => phase.run(session, signal), { deadlineMs: phase.deadlineMs, onFailure })
    steps.push(result)
    if (!result.ok) break
  }
  // Whatever stopped before the quit step still ends the app and checks its fakes.
  if (session.child === null || isRunning(session.child)) {
    const cleanup = canAskToQuit(session.child, session.exe) ? quit : killAndWait
    steps.push(await runStep('quit (cleanup)', (signal) => cleanup(session, signal), { onFailure }))
    steps.push(await runStep('fake processes exited (cleanup)', (signal) => fakeProcessesExited(session, signal), {
      onFailure: async () => ({ alive: session.fakePids.filter((pid) => isAlive(pid)) })
    }))
  }
}

function preserveLogs(session) {
  writeFileSync(join(session.out, 'electron-main.log'), `${session.stdout}\n--- stderr ---\n${session.stderr}\n--- forced ends ---\n${forcedEnds(session).map((end) => JSON.stringify(end)).join('\n')}`)
  const log = session.env.FAKE_AGENT_LOG
  if (existsSync(log)) copyFileSync(log, join(session.out, 'fake-agent.jsonl'))
  const controls = session.env.FAKE_AGENT_CONTROL_LOG
  if (controls && existsSync(controls)) copyFileSync(controls, join(session.out, 'fake-controls.jsonl'))
  const prompts = session.env.FAKE_AGENT_PROMPT_LOG
  if (prompts && existsSync(prompts)) copyFileSync(prompts, join(session.out, 'fake-prompts.jsonl'))
  // The live run's frames, masked as the tap wrote them.
  if (session.live !== null && existsSync(session.live.tapLog)) copyFileSync(session.live.tapLog, join(session.out, 'live-codex-frames.jsonl'))
}

function removeIsolatedState(session) {
  rmSync(session.root, { recursive: true, force: true })
  if (existsSync(session.root)) throw new Error(`The isolated root ${session.root} is still present.`)
  return { removed: session.root }
}

/** The steps that drive the `kind` fake (`codex` or `antigravity`) and no other, live ones left out. */
function ownSteps(kind) {
  return Object.keys(STEPS).filter((key) => STEPS[key][kind] && !STEPS[key].live)
}

/** Refuses a step of `kind` (`codex` or `antigravity`) without `--agent <kind>`, and any step but `ready` and its own with it. */
function refuseOwnKind(keys, agent, kind) {
  const other = agent === kind ? keys.filter((key) => key !== 'ready' && !STEPS[key][kind]) : []
  if (other.length > 0) throw new Error(`--agent ${kind} runs only ${['ready', ...ownSteps(kind)].join(', ')}; ${other.join(', ')} drive another fake.`)
  const own = agent === kind ? [] : keys.filter((key) => STEPS[key][kind])
  if (own.length > 0) throw new Error(`${own.join(', ')} drive the ${kind} fake: use --agent ${kind}.`)
  const desktop = agent === kind ? keys.filter((key) => STEPS[key].desktop) : []
  if (desktop.length > 0 && keys.some((key) => key !== 'ready' && !STEPS[key].desktop)) throw new Error(`${desktop.join(', ')} answers the real native dialog: run it without the other ${kind} steps.`)
}

/**
 * Refuses the steps the selected fake cannot drive: Claude-only ones with the omp fake, Skitarii ones with the claude
 * fake, and codex or antigravity ones with any other (`refuseOwnKind`). Browser steps run on the claude default
 * (browser-skitarii starts its own Skitarii chat), so never with `--agent omp`.
 */
function refuseOtherKind(keys, agent) {
  for (const kind of ['codex', 'antigravity']) refuseOwnKind(keys, agent, kind)
  const browser = agent === 'omp' ? keys.filter((key) => STEPS[key].browser) : []
  if (browser.length > 0) throw new Error(`${browser.join(', ')} run on the claude default: leave out --agent omp.`)
  const ompSteps = [...OMP_STEPS, ...Object.keys(STEPS).filter((key) => STEPS[key].skitarii && !STEPS[key].browser)]
  const claudeOnly = agent === 'omp' ? keys.filter((key) => !ompSteps.includes(key)) : []
  if (claudeOnly.length > 0) throw new Error(`--agent omp runs only ${ompSteps.join(', ')}; ${claudeOnly.join(', ')} drive the claude fake.`)
  const skitarii = agent === 'claude' ? keys.filter((key) => STEPS[key].skitarii && !STEPS[key].browser) : []
  if (skitarii.length > 0) throw new Error(`${skitarii.join(', ')} drive the omp fake: leave out --agent claude.`)
}

/**
 * The steps to run: `--steps`, else every step but the polish, image, coord, model, browser, repair, antics, codex,
 * antigravity and desktop ones (only OMP_STEPS for `--agent omp`, every step of its kind but a desktop one for
 * `--agent codex` or `antigravity`); unknown ones are refused, as are those the selected fake cannot drive. A list that neither starts the
 * app nor names `ready` gets `ready` first.
 */
function stepKeys(requested, agent) {
  const groups = ['polish', 'image', 'skitarii', 'browser', 'repair', 'antics', 'codex', 'antigravity', 'desktop']
  const unnamed = Object.keys(STEPS).filter((key) => !groups.some((group) => STEPS[key][group]))
  const defaults = { claude: unnamed, omp: OMP_STEPS, codex: ownSteps('codex'), antigravity: ownSteps('antigravity').filter((key) => !STEPS[key].desktop) }[agent]
  const keys = requested?.split(',') ?? defaults
  const unknown = keys.filter((key) => !Object.hasOwn(STEPS, key))
  if (unknown.length > 0) throw new Error(`Unknown step(s) ${unknown.join(', ')}; known: ${Object.keys(STEPS).join(', ')}`)
  refuseOtherKind(keys, agent)
  return APP_STARTING_STEPS.includes(keys[0]) || keys.includes('ready') ? keys : ['ready', ...keys]
}

/** `--agent`, else `codex` or `antigravity` when a step of that kind is named, `omp` when a coord, model or other Skitarii step is (they run Skitarii chats), else `claude`. */
function agentOf(argv, requested) {
  const named = (test) => requested?.split(',').some((key) => STEPS[key] !== undefined && test(STEPS[key])) ?? false
  const own = ['codex', 'antigravity'].find((kind) => named((step) => step[kind]))
  const implied = own ?? (named((step) => step.skitarii && !step.browser) ? 'omp' : 'claude')
  const agent = argv.includes('--agent') ? argv[argv.indexOf('--agent') + 1] : implied
  if (!AGENT_KINDS.includes(agent)) throw new Error(`--agent takes ${AGENT_KINDS.join(', ')}, not ${agent ?? 'nothing'}.`)
  return agent
}

/**
 * `--live` runs the live Codex steps on the person's real Codex, and only them: the live steps need it, and it takes
 * no fake step (both refused otherwise). Without `--steps` it runs every live step, in order.
 */
export function liveKeys(keys, live) {
  const liveSteps = keys.filter((key) => STEPS[key].live)
  if (!live && liveSteps.length > 0) throw new Error(`${liveSteps.join(', ')} run the person's real Codex: add --live.`)
  const other = keys.filter((key) => key !== 'ready' && !STEPS[key].live)
  if (live && other.length > 0) throw new Error(`--live runs only the live-codex steps; ${other.join(', ')} drive a fake.`)
  return keys
}

/**
 * `--live-rehearse` runs every live step (with `--live`'s rules) on the fake codex instead of the person's Codex: the
 * same code paths, with the fake found as `codex` on PATH, the isolated CODEX_HOME, and commands that really run.
 */
export function parseArgs(argv) {
  const value = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)
  const out = value('--out')
  if (!out) {
    throw new Error(`Usage: node scripts/e2e-agent-chat.mjs --out <dir> [--exe <packaged app exe>] [--agent ${AGENT_KINDS.join('|')}] [--live|--live-rehearse] [--steps ${Object.keys(STEPS).join(',')}]`)
  }
  if (argv.includes('--exe') && !value('--exe')) throw new Error('--exe needs the path of a packaged app executable.')
  const rehearse = argv.includes('--live-rehearse')
  if (rehearse && argv.includes('--live')) throw new Error('--live and --live-rehearse are one or the other: the person\'s Codex, or its rehearsal on the fake.')
  const live = rehearse || argv.includes('--live')
  const requested = value('--steps') ?? (live ? Object.keys(STEPS).filter((key) => STEPS[key].live).join(',') : undefined)
  const agent = agentOf(argv, requested)
  const exe = value('--exe'), keys = liveKeys(stepKeys(requested, agent), live)
  return { out: resolve(out), exe: exe === undefined ? null : resolve(exe), agent, keys, rehearse, judgeOverlay: overlayJudged(argv, keys) }
}

/** Whether the 10 ms overlay bound fails a run: always, unless `--overlay-bound-not-judged` is given for the step that takes it. */
function overlayJudged(argv, keys) {
  const judged = !argv.includes('--overlay-bound-not-judged')
  if (!judged && !keys.includes('antigravity-desktop-border')) throw new Error('--overlay-bound-not-judged is only for antigravity-desktop-border.')
  return judged
}

/** The commit this checkout is at and how many files differ from it; the app is the one last built here. */
function sourceRevision() {
  const git = (...args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' }).stdout.trim()
  return { commit: git('rev-parse', 'HEAD'), uncommitted: git('status', '--porcelain').split('\n').filter(Boolean).length }
}

async function main(argv) {
  const { out, exe, agent, keys, rehearse, judgeOverlay } = parseArgs(argv)
  mkdirSync(out, { recursive: true })
  const revision = sourceRevision()
  const session = Object.assign(createSession(out, exe, agent, { keys, rehearse }), { judgeOverlay })
  const steps = []
  let ends = []
  try {
    await runSteps(session, keys, steps)
  } catch (error) {
    // A harness error outside any step still ends in a verdict that names it.
    steps.push({ name: 'harness', ok: false, ms: 0, detail: { error: messageOf(error) } })
  } finally {
    forceKill(session.child)
    await closeDesktopFixture(session)
    await stopSecondInstance(session).catch((error) => steps.push({ name: 'second instance removed', ok: false, ms: 0, detail: { error: messageOf(error) } }))
    closeSocket(session)
    session.main?.socket.close()
    stopDialogHelper(session)
    await endHelpers(session).catch((error) => steps.push({ name: 'helpers ended', ok: false, ms: 0, detail: { error: messageOf(error) } }))
    ends = forcedEnds(session)
    preserveLogs(session)
    await session.browser?.servers?.close()
  }
  steps.push(await runStep('isolated state removed', async () => removeIsolatedState(session)))
  // A forced end is never read as the app exiting by itself.
  const result = { ...revision, ...verdict(steps), forcedEnds: ends }
  writeFileSync(join(out, 'verdict.json'), `${JSON.stringify(result, null, 2)}\n`)
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.ok ? 0 : 1
}

/**
 * The pieces of this harness the live desktop smoke (`desktop-live-smoke.mjs`, DM-1169) runs the built app with, as
 * the desktop steps run them: the isolated session and its setup, the app's start, the fixture window, the chat's
 * page helpers, control's enable through its native confirmation, Stop measured by the kill watch, the crash check,
 * and the cleanup `main` does.
 */
export const desktopLiveHarness = Object.freeze({
  createSession, setup, appReady, lockCheckFree, openFolderChat, page, until, composeAndSend, turnDone,
  installDesktopRecorder, desktopHeaderShows, desktopPhase, requestDesktopControl, enableControl, desktopFixture,
  closeDesktopFixture, captureOverlay, captureBothSizes, desktopStop, desktopCrash, desktopProbe, quit, forceKill,
  closeSocket, stopDialogHelper, preserveLogs, removeIsolatedState, isRunning
})

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
