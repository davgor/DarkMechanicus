# Skitarii task agents

OMP discovers `*.md` task agent definitions in this folder because Dark Mechanicus launches every OMP chat with
`-e <resources>/skitarii/extension`, a package directory whose `package.json` declares `omp.extensions`. Agents shipped
here (for example Artis) travel with the app and are never written to the person's `.omp/`.
