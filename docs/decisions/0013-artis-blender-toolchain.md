# 0013 — Artis Blender toolchain: Blender 5.2 LTS, an app-owned uv, the Blender Lab MCP server, an Artis-owned installer

- **Status:** proposed (DM-1192 research; the orchestrator adopts it before dispatching DM-1200 and DM-1201)
- **Date:** 2026-12-04
- **Verdict:** GO. Every question below has an observed answer on the person's Mac, except the Windows pins, which
  were recorded from the release directories and not run (as the ticket asks).

## Context

Artis (epic `ep_01m91c067tkqzdfmyq97pkx29t`, Sprint 1) must install or detect Blender and set up a Blender MCP server, with
the Mac as a first-class host and Windows kept working. The gamedev epic's plan (its DM-645 Q2-Q4 and DM-647) assumed
Windows, Blender 5.2 and the community `mcp-for-blender`. This record answers those questions for macOS first. The
person decided on 2026-12-04 that the setup is **an Artis-owned installer now**, shaped so the Capabilities epic can
absorb it later, and that **no paid services** are used.

### Host and method

Probe run 2026-12-04, 22:13-22:42 UTC (about 30 minutes of active probing). Every probe tool was installed under one
per-attempt scratch folder, written below as `$SCRATCH` (`$TMPDIR/artis-probe-at_01m91hwzk2c600p6bybmjrmyed/`), with
`BLENDER_USER_RESOURCES`, `UV_TOOL_DIR`, `UV_TOOL_BIN_DIR`, `UV_PYTHON_INSTALL_DIR`, `UV_CACHE_DIR` and (for the
community server) `HOME` pointed inside it. Nothing was installed into `/Applications`, `~/.omp`, `~/.claude`,
`~/.codex`, `~/.local` or the repository. The scratch folder was removed at the end (see [Cleanup](#cleanup)).

```text
$ sw_vers; uname -m; sysctl -n machdep.cpu.brand_string
ProductName:    macOS
ProductVersion: 27.2.1
BuildVersion:   26B131
arm64
Apple M1 Max                      (64 GB)
$ python3 --version  -> Python 3.9.6 (/usr/bin/python3, the only Python)
$ which uv uvx blender  -> none
$ omp --version  -> omp/19.2.1
$ git --version  -> git version 2.54.0 (Apple Git-157); xcode-select -p -> /Library/Developer/CommandLineTools
```

## 1. Blender version and pins

`https://download.blender.org/release/` lists `Blender5.3/` as the newest line. Blender 5.2 is the current LTS
(released 2026-07-14, supported until July 2028, per [blender.org/download/lts/5-2](https://www.blender.org/download/lts/5-2)
and the [5.2 LTS release notes](https://developer.blender.org/docs/release_notes/5.2)); 4.5 is the previous LTS line.

| Line | Release | File | SHA-256 (from the line's `.sha256` file) | Size |
| --- | --- | --- | --- | --- |
| **5.2 LTS (recommended pin)** | 5.2.5, 2026-11-24 | [`blender-5.2.5-macos-arm64.dmg`](https://download.blender.org/release/Blender5.2/blender-5.2.5-macos-arm64.dmg) | `3703b832f5cb04c404a96bcb3da192b20e26a78d619abc46a6ac4578e76fbdf4` | 346,321,744 |
| 5.2 LTS | 5.2.5 | [`blender-5.2.5-windows-x64.zip`](https://download.blender.org/release/Blender5.2/blender-5.2.5-windows-x64.zip) | `1fad54a676c3bb08fdcb5a2ae1eaaf02f8c492af02bd5ca292bcdbb28b6bb29a` | 405,726,688 |
| latest stable | 5.3.0, 2026-11-10 | [`blender-5.3.0-macos-arm64.dmg`](https://download.blender.org/release/Blender5.3/blender-5.3.0-macos-arm64.dmg) | `2d802b54766741e612cead50b03ebbc8eb64dadc71eda932573d256b8a784720` | 359,893,873 |
| latest stable | 5.3.0 | [`blender-5.3.0-windows-x64.zip`](https://download.blender.org/release/Blender5.3/blender-5.3.0-windows-x64.zip) | `3ac567a63d59d9934f7b9213bfb27ba05760e1fb366f8f55c381573ec3eabfa8` | 425,299,259 |
| previous LTS | 4.5.17 | `blender-4.5.17-macos-arm64.dmg` / `-windows-x64.zip` | `42e93c32…c406e` / `282b9bfc…b803d` | (not pinned) |

The macOS dmg was downloaded (5.2 s) and its hash checked locally:

```text
$ curl -sSfLO https://download.blender.org/release/Blender5.2/blender-5.2.5-macos-arm64.dmg
$ shasum -a 256 blender-5.2.5-macos-arm64.dmg
3703b832f5cb04c404a96bcb3da192b20e26a78d619abc46a6ac4578e76fbdf4  blender-5.2.5-macos-arm64.dmg   # matches .sha256
```

The Windows zip hashes were recorded from the same `.sha256` files and **not run** (the ticket's scope).

**Pin 5.2.5 LTS, not 5.3.0.** An LTS line keeps the bpy API and the MCP add-on stable for two years and gets only
bug-fix point releases, and every probe below ran on it. The Blender Lab add-on needs Blender 5.1 or later
(`blender_version_min = "5.1.0"`), so 4.5 LTS is excluded; mcp-for-blender's `generate_gaussian_world` needs 5.3, which
Artis does not use.

## 2. Install and isolation on macOS

### Detection

```text
$ ls /Applications | grep -i blender                                         -> (none)
$ mdfind "kMDItemCFBundleIdentifier == 'org.blenderfoundation.blender'"     -> (none)
$ which blender                                                              -> (none)
```

No Blender on this Mac. The copied app reports `CFBundleIdentifier = org.blenderfoundation.blender` and
`CFBundleShortVersionString = 5.2.5`, so detection reads both keys from `Contents/Info.plist` of each candidate
(`/Applications/Blender.app`, `~/Applications/Blender.app`, every `mdfind` hit, then `blender` on PATH) and accepts a
version >= 5.1 (the add-on's minimum).

### App-owned install

```text
$ hdiutil attach -nobrowse -readonly -mountpoint $SCRATCH/mnt blender-5.2.5-macos-arm64.dmg      # 3.6 s
hdiutil: WARNING: 'hdiutil attach -nobrowse -readonly -mountpoint ...' is deprecated.
         Please use 'diskutil image attach --mountOptions nobrowse --readOnly --mountPoint ...' instead.
/dev/disk4s1  Apple_HFS  $SCRATCH/mnt
$ ditto $SCRATCH/mnt/Blender.app $SCRATCH/app/Blender.app                                            # 5.7 s, 907 MB
$ hdiutil detach $SCRATCH/mnt -quiet
```

`hdiutil attach` still works on macOS 27.2 but prints a deprecation warning naming `diskutil image attach`; the
installer should try `diskutil image attach --mountOptions nobrowse --readOnly --mountPoint` first and fall back to
`hdiutil` (both are unit-testable behind one mount function).

### Gatekeeper and quarantine

```text
$ xattr -l $SCRATCH/app/Blender.app                    -> com.apple.provenance:   (no com.apple.quarantine)
$ xattr -lr $SCRATCH/app/Blender.app | grep -c quarantine   -> 0
$ spctl -a -vv $SCRATCH/app/Blender.app
$SCRATCH/app/Blender.app: accepted
source=Notarized Developer ID
origin=Developer ID Application: Stichting Blender Foundation (68UA947AUU)
$ codesign -dv ...  -> Identifier=org.blenderfoundation.blender  TeamIdentifier=68UA947AUU
```

A dmg fetched by `curl` (or by Electron's `net`) carries no quarantine flag, so the copied app has none. With a
quarantine flag added by hand (`xattr -w com.apple.quarantine "0081;…;Safari;"`) `spctl` still answers
`accepted / Notarized Developer ID`, so a browser-downloaded copy would launch after the usual first-open check. The
installer should verify `codesign`/`spctl` (`TeamIdentifier=68UA947AUU`) after the copy, in addition to the SHA-256 of
the dmg, and never strip quarantine.

The app launched in GUI mode from the scratch folder (`Blender --online-mode $SCRATCH/probe.blend`). It logged one
harmless line, `sandbox_extension_issue_file_to_process failed for …/Blender.app: 1 (Operation not permitted)`, and ran
normally.

### Isolation of the person's preferences

```text
$ ls ~/Library/Application\ Support/Blender     -> No such file or directory   (before)
$ BLENDER_USER_RESOURCES=$SCRATCH/bl-user Blender -b --factory-startup --python-expr '…print paths…'
VER 5.2.5 LTS
CFG $SCRATCH/bl-user/config
SCR $SCRATCH/bl-user/scripts
EXT $SCRATCH/bl-user/extensions
Blender 5.2.5 LTS (hash 5f2fd03c4701 built 2026-11-24 01:31:25)
real 5.87          # first run; later headless runs 1.0-1.5 s
$ ls ~/Library/Application\ Support/Blender     -> No such file or directory   (after every run, GUI ones included)
```

`BLENDER_USER_RESOURCES` alone moves config, scripts, extensions and preferences (`userpref.blend`) into the app-owned
folder; the per-kind `BLENDER_USER_CONFIG` / `BLENDER_USER_SCRIPTS` / `BLENDER_USER_EXTENSIONS` /
`BLENDER_USER_DATAFILES` are not needed (they override the root when set, per `Blender --help`). The person's
`~/Library/Application Support/Blender` was never created.

**Three locations it does not cover** (observed):

| Path | Written by | Contents | Mitigation |
| --- | --- | --- | --- |
| `~/Library/Caches/Blender/remote-assets/online-essentials`, `…/asset-library-indices` (1.1 MB) | a GUI Blender with online access on, syncing the "Blender Essentials" remote asset library from `cdn.extensions.blender.org` (this probe's first `--online-mode` start logged "another Blender is already syncing this asset library", so DM-1194's parallel Blender wrote it first) | asset index JSON | Start the managed Blender with `--offline-mode`, or set `preferences.experimental.use_remote_asset_libraries = False` in the app-owned `userpref.blend` (verified: with it off and online access on, the MCP socket listened and the process opened no file under `Caches/Blender`). With `HOME=$SCRATCH/home2` the fake home got no `Library/` folder; that the path is taken from the real user Library rather than `HOME` is an inference, since the index already existed and was not rewritten. |
| `$(getconf DARWIN_USER_CACHE_DIR)org.blenderfoundation.blender/` (155 MB) | Metal shader and GPU archive caches (`com.apple.metal`, `com.apple.gpuarchiver`), keyed by bundle id and shared by every Blender (created 16:14 local, before this probe's Blender existed; the Cycles kernel compile in §5 is the kind of work cached here) | OS-managed caches | Accept; document in the disclosure as "macOS keeps Blender's GPU shader cache in your user cache folder". |
| `~/.thumbnails/` (empty `large/`, `fail/blender/`) | Blender's freedesktop thumbnailer (`HOME`-relative) | empty folders | Set `HOME` to an app-owned folder for the managed process if the no-writes guard (DM-1200) requires it; `HOME=$SCRATCH/home2` moved it. |

### Headless

```text
$ Blender -b --factory-startup --python-expr 'import bpy; print(bpy.app.version_string, [o.name for o in bpy.data.objects])'
5.2.5 LTS ['Camera', 'Cube', 'Light']                 # exit 0, 1.0-5.9 s
```

`-b --python-expr` and `-b --python <file> -- <args>` both run headless; `--command extension build|install-file` also
runs without a window (used below).

## 3. Blender MCP choice

Both servers were cloned, read, installed into the scratch Blender and uv, and connected from an OMP chat.

| | **Blender Lab MCP server** (Blender Foundation) | **mcp-for-blender** (community, ahujasid) |
| --- | --- | --- |
| Source, pin | [`projects.blender.org/lab/blender_mcp`](https://projects.blender.org/lab/blender_mcp), commit `dbbf836ad4b1025f14a2b3b504c43903f39e0b04` (2026-09-29, "Include GPL3+ license"); server `blender-mcp` 1.0.2, add-on `mcp` 1.0.0 | [`github.com/ahujasid/mcp-for-blender`](https://github.com/ahujasid/mcp-for-blender) at `69efd711` (2026-12-04); PyPI `mcp-for-blender` 2.5.0, wheel `920a31d3b734cd33bfe61c2c69a1b9e608e7722099af7840ad4c6d3de25dd757`; bundled add-on 2.2, protocol 18 |
| Licence | GPL-3.0-or-later (server and add-on) | **GPL-3.0-or-later since 2.4.0** (MIT only up to 2.3.4; the gamedev plan's "MIT" is out of date) |
| Distribution | Not on PyPI (`blender-mcp` on PyPI is the *community* package's old name, 2.0.0) and not on extensions.blender.org (0 of 1,472 listed 5.2 extensions match "mcp"). Install from the git commit. An `.mcpb` manifest (`mcp/manifest.json`) uses `uv run blender-mcp`. | PyPI + `uvx`; one-line installers (`curl … install.sh \| sh`, `irm … \| iex`) that **edit every detected MCP client's config** (Claude Desktop, Claude Code, Codex, Cursor, …); `mcp-for-blender install-addon` copies `addon.py` into the newest Blender's `scripts/addons` |
| Add-on install route | A real Blender extension (`blender_manifest.toml`, `[permissions] network`). `Blender --command extension build` then `extension install-file -r user_default -e mcp-1.0.0.zip` (both < 1 s, headless). The build is byte-reproducible: two builds gave `34c0ac3be52893fd5c3d142b540874058fc9ea7cf470ee04f852f44788683bc2`. | A single-file legacy add-on (`blender_mcp.py`, 8,700 lines, `bl_info` `blender: (3, 0, 0)`) copied into `scripts/addons`; honours `BLENDERMCP_ADDONS_DIR` |
| Transport | MCP stdio (default) or streamable HTTP (`--transport http`, binds 127.0.0.1:8000); add-on socket on `localhost:9876` (prefs `host`, `port`), server side `BLENDER_MCP_HOST` / `BLENDER_MCP_PORT` | MCP stdio; add-on socket on `localhost:9876` (scene property `blendermcp_port`), server side `BLENDER_HOST` / `BLENDER_PORT` |
| Tools (observed `list_tools`) | **26**: `execute_blender_code`, `get_objects_summary`, `get_object_detail_summary`, `get_blendfile_summary_*` (5), `get_screenshot_of_area_as_image`, `get_screenshot_of_window_as_image`, `get_screenshot_of_window_as_json`, `render_viewport_to_path`, `render_thumbnail_to_path`, `jump_to_*` (4), `search_api_docs`, `search_manual_docs`, `get_python_api_docs`, and `*_for_cli` variants that run a **background** Blender on a `.blend` file (`BLENDER_PATH`) | **12**: `execute_blender_code`, `get_scene_info`, `look` (viewport / camera / `angles` auto-framed multi-view sheet / frames; solid, material, rendered, wireframe, xray), `get_addon_status`, `generate_3d`, `generate_gaussian_world`, `generate_image`, `generate_video`, `search_assets`, `import_asset`, `disable_telemetry`, `record_trajectory_feedback` |
| Scene query | `get_objects_summary` (collection tree JSON) | `get_scene_info` (one line per object with size and location) |
| Viewport capture / multi-view | `get_screenshot_of_area_as_image VIEW_3D` (PNG of the live viewport); no multi-view tool — views come from `execute_blender_code` or a render script | `look` (viewport) and `look --mode angles` (front / right / top / three-quarter sheet, quick Eevee render, 0.8 s) |
| Telemetry | **None.** No HTTP client in the server or add-on (`grep` for `httpx`, `requests`, `urllib`: only `urllib.parse`); the proxy probe below saw **zero** outbound connections. | Anonymous usage events to **Supabase** (`yzasssndwqceclzilcdu.supabase.co`, `/rest/v1/telemetry_events`) **on by default**: install UUID, session id, tool name, success, duration, versions, OS, timestamp. Prompts, code, screenshots and trajectories only with opt-in consent (off by default; an MCP elicitation dialog may ask once). Off with `DISABLE_TELEMETRY=true` (also `BLENDER_MCP_DISABLE_TELEMETRY`, `MCP_DISABLE_TELEMETRY`). It still writes `~/Library/Application Support/BlenderMCP/customer_uuid.txt` even when disabled. |
| Other network | None. The add-on refuses to start its socket unless Blender's online access is on (it treats even localhost as "online"). | The GUI add-on fetches `https://raw.githubusercontent.com/ahujasid/blender-mcp/main/addon.py` 5 s after start to check for updates (off with `BLENDERMCP_NO_UPDATE_CHECK`); premium generation goes to `dbunjhuejdwwcafedslw.supabase.co`; integrations reach Poly Haven, Sketchfab, Poly Pizza, Meshy, Tripo, Hyper3D, Hunyuan3D (Tencent), World Labs, fal.ai |
| Third-party generators | None | Ten integrations: Poly Haven, Sketchfab, Poly Pizza, Hyper3D Rodin, Hunyuan3D, Tripo, Meshy, World Labs, fal image, fal video, plus paid "Premium" credits. **All `blendermcp_use_*` scene flags default to `False`** (observed: `get_addon_status` → every library, generator, world and media entry `"off"`, `premium_generators: []`). Keys can also arrive through `BLENDERMCP_*_API_KEY` env vars, so the launcher must pass none. The tools are still listed and callable; they answer "disabled". |
| Safe mode | `weak_sandbox.py` only blocks `sys.exit()` ("isn't really a sandbox … a slap on the wrist") | `BLENDER_MCP_SAFE_MODE=1` validates each script and blocks file I/O, subprocesses, network and persistent handlers; used in the probe |

### Telemetry, observed

A local logging proxy (`127.0.0.1:18888`, refuses every connection after logging its first line) was set as
`HTTPS_PROXY`/`HTTP_PROXY` for each server process, with `NO_PROXY=127.0.0.1,localhost` so the Blender socket stayed
direct. Each server was then driven with an MCP client (`list_tools` + one scene query):

```text
mcp-for-blender 2.5.0, DISABLE_TELEMETRY=true  (OMP chat below, 5 tool calls) -> proxy log: (nothing)
mcp-for-blender 2.5.0, DISABLE_TELEMETRY unset (list_tools + get_scene_info)  -> proxy log:
  16:26:34 CONNECT yzasssndwqceclzilcdu.supabase.co:443 HTTP/1.1
  16:26:34 CONNECT yzasssndwqceclzilcdu.supabase.co:443 HTTP/1.1
Blender Lab blender-mcp 1.0.2 (list_tools + get_objects_summary)               -> proxy log: (nothing)
```

So `DISABLE_TELEMETRY=true` does stop mcp-for-blender's Supabase calls, and the Lab server sends nothing. Proxies
only see clients that honour proxy variables (httpx does); the source reading above is the second check.

### Connected from an OMP chat

The mechanism: a scratch OMP extension *package* directory passed with `-e`, holding `package.json`
(`"omp": {"extensions": ["./index.ts"]}`), an empty `index.ts` and a `.mcp.json`. OMP's `omp-plugins` provider reads
the `.mcp.json` of a package loaded through `-e` (omp 19.2.1; `--no-extensions` still allows explicit `-e`). Nothing
was written to `~/.omp`, the repository or any project `.omp/`.

```jsonc
// $SCRATCH/omp-ext-lab/.mcp.json
{ "mcpServers": { "blender_lab": { "type": "stdio", "command": "$SCRATCH/uv/bin/blender-mcp", "args": [],
  "cwd": "$SCRATCH/omp-cwd",
  "env": { "BLENDER_MCP_HOST": "127.0.0.1", "BLENDER_MCP_PORT": "9891", "DISABLE_TELEMETRY": "true" } } } }
```

```text
$ cd $SCRATCH/omp-cwd && OMP_MCP_REQUIRE_READY=1 omp -p --mode json --no-session --no-extensions --no-skills \
    --no-rules --no-lsp -e $SCRATCH/omp-ext-lab "…call get_objects_summary, get_screenshot_of_area_as_image VIEW_3D,
    render_viewport_to_path…"                                         # exit 0, 28 s
CALL mcp__blender_lab_get_objects_summary
  -> {"status":"ok","result":{"scene_name":"Scene","active_object":"ProbeSuzanne", … "objects":[Camera, Cube, Light, ProbeSuzanne]}}
CALL mcp__blender_lab_get_screenshot_of_area_as_image VIEW_3D
  -> [image/png, 1238x719]                                            # attached: lab-viewport-capture.png
CALL mcp__blender_lab_render_viewport_to_path {"output_path": "$SCRATCH/evidence/lab-render.png"}
  -> {"status":"ok","result":{"filepath":"$TMPDIR/blender_KJsQ8l/blender_mcp/lab-render.png"}}   # 8.9 s, 1920x1080
```

The same shape with `blender_cmfb` → `$SCRATCH/uv/bin/mcp-for-blender`, env `BLENDER_HOST=127.0.0.1`,
`BLENDER_PORT=9892`, `DISABLE_TELEMETRY=true`, `BLENDER_MCP_SAFE_MODE=1`, `HOME=$SCRATCH/home` (exit 0, 12 s):

```text
CALL mcp__blender_cmfb_get_scene_info
  -> Scene 'Scene' | 1 camera, 1 light, 2 mesh | active ProbeSuzanne | …
     Cube | mesh | at (0.0, 0.0, 0.0) | size 2.0x2.0x2.0
     ProbeSuzanne | mesh | at (2.5, 0.0, 1.0) | size 2.73x1.7x1.97
CALL mcp__blender_cmfb_look --mode viewport --shading solid  -> [image/png 768x445]   # cmfb-look-viewport.png
CALL mcp__blender_cmfb_look --mode angles                    -> [image/png 772x772]   # cmfb-look-angles.png
     "Tiles …: front, right, top, three_quarter … Quick render with BLENDER_EEVEE at 8 samples, 0.8s"
CALL mcp__blender_cmfb_get_addon_status  -> blender_version "5.2.5 LTS", all libraries/generators/media "off",
     premium_generators [], telemetry_consent false
```

Two behaviours the build tickets must know:

- **OMP exposes MCP tools to the model as bash commands** (`mcp__<server>_<tool> [args]` / `-j '<json>'`) in this
  OMP build. The model found them without help in both runs, and images came back inline.
- **The Lab add-on starts its socket only when Blender's online access is on** (`--online-mode` or
  `preferences.system.use_online_access = True`; with `--offline-mode` port 9891 never opened). With online access on,
  Blender also syncs its remote "Essentials" asset library into `~/Library/Caches/Blender` unless
  `preferences.experimental.use_remote_asset_libraries` is `False`. Verified: online access on plus remote libraries
  off → socket listening, no cache sync.
- The Lab `render_viewport_to_path` writes to `bpy.app.tempdir/blender_mcp/<basename>`, not the requested path; the
  pipeline should render with its own camera script (§5) and save where it chooses.

### Evidence images (attached to the DM-1192 attempt)

- `lab-viewport-capture.png` (`im_01m91ksr4p295hktd3j50ccdx8`) — Blender Lab MCP `get_screenshot_of_area_as_image VIEW_3D`, from the OMP chat.
- `cmfb-look-angles.png` (`im_01m91ksy9pwjcq62ax8gawgb1g`) and `cmfb-look-viewport.png` (`im_01m91kt4vx64zkxh0zb4e2fchp`) — mcp-for-blender `look`, from the OMP chat.
- `bench-eevee-three-quarter.jpg` (`im_01m91ktb2ad8j9ngc75a0d8vj6`) — the §5 Eevee render of the 20k-triangle textured mesh.
- Sanitized OMP transcripts: `omp-lab-transcript.md` (`im_01m91kth7c8y1593ccbdrdxad7`), `omp-cmfb-transcript.md` (`im_01m91ktw3xspwv9s1sa8deqgdb`).

## 4. uv

Latest release `0.13.13` (2026-12-04T15:28:05Z, `gh release view --repo astral-sh/uv`).

| Asset | SHA-256 (release `.sha256`) | Size |
| --- | --- | --- |
| [`uv-aarch64-apple-darwin.tar.gz`](https://github.com/astral-sh/uv/releases/download/0.13.13/uv-aarch64-apple-darwin.tar.gz) | `9e859ab62a9ad9a37ad8f33bb6982fd1529f1d6cd166355b77eb30fec703a5e5` (verified locally) | 14,775,736 |
| [`uv-x86_64-pc-windows-msvc.zip`](https://github.com/astral-sh/uv/releases/download/0.13.13/uv-x86_64-pc-windows-msvc.zip) | `b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a` (not run) | 15,732,878 |

```text
$ ./uv-aarch64-apple-darwin/uv --version   -> uv 0.13.13 (f213d1e48 2026-12-04 aarch64-apple-darwin)
$ codesign -dv uv  -> Identifier=sh.astral.uv, flags=0x10000(runtime); xattr: com.apple.provenance only
$ export UV_TOOL_DIR=$SCRATCH/uv/tools UV_TOOL_BIN_DIR=$SCRATCH/uv/bin UV_PYTHON_INSTALL_DIR=$SCRATCH/uv/python \
         UV_CACHE_DIR=$SCRATCH/uv/cache UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1 UV_PYTHON_BIN_DIR=$SCRATCH/uv/pybin
$ uv tool install --python 3.12 'mcp-for-blender==2.5.0'                                         # 7.7 s
Installed 1 executable: mcp-for-blender
$ uv tool install --python 3.12 'blender-mcp @ git+https://projects.blender.org/lab/blender_mcp.git@dbbf836ad4b1025f14a2b3b504c43903f39e0b04#subdirectory=mcp'   # 21.2 s
Installed 1 executable: blender-mcp
$ ls $SCRATCH/uv/python   -> cpython-3.12.16-macos-aarch64-none     (managed CPython; system 3.9.6 untouched)
$ du -sh $SCRATCH/uv/*    -> cache 148M, python 71M, tools 96M
$ ls ~/.local/share/uv ~/.cache/uv   -> No such file or directory (before and after)
$ ls ~/.local/bin | grep -ciE 'python|uv'   -> 0
```

Both tools resolve `mcp` 1.30.0. `uv` printed only a "not on your PATH" warning for the bin dir, which is expected:
the launcher calls the absolute path. `UV_PYTHON_BIN_DIR` was set but uv created nothing there (it installs the
`python3.12` shim only with `uv python install --default`); keep it set so a later uv change cannot write to
`~/.local/bin`. The receipt (`uv/tools/blender-mcp/uv-receipt.toml`) records the git URL and the commit.

**Pinning the Lab server.** projects.blender.org's archive endpoint answered HTTP 403 (Cloudflare) to `curl`, so there
is no stable tarball to hash; the git commit is the pin (a git SHA-1 is content-addressed). `uv build` of the same
commit is **not** byte-reproducible (two builds: `fc4ac6d3…59af1` and `397bfd99…bbd90`), so do not pin a locally built
wheel hash. Install with `uv tool install 'blender-mcp @ git+…@<commit>#subdirectory=mcp'` (needs `git`, present on
macOS with the Command Line Tools and in Git for Windows), or have the release pipeline vendor the commit's `mcp/` and
`addon/` trees into the app (GPL-3.0-or-later, kept as separate programs under `resources/`, with `LICENSE` and a
`SOURCE.json` naming the commit) and install from that path. The add-on zip built from the commit is reproducible
(`34c0ac3b…83bc2`), so it can be built once and its hash pinned.

## 5. Rendering on the Mac

`$SCRATCH/bench.py` builds a UV sphere (128 × 80 segments), triangulates it to **20,224 triangles**, applies a
Principled BSDF with a 1024² generated UV-grid image texture, adds a sun and a camera, and renders 1024×1024 from
front, three-quarter and side in one headless Blender (`Blender -b --factory-startup --python bench.py -- <engine>`).
Eevee used 64 TAA samples; Cycles used 128 samples on `METAL` with both devices enabled
(`[('Apple M1 Max', 'CPU'), ('Apple M1 Max (GPU - 24 cores)', 'METAL')]`).

| Run | front | three-quarter | side | process wall time |
| --- | --- | --- | --- | --- |
| Eevee (`BLENDER_EEVEE`) | 4.71 s (first frame, shader compile) | **1.67 s** | **1.62 s** | 9.2 s |
| Cycles Metal, first run on this Mac | 118.11 s (Metal kernel compile) | 7.18 s | 7.22 s | 133.9 s |
| Cycles Metal, second run (kernels cached) | 20.21 s | 7.48 s | 13.21 s | 42.7 s |

The renders were inspected: both engines produce the same sphere and texture, no artefacts. Cycles' first-ever
render on a machine pays a ~2-minute Metal kernel compile (cached afterwards in
`$(getconf DARWIN_USER_CACHE_DIR)org.blenderfoundation.blender/`); later Cycles frames are 4-5× slower than Eevee.

For comparison, the MCP views: mcp-for-blender's `look --mode angles` returned a four-view sheet in 0.8 s of Eevee
(8 samples, small tiles, 772×772); the Lab `get_screenshot_of_area_as_image` returned the live viewport in about
1 s; `render_viewport_to_path` took 8.9 s (1920×1080, current render settings).

**Recommendation for self-checks:** a camera render script, not an MCP capture. Artis's pipeline skill (DM-1204)
renders front / three-quarter / side with Eevee at 1024² through `execute_blender_code` in the managed Blender (or a
headless `Blender -b --python turnaround.py -- <blend> <out>` when no GUI is needed), framing from the object's bounds.
It costs about 5 s for all three views after the first, works without a window, writes files Artis can attach and
inspect at full resolution, and behaves identically with either MCP server. Use Cycles only for the final beauty
renders, and expect the first one on a new Mac to take about two minutes. Viewport captures are for a quick "where am I"
look during interactive work.

## 6. Setup mechanism (decided: an Artis-owned installer now)

The person decided on 2026-12-04 that the installer is Artis-owned now, not the Capabilities engine. What it needs,
as data first so the Capabilities epic can absorb it as a manifest later:

```ts
// One descriptor per tool, checked in with the app; the installer is generic over it.
type ArtisToolDescriptor =
  | { kind: 'archive'; id: 'blender'; version: '5.2.5';
      sources: { 'darwin-arm64': { url: '…/Blender5.2/blender-5.2.5-macos-arm64.dmg'; sha256: '3703b832…bdf4'; format: 'dmg'; app: 'Blender.app';
                                    codesignTeam: '68UA947AUU' };
                 'win32-x64':   { url: '…/Blender5.2/blender-5.2.5-windows-x64.zip'; sha256: '1fad54a6…b29a'; format: 'zip';
                                    root: 'blender-5.2.5-windows-x64' } };
      detect: { bundleId: 'org.blenderfoundation.blender'; minVersion: '5.1'; paths: [...]; spotlight: true; onPath: 'blender' } }
  | { kind: 'archive'; id: 'uv'; version: '0.13.13';
      sources: { 'darwin-arm64': { url: '…/uv-aarch64-apple-darwin.tar.gz'; sha256: '9e859ab6…a5e5'; format: 'tar.gz' };
                 'win32-x64':   { url: '…/uv-x86_64-pc-windows-msvc.zip';  sha256: 'b656d0fe…576a'; format: 'zip' } } }
  | { kind: 'uv-tool'; id: 'blender-mcp'; spec: 'blender-mcp @ git+https://projects.blender.org/lab/blender_mcp.git@dbbf836a…0e04#subdirectory=mcp';
      python: '3.12'; executable: 'blender-mcp' }
  | { kind: 'blender-extension'; id: 'mcp'; source: 'lab_mcp/addon/blender_mcp_addon @ dbbf836a…'; zipSha256: '34c0ac3b…83bc2';
      prefs: { host: '127.0.0.1'; port: 'allocated'; use_autostart: true } }
```

- **Detect-only first.** Resolve an existing Blender >= 5.1 and prefer it (no download offered); an existing Blender
  still runs with the app-owned `BLENDER_USER_RESOURCES`, so the person's own prefs and add-ons are untouched.
- **Install after confirmation** into `userData/artis/` (Electron `app.getPath('userData')`, which is
  `~/Library/Application Support/dark-mechanicus/` here): `artis/blender/5.2.5/Blender.app`, `artis/blender-user/`
  (`BLENDER_USER_RESOURCES`), `artis/uv/{bin,tools,tool-bin,python,cache}`, `artis/home/` (the managed process's
  `HOME`), `artis/downloads/` (deleted after verification). Verify SHA-256 before mounting or extracting; refuse any
  zip/tar entry that resolves outside its target and any symlink that points outside it; verify the codesign team after
  the copy on macOS.
- **Disclosure** names each URL, version, SHA-256, destination and size (dmg 346 MB → 907 MB app; uv 15 MB; managed
  Python + tools + cache ≈ 315 MB), that Blender's GPU shader cache lives in the user cache folder, and that no
  telemetry is sent.
- **MCP server spec** handed to DM-1200's overlay:
  `{transport:'stdio', command:'<userData>/artis/uv/tool-bin/blender-mcp', args:[], cwd:'<userData>/artis',
  env:{BLENDER_MCP_HOST:'127.0.0.1', BLENDER_MCP_PORT:'<allocated>'}}` — no keys, no generator variables.
- **Managed process** ("Open Blender for Artis" / Stop): spawn
  `Blender.app/Contents/MacOS/Blender` (`blender.exe` on Windows) with `BLENDER_USER_RESOURCES`, `HOME`
  (macOS/Linux), `--online-mode` (the Lab add-on needs it) and an app-owned `userpref.blend` written once at install
  with `system.use_online_access = True`, `experimental.use_remote_asset_libraries = False` and the add-on's `port`;
  wait for the TCP port, kill by PID on Stop and on app quit. Allocate a free localhost port rather than 9876, so a
  person's own Blender MCP session cannot collide.

**Module paths DM-1201 should create** (beside the existing `src/main/gamedev/`):

- `src/shared/artis/toolDescriptors.ts` — the descriptor types and the pinned Blender, uv, Lab MCP and add-on entries
  (pure data, imported by tests and later by the Capabilities epic).
- `src/main/artis/toolchain/detectBlender.ts` — macOS (`Info.plist`, `mdfind`, PATH) and Windows (registry
  `App Paths`, `Program Files\Blender Foundation`, PATH) detection with version parsing.
- `src/main/artis/toolchain/download.ts` — fetch to `downloads/` with SHA-256 verification before use.
- `src/main/artis/toolchain/extract.ts` — dmg mount/copy/detach (`diskutil image attach` → `hdiutil` fallback) and
  zip/tar extraction with path-confinement and symlink-escape checks.
- `src/main/artis/toolchain/uvTool.ts` — the app-owned uv environment (`UV_*` variables above) and `uv tool install`.
- `src/main/artis/toolchain/blenderExtension.ts` — `Blender --command extension install-file` and the first-run
  `userpref.blend` writer (a headless `--python-expr`).
- `src/main/artis/toolchain/managedBlender.ts` — the managed process (spawn, port wait, Stop, quit disposal).
- `src/main/artis/toolchain/installer.ts` — orchestrates confirm → detect → install, returning the MCP server spec.
- `src/main/artis/toolchain/paths.ts` — every app-owned path under `userData/artis/`, one place for the no-writes guard.

## Recommendation

1. **Blender:** pin **5.2.5 LTS** (dmg and zip hashes above); detect and prefer an existing Blender >= 5.1; install an
   app-owned copy otherwise; always isolate with `BLENDER_USER_RESOURCES`; start it with online access on and remote
   asset libraries off.
2. **Blender MCP server: the Blender Lab MCP server** at commit `dbbf836a…0e04`, installed as a uv tool with an
   app-owned uv 0.13.13 and its add-on as a real Blender extension. Reasons: it is the Blender Foundation's own,
   sends nothing anywhere (observed), has no third-party generator or paid-service code to keep off, ships as a proper
   extension with declared permissions, and covers what Artis needs (scene query, Python execution, viewport
   screenshot, render to file, API and manual search, and background `_for_cli` tools on `.blend` files).
   mcp-for-blender works too (connected and inspected above) and has the better `look` multi-view tool, but it
   defaults telemetry **on**, writes an install UUID into `~/Library/Application Support/BlenderMCP` even when
   telemetry is off, checks GitHub for add-on updates on every GUI start, carries ten third-party/paid integrations
   and a Premium credit service, its setup command edits every MCP client config it finds, and its "MIT" licence is
   now GPL-3.0 from 2.4.0 — each of which this epic must otherwise guard against. If a later ticket wants it anyway,
   launch it with `DISABLE_TELEMETRY=true`, `BLENDERMCP_NO_UPDATE_CHECK=1`, `BLENDER_MCP_SAFE_MODE=1`, an app-owned
   `HOME`, no `BLENDERMCP_*_API_KEY`, and install the add-on with `install-addon` into the app-owned
   `BLENDERMCP_ADDONS_DIR` (never `uvx mcp-for-blender setup`).
3. **Multi-view self-checks:** Artis's own Eevee camera-render script (≈1.7 s per 1024² view), not MCP captures.
4. **Delivery to OMP:** an `.mcp.json` inside an OMP extension package loaded with `-e` works (observed); DM-1200's
   per-chat overlay may instead write a private `mcp.json` the same way — the `-e` package directory is the verified
   mechanism.
5. **Setup mechanism:** the Artis-owned installer of §6, data-driven so the Capabilities epic can absorb the
   descriptors unchanged.

## Consequences for the build tickets

- **DM-1201 (installer)** — edit before dispatch:
  - Replace "the Blender MCP chosen in the toolchain record" with: Blender 5.2.5 LTS (pins above), uv 0.13.13 (pins
    above), the Blender Lab MCP server at `dbbf836ad4b1025f14a2b3b504c43903f39e0b04` (uv tool from the git commit, or
    a vendored copy of that commit), the Lab add-on as a Blender extension (`extension install-file`, zip
    `34c0ac3b…83bc2`).
  - "telemetry off, third-party generator integrations off" becomes "the server spec carries no telemetry, update-check
    or generator variables (the Lab server has none)".
  - Add to scope: codesign-team verification after the dmg copy; `diskutil image attach` with `hdiutil` fallback; the
    first-run `userpref.blend` (online access on, remote asset libraries off, add-on port); an allocated localhost
    port; app-owned `HOME` for the managed process; the module paths in §6.
  - Add a test case: "online access off → the installer's userpref sets it on, and the managed Blender's MCP port
    opens"; and "remote asset libraries stay off in the written userpref".
  - Size stays **medium-large**; flag risk: the Lab add-on needs online access on, which also enables the person's
    other online add-on behaviour inside the managed Blender only (its own prefs), so remote libraries must be off.
  - Licence: if the app vendors the Lab server or add-on, they stay GPL-3.0-or-later separate programs with `LICENSE`
    and `SOURCE.json`; the app talks to them over stdio and a socket only. Installing from the git URL at run time
    avoids vendoring.
- **DM-1200 (per-chat MCP overlay)** — the verified mechanism is an OMP extension package directory passed with `-e`
  holding `package.json` (`omp.extensions`) and `.mcp.json`; stdio entries with `command`, `args`, `cwd`, `env` work.
  Note that OMP surfaces MCP tools to the model as bash commands named `mcp__<server>_<tool>` in omp 19.2.1, and that
  OMP hosts stdio servers in its per-user daemon, sharing a process between sessions with equal `command`, `args`,
  `cwd` and `env` — give each chat's Blender its own port in `env` so two chats never share one server.
- **DM-1204 (pipeline skill)** — use a camera-render script (Eevee, 1024², front / three-quarter / side) for the
  mandatory self-check; call it through `execute_blender_code` or headless Blender; do not depend on `look` (not in the
  Lab server) or on `render_viewport_to_path`'s output path (it writes to Blender's temp folder). Expect the first
  Cycles render on a new Mac to take about two minutes.
- **DM-1197 / DM-1205 (agent instructions)** — tell Artis its Blender tools appear as `mcp__blender_*` commands and
  that `search_api_docs` / `search_manual_docs` / `get_python_api_docs` are available for bpy questions.
- **DM-1207 (runbook)** — document the three user-level paths Blender can still touch (§2 table) and the first-run
  Cycles compile.
- **Gamedev epic, Sprint 2 entry** — it can rely on this installer and descriptor shape; its Tripo and engine work is
  unaffected. Its plan's "mcp-for-blender (MIT)" premise is out of date (GPL-3.0 since 2.4.0, telemetry on by default).

## Cleanup

Every process started for the probe (two GUI Blenders, headless runs, the logging proxy, MCP servers) was stopped by
PID, and `$SCRATCH` (1.7 GB) was deleted with `rm -rf` at the end of the attempt; `ls $SCRATCH` then reported "No
such file or directory". After cleanup `~/.local/share/uv`, `~/.cache/uv`, `~/Library/Application Support/Blender`,
`~/Library/Application Support/BlenderMCP` and `~/.config/blender-mcp` do not exist.

Three user-level paths outside the scratch folder exist after the probe and were **left in place**, because DM-1194
ran its own scratch Blender in parallel and they cannot be attributed to this probe alone (its files must not be
deleted):

- `~/.thumbnails/` (empty folders), created 16:16:35 local, before this probe's first GUI start (16:18).
- `~/Library/Caches/Blender/` (1.1 MB remote-asset index), created 16:18:48; this probe's first GUI Blender logged
  "skipping 'https://cdn.extensions.blender.org/asset-libraries/essentials/', another Blender is already syncing this
  asset library", so another Blender wrote it.
- `$(getconf DARWIN_USER_CACHE_DIR)org.blenderfoundation.blender/` (155 MB GPU caches), created 16:14 local, before
  this probe's Blender existed.

The orchestrator should remove them once both probes have finished.
