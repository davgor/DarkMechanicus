# Magos atlases (DM-1074)

The Magos, the lead of orchestrator chats, plays in the Antics scene from the seven actions in
[`src/renderer/src/assets/antics/magos/atlas.json`](../../src/renderer/src/assets/antics/magos/atlas.json): `idle`, `walk`,
`run`, `jump`, `climb`, `stumble` and `herd`, the Magos row of the [art bible's action table](art-bible.md#action-table).
They follow the mascot's contract ([docs/mascot-sprites.md](../mascot-sprites.md)): 1536×1024 8-bit RGBA sheets, a 3×2
grid of 512×512 cells, row-major frames, true alpha, explicit frame rectangles, per-frame `footAnchor`s (the frame's
lowest alpha > 128 row, x at the cell centre 256), an action-level fallback, `renderScale` 1 and playback fps.

## Reused and generated

One identity per role ([art bible](art-bible.md#reuse-decisions)): the Magos is the canonical Cults Magos (DM-661),
so two actions reuse its sheets unchanged and only the five motions it lacks are new.

- **Reused, not regenerated:** `idle` is `../../magos/idle.png` and `herd` is `../../magos/speak.png` (a gesturing,
  commanding loop). Their frame names, anchors, fps and `facing: "left; mirror horizontally for right-facing playback"`
  are copied from [`magos/atlas.json`](../../src/renderer/src/assets/magos/atlas.json); their provenance is in
  [docs/mascot-sprites.md](../mascot-sprites.md#magos-atlases-dm-661).
- **Generated here:** `walk`, `run`, `jump` (`facing: "right; mirror horizontally for left-facing playback"`), `climb`
  (`center; back to the viewer`) and `stumble` (`center`). New art faces right, while the reused Cults sheets face left,
  so the renderer mirrors per action from the `facing` string (DM-1083), not per sheet.

## Provenance

Every sheet was generated on 2026-11-29 (UTC) by [`scripts/antics/imagegen.mjs`](../../scripts/antics/imagegen.mjs)
(Codex `codex-cli 0.171.0-alpha.13.2`, the MSIX app's bundled CLI, signed in with ChatGPT, built-in ImageGen, one run at a
time), with the canonical Magos `src/renderer/src/assets/magos/idle.png` (sha256
`d039eadc75f2f3b6524dbe3bfd12349c8a7aefc97532be140769359433a708dd`) first and `build/mechanicus-cute-master.png` (sha256
`7d30eed5e3e9a95ecb49a789a6b342577fe40982f1717510ed5d2473a2240b4a`) second. Each committed sheet is the ImageGen output
copied unchanged: the sha256 below is both the output's and the committed file's, and every sheet keeps its C2PA `caBX`
manifest. No Python processing, hand-painted edits or vector stand-ins were used.

| Sheet | Playback | ImageGen output (session / file) | Framing edit of | sha256 | Run |
| --- | --- | --- | --- | --- | --- |
| `walk.png` | loop, 10 fps, `right` | `01a2255c-7383-7a73-b294-cf4c3a7d2c3c/exec-5e770384-e8c6-41b8-aa29-524a483db8df.png` | none | `3443c0ac8d21a728015435c0c2d3a672503673a8019d0032807a9bedca19b71a` | 59.2 s |
| `run.png` | loop, 14 fps, `right` | `01a2255d-d2be-7cc1-9db8-ae4209c58248/exec-96512241-8ab0-490a-80b9-af8db4b31b1e.png` | none | `75b6310058925c4c06bba0fc9a6bbdb1911220ea551e421a98f43fcea47d02ef` | 60.6 s |
| `jump.png` | once, 12 fps, `right` | `01a2255e-e203-7de2-bad3-f42e268b2443/exec-585498b8-8825-4e84-b5ac-5635c481bfbb.png` | none | `4f80d1dd1c3e23090184b9424a4e120e65449da5bf5d68b62552fe76051e9c5e` | 57.7 s |
| `climb.png` | loop, 8 fps, `center` | `01a2255f-efe9-74b2-af85-f3d32c982dfd/exec-445d516c-9c28-43f0-b540-6299d1816397.png` | none | `fe24380c2b880691b5144422b6d145dee12cec8f14856dce76f8e06cccd0e3f7` | 60.1 s |
| `stumble.png` | once, 8 fps, `center` | `01a22562-34da-7ec0-b637-09438f4dca67/exec-9e68bed7-44a0-4877-b054-fec055a75136.png` | `01a22561-01d7-78c2-b326-c2b4b306af58/exec-29715074-0250-477a-bc10-323188d1fef9.png` (sha256 `60072715426265344275957c8fd4988a9858e3d056b3bf5a9bdc03a81b6ab1d6`) | `32d567d5a5a5ec427c9c8668bf8aa3f64ef981c2932fb08b8d48c56a07d8013f` | 45.2 s |

The `stumble` generation drew frame 1's mechadendrite and frame 2's dropped staff onto the cell borders (alpha > 16
margin 0 px), so its sheet went through one framing edit with the generated sheet as the only input; the edit kept the
six poses and brought every frame to at least 13 px of margin. The other four first generations were kept.

**ImageGen use: 5 generations, 1 edit** (one generation per atlas, one framing edit for `stumble`), within the 3
generations and 2 edits allowed per atlas. Nothing was rejected.

### Prompts

Every generation prompt is the art bible's action-atlas template for the Magos: the shared text below (the template
head naming the canonical Magos as the identity master, the canonical Magos identity spec from
[docs/mascot-sprites.md](../mascot-sprites.md#canonical-magos-and-identity-spec) word for word, and an anatomy line),
then the action paragraph, then the layout paragraph.

> Use the built-in image_gen tool exactly once. Create a polished 2D six-frame sprite animation atlas of the Magos. The first attached image is the Magos's identity master (the canonical Magos atlas; it faces LEFT): reproduce this exact character, its silhouette, colours, lenses and props, at the same size and scale. The second attached image is the mascot master, the reference for the painted chibi style. CANONICAL MAGOS IDENTITY (must match the attached canonical Magos atlas exactly, every frame): STAFF: tall brass staff, its head is a large brass cog ring with a round brass centre boss and a pointed brass spike finial on top, a small green gem inset in the upper shaft, gunmetal lower shaft with brass bands and a brass foot cap; NO skull, NO glowing orb replacing the boss (only a brief golden glow overlay where the action says so). HOOD: tall pointed crimson hood with a wide ivory step-pattern border around the face opening and a thin gold piping line running up the hood. FACE: dark gunmetal faceplate with exactly two large round green glowing lenses in brass rims side by side, two small round green lenses above them, and a grey vox-grille mouthpiece with vertical slots below. MECHADENDRITES: exactly two segmented gunmetal-and-brass mechadendrites rising behind the right shoulder, each ending in a brass two-pronged claw. SERVO-ARM: one short segmented brass servo-arm at the back hip ending in a small round green lens. ROBE: crimson robe with ivory step-pattern trim on sleeves and hem, an ivory front tabard panel, a brass cog clasp at the chest, a small brass belt pouch, dark gunmetal gloves and dark boots with brass soles. Anatomy in EVERY frame: exactly two arms attached at the shoulders, exactly two legs under the robe, exactly two mechadendrites and one servo-arm that always grow from the back (never from a hand or the chest); the staff is always gripped by a gloved hand unless the action says it is slung on the back. The same hood, faceplate, lenses, staff, mechadendrites and robe in every frame.

Action paragraphs (each followed by “Six clearly distinct sequential poses, no repeated or merely shifted frames.”):

- `walk`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, the mirror of the reference's left-facing view; a dignified senior walk cycle, the staff held upright in the front hand and planted in rhythm with the steps): 1 contact, right boot forward heel down, left boot back; 2 down, weight sinks onto the right boot, staff foot touching the floor; 3 passing, left leg swings forward past the right, robe hem swaying; 4 contact, left boot forward heel down, right boot back; 5 down, weight sinks onto the left boot, staff lifted slightly; 6 passing, right leg swings forward past the left. The free arm swings opposite to the legs.”
- `run`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, the mirror of the reference's left-facing view; a hurried, slightly undignified senior run leaning forward, the staff gripped diagonally across the body in both hands, hood and robe streaming back, mechadendrites flapping behind): 1 push-off from the left boot, right knee driving up; 2 airborne stride, both boots off the floor, legs split; 3 right boot lands under the body; 4 push-off from the right boot, left knee driving up; 5 airborne stride, legs split the other way; 6 left boot lands under the body. Keep the whole diagonal staff inside the cell.”
- `jump`: “Action (once, facing RIGHT in side three-quarter view in all six frames, the mirror of the reference's left-facing view; a stiff but determined senior hop, the staff held upright in the front hand close to the body): 1 deep crouch, both boots planted, knees bent; 2 takeoff, legs extending, toes still on the floor, mechadendrites lifting; 3 rising, knees tucked, robe billowing; 4 peak of the jump, body compact, boots well above the baseline, staff held close; 5 descending, legs reaching down for the landing; 6 landing in a crouch with both boots planted on the baseline, staff foot planted for balance. Feet touch the baseline only in frames 1, 2 and 6.”
- `climb`: “Action (loop, seen from BEHIND, back to the viewer, climbing an implied vertical ladder that is NOT drawn; the staff is slung diagonally across the back so both hands are free; the pointed crimson hood with its gold piping line, the two mechadendrites and the servo-arm are clearly visible from behind): 1 right hand reaches high, left boot raised onto a higher rung; 2 pulls up on the right hand; 3 left hand reaches high, right boot raised; 4 pulls up on the left hand; 5 both mechadendrite claws reach up to grip a rung above the head, boots together; 6 hauls up with the mechadendrites, knees bent. Every limb visibly alternates between frames. Keep the slung staff wholly inside the cell.”
- `stumble`: “Action (once, facing the VIEWER, front three-quarter view; a comic but dignified trip and recovery of a pompous senior priest): 1 trips on the robe hem, one boot catching, arms and mechadendrites flung out, staff wobbling; 2 windmills off balance, leaning far forward, staff swinging; 3 falls to the floor on hands and knees, hood askew, staff dropped flat beside him; 4 sits up on the floor and grabs the staff, lenses flickering in embarrassment; 5 pushes up on the staff to standing, knees still bent; 6 stands upright again, staff planted, straightening the hood with the free hand, composed and dignified. Keep the fallen staff in frame 3 wholly inside the cell.”

Layout paragraph:

> Layout: canvas exactly 1536x1024 pixels, fully transparent background (every background pixel alpha exactly 0, no haze, no checkerboard, no floor, no shadow), 3 columns by 2 rows of 512x512 cells, exactly one complete full-body Magos per cell, row-major, the same size and scale in every cell (figure about 380 px tall including the staff), both feet on the same baseline about 450 px from the cell top in grounded frames, every part including the staff wholly inside its cell with at least 40 px of transparent margin on all sides, nothing crossing a cell border. No text, no letters, no logos. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

`stumble` framing edit (the generated sheet as the only input):

> Use the built-in image_gen tool exactly once to edit the attached image. Preserve the six sequential stumble and recovery poses of the Magos and all character details, identity, pose differences, colours, the 3x2 grid of 512x512 cells and the 1536x1024 canvas. In every 512x512 cell uniformly shrink the complete pose, including the staff and the mechadendrites, to about 85% of its current size, center it horizontally in its cell, keep the boots or the lowest point near 450 px from the cell top, and leave at least 40 transparent pixels on all four sides of every cell, so that no part of any figure or staff touches or crosses a cell border (frames 1 and 2 currently touch the borders). Do not crop, redraw, duplicate, rotate, flip or change any pose or gesture. Fully transparent background: every pixel outside the character alpha exactly 0, no haze, no checkerboard, no floor, no shadow. No text, no letters, no logos. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

## Inspection and checks

Each sheet was opened and inspected at full size beside the canonical `magos/idle.png`, and in
`preview/antics/actions.html?role=magos` on light, dark and backdrop tiles with the static six-frame grid and
foot-anchor lines, at 1024×768 and 1440×900. Every frame shows the canonical identity (cog-headed brass staff with
spike finial and green gem, pointed crimson hood with ivory step border and gold piping, gunmetal faceplate with two
large and two small green lenses and vox-grille, two clawed mechadendrites, the lensed servo-arm, ivory tabard, cog
clasp and belt pouch) at the canonical scale, and no frame is clipped. Measured per frame (source-local, row-major):

- `walk`: frames `right-contact`, `right-down`, `left-passing`, `left-contact`, `left-down`, `right-passing`; foot anchors `447, 447, 447, 451, 454, 452`, fallback `447`; alpha > 16 bounds keep at least 32 px of margin.
- `run`: frames `left-push`, `airborne-split`, `right-land`, `right-push`, `airborne-split-2`, `left-land`; foot anchors `455, 420, 455, 454, 420, 455`, fallback `454`; alpha > 16 bounds keep at least 42 px of margin.
- `jump`: frames `crouch`, `takeoff`, `rising-tuck`, `peak`, `descend`, `landing`; foot anchors `471, 469, 427, 398, 432, 471`, fallback `432`; alpha > 16 bounds keep at least 28 px of margin.
- `climb`: frames `right-reach`, `right-pull`, `left-reach`, `left-pull`, `dendrite-reach`, `dendrite-haul`; foot anchors `484, 485, 482, 488, 485, 436`, fallback `484`; alpha > 16 bounds keep at least 17 px of margin.
- `stumble`: frames `trip`, `windmill`, `fall`, `sit-up`, `push-up`, `recover`; foot anchors `460, 451, 473, 457, 441, 440`, fallback `451`; alpha > 16 bounds keep at least 13 px of margin.

`node scripts/antics/check-atlas.mjs src/renderer/src/assets/antics/magos --role magos` passes (canvas, C2PA, corner
alpha, margins, foot anchors and the seven required actions, including the two reused Cults sheets), and
`src/renderer/src/antics/atlases.test.ts` checks the folder against the action table.

## Display-size copies (DM-1174)

The repository holds display-size copies of these sheets, written by `scripts/antics/downscale.mjs` (recipe `antics-box-premultiplied@1`, factor below) from the ImageGen originals. The originals, C2PA manifests intact, are archived in [`antics-art-originals-s6.zip`](https://github.com/davgor/DarkMechanicus/releases/download/antics-art-originals-s6/antics-art-originals-s6.zip) ([art-originals.md](art-originals.md)); the provenance sha256 values above are the originals'. The committed files carry no C2PA manifest; `node scripts/antics/check-atlas.mjs <folder> --originals <zip>` proves each one is the recipe applied to its archived original.

| File | Factor | Original (ImageGen output, archived) sha256 | Committed (display size) sha256 | Size | Bytes (original → committed) |
| --- | --- | --- | --- | --- | --- |
| `climb.png` | 2× | `fe24380c2b880691b5144422b6d145dee12cec8f14856dce76f8e06cccd0e3f7` | `9e5f7f2a713390b82c64818e354e86dd07ed316cded839a801a3ecbf5f320747` | 1536×1024 → 768×512 | 2,333,646 → 611,127 |
| `jump.png` | 2× | `4f80d1dd1c3e23090184b9424a4e120e65449da5bf5d68b62552fe76051e9c5e` | `2564fdc3759b26d2590e67d1076c569924d1514ebe3f1ffb47e2da939ceab2d4` | 1536×1024 → 768×512 | 2,327,880 → 561,159 |
| `run.png` | 2× | `75b6310058925c4c06bba0fc9a6bbdb1911220ea551e421a98f43fcea47d02ef` | `2caedf8acd2cab1ef39dac224c122950b033c9f95db74f3758f847d0e016494b` | 1536×1024 → 768×512 | 2,414,744 → 577,615 |
| `stumble.png` | 2× | `32d567d5a5a5ec427c9c8668bf8aa3f64ef981c2932fb08b8d48c56a07d8013f` | `aa1272087ae1e51f0d1bae740c7f65e28a5f9d65d4f50d7c981252e84d9aa7a5` | 1536×1024 → 768×512 | 2,331,563 → 438,777 |
| `walk.png` | 2× | `3443c0ac8d21a728015435c0c2d3a672503673a8019d0032807a9bedca19b71a` | `edbf217a8e5db877bcea5d2125d221a446286cce46a1672bd084a00600c2abe4` | 1536×1024 → 768×512 | 2,380,923 → 478,439 |
