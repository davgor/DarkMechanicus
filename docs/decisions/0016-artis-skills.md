# 0016 — Artis skills: vendor EL4CTEO/blender-skills v1.4.1, author five `artis-*` skills, gate GLBs with the pure-JS validator

- **Status:** accepted (pending review of DM-1195)
- **Date:** 2026-12-04
- **Ticket:** DM-1195 (epic "Artis", Sprint 1, research)

## Context

Artis (epic `ep_01m91c067tkqzdfmyq97pkx29t`) turns a prompt into concept images, a 3D model and a validated GLB, and
finishes the model in Blender. It needs modelling and rendering guidance. This record decides which third-party skills
the app vendors (pinned, licence-checked, read-only in the app's resources, like `resources/gamedev-skills`) and which
skills Artis authors. Rigging, animation and engine export stay in the gamedev epic.

The coverage Artis needs: brief and concept prompting; reference-image setup; block-out and hard-surface modelling; mesh
cleanup after image-to-3D (decimate, remesh, normals, manifold, scale/origin); UV unwrapping and PBR baking; materials;
lighting and turntable rendering; the front / three-quarter / side self-check with a defect checklist; GLB export and
validation (Khronos glTF-Validator, glTF Transform); provenance.

The vendoring rule from the ticket: only MIT, Apache-2.0, BSD or CC0 is vendorable, and the licence is read from the
actual `LICENSE` file at the pinned commit.

### Host and tools (recorded before probing)

| Item | Observed |
| --- | --- |
| `sw_vers` | macOS 27.2.1, build 26B131 |
| `uname -m` | `arm64` (Apple M1 Max, 64 GB, `sysctl hw.memsize` = 68719476736) |
| Rosetta | not installed: `arch -x86_64 /usr/bin/true` → `Bad CPU type in executable` |
| Tools | node v24.8.0, npm 11.6.0, git 2.54.0 (Apple Git-157), gh 2.96.0, system python3 3.9.6, omp 19.2.1 |
| Blender (probe only) | 5.3.0 (`blender-5.3.0-macos-arm64.dmg`, sha256 `2d802b54766741e612cead50b03ebbc8eb64dadc71eda932573d256b8a784720`, matches `download.blender.org/release/Blender5.3/blender-5.3.0.sha256`), build hash `02f0899d78e3`, Python 3.13.13; mounted read-only from the scratch folder, run with `--factory-startup` and `BLENDER_USER_RESOURCES` inside the scratch folder |
| Current Python API | `docs.blender.org/api/current` title: "Blender 5.3 Python API Documentation" |

### Containment

Everything was cloned, downloaded and installed into `$TMPDIR/artis-probe-at_01m91hxf91tayt7xr4tq4he1cc/` with an
isolated npm cache (`npm_config_cache` in the scratch folder) and Blender user resources in the scratch folder. Nothing
was written to `/Applications`, `~/.omp`, `~/.claude`, `~/.codex` or the repository; no install script of any candidate
was run. The DMG was detached and the scratch folder removed at the end (see [Clean-up](#clean-up)). Investigation ran
from 22:14 to 23:10 UTC (about 56 minutes of the 120-minute limit).

## Q1. Candidates: licence, pinned commit, activity, size, coverage and refused instructions

### Commands

```sh
S=$TMPDIR/artis-probe-at_01m91hxf91tayt7xr4tq4he1cc
for r in proyecto26/blender-ai-plugin edemaistre/blender-expert-skills EL4CTEO/blender-skills arjun988/blender-skills; do
  git clone -q --filter=blob:none https://github.com/$r $S/$(echo $r | tr / _)
done
git clone -q https://projects.blender.org/lab/blender_mcp.git $S/lab_blender_mcp
git -C <clone> log -1 --format='%H %cI %s'; git -C <clone> show <commit>:LICENSE | shasum -a 256
gh api repos/<owner>/<repo> --jq '{license: .license.spdx_id, pushed_at, stargazers_count}'
git -C <clone> ls-tree -r -l <commit> <dir> | awk '{s+=$4;c++} END {print c, s}'   # files, bytes
```

### Licence and pins (read from the `LICENSE` file at the pinned commit)

| Candidate | Pinned commit (date) | `LICENSE` at that commit | sha256 of `LICENSE` | Vendorable |
| --- | --- | --- | --- | --- |
| `resources/gamedev-skills` ([awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)), already vendored | tag `v2.0.0`, `2ee85183666929223cc8b1bdb53da5e7d3fb4804` (`SOURCE.json`, synced 2026-11-29) | Apache License 2.0 | `6f82dcfeb95a1c0a0452180a3b16f21bf82111780018fed59d95a052b5b75f6c` (vendored copy and `gh api .../contents/LICENSE?ref=2ee8518…` agree) | yes (already) |
| [`EL4CTEO/blender-skills`](https://github.com/EL4CTEO/blender-skills) | tag `v1.4.1`, `1d06282f6dbacc9b6cad1d94722a421cd807c687` (2026-12-03); HEAD `71f20f214239fa50b39b5a5fce7bc374899c9848` differs only in `README.md` (`git diff --quiet v1.4.1 HEAD -- skills LICENSE` → identical) | MIT, "Copyright (c) 2026 EL4CTEO"; skill frontmatter `license: MIT`; `package.json` `"license": "MIT"` | `d81d0037e3a29a01ccfefaae420d5ba73e905cabf3995700e9075c7205c06cc5` (same at v1.4.1 and HEAD) | **yes** |
| [`proyecto26/blender-ai-plugin`](https://github.com/proyecto26/blender-ai-plugin) | `2075bdaec0cf5e788dc2be07b5f1d6c1b8e054be` (2026-11-16, no tags) | MIT, "Copyright (c) 2026 Proyecto 26" and "Copyright (c) 2026 blender-skills contributors (original skill pack by arjun988)" | `6d67bb1f95df1bddc3ee2fea5196a68694910a0705890072da906c9a8de4311a` | yes (not chosen) |
| [`arjun988/blender-skills`](https://github.com/arjun988/blender-skills) | `904f095d8f36a6e72adaebb08d07f884a074743d` (2026-11-06) | MIT, "Copyright (c) 2026 blender-skills contributors" | `693a17a74eacc8ad849d248356fba7fab357b0bef5c94f783029033ab2d950d7` | yes (not chosen) |
| [`edemaistre/blender-expert-skills`](https://github.com/edemaistre/blender-expert-skills) | `2c03822b33152cebe2f8fce2dded39de4ad8265c` (2026-09-24, "Release v0.1") | **none**: `git ls-tree -r --name-only HEAD \| grep -ciE 'licen\|copying'` → `0`; `gh api repos/edemaistre/blender-expert-skills/license` → `404 Not Found`; repo `license: null`; no licence statement in `README.md` | — | **no** (all rights reserved) |
| [Blender Lab MCP](https://projects.blender.org/lab/blender_mcp) (`lab/blender_mcp`, the only "skills" it publishes are `mcp/blmcp/data/prompts.yml` and bundled API/manual RST) | `dbbf836ad4b1025f14a2b3b504c43903f39e0b04` (2026-09-29, "Include GPL3+ license"; latest tag `v1.0.3`) | GNU GPL v3; add-on manifest `license = ["SPDX:GPL-3.0-or-later"]` | `8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903` | **no** (GPL is outside the MIT/Apache/BSD/CC0 rule; it is a tool Artis may *run*, decided by DM-1192, not text the app vendors) |

### Activity, targets, MCP and size

| Candidate | Last activity | Commits / stars | Blender targeted | MCP it assumes | Size (files, bytes at pin) |
| --- | --- | --- | --- | --- | --- |
| gamedev `create-game-assets` | upstream pushed 2026-12-04 (`523eb36`); vendored pin 2026-11-29 | — / 13,314 | none (tool-agnostic; no `bpy` in the skill: `grep -c bpy` → 0 in `SKILL.md` and all four references) | none | whole pack 80 skills, 2.4 MB (already shipped) |
| EL4CTEO | 2026-12-03 | 30 / 4,805 (first commit 2026-10-14) | "Blender 5.2 LTS or newer, verified on 5.3" (`blender-core` frontmatter `compatibility`) | optional "blender-mcp" `execute_blender_code` and a `look` tool (mcp-for-blender's); every script also runs headless through `blender-core/scripts/run_in_blender.py` | `skills/`: 28 skills, 115 files, 733,719 bytes; modelling/rendering subset of 13 skills: 50 files, 302,417 bytes |
| proyecto26 | 2026-11-16 | 293 / 6 | "Blender 5.2+", tested on 5.2.3 LTS, some rows measured on 5.3.0 | official Blender Lab MCP (`execute_blender_code`, `execute_blender_code_for_cli`, `get_objects_summary`) | `skills/`: 98 skills, 357 files, 1,487,404 bytes (repository 18.3 MB) |
| arjun988 | 2026-11-06 | 16 / 5,923 | none stated | community `ahujasid/blender-mcp` (socket on 9876, telemetry unless `DISABLE_TELEMETRY`, Sketchfab and Hyper3D keys) | `.claude/skills/`: 95 skills, 269 files, 299,189 bytes |
| edemaistre | 2026-09-24 | 3 / 8 | "Blender 5.2 LTS (tested on 5.2.1)" | a generic "MCP bridge"; mostly headless | 13 skills, 82 files, 2,181,235 bytes |
| Blender Lab MCP | 2026-09-29 | 106 / 41 | add-on `blender_version_min = "5.1.0"`; bundled API docs are "Blender 5.2 Python API Documentation" | itself | 4,712 files, 16.8 MB |

### Spot-read: two skills each against Blender 5.3's Python API

Method, applied to every spot-read skill:

1. **Operators exist in 5.3.** Every `bpy.ops.<module>.<op>` used in the spot-read skills (46 distinct calls across
   EL4CTEO, proyecto26, edemaistre and arjun988) was extracted with `grep -rhoE 'bpy\.ops\.[a-z_0-9]+\.[a-z_0-9]+'` and
   compared with the operator list of each module page under `docs.blender.org/api/current/bpy.ops.<module>.html`
   (680 operators): **0 missing**.
2. **Exporter arguments exist in 5.3.** Every `export_*=` keyword passed to an exporter was compared with the 99
   parameters of `bpy.ops.export_scene.gltf` on the 5.3 page; the only non-glTF names (`export_animation`,
   `export_selected_objects`, `export_armatures`, `export_shapekeys`, `export_textures_mode`) belong to
   `wm.usd_export`/`wm.obj_export` and are on the 5.3 `bpy.ops.wm` page.
3. **Principled BSDF sockets.** No spot-read code indexes a removed socket (`"Specular"`, `"Emission"`, `"Subsurface"`,
   `"Clearcoat"`, `"Transmission"`, `"Sheen"`); every `bsdf.inputs["…"]` name is one of the 5.x names.
4. **Removed APIs.** `use_auto_smooth`, `BLENDER_EEVEE_NEXT`, `scene.node_tree`, `import bgl` appear only in the
   packs' own "old → new" tables, except where noted below. Confirmed on Blender 5.3.0:

   ```text
   $ Blender -b --factory-startup -P facts.py
   {"mesh.use_auto_smooth":false,"scene.node_tree":false,"BLENDER_EEVEE_NEXT":"TypeError",
    "engines_static":["BLENDER_EEVEE"],"bsdf_has_Specular":false,"bsdf_has_Emission":false,
    "bsdf_has_Emission Color":true,"gltf_exporter":true}
   ```

5. **Run it.** Where a skill ships scripts, they were run headless on Blender 5.3.0 against a primitive and the GLB they
   wrote was validated (Q3's gate).

| Candidate | Skill 1 | Skill 2 | Result |
| --- | --- | --- | --- |
| gamedev | `create-game-assets/references/provenance.md`: per-asset record (source, tool/model/version, prompt, licence, edits, approval), "do not treat free or model-generated as a licence", C2PA preservation | `references/art-direction.md` + `three-d-pipeline.md`: shape/silhouette/value/material/light axes; geometry gates (non-manifold, inverted normals, origin, units), "generated 3D caution" | No `bpy` (API check not applicable). Good, tool-agnostic brief and provenance policy; no Blender procedure. Serves brief and provenance. |
| EL4CTEO | `blender-retopology-uv` (auto retopo `quadriflow`/`decimate`/`planar`; seams, `min_stretch` = `MINIMUM_STRETCH` which is in 5.3's `uv.unwrap`, texel density, pixel-margin packing) | `blender-asset-qa` (`qa_check.py`: z-fighting, floating parts, normals, non-manifold, degenerate, n-gons, unapplied scale, UVs, materials; `review_shots.py` multi-view sheet) — plus `blender-export-pipelines` | `uv_pack.run(method="smart")` → `ok`; `qa_check.run(profile="game")` → `{"pass": true, "errors": []}`; `export_asset.run(preset="gltf")` → GLB 19,848 bytes, **validator 0 errors, 0 warnings**, 284 triangles; `review_shots.run(views=["front","three_quarter","right"])` → 768×256 PNG with 3 views in 2 s; `run_in_blender.py --expr` with `BLENDER_EXE` set → `5.3.0`. No stale API in code. Best fit: concise (13-skill subset: 855 lines of `SKILL.md`), scripted, 5.3-verified, MCP-optional. |
| proyecto26 | `blender-mcp-workflow` (script contract, `blender-5-api-notes.md` "verified live against 5.2.3", reference-image match loop, `validate_asset.py`, `capture_views.py`) | `export-pipeline` (`export_asset.py` engine presets, read-back verify) — plus `uv-workflow` | `uv_unwrap_check` (unwrap smart) → `WARN` verdict with report; `validate_asset` → `WARN` (no naming prefix/UV fields on a bare cylinder, expected); `export_asset(engine="web")` → `verify.ok: true`, **validator 0 errors**, 92 triangles. No stale API in skill code (`em.outputs["Emission"]` is the Emission *shader node* output, which still exists). Strong quality, but 98 skills, mostly genre/style/film, and it is a fork of arjun988 (shared copyright). |
| arjun988 | `blender-modeler` | `export-pipeline` | Prose only: 0 `python` blocks and 0 `bpy.` lines in either. **Stale:** `blender-modeler/SKILL.md:107` "Enable Auto Smooth with appropriate angle (30°–60° hard surface)" — Auto Smooth was removed in 4.1 (`mesh.use_auto_smooth` absent in 5.3.0 above). Weak for an agent that must write `bpy`. |
| edemaistre | `blender-uv-baking` | `blender-hard-surface` | Imported `bx_audit`, `bx_uvbake` (39 public functions), `bx_hardsurface` (38) on 5.3.0 without error; 5.2-verified notes (`blender-5.2-deltas.md`) are accurate on 5.3 (EEVEE id, compositor group, `surface_render_method`). High quality, but **not vendorable** (no licence). |
| Blender Lab MCP | `mcp/blmcp/data/prompts.yml` (initial instructions: inspect first, never assume, prefer operators, mode/selection rules; no network, no install) | bundled API RST (`data/api/bpy.ops.object.rst`: `shade_auto_smooth(*, use_auto_smooth=True, angle=0.523599)`) | Matches the 5.3 docs signature exactly. Guidance, not a modelling skill set; GPL-3.0; not vendorable. |

### Instructions refused (none are vendored or followed)

| Candidate | Instruction | Why refused |
| --- | --- | --- |
| EL4CTEO | `README.md:35` `npx @el4cteo/blender-skills` installs into `~/.claude/skills` and `~/.agents/skills` (`install/install.sh`) | writes user-global agent config; `install/`, `bin/`, `tools/` are not vendored |
| EL4CTEO | `blender-pipeline-automation/SKILL.md:41` `pip install bpy==5.3.*` | global install (outside the vendored subset's use) |
| EL4CTEO | `blender-workflow-recipes/SKILL.md:33,51` source meshes with `generate_3d` / `import_asset` | mcp-for-blender's third-party generators and downloaders: an epic non-goal; Artis uses its own image-to-3D route (DM-1194) |
| EL4CTEO | `blender-asset-qa`: "MCP `look` with `mode="angles"`" | `look` is mcp-for-blender's tool; Artis uses the pack's headless `review_shots.py` or the chosen MCP's render tool |
| EL4CTEO | scripts default outputs next to the `.blend` or to `tempfile.gettempdir()` (`review_shots.py:43`); `run_in_blender.py` searches `~/Applications/Blender*.app` when `BLENDER_EXE` is unset | Artis always passes explicit output paths under `ArtStaging/<asset>/` and sets `BLENDER_EXE` to the installer's Blender |
| EL4CTEO | importing a script from the pack writes `__pycache__/` next to it (observed: 3 folders after one run) | would write into the signed, read-only app bundle; with `PYTHONDONTWRITEBYTECODE=1` plus `--python-use-system-env`, or `sys.dont_write_bytecode = True` before import, 0 folders were written |
| proyecto26 | `README.md:42` / `docs/BLENDER_MCP_SETUP.md:51` `claude mcp add --scope user …`; `pip install "git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp"` | user-global config, global install |
| arjun988 | `docs/BLENDER_MCP_SETUP.md`: ahujasid blender-mcp with telemetry on by default, Sketchfab/Hyper3D API keys | telemetry and paid/third-party generators |
| edemaistre | `README.md:14-22` symlink or copy into `~/.claude/skills`, `~/.agents/skills` | user-global config (and the pack has no licence) |

No candidate's skill text instructs a network fetch at run time inside the vendored EL4CTEO subset (`grep -rnE
'pip |npm |npx |curl|wget|urllib|requests|http\.client|telemetry|Path\.home'` over the 13 skills → only the
`run_in_blender.py` discovery paths above and a documentation link to the glTF viewer).

## Q2. Coverage map

"Vendor" means EL4CTEO/blender-skills at tag `v1.4.1`, commit `1d06282f6dbacc9b6cad1d94722a421cd807c687`, unless the row
says gamedev (`2ee85183666929223cc8b1bdb53da5e7d3fb4804`, already vendored).

| Coverage item | Decision | Evidence / note |
| --- | --- | --- |
| Brief and concept prompting | **author `artis-brief`** (DM-1197) and **`artis-concepts`** (DM-1202); **vendor (already) gamedev `create-game-assets/references/art-direction.md` at `2ee8518`** as their reference | No candidate has a model brief schema or turnaround prompts; art-direction.md has the axes |
| Reference-image setup | **author in `artis-blender-pipeline`** (DM-1204): load the four turnaround views as camera-aligned image empties in a `<asset>_ref` collection (`hide_render`), scaled to the brief's real-world size | No candidate sets up reference images: `grep -rlE "empty_display_type *= *['\"]IMAGE"` over EL4CTEO, proyecto26 and edemaistre → 0 files; EL4CTEO `blender-scene-setup` gives the collection convention (`Crate_ref … hide_render`) |
| Block-out and hard-surface modelling | **vendor `blender-scene-setup`, `blender-hardsurface-modeling`** | Mirror/Boolean Exact-Manifold/Bevel/Weighted Normal/Smooth by Angle stacks, all 5.3 operators exist |
| Mesh cleanup after image-to-3D (decimate, remesh, normals, manifold, scale/origin) | **vendor `blender-workflow-recipes` (§5 "Cleaning AI-generated / downloaded assets"), `blender-game-optimization`, `blender-retopology-uv` (`auto_retopo.py`), `blender-asset-qa`**; **author** the ordering, budget maths and scale/origin-from-brief in `artis-blender-pipeline` | `qa_check.py` passed on 5.3.0; recipe §5 steps 1-5 match the coverage list; Artis refuses step 1's `generate_3d` |
| UV unwrapping and PBR baking | **vendor `blender-retopology-uv`, `blender-texture-baking`** | `uv_pack.py` ran on 5.3.0; `MINIMUM_STRETCH` in 5.3's `uv.unwrap` |
| Materials | **vendor `blender-pbr-materials`, `blender-texturing`**; CC0 sources and licence policy **author `artis-asset-sourcing`** (DM-1204) | Principled socket names correct for 5.x |
| Lighting and turntable rendering | **vendor `blender-lighting-lookdev` (`turntable.py`), `blender-rendering`** | Engines `BLENDER_EEVEE`/`CYCLES`/`BLENDER_WORKBENCH` as 5.3 reports |
| Front / three-quarter / side self-check with defect checklist | **author in `artis-blender-pipeline`** (mandatory; checklist: holes, flipped normals, texture smearing, silhouette drift against the concept; attach with `add_attachment`), built on vendored `blender-asset-qa` (`qa_check.py`, `review_shots.py --views front three_quarter right`) | `review_shots.py` produced the three views on 5.3.0 in 2 s |
| GLB export and validation | **vendor `blender-export-pipelines`** (`--preset gltf`); **author `artis-asset-gate`** (DM-1208) using the Q3 pins | Exported GLB passed glTF-Validator with 0 errors |
| Provenance | **vendor (already) gamedev `create-game-assets/references/provenance.md` at `2ee8518`**; **author** the writer in `artis-asset-sourcing` / `artis-blender-pipeline` (DM-1204) and the inspect counts in `artis-asset-gate` (DM-1208) | — |
| Routing inside the pack | **vendor `blender-core`** (execution model, 5.x API table `references/api-changes-5x.md`, `run_in_blender.py`) | Every EL4CTEO skill says "the execution model is in `blender-core`" |

Vendor the whole `skills/` tree of EL4CTEO at `v1.4.1` plus `LICENSE` (115 files, 733,719 bytes), not only the 13
skills above: the 13 reference 15 other pack skills by name (`blender-geometry-nodes`, `blender-character-rigging`,
`blender-animation`, …), and a partial copy leaves dangling routes. Artis's instructions limit it to the 13
modelling/rendering skills; rigging and animation stay the gamedev epic's work. Each skill's `scripts/` already holds its
own copy of `_bpyx.py`, so `shared/` is not needed.

Not vendored: proyecto26 (vendorable and good, but it duplicates EL4CTEO's coverage at twice the size inside a
98-skill, genre-heavy pack, and mixing two script conventions — `runpy` + `ARGS` versus `import` + `run(**kw)` — would
confuse the agent); arjun988 (prose only, stale Auto Smooth advice); edemaistre (no licence); Blender Lab MCP prompts
(GPL-3.0).

## Q3. glTF-Validator and glTF Transform pins

### Commands and observed output

```sh
gh api repos/KhronosGroup/glTF-Validator/releases/tags/2.0.0-dev.3.10 --jq '.published_at, (.assets[] | "\(.name) \(.size)")'
# 2024-10-22T12:06:31Z; tag commit bcd52cc4ba5f333b2999a58f67cc05ddf28b4fb1 (latest release; repo licence Apache-2.0)
curl -sSLO …/gltf_validator-2.0.0-dev.3.10-macos64.tar.xz; curl -sSLO …/gltf_validator-2.0.0-dev.3.10-win64.zip
shasum -a 256 *
#   bce89ceea00b4d3191a8779018f41744b84a4539b127465d63ba83ad0f243fef  gltf_validator-2.0.0-dev.3.10-macos64.tar.xz
#   c5068f51205deedc28acc3529ee7e11ee60e853454f673093398eba80142202c  gltf_validator-2.0.0-dev.3.10-win64.zip
file gltf_validator win/gltf_validator.exe
#   gltf_validator: Mach-O 64-bit executable x86_64
#   win/gltf_validator.exe: PE32+ executable (console) x86-64, for MS Windows
./gltf_validator --version
#   bash: ./gltf_validator: Bad CPU type in executable          <- no arm64 build; this Mac has no Rosetta

npm install --no-audit --no-fund @gltf-transform/cli@4.5.1 gltf-validator@2.0.0-dev.3.10    # scratch, isolated cache
#   added 200 packages in 9s   (66 MB node_modules; sharp 0.35.6 + @img/sharp-darwin-arm64, @img/sharp-libvips-darwin-arm64 1.3.5)
npx --no-install gltf-transform --version                     # 4.5.1
npx --no-install gltf-transform validate probe.glb            # INFO/HINT none, rc 0
npx --no-install gltf-transform inspect probe.glb --format json
#   error: Invalid value for option --format. Expected one of 'pretty', 'csv', 'md', but got "json".

npm install --ignore-scripts @gltf-transform/core@4.5.1 gltf-validator@2.0.0-dev.3.10       # gate dependencies only
#   added 3 packages in 184ms; 2.4 MB; 0 *.node files
node gate.mjs probe.glb        # {"ok":true,"validator":"2.0.0-dev.3.10","warnings":0,"meshes":1,"materials":1,"textures":0,"triangles":1,"vertices":3}  rc 0
head -c 400 probe.glb > broken.glb; node gate.mjs broken.glb   # {"ok":false,"codes":["GLB_UNEXPECTED_END_OF_CHUNK_DATA"]}  rc 1
node gate.mjs el4_lantern.glb  # {"ok":true,…,"triangles":284,"vertices":528}   (exported by EL4CTEO on Blender 5.3.0)
node gate.mjs p26_lantern.glb  # {"ok":true,…,"triangles":92,"vertices":144}    (exported by proyecto26 on Blender 5.3.0)
```

`gate.mjs` (probe only) calls `validator.validateBytes()` and refuses on any severity-0 message, then reads the GLB with
`NodeIO().readBinary()` and counts meshes, materials, textures, vertices and `TRIANGLES`-mode triangles.

### Pins

| Package | Version | Licence | npm `integrity` | `npm pack` tarball sha256 | macOS arm64 | Windows x64 |
| --- | --- | --- | --- | --- | --- | --- |
| `gltf-validator` | `2.0.0-dev.3.10` (npm modified 2024-10-22; same build as GitHub release `2.0.0-dev.3.10`) | Apache-2.0 | `sha512-odJ4k0tRkGXiDGn78yDBg+fBbAIvBnXxh3RwAta0emSxGtyagFE8B4xELB1oYe3S5RD8Ci3uZAsZaascH2LAEQ==` | `4e03dbdc3bc0d1342afd5d2d7ae341a7e3474502ccb872b02dbbaddaee0fdec6` | **yes, observed** (pure JS: `gltf_validator.dart.js`, no dependencies, no `os`/`cpu`) | yes [INFERENCE: same pure-JS package, no native code; not executed on Windows — Windows CI runs the gate test] |
| `@gltf-transform/core` | `4.5.1` | MIT | `sha512-OWgBYssKHKoXMIrMb2N20jXqWRnMP9HdtcTFQBEAJtz4P+OOxx5fozl5eAeK7nktIs5uDE/lu4NbkE5VCZaR9g==` | `2fc4be506118926705a1a6390079cfeb91f7d785af1755b3d7913dec52540c3d` | **yes, observed** | yes [INFERENCE: pure JS] |
| `property-graph` (dependency of core) | `4.1.0` | MIT | `sha512-AvPcP7XECNWy4LGmFQ77k7un4lSKM4eS29PTvW4ck95uYeLxXPWJM7hLuBqK91FaHqCcgJvIUCuNJjjxKE7VKQ==` | `da552eabda86428786ac758b50e84daf1ba34c8f7b2516e15ea3467276a8b7c6` | yes | yes [INFERENCE] |
| `@gltf-transform/cli` (maintainer/diagnostic tool, not shipped) | `4.5.1` (npm modified 2026-09-28; `engines.node >=20`) | MIT | `sha512-TNPU20U7caqUpyXdbqobQueUjWmrdEhsZeno77MGJJCyiV1EyrC5yOE+aFrpxPli45VSk6aNT0FHAed8LE7ecg==` | `163e944d1e8656a92b820ab1b596299ed31374fd940c449e5ba01d683a0e20e2` | yes, observed (200 packages, native `sharp` via `@img/sharp-darwin-arm64@0.35.6` `sha512-KYADSb7k/uEBsH4qROTt7d3Kyw/6EhJ7U3cfAnS3lNLahelMWpLkCNkkYQEcC0fvo2B5v4zbRS+iNvcARKS57A==`) | needs `@img/sharp-win32-x64@0.35.6` (`os: win32, cpu: x64`, `sha512-EUgDbmorr4LYwGXHxhioVad3HkCu3kFVuuDzIQqEKrk6XwOCxXEIgqQchMdZpzfb1rnWLa/jDlC2ZLU5hz6zNQ==`) [INFERENCE: not executed] |
| Khronos native `gltf_validator` archives | `2.0.0-dev.3.10` | Apache-2.0 | — | macOS `bce89ceea00b4d3191a8779018f41744b84a4539b127465d63ba83ad0f243fef`, Windows `c5068f51205deedc28acc3529ee7e11ee60e853454f673093398eba80142202c` | **no** (x86_64 only; `Bad CPU type` without Rosetta) | yes (PE32+ x86-64) [INFERENCE: not executed] |

`@gltf-transform/functions@4.5.1` (where `inspect()` lives) depends on `ndarray-pixels` → `sharp`, so a gate that
imports it pulls the same native image library (observed: core + functions + validator = 47 packages, 36 MB, including
`@img/sharp-darwin-arm64`). The gate does not need it: core's document model gives every count the brief checks.

## Q4. Skill list for `skitarii-artis` and authoring size

### `autoloadSkills`

```yaml
autoloadSkills: [artis-brief, artis-concepts, artis-blender-pipeline, artis-asset-sourcing, artis-asset-gate]
```

Add `artis-image-to-3d` only if DM-1194's record makes that entry a skill rather than a tool. The vendored EL4CTEO skills
are **not** autoloaded and **not** placed in the extension's `skills/` folder: OMP's `omp-plugins` provider exposes every
`skills/<name>/SKILL.md` of an `-e` extension package to every chat that loads the Skitarii extension (Magos, workers,
reviewers), so 28 Blender skill descriptions would enter every Skitarii chat's prompt. `artis-blender-pipeline` names the
vendored pack's resolved root and tells Artis to read `blender-core/SKILL.md` first and then only the 13 skills in Q2,
the same way gamedev guidance points agents at `resources/gamedev-skills`.

### Authoring estimate

| Skill | Ticket | Content | Size |
| --- | --- | --- | --- |
| `artis-brief` | DM-1197 | checklist, `brief.schema.json`, concept and turnaround prompt templates | as planned (medium ticket) |
| `artis-concepts` | DM-1202 | show concepts, deciding party picks, four-view turnaround | as planned |
| `artis-blender-pipeline` | DM-1204 | `SKILL.md` about 150-200 lines (pack routing, reference-image setup, cleanup order, budget maths, self-check and checklist, attachment); scripts about 300-400 lines of Python (reference setup, budget maths, self-check wrapper over `qa_check.py`/`review_shots.py`, provenance append) | medium (unchanged) |
| `artis-asset-sourcing` | DM-1204 | about 100 lines; CC0 sources (Poly Haven, ambientCG), deny-list, provenance writer about 150 lines | small, inside DM-1204 |
| `artis-asset-gate` | DM-1208 | about 80 lines of skill plus a gate wrapper about 150 lines and tests | small-medium, inside DM-1208 |
| Vendoring EL4CTEO | DM-1208 | one more source in the sync script, `SOURCE.json`, `LICENSE`, notices, packaging entry, inventory test | small, inside DM-1208 |

Total new authored skill text about 600-700 lines plus about 600 lines of helper code; no ticket changes size.

## Recommendation

1. **Vendor `EL4CTEO/blender-skills` at tag `v1.4.1`, commit `1d06282f6dbacc9b6cad1d94722a421cd807c687`**, directory
   `skills/` plus `LICENSE` (MIT, sha256 `d81d0037e3a29a01ccfefaae420d5ba73e905cabf3995700e9075c7205c06cc5`), to
   `resources/blender-skills/` with `SOURCE.json` (repository, tag, commit, syncedAt), read-only in the app's resources.
   Artis uses the 13 modelling/rendering skills listed in Q2.
2. **Keep using the already vendored gamedev pack** (`2ee85183666929223cc8b1bdb53da5e7d3fb4804`) for art direction and
   provenance (`create-game-assets/references/art-direction.md`, `provenance.md`). No re-sync is needed.
3. **Do not vendor** proyecto26 (duplicate coverage, 2× size, different script contract), arjun988 (prose-only, stale
   API advice), edemaistre (no licence: not vendorable), Blender Lab MCP prompts (GPL-3.0).
4. **Author** `artis-brief`, `artis-concepts`, `artis-blender-pipeline`, `artis-asset-sourcing`, `artis-asset-gate`, all
   autoloaded by `skitarii-artis`.
5. **GLB gate:** `gltf-validator@2.0.0-dev.3.10` plus `@gltf-transform/core@4.5.1` (and `property-graph@4.1.0`), exact
   pins, pure JavaScript, the same on macOS arm64 and Windows. Zero severity-0 messages pass; counts come from the core
   document model. Do not ship the Khronos native archives (no arm64 build) or `@gltf-transform/cli` (native `sharp`,
   200 packages, and no JSON output for `inspect`); keep the CLI as an optional maintainer tool at `4.5.1`.
6. **Run vendored scripts without writing into the bundle:** set `PYTHONDONTWRITEBYTECODE=1` and pass
   `--python-use-system-env`, or set `sys.dont_write_bytecode = True` before importing a pack script; set `BLENDER_EXE`
   to the installer's Blender; pass every output path explicitly under `ArtStaging/<asset>/`.

GO: every required question has an observed answer. The Windows availability rows are marked [INFERENCE] (not executed
on Windows; the epic verifies Windows paths in CI).

## Consequences for the build tickets

- **DM-1208 (edit before dispatch).**
  - Replace "`gltf-transform inspect --format json` counts" with "counts from `@gltf-transform/core@4.5.1`'s document
    model" (4.5.1's `inspect` accepts only `pretty|csv|md`, observed). Pin `gltf-validator@2.0.0-dev.3.10`,
    `@gltf-transform/core@4.5.1`, `property-graph@4.1.0` exactly, with the integrities above; no native archive, no
    `@gltf-transform/cli`, no `@gltf-transform/functions` in the shipped gate.
  - Name the pack: vendor EL4CTEO `skills/` + `LICENSE` at `v1.4.1` / `1d06282f…` to `resources/blender-skills/`, add a
    `blender` source to `scripts/sync-gamedev-skills.mjs`'s `SOURCES` (or rename it to a general sync script) with
    `directories: ['skills']`, `files: ['LICENSE']`, an `extraResources` entry next to `gamedev-skills` in
    `package.json`, and a THIRD_PARTY_NOTICES entry. Do **not** put the pack in the extension's `skills/` folder; the
    Artis instructions reference it by path.
  - Risk: the gate's dependencies must resolve wherever the gate runs in the packaged app (Electron main, a CLI under
    `out/`, or the OMP extension loaded from `Contents/Resources`); the wrapper test should run the packaged resolution
    path, and Windows CI runs the same test.
  - Size stays medium.
- **DM-1204 (edit before dispatch).** `artis-blender-pipeline` routes to the vendored pack (`blender-core` first, then
  the 13 skills); adds reference-image setup (no candidate covers it); self-check runs `blender-asset-qa`'s `qa_check.py`
  and `review_shots.py --views front three_quarter right` when the MCP has no multi-view tool; the cleanup steps follow
  `blender-workflow-recipes` §5 without `generate_3d`/`import_asset`; the scripts set `sys.dont_write_bytecode = True`
  before importing pack scripts. `autoloadSkills` becomes the list in Q4. Size stays medium.
- **DM-1197.** Initial `autoloadSkills: [artis-brief]` is unchanged; the brief references gamedev
  `art-direction.md`. No size change.
- **DM-1201.** Expose the installed Blender path to Artis (for `BLENDER_EXE`), and install **Blender 5.2 LTS or newer**:
  the vendored pack requires 5.2+ (verified on 5.3.0 here). If DM-1192 picks the Blender Lab MCP, its add-on minimum is
  5.1.0, which is compatible.
- **DM-1207 (runbook).** Document the pack refresh (`--source blender --tag <tag> --commit <sha>`) and the licence check
  of `LICENSE` at the new commit.
- **New risks.**
  - EL4CTEO is young (first commit 2026-10-14, one maintainer). Pinning and the maintainer-only refresh script contain it;
    a future tag is re-reviewed like this one.
  - The pack's live-session advice names mcp-for-blender's `look` tool; Artis's instructions must name the chosen MCP's
    equivalent (DM-1192) or the headless `review_shots.py`.
  - Writing `__pycache__` into a signed `.app` would invalidate the bundle's code signature on macOS; the no-bytecode
    rule above is required, and a test should assert that importing a pack script leaves the resources tree unchanged.

## Clean-up

`hdiutil detach` of the Blender DMG mount and `rm -rf "$TMPDIR/artis-probe-at_01m91hxf91tayt7xr4tq4he1cc"` were run at the
end of the investigation; nothing else was installed.
