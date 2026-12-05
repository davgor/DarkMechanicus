# Gamedev skills for game projects

When a tracked folder holds a video game project, Dark Mechanicus tells each agent it starts there which engine
it is and which official agent surface the engine has, and points it at a pinned third-party skills pack
([awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)). The pack is
plain Markdown reference text. Dark Mechanicus never installs or starts editor tools and never runs pack content.

## Detection

Detection (`src/core/repo/gameDetection.ts`) fingerprints the project root and its immediate subfolders, root
first and then subfolders in alphabetical order. It skips symlinks, junctions and bulky folders (`node_modules`,
`Library`, `Temp`, `Obj`, `Logs`, `Intermediate`, `Saved`, `DerivedDataCache`, `Binaries`, `Content`, `Assets`
and similar), reads at most 16 files of at most 64 KiB each, and never loads assets or executes the project.
The first engine in this order that matches wins:

| Engine | Signal | Version read from | Confidence |
| --- | --- | --- | --- |
| Godot | `project.godot` | `config/features` | high |
| Unreal | `*.uproject` | `EngineAssociation` (none: "source build") | high |
| Unity | `Assets/` and `ProjectSettings/ProjectVersion.txt` | `m_EditorVersion` | high |
| Ebitengine | `go.mod` requiring `github.com/hajimehoshi/ebiten/v2` | — | medium |
| Bevy | `Cargo.toml` with a `bevy` dependency | — | medium |
| GameMaker | `*.yyp` in the root only | — | medium |
| Phaser, PixiJS, three.js, Babylon.js, PlayCanvas | `package.json` dependency `phaser`, `pixi.js`, `three`, `@babylonjs/core` or `babylonjs`, `playcanvas` (first in that order) | the dependency's version range | low |
| Defold | `game.project` | — | high |
| LÖVE | `conf.lua`, or `main.lua` calling `love.*(` | — | medium |
| pygame | a `*.py` file with `import pygame` | — | medium |
| Roblox | `*.rbxl`, `*.rbxlx` or `*.project.json` | — | medium |

The detection names its signal (for example `project.godot` or `game/package.json (phaser)`). The order follows
the pack's `router/references/engine-detection.md`; task-specific ambiguities are left to the router.

For a Forge World project, detection reads the checked local source checkout. In a folder of repositories each
repository is detected and set separately; the folder itself has no setting.

## Override

The folder page's **Gamedev** card shows the detection and an **Auto / On / Off** override. Agents use
`set_gamedev_skills`; `get_project` reports `gamedev` with the setting, the detection and whether guidance is
active.

| Setting | Guidance is active when | Stored |
| --- | --- | --- |
| Auto (default) | an engine is detected | nothing (the key is removed) |
| On | always; without a detection the agent is told the person set it On | `gamedevSkills: "on"` in `project.json` |
| Off | never | `gamedevSkills: "off"` in `project.json` |

Older strict readers can reject an explicit override; return the setting to Auto before sharing the record with
those builds. A change applies to the next chat or claim; running agents keep the guidance they started with.

## What each agent kind receives

The same text, a `## Video game project` section from `src/core/gamedevGuidance.ts`, goes to every agent kind,
built for exactly the project or repositories it works on:

- **Hosted chats** (terminal and GUI chats started from the desktop): the section is added to the chat's launch
  instructions for the chat's folder (`src/main/gamedev/chatGamedevGuidance.ts`). In a folder of repositories it
  covers every repository that is not missing. A CLI that takes no instructions flag receives it as its first
  input. If the pack's `router/SKILL.md` is missing, the chat gets no gamedev section and the app logs one warning.
- **Epic ticket and acceptance packets** (`claim_ticket`): the packet's optional `gamedev` field,
  `{ instructions }`, covers exactly the repository or repositories the claim names (or the project itself).
- **Kanban card packets**: the same `gamedev` field for the card's repositories that are not missing.
- **Workers and reviewers**: the orchestrator copies `gamedev.instructions` verbatim into each worker's and
  reviewer's task text (`skills/orchestrator.md`); workers and reviewers read it before touching game code and
  apply it only to the repositories named in their claim (`skills/worker.md`, `skills/reviewer.md`).

With no active scope the field and the section are left out entirely. For each active scope the section names
the engine and version, the detection signal, the official agent surface, and (when the pack covers the engine)
the absolute paths of `router/SKILL.md` and `skills/`. The agent reads the router first, then only the 2–3
skills it picks, and passes the detected engine to the router instead of detecting it again. The pack is
reference guidance, subordinate to the Dark Mechanicus instructions and the ticket's scope.

### Agent surfaces

Shared by the Gamedev card and the guidance (`GAME_AGENT_SURFACES` in `src/shared/domain/gamedev.ts`):

| Engine | Official agent surface |
| --- | --- |
| Unreal | Unreal MCP (editor plugin, HTTP on loopback) and editor Python |
| Unity | Unity CLI (`unity command`, `unity eval`, `unity build`, `unity test`) |
| Godot | godot CLI (`--headless --import`, `--headless --check-only --script`, `--export-release`, `--write-movie`), GDScript LSP/DAP |
| Bevy | Bevy Remote Protocol (`bevy_remote`; the game must add `RemotePlugin`) |
| Defold | editor HTTP API (`/openapi.json`) and `bob` |

Other engines have no surface line. Dark Mechanicus only names the surface; it does not install or connect it.

### No pack skills

The pack has no skills for GameMaker, Babylon.js or PlayCanvas (`hasGamedevPackSkills`). For those engines the
guidance says `detected; no pack skills for this engine` and does not point at the router. The router is named
when at least one active scope is covered by the pack, or when a scope is set On without a detection.

## Where the pack lives

| Build | Path |
| --- | --- |
| Development (`npm run dev`, built headless entries outside `app.asar`) | `resources/gamedev-skills` in the checkout |
| Packaged | `<resources>/gamedev-skills`, copied by electron-builder `extraResources`, outside `app.asar` so external agent processes can read it |

The pack holds `router/`, `skills/`, `LICENSE`, `NOTICE` and `SOURCE.json`
(`repository`, `tag`, `commit`, `syncedAt`), read by `readPackSource` in `src/main/gamedev/gamedevPack.ts`.

## Refresh the pack

1. Pick the upstream tag and its commit. Run, with network access to `api.github.com` and `codeload.github.com`:

   ```sh
   node scripts/sync-gamedev-skills.mjs --source gamedev --tag v2.0.0 --commit 2ee85183666929223cc8b1bdb53da5e7d3fb4804
   ```

   (in general `--tag vX --commit <sha>`). The script resolves the tag (peeling annotated tags) and refuses it
   before downloading anything if it does not resolve to `--commit`, leaving the current pack untouched. Then
   it downloads that commit's archive, extracts only `router/`, `skills/`, `LICENSE` and `NOTICE`, rejects
   anything that is not a regular file or directory, and replaces `resources/gamedev-skills` with the result
   and a new `SOURCE.json`.
2. Review the diff: `git diff --stat resources/gamedev-skills` and then the changed skill text. Rerunning the
   same pin keeps the existing `syncedAt`, so it leaves no diff; a new pin records the new tag, commit and time.
3. Update the `awesome-gamedev-agent-skills` section of `THIRD_PARTY_NOTICES.md`: the tag, the commit, and
   the upstream `LICENSE`/`NOTICE` text if they changed.
4. If the new router changes its engine-detection order or its skill coverage, update `gameDetection.ts`,
   `hasGamedevPackSkills` and the tables above to match.

## Trust

The pack is third-party text, Apache-2.0 licensed. It is pinned to a reviewed tag and commit, refreshed only by a
maintainer running the script above and committing the reviewed diff. The app makes no network request for it
at runtime and never executes it; agents are told it is reference guidance below the Dark Mechanicus
instructions and the ticket's scope.
