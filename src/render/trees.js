// Trees in the world (PLAN.md Phase 8 M4): the generator's variants (world/trees/generator.js) as
// thin-instanced meshes — per species VARIANTS seeds, each at two levels of detail — placed
// deterministically in groves around the camera: groves where a slow noise says so, scattered
// trees between, none outside the meadow or on steep ground, pines higher up, oaks and birches
// lower. Per-instance scale, yaw, lean and colour, so no two trees read alike. The placement is
// rebuilt when the camera has moved a few tens of metres, into fixed buffers (no garbage per
// frame). Leaves sample the leaf atlas (render/leafAtlas.js), mipmapped at load.

import { ShaderStore } from '@babylonjs/core/Engines/shaderStore.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { Vector4 } from '@babylonjs/core/Maths/math.vector.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { RenderingGroup } from '@babylonjs/core/Rendering/renderingGroup.js';
import { ENV_UNIFORMS } from '../shaders/common.wgsl.js';
import { ATMO_MATERIAL_TEXTURES, ATMO_MATERIAL_BUFFERS } from '../shaders/atmoMaterial.wgsl.js';
import { SHADOW_TEXTURES } from '../shaders/shadows.wgsl.js';
import { SHADOW_SPLITS } from './shadows.js';
import { CANOPY_N } from './atmosphere.js';
import { LOD_NEAR, LOD_OUT, FADE, treeVertexWGSL, treeLeafFragmentWGSL, treeBarkFragmentWGSL, treeShadowFragmentWGSL, treeBarkShadowFragmentWGSL, treeLeafDepthFragmentWGSL, treeReflectFragmentWGSL } from '../shaders/trees.wgsl.js';
import { growTree, releaseGrown, growLog, SPECIES } from '../world/trees/generator.js';
import { leafAtlasImages } from './leafAtlas.js';
import { canvasAtlasTexture } from './atlasTexture.js';
import { MAT, MAT_SAMPLERS, bindMaterialLibrary } from '../materials/library.js';
import { hashU32, valueNoise } from '../terrain/noise.js';
import { bindEnvironment, env } from './environment.js';
import { bindAtmosphere } from './atmosphereBindings.js';
import { fastFrozenIsReady } from './babylonTweaks.js';
import { createImpostors } from './impostors.js';

const VARIANTS = 8;
// Shrubs and logs/stumps fill tree cells left empty; the last four grow in the erg and on its margin (Phase 9 D8).
const SPECIES_IDS = ['pine', 'oak', 'birch', 'shrub', 'log', 'acacia', 'deadwood', 'tamarisk', 'palm'];
const CELL = 9, REPLACE = 20;       // placement rebuilds after the camera moves REPLACE m
const HYST = 4, JUMP = 120;          // state hysteresis (m); a move beyond JUMP is a fresh placement (no fades)
import { boot } from '../core/graphics.js';
const MAX_NEAR = boot.trees.near, MAX_FAR = boot.trees.far, MAX_MID = boot.trees.mid;   // per variant (the graphics preset's; high 90, 260, 160)
const RADIUS = LOD_OUT + HYST + REPLACE + 2;
const MID_REACH = SHADOW_SPLITS[1] + REPLACE;      // shadow-only casters for cascade 1
const CANOPY_R = 45;                                // canopy cover around the camera (forest haze)
const SEED = 0x7ee5;
const h01 = (x, z, s) => hashU32((Math.imul(x, 0x27d4eb2d) ^ hashU32(Math.imul(z, 0x165667b1) ^ s)) >>> 0) / 4294967296;

/** Upload the leaf atlases (colour, and the surface: normals + thickness) as mipmapped GPU textures. */
function leafAtlasTextures(engine, scene) {
  const a = leafAtlasImages();
  return { color: canvasAtlasTexture(engine, scene, a.color, 'leaf-atlas'), surface: canvasAtlasTexture(engine, scene, a.surface, 'leaf-surface', false) };
}

/** The triangles of one kind (0 bark, 1 leaf) from a grown tree, vertices compacted. */
function splitKind(t, kind) {
  const remap = new Int32Array(t.positions.length / 3).fill(-1);
  const pos = [], nrm = [], uv = [], info = [], idx = [];
  for (let i = 0; i < t.indices.length; i += 3) {
    if ((t.info[t.indices[i] * 4] > 0.5 ? 1 : 0) !== kind) continue;
    for (let k = 0; k < 3; k++) {
      const a = t.indices[i + k];
      if (remap[a] < 0) {
        remap[a] = pos.length / 3;
        pos.push(t.positions[a * 3], t.positions[a * 3 + 1], t.positions[a * 3 + 2]);
        nrm.push(t.normals[a * 3], t.normals[a * 3 + 1], t.normals[a * 3 + 2]);
        uv.push(t.uvs[a * 2], t.uvs[a * 2 + 1]);
        info.push(t.info[a * 4], t.info[a * 4 + 1], t.info[a * 4 + 2], t.info[a * 4 + 3]);
      }
      idx.push(remap[a]);
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nrm), uvs: new Float32Array(uv), info: new Float32Array(info), indices: new Uint32Array(idx) };
}

/**
 * @param {import('@babylonjs/core').Scene} scene
 * @param {any} clipmap
 * @param {any} atmo
 * @param {any} matLib
 * @param {any} streamer  CPU biome and height data for placement
 */
export function createTrees(scene, clipmap, atmo, matLib, streamer, wind) {
  const engine = scene.getEngine();
  const S = ShaderStore.ShadersStoreWGSL;
  S.treeVertexShader = treeVertexWGSL; S.treeLeafFragmentShader = treeLeafFragmentWGSL; S.treeBarkFragmentShader = treeBarkFragmentWGSL;
  S.treeReflectLeafFragmentShader = treeReflectFragmentWGSL(true); S.treeReflectBarkFragmentShader = treeReflectFragmentWGSL(false);
  S.treeShadowFragmentShader = treeShadowFragmentWGSL; S.treeLeafDepthFragmentShader = treeLeafDepthFragmentWGSL; S.treeBarkShadowFragmentShader = treeBarkShadowFragmentWGSL;
  const atlases = leafAtlasTextures(engine, scene), atlas = atlases.color;
  const params = new Vector4(0, 1, 1, 0);
  const lodV = [new Vector4(0, 0, 0, 0), new Vector4(0, 0, 0, 0), new Vector4(0, 0, 1, 0), new Vector4(0, 0, 2, 0)]; // z: 0 view, 1 shadow (no fade), 2 far shadow (edge fades only); w: clock
  const sets = [], mats = [], shadowOnly = [];
  /** Trunk radius at the root per species × variant (m, at scale 1): collision. */
  const trunkR = new Float32Array(SPECIES_IDS.length * VARIANTS), logLen = new Float32Array(SPECIES_IDS.length * VARIANTS);
  const envArt = env.artParams;
  // Opaque order: the leaf depth prepass before everything else, then Babylon's default (by
  // material), then the canyon's cliff walls (render/canyonWalls.js) last: much of them lies behind
  // terrain already drawn (buried feet, walls past a rim), which the depth test then skips — measured
  // 0.46 ms against 0.65 ms drawn first, in a rim view.
  const zRank = (sm) => { const n = sm.getMesh().name; return n.startsWith('treeZ') || n.startsWith('shapedZ') ? 0 : n.startsWith('canyon') ? 3 : 2; };
  scene.setRenderingOrder(0, (a, b) => (zRank(a) - zRank(b)) || RenderingGroup.PainterSortCompare(a, b));
  // The erg's species share one material vector each, its z the Dunes' restoration (owner: dunesRestored):
  // stilled, their leaves hang grey and dry.
  /** Every tree material's treeMat (w: the eruption's ash on the crowns, set in update()). */
  const allTreeMats = [];
  const desertMat = SPECIES_IDS.map((sid, si) => (si >= 5 ? new Vector4(MAT[SPECIES[sid].bark], si, 1, 0) : null));
  SPECIES_IDS.forEach((sid, si) => {
    const barkLayer = MAT[SPECIES[sid].bark];
    for (let v = 0; v < VARIANTS; v++) for (const lod of [0, 1]) {
      const t = sid === 'log' ? growLog(1000 + v * 7, lod) : growTree(sid, 1000 + si * 131 + v * 17, lod);
      if (lod === 0) { trunkR[si * VARIANTS + v] = t.trunkR; logLen[si * VARIANTS + v] = t.length || 0; }
      const max = lod ? MAX_FAR : MAX_NEAR, buf = new Float32Array(max * 16);
      const meshes = [];
      for (const part of ['bark', 'leaf']) {
        const g = splitKind(t, part === 'leaf' ? 1 : 0);
        if (!g.indices.length) continue; // logs have no leaves
        const mesh = new Mesh(`tree-${part}-${sid}-${v}-${lod}`, scene);
        const vd = new VertexData(); vd.positions = g.positions; vd.normals = g.normals; vd.uvs = g.uvs; vd.indices = g.indices;
        vd.applyToMesh(mesh, false);
        mesh.setVerticesData('info', g.info, false, 4);
        mesh.thinInstanceSetBuffer('matrix', buf, 16, false);
        mesh.alwaysSelectAsActiveMesh = true; mesh.doNotSyncBoundingInfo = true;
        const leaf = part === 'leaf';
        const mat = new ShaderMaterial(mesh.name, scene, { vertex: 'tree', fragment: leaf ? 'treeLeaf' : 'treeBark' }, {
          attributes: ['position', 'normal', 'uv', 'info'],
          uniforms: ['viewProjection', 'levels', 'treeParams', 'treeLod', 'treeMat', 'spellLights', ...ENV_UNIFORMS],
          samplers: [...ATMO_MATERIAL_TEXTURES, ...SHADOW_TEXTURES, ...(leaf ? ['leafAtlas', 'leafSurface'] : MAT_SAMPLERS)],
          storageBuffers: ['levelData', ...ATMO_MATERIAL_BUFFERS, 'shadowData', 'lightGrid'],
          shaderLanguage: ShaderLanguage.WGSL,
        });
        bindEnvironment(mat); bindAtmosphere(mat, atmo);
        if (leaf) { mat.setTexture('leafAtlas', atlas); mat.setTexture('leafSurface', atlases.surface); } else bindMaterialLibrary(mat, matLib);
        mat.setArray4('levels', clipmap.levels); mat.setStorageBuffer('levelData', clipmap.levelData);
        const treeMat = si >= 5 ? desertMat[si] : new Vector4(barkLayer, si, 0, 0);
        if (!allTreeMats.includes(treeMat)) allTreeMats.push(treeMat);
        mat.setVector4('treeParams', params); mat.setUniformBuffer('windBlock', wind.buffer); mat.setVector4('treeLod', lodV[lod]); mat.setVector4('treeMat', treeMat);
        mesh.metadata = { treeMat, lod, leaf };
        mat.setArray4('spellLights', clipmap.spellLights); mat.setStorageBuffer('lightGrid', clipmap.lightGrid);
        mat.backFaceCulling = leaf ? false : true;
        mesh.material = mat;
        meshes.push(mesh); mats.push(mat);
        if (!leaf) continue;
        // Leaf depth prepass (drawn first, see the rendering order below): the colour pass then
        // shades each visible leaf pixel once instead of once per overlapping card.
        mat.depthFunction = Constants.EQUAL;
        const zm = new Mesh(`treeZ-${sid}-${v}-${lod}`, scene);
        const zd = new VertexData(); zd.positions = g.positions; zd.normals = g.normals; zd.uvs = g.uvs; zd.indices = g.indices;
        zd.applyToMesh(zm, false);
        zm.setVerticesData('info', g.info, false, 4);
        zm.thinInstanceSetBuffer('matrix', buf, 16, false);
        zm.alwaysSelectAsActiveMesh = true; zm.doNotSyncBoundingInfo = true;
        const zmat = new ShaderMaterial(zm.name, scene, { vertex: 'tree', fragment: 'treeLeafDepth' }, {
          attributes: ['position', 'normal', 'uv', 'info'],
          uniforms: ['viewProjection', 'levels', 'treeParams', 'treeLod', 'artParams', 'cameraPosition'],
          samplers: ['leafAtlas'], storageBuffers: ['levelData'], shaderLanguage: ShaderLanguage.WGSL,
        });
        zmat.setArray4('levels', clipmap.levels); zmat.setStorageBuffer('levelData', clipmap.levelData);
        zmat.setVector4('treeParams', params); zmat.setUniformBuffer('windBlock', wind.buffer); mat.setUniformBuffer('windBlock', wind.buffer); zmat.setVector4('treeLod', lodV[lod]); zmat.setVector4('artParams', envArt);
        zmat.setTexture('leafAtlas', atlas);
        zmat.backFaceCulling = false; zmat.disableColorWrite = true;
        zm.material = zmat;
        meshes.push(zm); mats.push(zmat);
      }
      sets.push({ sid, si, v, lod, meshes, buf, max, n: 0, drawn: -1 });
      // Cascade 1 (to SHADOW_SPLITS[1], 140 m): every tree within its reach casts from the far geometry — a
      // shadow does not need every twig, and the far set (out to the placement radius) would run
      // all its vertices there. Shadow-only meshes with their own instances: a layer outside the
      // view camera's mask (shadow maps draw their own render lists).
      // Not cascade 0: receivers there read cascade 1 for the trees (shadows.wgsl.js shadowTap4) —
      // crowns overhead filled cascade 0's fine map many layers deep (~1.4 ms in a grove).
      if (lod === 1) {
        const sbuf = new Float32Array(MAX_MID * 16), smeshes = [];
        for (const part of ['bark', 'leaf']) {
          const g = splitKind(t, part === 'leaf' ? 1 : 0);
          if (!g.indices.length) continue;
          const mesh = new Mesh(`treeShadow-${part}-${sid}-${v}`, scene);
          const vd = new VertexData(); vd.positions = g.positions; vd.normals = g.normals; vd.uvs = g.uvs; vd.indices = g.indices;
          vd.applyToMesh(mesh, false);
          mesh.setVerticesData('info', g.info, false, 4);
          mesh.thinInstanceSetBuffer('matrix', sbuf, 16, false);
          mesh.alwaysSelectAsActiveMesh = true; mesh.doNotSyncBoundingInfo = true;
          mesh.layerMask = 0x10000000;
          mesh.material = meshes.find((m) => m.name.startsWith(`tree-${part}-`)).material; // never drawn by the view; avoids a default material
          smeshes.push(mesh); shadowOnly.push(mesh);
        }
        sets.push({ sid, si, v, lod: 2, meshes: smeshes, buf: sbuf, max: MAX_MID, n: 0, drawn: -1 });
      }
    }
  });
  const byKey = (si, v, lod) => sets[(si * VARIANTS + v) * 3 + lod];

  // ── Placement ──────────────────────────────────────────────────────────────────────────────
  let lastX = 1e9, lastZ = 1e9, fading = false, cleanAt = 0, canopySum = 0, canopyTarget = 0, lastNow = 0, lateReset = 0;
  /** Each placed tree's state at the last placement (cell key → 1 near, 2 far); swapped per rebuild. */
  let prev = new Map(), cur = new Map();
  const t0 = performance.now();
  /** Water surface level at (x, z) or NaN (render/water.js, once loaded): nothing grows in it. */
  let waterAt = null;
  /** (x, z, extra m) → true inside the village's plots and roads (world/villageKeepout.js). */
  let keepOut = null;
  /** (x, z) → true on a limestone outcrop (render/outcrops.js covers). */
  let rockAt = null;
  /** Places with no trees ([x, z, r]): built sites, paths. */
  let exclude = [];
  function meadowAt(x, z) { streamer.mqx = x; streamer.mqz = z; streamer.sampleBiome(); return streamer.bw1; }
  function heightAt(x, z) {
    const ov = streamer.overview, n = streamer.overviewN; if (!ov) return 0;
    const i = Math.max(0, Math.min(n - 1, Math.floor((x + 4096) / 8))), j = Math.max(0, Math.min(n - 1, Math.floor((4096 - z) / 8)));
    return ov[j * n + i] / 32 - 128;
  }
  /** The tree of cell (gx, gz), if any, into T (deterministic: the same tree whenever asked). */
  const T = { x: 0.5, z: 0.5, si: 0, v: 0, sc: 0.5 };
  /** The ravines' floors (world/ravines.json spines, via setRavines): 16 m cells → the floor's level,
   *  marked out to near a canyon's or the rift's walls (ledges are left out by height) (not the slots: too narrow, too dark). */
  let ravineFloor = null;
  const RC = 16, rKey = (i, j) => i * 4096 + j;
  function canyonFloorAt(x, z) { return ravineFloor ? ravineFloor.get(rKey(Math.floor(x / RC), Math.floor(z / RC))) : undefined; }
  /** The oasis's well (seat oasis-well): palms crowd round it. */
  const OASIS = [1830, 750];
  /** The erg's flora in cell (gx, gz) at (x, z), into T: palms round the oasis, thorn and tamarisk
   *  scrub on the meadow's margin, the odd skeleton of a tree out in the dunes. */
  function desertTreeAt(gx, gz, x, z) {
    const dunes = streamer.bw3, mead = streamer.bw1, dO = Math.hypot(x - OASIS[0], z - OASIS[1]);
    const hs = h01(gx, gz, SEED + 32);
    let p = 0, si = -1;
    const fl = canyonFloorAt(x, z);
    if (dO < 75) { p = dO < 42 ? 0.6 : 0.2; si = hs < 0.8 ? 8 : 5; }
    else if (fl !== undefined) {
      // Down on a canyon floor: sparse tamarisk and thorn where runoff gathers, a dead tree here and there.
      if (heightAt(x, z) > fl + 3) return false;
      p = 0.07; si = hs < 0.5 ? 7 : hs < 0.8 ? 5 : 6;
    }
    else if (dunes > 0.2 && mead > 0.06) { p = 0.12; si = hs < 0.55 ? 7 : hs < 0.85 ? 5 : 6; }
    else if (dunes > 0.6) { p = 0.005; si = hs < 0.6 ? 6 : 5; }
    if (h01(gx, gz, SEED + 31) > p) return false;
    const h = heightAt(x, z), sl = Math.abs(heightAt(x + 8, z) - h) + Math.abs(heightAt(x, z + 8) - h);
    if (sl > 4) return false;
    for (const e of exclude) { const ex = x - e[0], ez = z - e[1]; if (ex * ex + ez * ez < e[2] * e[2]) return false; }
    if (waterAt) { const wl = waterAt(x, z); if (wl === wl && h < wl + 0.5) return false; }
    T.si = si; T.v = Math.floor(h01(gx, gz, SEED + 7) * VARIANTS);
    T.x = x; T.z = z; T.sc = 0.75 + 0.5 * h01(gx, gz, SEED + 8);
    return true;
  }
  function treeAt(gx, gz) {
    const x = (gx + 0.15 + 0.7 * h01(gx, gz, SEED + 1)) * CELL, z = (gz + 0.15 + 0.7 * h01(gx, gz, SEED + 2)) * CELL;
    if (canyonFloorAt(x, z) !== undefined) return desertTreeAt(gx, gz, x, z);   // the canyon floors: the erg's flora, even where the meadow's weight runs down into them
    if (meadowAt(x, z) < 0.6) return streamer.bw3 > 0.15 ? desertTreeAt(gx, gz, x, z) : false;
    // Groves (slow noise), sparse singles between.
    const grove = valueNoise(x / 170, z / 170, SEED + 3) * 0.65 + valueNoise(x / 55, z / 55, SEED + 4) * 0.35;
    const p = grove > 0.12 ? 0.25 + 0.6 * Math.min(1, (grove - 0.12) / 0.3) : 0.012;
    let kind = -1;
    if (h01(gx, gz, SEED + 5) > p) {
      // No tree here: perhaps a shrub (in a grove's gaps, along its edge) or a fallen log / stump.
      const hu = h01(gx, gz, SEED + 21);
      const ps = grove > 0.12 ? 0.5 : grove > 0.0 ? 0.14 : 0, pl = grove > 0.2 ? 0.14 : 0;
      if (hu < ps) kind = 3; else if (hu < ps + pl) kind = 4; else return false;
    }
    // Steep ground (summed 8 m rise in x and z): forest climbs the hills, as in the meadow reference
    // (screenshots/reference/meadow-target.jpg) — a hill was bare above ~32° (sl 5); now to ~48°.
    const h = heightAt(x, z), sl = Math.abs(heightAt(x + 8, z) - h) + Math.abs(heightAt(x, z + 8) - h);
    if (sl > 9) return false;
    for (const e of exclude) { const ex = x - e[0], ez = z - e[1]; if (ex * ex + ez * ez < e[2] * e[2]) return false; }
    if (keepOut && keepOut(x, z, 0.6)) return false; // the village: plots (+2 m) and roads (half width + 2 m)
    if (rockAt && rockAt(x, z)) return false;         // the meadow's limestone outcrops (render/outcrops.js): rocky clearings
    if (waterAt) { const wl = waterAt(x, z); if (wl === wl && h < wl + 0.5) return false; }
    // Species: pines above ~330 m and on rises; oaks in the low groves; birches at edges.
    const hs = h01(gx, gz, SEED + 6), alt = Math.max(0, Math.min(1, (h - 280) / 120));
    T.si = kind >= 0 ? kind : hs < alt * 0.85 ? 0 : grove > 0.3 ? (hs < 0.65 ? 1 : 2) : (hs < 0.5 ? 2 : 1);
    T.v = Math.floor(h01(gx, gz, SEED + 7) * VARIANTS);
    T.x = x; T.z = z; T.sc = 0.75 + 0.5 * h01(gx, gz, SEED + 8);
    return true;
  }

  // ── Crown cover (the world map shaders read: canopyAt in shaders/atmoMaterial.wgsl.js) ─────
  // Every tree's crown splatted at 4 m over the whole world, once (and again when exclusions
  // change): the forest floor, the understory, the grass under trees and the light under the
  // crowns all follow it.
  // pine, oak, birch, shrub, log; acacia, deadwood, tamarisk, palm (the erg's cast no canopy: no forest haze or floor there): radius (m) at scale 1, opacity
const CROWN_R = [4.3, 7.0, 3.4, 1.6, 0, 0, 0, 0, 0], CROWN_A = [0.85, 0.95, 0.6, 0.35, 0, 0, 0, 0, 0];
  let canopyDirty = true;
  // The far list: filled by buildCanopy (its whole-world pass), tiled for placeFar.
  const IMP_OFF = typeof location !== 'undefined' && new URLSearchParams(location.search).get('imp') === '0';   // ?imp=0: no far forest (comparison shots)
  const IMP = boot.trees.imp, FAR_CAP = 400000, TILE = 128, TILES = 8192 / TILE;
  const farX = new Float32Array(FAR_CAP), farZ = new Float32Array(FAR_CAP), farY = new Float32Array(FAR_CAP), farSc = new Float32Array(FAR_CAP);
  const farL = new Uint8Array(FAR_CAP), farYaw = new Float32Array(FAR_CAP), farHue = new Float32Array(FAR_CAP);
  const tileStart = new Uint32Array(TILES * TILES + 1), tileIdx = new Uint32Array(FAR_CAP);
  const tileOf = (x, z) => Math.max(0, Math.min(TILES - 1, Math.floor((z + 4096) / TILE))) * TILES + Math.max(0, Math.min(TILES - 1, Math.floor((x + 4096) / TILE)));
  let farN = 0, farLastX = 1e9, farLastZ = 1e9;
  // Bake: the meadow's species (pine, oak, birch) × IMP.variants, from the near trees' own seeds.
  const bakeList = [];
  for (let si = 0; si < 3; si++) for (let v = 0; v < IMP.variants; v++) {
    bakeList.push({ geom: growTree(SPECIES_IDS[si], 1000 + si * 131 + v * 17, 0), barkLayer: MAT[SPECIES[SPECIES_IDS[si]].bark] });
  }
  releaseGrown();
  const imp = createImpostors(scene, atmo, { trees: bakeList, leafColor: atlas, leafSurface: atlases.surface, barkAlb: matLib.alb, n: IMP.n, px: IMP.px, max: IMP.max });
  // The far edge fades over the last third of the reach (on Low's 1.1 km a 200 m band showed as a speckled stripe on the hills).
  imp.params.set(LOD_OUT - HYST - 6, LOD_OUT + HYST + 6, IMP.r * 0.62, IMP.r);
  mats.push(imp.material);
  const impBakeMs = imp.bakeMs;
  function buildCanopy() {
    const N = CANOPY_N, cs = 8192 / N, a = new Uint8Array(N * N);
    const g0 = Math.floor(-4096 / CELL), g1 = Math.ceil(4096 / CELL);
    farN = 0;
    for (let gz = g0; gz <= g1; gz++) for (let gx = g0; gx <= g1; gx++) {
      if (!treeAt(gx, gz)) continue;
      // The far forest's list (impostors): every meadow tree in the world, its near look's yaw and tint.
      if (T.si < 3 && farN < FAR_CAP) {
        const k = farN++;
        farX[k] = T.x; farZ[k] = T.z; farY[k] = heightAt(T.x, T.z); farSc[k] = T.sc;
        farL[k] = T.si * IMP.variants + (T.v % IMP.variants); farYaw[k] = h01(gx, gz, SEED + 9) * 6.283; farHue[k] = h01(gx, gz, SEED + 11);
      }
      if (CROWN_A[T.si] === 0) continue;
      const r = CROWN_R[T.si] * T.sc, op = CROWN_A[T.si];
      const i0 = Math.max(0, Math.floor((T.x - r - 2 + 4096) / cs)), i1 = Math.min(N - 1, Math.floor((T.x + r + 2 + 4096) / cs));
      const j0 = Math.max(0, Math.floor((T.z - r - 2 + 4096) / cs)), j1 = Math.min(N - 1, Math.floor((T.z + r + 2 + 4096) / cs));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * cs - 4096 - T.x, dz = (j + 0.5) * cs - 4096 - T.z;
        const k = op * Math.min(1, Math.max(0, (r + 2 - Math.sqrt(dx * dx + dz * dz)) / 4));
        if (k > 0) { const o = j * N + i; a[o] = a[o] + Math.round(k * (255 - a[o])); }
      }
    }
    // A 3×3 blur: crowns merge into a canopy, edges soften.
    const b = new Uint8Array(N * N);
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const o = j * N + i;
      b[o] = (a[o] * 4 + (a[o - 1] + a[o + 1] + a[o - N] + a[o + N]) * 2 + a[o - N - 1] + a[o - N + 1] + a[o + N - 1] + a[o + N + 1]) >> 4;
    }
    atmo.canopyTex.update(b);
    canopyDirty = false;
    // Tile the far list (128 m tiles over the world) so a placement visits only the tiles in reach.
    tileStart.fill(0);
    for (let k = 0; k < farN; k++) tileStart[tileOf(farX[k], farZ[k]) + 1]++;
    for (let t = 0; t < TILES * TILES; t++) tileStart[t + 1] += tileStart[t];
    const fill = tileStart.slice(0, TILES * TILES);
    for (let k = 0; k < farN; k++) tileIdx[fill[tileOf(farX[k], farZ[k])]++] = k;
    farLastX = 1e9; api.farTrees = farN;
  }
  // ── The far forest (render/impostors.js) ───────────────────────────────────────────────────────
  function placeFar(cx, cz) {
    if (!imp || IMP_OFF) return;
    const r0 = LOD_OUT - HYST - 12, r1 = IMP.r + 60, r02 = r0 * r0, r12 = r1 * r1;
    const t0x = Math.max(0, Math.floor((cx - r1 + 4096) / TILE)), t1x = Math.min(TILES - 1, Math.floor((cx + r1 + 4096) / TILE));
    const t0z = Math.max(0, Math.floor((cz - r1 + 4096) / TILE)), t1z = Math.min(TILES - 1, Math.floor((cz + r1 + 4096) / TILE));
    const b = imp.buf; let n = 0;
    for (let tz = t0z; tz <= t1z; tz++) for (let tx = t0x; tx <= t1x; tx++) {
      const t = tz * TILES + tx;
      for (let q = tileStart[t]; q < tileStart[t + 1] && n < imp.max; q++) {
        const k = tileIdx[q], dx = farX[k] - cx, dz = farZ[k] - cz, d2 = dx * dx + dz * dz;
        if (d2 < r02 || d2 > r12) continue;
        const o = n++ * 16;
        b[o] = farX[k]; b[o + 1] = farZ[k]; b[o + 2] = farSc[k]; b[o + 3] = farYaw[k];
        b[o + 4] = farL[k]; b[o + 5] = farHue[k]; b[o + 6] = farY[k]; b[o + 7] = 0;
      }
    }
    api.farDrawn = n;
    if (imp.commit(n)) engine.snapshotRenderingReset();
  }
  let warmed = false; // every mesh draws through loading, so all its pipelines exist
  function rebuild(cx, cz, fresh, now) {
    for (const s of sets) s.n = 0;
    fading = false; canopySum = 0;
    const c0x = Math.floor((cx - RADIUS) / CELL), c1x = Math.floor((cx + RADIUS) / CELL);
    const c0z = Math.floor((cz - RADIUS) / CELL), c1z = Math.floor((cz + RADIUS) / CELL);
    for (let gz = c0z; gz <= c1z; gz++) for (let gx = c0x; gx <= c1x; gx++) {
      const x = (gx + 0.15 + 0.7 * h01(gx, gz, SEED + 1)) * CELL, z = (gz + 0.15 + 0.7 * h01(gx, gz, SEED + 2)) * CELL;
      const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz;
      if (d2 > RADIUS * RADIUS) continue;
      if (!treeAt(gx, gz)) continue;
      const si = T.si, v = T.v;
      // Detail and presence by distance (with hysteresis against the last placement). A tree whose
      // state changed since the last placement dissolves across over FADE s (the vertex shader
      // reads the start time and kind from world2), drawn in both sets meanwhile; a tree that keeps
      // its state is drawn plainly. A fresh placement (load, teleport) does not fade.
      const d = Math.sqrt(d2), key = (gx + 32768) * 65536 + (gz + 32768), was = fresh ? 0 : prev.get(key) ?? 0;
      const want = d > LOD_OUT + (was ? HYST : -HYST) ? 0 : d < LOD_NEAR + (was === 1 ? HYST : -HYST) ? 1 : 2;
      if (want) cur.set(key, want);
      if (!want && !was) continue;
      const sc = T.sc, yaw = h01(gx, gz, SEED + 9) * 6.283;
      const w4 = h01(gx, gz, SEED + 10), w5 = h01(gx, gz, SEED + 11), w6 = (h01(gx, gz, SEED + 12) - 0.5) * 2, w7 = (h01(gx, gz, SEED + 13) - 0.5) * 2;
      // Per set: 0 not drawn, else the fade kind (FADE_* in shaders/trees.wgsl.js).
      let kNear = 0, kFar = 0;
      if (was === want || fresh) { if (want === 1) kNear = 1; else if (want === 2) kFar = 1; }
      else {
        fading = true;
        if (was === 1) kNear = want === 2 ? 3 : 5; else if (was === 2) kFar = want === 1 ? 3 : 5;
        if (want === 1) kNear = was === 2 ? 2 : 4; else if (want === 2) kFar = was === 1 ? 2 : 4;
      }
      if (want && si < 3 && d < CANOPY_R) canopySum += 1 - d / CANOPY_R; // trees only (not shrubs, logs)
      for (let lod = 0; lod < 3; lod++) {
        const kind = lod === 0 ? kNear : lod === 1 ? kFar : (want && d < MID_REACH ? 1 : 0);
        if (!kind) continue;
        const set = byKey(si, v, lod);
        if (set.n >= set.max) continue;
        const o = set.n++ * 16, b = set.buf;
        b[o] = T.x; b[o + 1] = T.z; b[o + 2] = sc; b[o + 3] = yaw;
        b[o + 4] = w4; b[o + 5] = w5; b[o + 6] = w6; b[o + 7] = w7;
        b[o + 8] = now; b[o + 9] = kind; b[o + 10] = si === 4 ? 1 : 0; // logs lie on the ground under every vertex
      }
    }
    const t = prev; prev = cur; cur = t; cur.clear();
    // Weighted tree count within CANOPY_R: ~0–5 in the open and at grove edges, 10–22 inside groves.
    const ck = Math.min(1, Math.max(0, (canopySum - 3) / 11));
    canopyTarget = ck * ck * (3 - 2 * ck); api.cover = canopyTarget;
    // Draw only what was placed: an unused slot still ran the whole tree's vertices (×cascades).
    let changed = false;
    for (const s of sets) {
      for (let k = s.n; k < s.max; k++) s.buf[k * 16 + 2] = 0;
      if (s.n !== s.drawn) { s.drawn = s.n; changed = true; }
      for (const m of s.meshes) {
        m.thinInstanceBufferUpdated('matrix');
        m.thinInstanceCount = Math.max(1, s.n); // never 0: a mesh with no instances loses its instance attributes (and pipelines)
        // Once warmed, an empty set is switched off: in the erg 128 meshes bound into three cascades drew nothing,
        // at no GPU cost and about 10 ms of the main thread's frame. Its pipelines stay made.
        if (warmed) m.setEnabled(s.n > 0);
      }
    }
    // A re-record is a hitch: none when the counts stayed (every placement in treeless country).
    // A set switched on compiles its pipelines asynchronously: a recording made before they are ready
    // leaves the mesh out until the next re-record, and with a still camera there was none — a tree's
    // shadow drawn, the tree not (realism plan log, the far-set "fade-in" flake). Record once more when
    // they have had time to compile.
    if (changed) { engine.snapshotRenderingReset(); lateReset = performance.now() + 600; }
  }

  const api = {
    /** Is the sightline from (ax, az) to (bx, bz) clear of crowns and shrubs (a cutscene's camera: game/scenes.js swings round
     *  one that is not)? The last `skipB` m before b are not counted — what is filmed may stand under a tree. Dense inner
     *  crown only (the outer leaves a camera sees through). */
    sightClear(ax, az, bx, bz, skipB = 1.5) {
      const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
      if (L < skipB + 0.5) return true;
      const ex = ax + dx * (1 - skipB / L), ez = az + dz * (1 - skipB / L), sx = ex - ax, sz = ez - az, s2 = sx * sx + sz * sz;
      const gx0 = Math.floor((Math.min(ax, ex) - 8) / CELL), gx1 = Math.floor((Math.max(ax, ex) + 8) / CELL);
      const gz0 = Math.floor((Math.min(az, ez) - 8) / CELL), gz1 = Math.floor((Math.max(az, ez) + 8) / CELL);
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
        if (!treeAt(gx, gz)) continue;
        const r = CROWN_R[T.si] * T.sc * (T.si === 3 ? 0.9 : 0.55);
        if (r <= 0) continue;
        const t = Math.max(0, Math.min(1, ((T.x - ax) * sx + (T.z - az) * sz) / s2)), px = ax + sx * t - T.x, pz = az + sz * t - T.z;
        if (px * px + pz * pz < r * r) return false;
      }
      return true;
    },
    /** Is any crown or shrub within `r` m of (x, z)? (A cutscene's staging: somewhere open to stand and film.) */
    crownNear(x, z, r) {
      const g0x = Math.floor((x - r - 8) / CELL), g1x = Math.floor((x + r + 8) / CELL), g0z = Math.floor((z - r - 8) / CELL), g1z = Math.floor((z + r + 8) / CELL);
      for (let gz = g0z; gz <= g1z; gz++) for (let gx = g0x; gx <= g1x; gx++) {
        if (!treeAt(gx, gz)) continue;
        const cr = CROWN_R[T.si] * T.sc;
        if (cr > 0 && Math.hypot(T.x - x, T.z - z) < cr + r) return true;
      }
      return false;
    },
    impostors: imp,
    /** Drawn meshes (bark and leaves, near -0 and far -1). */
    meshes: sets.flatMap((s) => s.meshes).filter((m) => !shadowOnly.includes(m)),
    /** Shadow casters: [mesh, minCascade, maxCascade] — cascade 1 from the shadow-only set (cascade 0 receivers read it too), 2–3 from the far trees. */
    casters: [...sets.flatMap((s) => s.meshes).map((m) => shadowOnly.includes(m) ? [m, 1, 1] : m.name.startsWith('tree-') && m.name.endsWith('-1') ? [m, 2, 3] : null).filter(Boolean), [imp.mesh, 2, 3]], materials: mats,
    impBakeMs: 0,
    /** Owner fields: camera x, z, time, wind strength and direction. */
    camX: 0.5, camZ: 0.5, time: 0.5,
    /** Canopy cover around the camera, 0..1, eased (out: the forest haze). */
    canopy: 0.5 - 0.5,
    /** Canopy cover at the last placement (unsmoothed). */
    cover: 0.5 - 0.5, wind: 1.5 - 0.5, windX: 1.5 - 0.5, windZ: 0.5 - 0.5,
    /** Loading is over: from here an empty set is switched off (see rebuild). */
    warmed() { warmed = true; for (const s of sets) for (const m of s.meshes) m.setEnabled(s.n > 0); engine.snapshotRenderingReset(); lateReset = performance.now() + 600; },
    /** True: keep the current placement however far the camera moves (filmed camera moves: no trees fading in and out at the
     *  edge, no shadows shifting with them). */
    hold: false,
    /** Owner field: the Dunes' restoration 0 (stilled) … 1 (restored). */
    dunesRestored: 1,
    update() {
      params.x = this.time; params.y = this.wind; params.z = this.windX; params.w = this.windZ;
      for (let k = 5; k < desertMat.length; k++) desertMat[k].z = this.dunesRestored;
      // The eruption's ash on the crowns (systems/volcano.js sets `ash`), near and far.
      for (const v of allTreeMats) v.w = this.ash || 0;
      if (imp?.ash) imp.ash.x = this.ash || 0;
      const now = (performance.now() - t0) * 0.001;
      for (const l of lodV) l.w = now;
      if (lateReset && performance.now() > lateReset) { lateReset = 0; engine.snapshotRenderingReset(); }
      this.canopy += (canopyTarget - this.canopy) * Math.min(1, (now - lastNow) * 0.7); lastNow = now;
      if (canopyDirty && streamer.overview) { const tc = performance.now(); buildCanopy(); api.canopyMs = performance.now() - tc; }
      if (farN && !this.hold) {
        const fx = this.camX - farLastX, fz = this.camZ - farLastZ;
        if (fx * fx + fz * fz > 80 * 80) { farLastX = this.camX; farLastZ = this.camZ; const tf = performance.now(); placeFar(farLastX, farLastZ); api.farMs = performance.now() - tf; }
      }
      const dx = this.camX - lastX, dz = this.camZ - lastZ, m2 = dx * dx + dz * dz;
      if (m2 > REPLACE * REPLACE && !this.hold) {
        lastX = this.camX; lastZ = this.camZ;
        const jump = m2 > JUMP * JUMP;
        rebuild(lastX, lastZ, jump, now);
        if (jump) this.canopy = canopyTarget; // a load or teleport: no easing in from where we were
        cleanAt = fading ? now + FADE + 0.1 : 0;
      } else if (cleanAt && now > cleanAt) {
        // Fades done: place again from the same spot so the faded-out copies stop drawing.
        cleanAt = 0; rebuild(lastX, lastZ, false, now);
      }
    },
    /** Every trunk, stump and log within r of (x, z): cb(x, z, radius, yaw, log length or 0) — the same deterministic
     *  placement the renderer draws (systems/rockSolids.js gives them to the controller). */
    trunksNear(x, z, r, cb) {
      const g0x = Math.floor((x - r) / CELL), g1x = Math.floor((x + r) / CELL), g0z = Math.floor((z - r) / CELL), g1z = Math.floor((z + r) / CELL);
      for (let gz = g0z; gz <= g1z; gz++) for (let gx = g0x; gx <= g1x; gx++) {
        if (!treeAt(gx, gz)) continue;
        const dx = T.x - x, dz = T.z - z;
        if (dx * dx + dz * dz > r * r || T.si === 3 || T.si === 7) continue; // shrubs and tamarisk scrub are walked through
        const k = T.si * VARIANTS + T.v;
        if (logLen[k] > 0) cb(T.x, T.z, trunkR[k] * T.sc, h01(gx, gz, SEED + 9) * 6.283, logLen[k] * T.sc);
        else cb(T.x, T.z, trunkR[k] * T.sc * 1.1, 0, 0);
      }
    },
    /** Keep out of the water (render/water.js levelAt): re-places the trees and the canopy map. */
    setWater(fn) { waterAt = fn; lastX = 1e9; canopyDirty = true; },
    /** The ravines' spines ({ kind, pts: [x, z, half-width, floor] }): flora on the canyon floors. */
    setRavines(spines) {
      ravineFloor = new Map();
      for (const sp of spines) {
        if (sp.kind !== 'canyon' && sp.kind !== 'rift') continue;
        for (let k = 0; k < sp.pts.length - 1; k++) {
          const [ax, az, aw, af] = sp.pts[k], [bx, bz, bw, bf] = sp.pts[k + 1], len = Math.hypot(bx - ax, bz - az);
          for (let s = 0; s <= len; s += RC / 2) {
            const t = s / len, x = ax + (bx - ax) * t, z = az + (bz - az) * t, r = (aw + (bw - aw) * t) * 0.9, f = af + (bf - af) * t;
            for (let i = Math.floor((x - r) / RC); i <= Math.floor((x + r) / RC); i++) for (let j = Math.floor((z - r) / RC); j <= Math.floor((z + r) / RC); j++) {
              if (Math.hypot((i + 0.5) * RC - x, (j + 0.5) * RC - z) < r) ravineFloor.set(rKey(i, j), f);
            }
          }
        }
      }
      lastX = 1e9; canopyDirty = true;
    },
    /** Keep clear of the village's plots and roads. */
    setKeepOut(fn) { keepOut = fn; lastX = 1e9; canopyDirty = true; },
    /** Keep off the outcrops (re-places the trees, the canopy map and the far forest). */
    setOutcrops(fn) { rockAt = fn; lastX = 1e9; canopyDirty = true; },
    setExclusions(list) { exclude = list; lastX = 1e9; canopyDirty = true; },
    /** The water's planar reflection material for a drawn mesh (render/waterReflect.js):
     *  reflPlane (level, aerial flip), screenInfo (the reflection target's size). */
    makeReflectMaterial(mesh, reflPlane, screenInfo) {
      const { treeMat, lod, leaf } = mesh.metadata;
      const m = new ShaderMaterial('reflect-' + mesh.name, scene, { vertex: 'tree', fragment: leaf ? 'treeReflectLeaf' : 'treeReflectBark' }, {
        attributes: ['position', 'normal', 'uv', 'info'],
        uniforms: ['viewProjection', 'levels', 'treeParams', 'treeLod', 'treeMat', 'reflPlane', ...ENV_UNIFORMS],
        samplers: [...ATMO_MATERIAL_TEXTURES, ...SHADOW_TEXTURES, ...(leaf ? ['leafAtlas'] : [])],
        storageBuffers: ['levelData', ...ATMO_MATERIAL_BUFFERS, 'shadowData'],
        shaderLanguage: ShaderLanguage.WGSL,
      });
      bindEnvironment(m); bindAtmosphere(m, atmo);
      m.setArray4('levels', clipmap.levels); m.setStorageBuffer('levelData', clipmap.levelData);
      m.setVector4('treeParams', params); m.setUniformBuffer('windBlock', wind.buffer); m.setVector4('treeLod', lodV[lod]); m.setVector4('treeMat', treeMat);
      m.setVector4('reflPlane', reflPlane); m.setVector4('screenInfo', screenInfo);
      if (leaf) m.setTexture('leafAtlas', atlas);
      m.backFaceCulling = false;
      return m;
    },
    makeShadowMaterial(name, light, origin) {
      if (name.includes('treeImpostors')) return imp.makeShadowMaterial(name, light, origin);
      const leaf = name.includes('-leaf-');
      const m = new ShaderMaterial(name, scene, { vertex: 'tree', fragment: leaf ? 'treeShadow' : 'treeBarkShadow' }, {
        attributes: ['position', 'normal', 'uv', 'info'],
        uniforms: ['viewProjection', 'levels', 'treeParams', 'treeLod', 'shadowLight', 'shadowOrigin'],
        samplers: leaf ? ['leafAtlas'] : [], storageBuffers: ['levelData'], shaderLanguage: ShaderLanguage.WGSL,
      });
      m.setArray4('levels', clipmap.levels); m.setStorageBuffer('levelData', clipmap.levelData);
      m.setVector4('treeParams', params); m.setUniformBuffer('windBlock', wind.buffer); m.setVector4('treeLod', lodV[name.includes('treeShadow') ? 2 : 3]); if (leaf) m.setTexture('leafAtlas', atlas);
      m.setVector4('shadowLight', light); m.setVector4('shadowOrigin', origin);
      m.backFaceCulling = !leaf;
      return m;
    },
    freeze() { for (const m of mats) { m.freeze(); fastFrozenIsReady(m); } },
  };
  return api;
}
