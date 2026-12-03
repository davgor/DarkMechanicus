# 0010 — Antics art: made with the person's Codex ImageGen, one identity per role, committed at display size

- **Status:** accepted
- **Date:** 2026-11-29

## Context

Antics ([design](../design/antics.md)) draws a chat's agents as chibi characters in a workshop scene behind the GUI
chat's glass. It needed new art: four persona identities (Lexmechanic, Inquisitor, Servitor, Techmarine), motion
atlases for the Magos, an Acolyte `wave`, and a scene of a backdrop and 18 props. The existing mascot and the Cults
Magos were made with the built-in ImageGen of the person's signed-in Codex, and the person set the mascot's quality
standard for every asset (consistent identity, true alpha, per-frame foot anchors, no clipping, recorded provenance,
every image inspected, no hand-painted edits or vector stand-ins). The repository has no Git LFS, so every committed
byte stays in its history, and ImageGen writes full-size images (about 2 MB each; 121 MB for the sprint's art).

## Decision

- **Art is made at development time only, through the person's signed-in Codex ImageGen.** The app never generates
  images. Agents never handle an API key and there is no fallback to one; a Codex usage limit is reported as a
  blocker, never worked around by another route. `scripts/antics/imagegen.mjs`, proven by DM-1072's
  [probe](../reports/antics-imagegen-probe.md), is the one way an agent drives it.
- **Codex discovery.** The wrapper resolves Codex on every run: `codex.exe` (or `codex` on POSIX) on PATH, then the
  `OpenAI.Codex` app package's bundled CLI, then `CODEX_CLI_PATH` in `~/.codex/config.toml`. An npm `codex.cmd` shim is
  ignored, since it cannot be spawned without a shell.
- **Containment.** Every run is `codex exec --json --skip-git-repo-check --sandbox read-only`, started in a fresh empty
  temp folder (so no repository's `.codex/config.toml` loads), with every MCP server and plugin named in the person's
  `config.toml` disabled by `-c` inline-table overrides (a definition the wrapper cannot read refuses the run), `-c
  notify=[]`, `--disable` for the plugins, remote-plugin, apps, computer-use and browser features, and
  `OPENAI_API_KEY`/`CODEX_API_KEY` deleted from the child's environment. The person's config is only read. Outputs are
  taken from the run's own session directory, never by modification time.
- **One identity per role, app-wide.** The Acolyte is the existing mascot and the Magos the canonical Cults Magos;
  their shipped art is reused, never regenerated. Each new persona has one identity master in `build/antics/` that
  every one of its atlases is generated from ([art bible](../antics/art-bible.md#one-identity-per-role)).
- **Generation budget.** At most 3 generations and 2 edits per atlas or scene layer, then a blocker with the best
  candidate; a sprint ceiling of 180 ImageGen calls. Sprint 6 used 76 generations and 4 edits
  ([counts](../antics/README.md#generation-budget)).
- **Size: display-size copies, originals archived (the person's decision of 2026-11-29).** With no LFS, the repository
  holds display-size copies made by `scripts/antics/downscale.mjs` (a deterministic box filter over premultiplied
  alpha, so an original's sha256 and the recipe reproduce the committed sha256), and the full-size ImageGen originals
  live in `antics-art-originals-s6.zip` on the `antics-art-originals-s6` GitHub prerelease, never marked Latest.
  `downscale.mjs --report` measures the committed bytes against DM-1174's 20 MB check; the 26.26 MB measured in scope
  was approved before the commit ([art-originals.md](../antics/art-originals.md#bytes)). The sprint lands on `main` as
  one squash commit, so `main` receives only the display-size files.
- **The C2PA check.** ImageGen writes a C2PA manifest (`caBX` chunk) that any edit or re-encode drops, so its presence
  shows an image is ImageGen's own output. `scripts/antics/check-atlas.mjs` requires it on the archived originals
  (`--originals <zip|dir>`), together with the sha256 in the provenance docs and `downscale.json` and an exact
  reproduction of each committed file through the recipe. The committed display-size copies carry no manifest; the
  pre-existing full-size mascot and Cults sheets still carry theirs and are still checked for it.

## Consequences

- Regenerating or adding art needs the person's signed-in Codex on the development machine; CI never generates.
- Any new or changed asset needs its provenance record, its `downscale.json` entry and a passing
  `check-atlas.mjs --originals` run against an archive that holds its original; a new archive is a new release asset.
- A change that draws a layer larger than its recorded display size must update its `downscale.json` entry and may
  need a smaller factor, and the scene unit's 1.2 px cap (`MAX_STAGE_HEIGHT` in `sceneMap.ts`) is what keeps the
  committed sizes and the contrast proof valid on large windows.
