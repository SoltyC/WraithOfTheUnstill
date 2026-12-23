# Assets and third-party code

Every third-party asset and its licence (BRIEF §3). Everything ships from the repository or the
bundle. There are no runtime CDN fetches; Babylon's GLSL compiler download paths are explicitly
emptied in `src/main.js`.

## Art assets (textures, HDRIs, meshes, audio)

Terrain, sky, characters and creatures are procedural. Architecture and props use scanned CC0
surfaces under procedural layers (below). Sound effects are synthesised at runtime (`src/audio/sfx.js`).

### Scanned PBR materials (Phase 7 visual pass)

Photo-scanned surfaces from **Poly Haven** (CC0 1.0, no attribution required; credited anyway).
`tools/textures/build.mjs` downloads the 2K diffuse, GL normal, ARM and displacement maps to a
local cache (outside the repository) and packs them into `data/textures/<id>.{alb,nrm,hgt}.webp`
(albedo; normal x/y + roughness; height + AO at half size). Only the packed WebPs are vendored.

| Material | Source asset | Licence | Use |
|---|---|---|---|
| stone-pale | [rock_boulder_dry](https://polyhaven.com/a/rock_boulder_dry) | CC0 | Shaper ashlar — pale, weathered, chipped limestone faces |
| stone-dressed | [rock_01](https://polyhaven.com/a/rock_01) | CC0 | Shaper ashlar — smoother dressed faces, carved parts |
| rock-strata | [dark_rock_02](https://polyhaven.com/a/dark_rock_02) | CC0 | outcrops and boulders — dark stratified rock |
| rock-lichen | [lichen_rock](https://polyhaven.com/a/lichen_rock) | CC0 | outcrops — lichen-crusted faces (sheltered, north) |
| scree | [rock_ground_02](https://polyhaven.com/a/rock_ground_02) | CC0 | rubble and scree at feet of walls and rocks |
| timber | [rough_wood](https://polyhaven.com/a/rough_wood) | CC0 | weathered timber — sleds, poles, beams, staffs |
| wool | [poly_wool_herringbone](https://polyhaven.com/a/poly_wool_herringbone) | CC0 | felt and wool — tents, bundles, robe detail |
| linen | [rough_linen](https://polyhaven.com/a/rough_linen) | CC0 | linen — wrappings, bier cloth |
| plaster | [plastered_wall](https://polyhaven.com/a/plastered_wall) | CC0 | village walls — cream lime plaster between timber framing (retinted; stains procedural) |
| thatch | [reed_roof_03](https://polyhaven.com/a/reed_roof_03) | CC0 | village roofs — reed thatch |
| roof-slate | [grey_roof_tiles](https://polyhaven.com/a/grey_roof_tiles) | CC0 | village roofs — grey slate |
| roof-clay | [clay_roof_tiles_02](https://polyhaven.com/a/clay_roof_tiles_02) | CC0 | village roofs and pots — clay tile (desaturated) |
| siding | [weathered_plank_siding](https://polyhaven.com/a/weathered_plank_siding) | CC0 | barns and lean-tos — lapped plank siding; shingles by procedural cuts |
| planks | [weathered_planks](https://polyhaven.com/a/weathered_planks) | CC0 | doors, shutters, crates, stalls — weathered vertical boards |
| cobble-setts | [cobblestone_floor_03](https://polyhaven.com/a/cobblestone_floor_03) | CC0 | village streets — small cobble setts |
| cobble-river | [cobblestone_floor_08](https://polyhaven.com/a/cobblestone_floor_08) | CC0 | courtyards, the stream edge — large rounded cobbles |
| flagstone | [rock_path](https://polyhaven.com/a/rock_path) | CC0 | paths and the stair landings — irregular flagstones |
| earth | [dirt_floor](https://polyhaven.com/a/dirt_floor) | CC0 | tracks and yards — packed earth |
| cobble-mossy | [mossy_cobblestone](https://polyhaven.com/a/mossy_cobblestone) | CC0 | the bridge and old lanes — mossy cobbles |
| iron | [rusty_metal_04](https://polyhaven.com/a/rusty_metal_04) | CC0 | fittings, sconces, railings — dark wrought iron |
| sand-rippled | [aerial_beach_01](https://polyhaven.com/a/aerial_beach_01) | CC0 | the erg (Phase 9 D1a) — wind-rippled fine sand: broad albedo and swell normals, retinted warm (shaders/sand.wgsl.js) |
| sand-fine | [dense_sand](https://polyhaven.com/a/dense_sand) | CC0 | the erg (Phase 9 D1a) — fine compacted dune sand: mid and fine grain detail at two scales |
| cliff-strata | [cliff_side](https://polyhaven.com/a/cliff_side) | CC0 | the Red Galleries' walls — layered red-brown sandstone cliff (D7b wall kit) |
| sandstone-smooth | [sandstone_cracks](https://polyhaven.com/a/sandstone_cracks) | CC0 | the slot canyons' polished sandstone walls (D7b) |

### Scanned leaves (CC0 1.0)

The trees' leaf atlas (`data/textures/leaf-sprays*.webp`) is laid out by `tools/models/spray_atlas.py` from
photographed leaves (docs/vegetation-realism.md). The source scans are not vendored; the script reads them from a
download folder. The oak leaves are cut from the earlier atlas, kept as `tools/models/leaf-src/oak-birch-2026-11.webp`.

| Row | Source asset | Licence | Use |
|---|---|---|---|
| pine | [pine_tree_01](https://polyhaven.com/a/pine_tree_01) (Poly Haven) | CC0 | pine shoots; also the erg's acacia, tamarisk and palm |
| oak | [LeafSet016](https://ambientcg.com/view?id=LeafSet016) (ambientCG) | CC0 | oak sprays |
| birch | [shrub_01](https://polyhaven.com/a/shrub_01) (Poly Haven) | CC0 | birch sprays (toothed, pointed leaves) |
| hazel | [shrub_03](https://polyhaven.com/a/shrub_03) (Poly Haven) | CC0 | the understory shrub (round, heart-based leaves) |
| ground ferns (`ground-ferns.webp`) | [fern_02](https://polyhaven.com/a/fern_02) (Poly Haven) | CC0 | the leaflets of the woodland ferns and dead bracken |

Not used: Geo-Scatter's free Plant Library. Its terms allow commercial work but not redistributing the plants
(geoscatter.com, FAQ, read 2026-12-23), and a browser game serves its files to everyone who opens it.

### Sculpted meshes (made here)

`data/models/*-pieces*` (the Walker, the outcrops, the boulders) are sculpted and baked by the scripts
in `tools/models/` (Blender 5.2); no third-party mesh data.

### Music (Phase 7)

Composed and generated by the project owner with an AI music tool, delivered as 48 kHz WAV
masters in `assets/audio/music/` and encoded for the game by `tools/audio/encode-music.sh` (AAC
160 kb/s, `data/audio/music/*.m4a`). **Pending from the owner: the tool's name and the licence
terms that cover commercial use.**

| Cue | File | Length | Use |
|---|---|---|---|
| Title | title.wav | 3:23 | title / loading screen (loops 0–196 s) |
| Waking | waking.wav | 1:04 | new game, once |
| Shrine | shrine.wav | 3:00 | near a shrine (loops 1.5–173 s) |
| Warden awakens | warden-wake.wav | 0:14 | stinger: the Warden wakes |
| Warden fight | warden-fight.wav | 3:03 | the fight (loops 5–178 s) |
| Release | release.wav | 1:29 | the release and restoration, once |
| Death | death.wav | 0:05 | stinger |
| Echo | echo.wav | 0:08 | stinger: an Echo or a quest done |
| Camp lyre | camp-lyre.wav | 2:53 | a pilgrim playing at the frost camp (spatial, loops) |

## Runtime code

| Package | Version | Licence | Use |
|---|---|---|---|
| @babylonjs/core | 9.29.0 | Apache-2.0 | WebGPU engine (bundled by Vite) |

## Build, test and tooling (not shipped)

| Package | Version | Licence | Use |
|---|---|---|---|
| vite | 8.3.2 | MIT | dev server and bundler |
| vitest | 5.0.3 | MIT | logic tests |
| playwright | 1.63.0 | Apache-2.0 | photo-spot capture, heap profile, overlay check |
| fake-indexeddb | 6.2.5 | Apache-2.0 | IndexedDB in save tests |
| source-map-js | 1.2.2 | BSD-3-Clause | resolving heap-profile frames (transitive dependency of Vite) |

## Adapted code

| Source | Licence | Adapted into | What |
|---|---|---|---|
| [web-ocean](https://github.com/Noniv/web-ocean) by Maksymilian Dendura (2026), `js/wgsl/ocean.js` | MIT | `src/shaders/water.wgsl.js` (surface fragment) | Specular anti-aliasing from screen-space slope derivatives; unresolved roughness growing with distance; the grazing-angle reflection tilt. Rewritten for analytic waves (isotropic). |

> MIT License Copyright (c) 2026 Maksymilian Dendura Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
