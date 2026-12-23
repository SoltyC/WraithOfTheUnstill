# Vegetation realism

Branch `claude/vegetation-realism`, cut from `claude/hifi-models`. The user (2026-12-23): "I dislike the way leaves and
trees look, vegetation ruins photorealism … do anything, as best as you can to improve but work on another branch so we
can abandon if not good enough." This lifts "don't change the graphical style" for the vegetation only.
Target: `screenshots/reference/meadow-target.jpg`. Before/after: `review/vegetation/`.

## What was wrong
- Trees sent out a few long limbs with leaf cards on their ends: bare sticks with tufts.
- Leaf cards were about nine tenths gap (oak 14.5 % leaf, birch 7 %, pine 11 %). To survive distance their alpha was
  boosted, which turned far crowns to solid lumps.
- Light through leaves and grass lacked the 1/π every diffuse term carries, so anything against the sun glowed neon.
- Grass and turf were too green: red under half of the green. A real sward has red near two thirds of it.

## What it is now
- **Crowns** (`src/world/trees/crown.js`): the lobes of a crown come first, and the wood grows to reach every part of
  them (space colonisation). Each spray's view of the sky is measured through the crown, so hearts and undersides go
  dark and the skin stays light. Oak, birch, pine and the hazel shrub. Deterministic; `tests/treeCrown.test.js`.
- **Leaves** (`tools/models/spray_atlas.py` → `data/textures/leaf-sprays*.webp`): real-size sprays of scanned leaves;
  28 % (pine) to 52 % (hazel) of a card is leaf. Sources and licences: `ASSETS.md`.
- **Light** (`src/shaders/leaf.wgsl.js`): one model for near leaves, water reflection and far impostors. Each leaf is lit
  by its own facing, so a sunlit leaf sits beside a dark one; the rest is averaged as they shrink with distance.
  Sunlit ground lights trunks and undersides from below.
- **Ground**: olive grass and turf, finer blades, thinner and shorter under trees; ground plants and litter toned down.

## Triangles per tree (mean of 8 variants; the old counts are one tree)
| | near, old | near, new | far, old | far, new |
|---|---|---|---|---|
| oak | 28 848 | 23 160 | 3 442 | 3 413 |
| birch | 12 827 | 11 146 | 1 826 | 1 241 |
| pine | 7 588 | 15 529 | 1 215 | 2 065 |
| shrub | 3 540 | 4 595 | 523 | 435 |

**Not measured: frame time on a real GPU.** The work was done on a machine without one. Denser cards cover more pixels, so
check GPU p95 against the 11.1 ms bar (`?bench=1`) in a grove on High. If it is over, lower `sprays` in `FORMS` first.

## The Dunes
Paused, so kept as they were: the erg's plants keep the old generator. They share the new needle row; the acacia moved to
it from the birch row, which had become too heavy for it.

## The tools the user named
- **Geo-Scatter's Plant Library** isn't used: free for commercial work, but its plants may not be redistributed, and a
  browser game hands its files to every visitor. Poly Haven and ambientCG scans (CC0) take its place.
- **Secret Paint** is a hand-painting tool inside Blender. The game places its trees by rule at run time, so it has no
  part here; it could dress hand-made sets.

## Look-dev
`npx vite`, then `/tools/lookdev/trees.html?t=oak,0,0,1;birch,9,0&cam=0,2,26,0,8,0,45&sun=60,40`: the game's own tree
shaders under its noon light, on a plain lawn, in about a second.
