# Low-poly-Figur

`avatar.blend` ist die fertige Figur (Körper, T-Shirt, Hose, Haare, Schuhe und Skelett) zum Ansehen in Blender.
`build_avatar.py` baut sie und schreibt die Daten für die Website nach `src/lib/components/3d/avatar-mesh.json`.
Änderungen gehören ins Skript, denn die `.blend`-Datei wird bei jedem Lauf überschrieben.

```sh
blender -b --factory-startup -P tools/avatar/build_avatar.py -- <makehuman-ordner> src/lib/components/3d/avatar-mesh.json tools/avatar/avatar.blend vorschau.png
```

Der Körper basiert auf dem Grundmodell von [MakeHuman / MPFB](https://github.com/makehumancommunity/mpfb2) (Assets unter CC0 1.0).
In den MakeHuman-Ordner gehören diese Dateien aus `src/mpfb/data`:

- `3dobjs/base.obj`
- `rigs/standard/weights.default.json`
- `targets/macrodetails/caucasian-male-young.target.gz`
- `targets/macrodetails/universal-male-young-averagemuscle-minweight.target.gz`
- `targets/macrodetails/proportions/male-young-averagemuscle-averageweight-idealproportions.target.gz`

Der Gang steckt nicht in Blender, sondern in `src/lib/components/3d/gait.ts`.
