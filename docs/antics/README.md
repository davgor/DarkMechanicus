# Antics art: index

The art the Antics stage draws behind GUI chats ([design](../design/antics.md)), how it was made and how to check it.
The decision behind it is [0010](../decisions/0010-antics-art.md).

## Rules and records

| Document | What it holds |
| --- | --- |
| [Art bible](art-bible.md) | One identity per role, the style rules, the action table, the atlas contract, the scene style and the blurred-display contrast rule, the prompt templates and the identity masters' provenance |
| [ImageGen probe](../reports/antics-imagegen-probe.md) | DM-1072's proof that an agent can drive the person's signed-in Codex ImageGen unattended: Codex discovery, the contained argv, where outputs land, no API key |
| [Originals and display-size copies](art-originals.md) | The `antics-art-originals-s6` release archive, the downscale recipe and factors, bytes, and how the committed files are checked against the originals |
| [Magos atlases](sprites-magos.md) | DM-1074: the Magos's motion atlases (its `idle` and `herd` reuse the Cults sheets) |
| [Lexmechanic atlases](sprites-lexmechanic.md) | DM-1075: the planner lead |
| [Inquisitor atlases](sprites-inquisitor.md) | DM-1077: reviewers |
| [Servitor atlases](sprites-servitor.md) | DM-1078: helpers and scouts |
| [Techmarine atlases](sprites-techmarine.md) | DM-1115: the repair lead and the visitor in its caller's scene |
| [Scene layers](sprites-scene.md) | DM-1079: the backdrop, cogitators, platforms, ladder, door, props and joke signs |
| [Acolyte `type` and `wave`](../mascot-sprites.md#acolyte-wave-dm-1076) | The Acolyte is the existing mascot: `type` is the mascot's DM-662 atlas ([Acolyte salute and type](../mascot-sprites.md#acolyte-salute-and-type-dm-662)) and `wave` is DM-1076's, both in docs/mascot-sprites.md |

## The pipeline

Art is made at development time only; the app never generates images, and no agent handles an API key.

1. **Generate** through the person's signed-in Codex built-in ImageGen, one generation per call and at most two at
   once, with the prompt templates of the art bible:

   ```sh
   node scripts/antics/imagegen.mjs --prompt-file <prompt.txt> --out <scratch dir> --name <role>-<item> \
     --ref <identity master> [--ref build/mechanicus-cute-master.png] --log <run.log>
   ```

   The wrapper finds Codex (PATH, then the `OpenAI.Codex` app package, then `CODEX_CLI_PATH`; `--codex` overrides),
   runs `codex exec --json --skip-git-repo-check --sandbox read-only` in a fresh empty temp folder with every MCP server
   and plugin off, the `notify` hook emptied, the plugin, app, browser and computer-use features disabled and
   `OPENAI_API_KEY`/`CODEX_API_KEY` deleted from the child's environment, and copies the PNGs of that run's own
   session (`$CODEX_HOME/generated_images/<session id>/`) into `--out`.
2. **Record provenance.** The wrapper appends one record per PNG to `<out>/provenance.json` (session id, source and
   output sha256, size, C2PA presence, Codex version and route, argv, prompt, the `image_gen` calls, references,
   timings). Copy the session id, file, sha256 and prompt into the role's provenance document above. Open and inspect
   every image before keeping it.
3. **Downscale.** The repository holds display-size copies. `scripts/antics/downscale.mjs --apply <originals zip|dir>`
   writes every in-scope committed file and atlas with the `antics-box-premultiplied@1` recipe at the factor in
   `src/renderer/src/assets/antics/downscale.json`, and fills in each original and committed sha256 and size there;
   `--report` prints bytes per file, folder and total; `--pack <out.zip> --rev <rev>` rebuilds the originals archive
   from git blobs. The originals, with their C2PA manifests, are on the
   [`antics-art-originals-s6`](https://github.com/davgor/DarkMechanicus/releases/tag/antics-art-originals-s6) release
   (prerelease, never Latest); see [art-originals.md](art-originals.md).
4. **Check** with `scripts/antics/check-atlas.mjs`:
   - `node scripts/antics/check-atlas.mjs <atlas folder> --role <role> [--originals <zip|dir>]`: the atlas contract;
     with `--originals`, each archived original exists, carries C2PA (`caBX`), matches the provenance and manifest
     sha256 and reproduces the committed file through the recipe, and the geometric rules run on the originals.
     Without it the run checks the committed files and says the originals were not checked.
   - `node scripts/antics/check-atlas.mjs src/renderer/src/assets/antics/scene --scene [--max-luminance] [--originals <zip|dir>]`:
     the scene layers, including each layer's largest display size and the blurred-display contrast rule.
   - `node scripts/antics/check-atlas.mjs --contrast-set`: the blurred-display rule (`scripts/antics/contrast.mjs`,
     `blurredDisplay`) over every scene layer, actor sheet and the bubble fill; it reports the lightest pane alpha that
     passes, which `--glass-bg-pane-antics` (0.86) is held to.
5. **Preview and test.** `preview/antics/actions.html` and `preview/antics/scene.html` (see
   [Preview and checks](art-bible.md#preview-and-checks)); `npx vitest run src/renderer/src/antics/atlases.test.ts
   src/renderer/src/antics/sceneContrast.test.ts`.

## Generation budget

The ceiling was 180 ImageGen calls for the sprint, with at most 3 generations and 2 edits per atlas or scene layer.
Actual use, from each provenance document: the probe 5 generations and 2 edits; the four identity masters 4; the Magos
5 and 1 edit; the Lexmechanic 8; the Inquisitor 11; the Servitor 11; the Techmarine 10; the scene 19; the Acolyte's
`wave` 3 and 1 edit. In all **76 generations and 4 edits (80 calls)** of the 180.
