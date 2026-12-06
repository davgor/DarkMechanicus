---
name: artis-concepts
description: Generate three Artis concept drafts on approved Windows CUDA hardware and import four independently reviewed supplied views of the selected concept.
---

# Concept choice and supplied turnaround

1. Start with the agreed `artis-brief`. Call `artis_generate_concepts` with the asset name and three actual draft prompts. Show the three returned concept files to the person in studio, or return the files and hashes to the Magos for a delegated task. Stop for a choice; do not infer or make one yourself.
2. Supply or request original `front.png`, `three-quarter.png`, `side.png` and `back.png` under `ArtStaging/<asset>/supplied/`. These are four distinct views of the same selected design, not new output from the concept generator. A hand-built artist study is allowed; credit the artist and label any interpretation of unseen surfaces. Use consistent scale and show the entire object.
3. The person (studio) or Magos (delegated) must open the chosen concept and all four views. Ask that reviewer to check each file's intended angle (especially the profile and rear), design identity, and uncropped silhouette. Record their actual response and the exact file hashes they reviewed. Never invent approval or substitute Artis's own review. Files that fail any check must be replaced and reviewed again.
4. With the reviewer-supplied evidence, place `review.json` beside the four supplied files. Use the corresponding fields from the generation record and reviewed files:
   - `selected`: `runId`, `file` (asset-relative), and `sha256` of the chosen concept.
   - `reviewer`: `role` (`person` or `magos`), `name`, and `evidence` identifying the choice and independent review.
   - `source`: `author` and `evidence` identifying the original work, how the views were made, and its linkage to the chosen concept.
   - `views`: four objects with `view` (`front`, `three-quarter`, `side`, `back`), `sha256`, and the review results `angleCorrect`, `sameConcept`, `uncropped`.
5. Call `artis_import_turnaround` with the asset name. Only the returned `turnaround/<runId>/` and its `origin: "supplied"` record in `provenance.json` constitute a usable turnaround. Keep the output separate from `concepts/<runId>/` (`origin: "generated"`).

Generation requires the previously authorized pinned Windows x64 CUDA assets. `DM_ARTIS_LOCAL_CUDA_ROOT` is set by the host operator to the retained bundle, not by Artis; the tool cannot install or download anything. If local preflight fails, or a reviewed input is absent, report the blocker and do not use a shell, hosted fallback, or a relabelled concept as a turnaround.
