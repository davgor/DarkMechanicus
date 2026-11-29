# Antics art originals and display-size copies (DM-1174)

Sprint 6's Antics art came from Codex ImageGen at full size (1536×1024 atlases and 1254–1536 px scene layers, about
2 MB each, 121 MB in all). The person decided on 2026-11-29 (plan revision 24) to commit **display-size copies** and keep
the **full-size ImageGen originals, with their C2PA manifests,** as a GitHub release asset. This page is the record of
both: where the originals are, how the committed files are made from them, and how to check that they still match.

## The archive

| | |
| --- | --- |
| Release | [`antics-art-originals-s6`](https://github.com/davgor/DarkMechanicus/releases/tag/antics-art-originals-s6) (prerelease, never Latest) |
| Asset | [`antics-art-originals-s6.zip`](https://github.com/davgor/DarkMechanicus/releases/download/antics-art-originals-s6/antics-art-originals-s6.zip) |
| sha256 | `bb09a9cd8cd56b292350c23afb920fe26875414b014607de7129c526cce18e38` |
| Bytes | 121,059,629 |
| Contents | 59 PNGs and the 6 pre-downscale `atlas.json` files, laid out by repository path |
| Source | the git blobs at `sprint/agent-gui-s6` `1118b5afb6f1cfc053b8c6ad29221e06a0c5a060`, byte-identical to the ImageGen outputs |

`node scripts/antics/downscale.mjs --pack <out.zip> --rev 1118b5af` rebuilds the same zip byte for byte (stored
entries, sorted paths, a fixed 1980 timestamp). Before packing, every PNG's sha256 was matched against the "committed =
ImageGen output" sha256 in its provenance doc (all 59 matched) and against `~/.codex/generated_images`.

**Not a product release.** The app's updater (electron-updater's GitHub provider, `src/main/autoUpdate.ts`,
`package.json` `build.publish`) follows `releases/latest`. The release was created with `gh release create
antics-art-originals-s6 --prerelease --latest=false`; afterwards `gh release list` showed `isLatest: false,
isPrerelease: true` for it and `releases/latest` still named the product release `v0.98.0`. A later product release
becomes Latest as usual; nobody should ever mark this one Latest.

## Scope

- **In:** every PNG under `src/renderer/src/assets/antics/**` (the scene layers and the Magos, Lexmechanic, Inquisitor,
  Servitor and Techmarine atlases) and the Acolyte's `src/renderer/src/assets/mascot/wave.png` (DM-1076), each listed in
  `src/renderer/src/assets/antics/downscale.json`.
- **Out, by decision:** the mascot's earlier atlases (idle, walk, run, jump, climb, stumble, drill, salute, type) and the
  Cults atlases under `src/renderer/src/assets/magos/` that the Magos's `idle` and `herd` reuse by relative path. They
  are already on `main`, so shrinking them saves nothing in `main`'s history and would rewrite shipped art. The identity
  masters (`build/antics/*-master.png`, 5.3 MB) are outside the person's scope too: they stay as committed, and
  `downscale.mjs --report` lists their bytes.

## The recipe (`antics-box-premultiplied@1`)

`scripts/antics/downscale.mjs` is pure Node (`node:zlib`, `decodePng` from `scripts/mascotFrames.mjs`; no `sharp`):

1. decode the original to 8-bit RGBA;
2. downscale by the integer factor F with a box (area-average) filter over **premultiplied alpha**: each output pixel's
   alpha is the block's mean alpha and its colour the alpha-weighted mean colour, every division rounded half up, so a
   transparent edge picks up no dark or bright halo;
3. encode an 8-bit RGBA, non-interlaced PNG with every row Paeth-filtered, one zlib stream at level 9 (memLevel 9,
   default strategy) and only `IHDR`, `IDAT` and `IEND` (no time, text or C2PA chunk).

The output is a pure function of the original bytes and F, so the original's sha256 plus the recipe reproduce the
committed sha256. F = 1 keeps the original bytes unchanged. `downscale.mjs --apply <zip|folder>` writes every committed
file and atlas and fills in `downscale.json` (path, recipe, factor, original and committed sha256, bytes and size).

**Atlases.** F divides 512, so a sheet becomes 1536/F × 1024/F with 512/F cells. Every frame `x`, `y`, `width`,
`height` and every `footAnchor` (frame and clip level) is divided by F exactly, fractions kept (a 465 anchor becomes
232.5 at F = 2); `renderScale` is unchanged. Where every clip of an atlas is downscaled, the atlas `cell` is divided;
where an atlas mixes full-size and display-size sheets (the Magos's reused Cults `idle`/`herd`, the mascot's `wave`),
each downscaled clip carries its own `cell`, which `spritePlacement` (`src/renderer/src/mascot/sprite.ts`) prefers.
`spritePlacement` scales by `cellSize / cell.width`, so the rendered CSS size and the anchor position are unchanged;
`sprite.test.ts` proves it for every committed persona atlas and `wave`.

## Factors

**Actors: F = 2 (256 px cells).** The largest dooder is drawn at `cellSize × renderScale × stage scale` = 100 × 1 × 1.2
= 120 CSS px per cell (every in-scope clip has `renderScale` 1; the scene unit is stage height / 900, 1.2 at a
1920×1080 stage, per DM-1082's `scene.json`), which is 180 device px at 150 % DPI. F = 4 keeps 128 px cells, below 180,
so the ticket's 150 % rule rejects it: 4× dooders would be upscaled 1.4× and look soft, which breaks the mascot's
quality standard the person set for all Antics art. F = 2 is the only factor of 512 that meets the rule.

**Scene layers: per layer.** Each layer keeps at least its largest display size in device pixels at 150 % DPI on a
1920×1080 stage. The sizes are measured with `layoutScene` (`src/renderer/src/antics/sceneMap.ts`) over the integrated
`scene.json` (DM-1082): the whole image rectangle each prop is drawn from (scene unit 1.2 px), the largest over its
placements. F is the factor chosen first and still holds at the integrated sizes; no factor changed when DM-1082 landed.
The backdrop is laid out with CSS `cover` (1920×1280 CSS px at 1920×1080), already above its 1536×1024 original, so it
keeps F = 1, as do the ladder (stretched to 570 CSS px tall) and the catwalk. `downscale.json` records each layer's
`display.cssWidth`/`cssHeight` and the reason, and `check-atlas.mjs --scene` fails a layer committed below 1.5× that size
(or below the original, when the layer is shown larger than its original). **Any change that enlarges a layer in
`scene.json` must update its entry.**

| Layer | Original | Largest CSS size | Device size at 150 % | F | Committed |
| --- | --- | --- | --- | --- | --- |
| backdrop | 1536×1024 | 1920×1280 (`cover`) | 2880×1920 | 1 | 1536×1024 |
| ladder | 1024×1536 | 196×570 | 294×855 | 1 | 1024×1536 |
| platform-catwalk | 1536×1024 | 541×361 | 812×542 | 1 | 1536×1024 |
| door | 1024×1536 | 218×327 | 327×491 | 2 | 512×768 |
| joke-file-a-ticket | 1024×1536 | 238×356 | 357×534 | 2 | 512×768 |
| joke-tomb-tours | 1536×1024 | 267×178 | 401×267 | 2 | 768×512 |
| platform-girder | 1536×1024 | 435×290 | 653×435 | 2 | 768×512 |
| cogitator-a, -b, -c, crate-stack, cargo-hopper, joke-no-necrons, joke-lost-and-found, joke-do-not-wake, joke-rite-7 | 1254×1254 | ≤ 215×215 | ≤ 323×323 | 3 | 418×418 |
| cog-pile, incense-burner, servo-skull | 1254×1254 | ≤ 121×121 | ≤ 182×182 | 6 | 209×209 |

## Bytes

`node scripts/antics/downscale.mjs --report` prints every file, folder and total; at this commit:

| Folder | Files | Original bytes | Committed bytes |
| --- | --- | --- | --- |
| `assets/antics/inquisitor` | 9 | 19,526,065 | 4,110,546 |
| `assets/antics/lexmechanic` | 7 | 15,975,162 | 3,172,826 |
| `assets/antics/magos` | 5 | 11,788,756 | 2,667,117 |
| `assets/antics/scene` | 19 | 30,368,058 | 7,485,430 |
| `assets/antics/servitor` | 9 | 20,274,385 | 4,022,151 |
| `assets/antics/techmarine` | 9 | 20,839,775 | 4,396,788 |
| `assets/mascot` (`wave.png`) | 1 | 2,194,793 | 404,233 |
| **In scope** | **59** | **120,966,994** | **26,259,091** |
| Identity masters (`build/antics`, unchanged) | 4 | — | 5,321,477 |

**Orchestrator-approved size:** 26,259,091 bytes (26.26 MB) in scope, 31,580,568 bytes (31.58 MB) with the unchanged
identity masters, over the ticket's 20 MB check. The orchestrator approved exactly this measured figure on 2026-11-29,
before the commit: the 150 % rule allows no smaller actor factor, and 26 MB in scope is still about a fifth of the
121 MB of originals.

## Checking

- `node scripts/antics/check-atlas.mjs <folder> [--role <role>] --originals <zip|folder>`: each original exists in the
  archive, carries C2PA (`caBX`), has the sha256 in its provenance doc and in `downscale.json`, and reproduces the
  committed file through the recipe; the original `atlas.json` divided by F equals the committed one; and the
  revision 19 geometric rules (corners, 4 px margins, 2 px foot anchors at 512 px cells) run on the originals. For the
  scene folder add `--scene`.
- Without `--originals` the committed files are checked for size, schema, manifest sha256 and roles, and the run prints
  "originals not checked". Committed display-size files carry no C2PA manifest; the pre-existing mascot and Cults
  atlases still carry it and are still held to it.

## History

The full-size blobs stay in the history of the commits already integrated on `sprint/agent-gui-s6` (DM-1073 to
DM-1079, DM-1115); that history is not rewritten. The sprint lands on `main` as one squash commit, so `main` only ever
receives the display-size files.
