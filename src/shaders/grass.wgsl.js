// GPU grass (PLAN.md Phase 8 M3; art bar: screenshots/reference/forest-ruins-target.webp).
// Stateless like the snowfall: one static mesh per ring whose vertices only carry (clump id, blade,
// vertex); everything else is built in the vertex shader from the world cell the clump falls in —
// so a blade is the same blade whenever the camera comes back, nothing is uploaded per frame, and
// the draw never changes. Three camera-centred rings (cell 0.3 / 0.9 / 2.7 m) each skip the area
// the finer one covers, and thin out over their outer band so the next takes over without a seam.
//
// A blade: a tapered strip of S segments, curved by its lean, bent by the wind (travelling gust
// fronts along the climatological wind, the restoration's strength: a stilled meadow stands rigid)
// and laid down where the terrain state is pressed or ploughed (footprints, the surf's groove).
// Placement: meadow weight, not on steep ground, patch density from noise. Shading: colour from
// root to tip with per-blade variation; light through the blade when backlit (the reference's
// glowing grass), a sheen along it, occlusion toward the root, shadows from the cascades.

import { OASIS_POOL } from '../world/oasis.js';
import { CLIPMAP_N, CLIPMAP_LEVELS } from './clipmap.wgsl.js';
import { ENV_DECL, COMMON_WGSL, SPELL_LIGHT_DECL, SPELL_LIGHT_WGSL, BORDER_WGSL } from './common.wgsl.js';
import { WIND_DECL, WIND_WGSL } from './wind.wgsl.js';
import { WATER_LEVEL_DECL } from './atmoMaterial.wgsl.js';
import { ATMO_MATERIAL_WGSL, VILLAGE_VERTEX_WGSL, CLEAR_VERTEX_WGSL } from './atmoMaterial.wgsl.js';
import { SHADOW_RECEIVE_WGSL } from './shadows.wgsl.js';
import { BRDF_WGSL } from './brdf.wgsl.js';
import { STATE_SAMPLE_WGSL, STATE_COMPACTION_WGSL } from './terrainState.wgsl.js';

/** Rings: [cell (m), grid (cells per side), blades per clump, segments per blade]. */
import { boot } from '../core/graphics.js';
import { MEADOW_TINT_WGSL } from './meadow.wgsl.js';
import { SOW_WGSL } from './volcano.wgsl.js';
import { ASH_WGSL } from './ash.wgsl.js';
/** Rings of clumps round the camera: [cell (m), clumps across, blades per clump, segments] — the graphics preset's (core/graphics.js; high: [[0.22, 110, 6, 4], [0.66, 110, 4, 2], [2.0, 110, 3, 1]]). */
export const GRASS_RINGS = boot.grass;
export const vertsPerBlade = (seg) => (seg + 1) * 2;

/** Field lookups shared with the ground cover (shaders/groundcover.wgsl.js): hashes, the rendered
 *  ground height, the meadow weight, the wind direction, value noise. Needs levels, levelData,
 *  biomeA and windMap declared. */
/** Needs surfaceMat declared (grass and ground cover only). */
export const BARE_WGSL = /* wgsl */ `
/** The baked surface material (4 m): none of the meadow's grass or ground cover grows on sand, beach, rock or seabed. */
fn gBareMaterial(x: f32, z: f32) -> f32 {
  let i = clamp(i32((x + 4096.0) / 4.0), 0, 2047); let j = clamp(i32((4096.0 - z) / 4.0), 0, 2047);
  let m = surfaceMat[j * 2048 + i] & 255u;
  return select(0.0, 1.0, m == 1u || m == 5u || m == 6u || m == 7u);
}
`;

export const FIELD_WGSL = /* wgsl */ `
${BORDER_WGSL}
const V: u32 = ${CLIPMAP_N + 1}u;
const HALF: f32 = ${CLIPMAP_N / 2}.0;
const W_HALF: f32 = 4096.0;
const N8: i32 = 1024; const C8: f32 = 8.0;
const NW: i32 = 256; const CW: f32 = 32.0;

fn gh(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967295.0;
}
fn gh2(a: i32, b: i32, k: u32) -> f32 { return gh((u32(a) * 73856093u) ^ (u32(b) * 19349663u) ^ (k * 83492791u)); }
fn gGround(x: f32, z: f32) -> f32 {
  for (var l = 0u; l < ${CLIPMAP_LEVELS}u; l++) {
    let L = uniforms.levels[l];
    let g = (vec2f(x, z) - L.xy) / L.z + HALF;
    if (g.x >= 1.0 && g.y >= 1.0 && g.x < 2.0 * HALF - 1.0 && g.y < 2.0 * HALF - 1.0) {
      let b = floor(g); let t = g - b; let i = u32(b.x); let j = u32(b.y);
      return mix(mix(levelData[(l * V + j) * V + i].x, levelData[(l * V + j) * V + i + 1u].x, t.x),
                 mix(levelData[(l * V + j + 1u) * V + i].x, levelData[(l * V + j + 1u) * V + i + 1u].x, t.x), t.y);
    }
  }
  return 0.0;
}
fn gMeadow(x: f32, z: f32) -> f32 {
  let i = clamp(i32((x + W_HALF) / C8), 0, N8 - 1); let j = clamp(i32((W_HALF - z) / C8), 0, N8 - 1);
  let a = unpack4x8unorm(biomeA[j * N8 + i]);
  return a.y / max(a.x + a.y + a.z + a.w, 0.05);
}
fn gDunes(x: f32, z: f32) -> f32 {
  let i = clamp(i32((x + W_HALF) / C8), 0, N8 - 1); let j = clamp(i32((W_HALF - z) / C8), 0, N8 - 1);
  let a = unpack4x8unorm(biomeA[j * N8 + i]);
  return a.w / max(a.x + a.y + a.z + a.w, 0.05);
}
/** Frost share of frost + meadow at (x, z) (the border's snow patches). */
/** The ember share (what biome A leaves: ember and coast — no coast inland). */
fn gEmber(x: f32, z: f32) -> f32 {
  let i = clamp(i32((x + W_HALF) / C8), 0, N8 - 1); let j = clamp(i32((W_HALF - z) / C8), 0, N8 - 1);
  let a = unpack4x8unorm(biomeA[j * N8 + i]);
  return clamp(1.0 - (a.x + a.y + a.z + a.w), 0.0, 1.0);
}
${SOW_WGSL}
fn gFrostMeadow(x: f32, z: f32) -> f32 {
  let i = clamp(i32((x + W_HALF) / C8), 0, N8 - 1); let j = clamp(i32((W_HALF - z) / C8), 0, N8 - 1);
  let a = unpack4x8unorm(biomeA[j * N8 + i]);
  return a.x + a.y;
}
fn gFrostShare(x: f32, z: f32) -> f32 {
  let i = clamp(i32((x + W_HALF) / C8), 0, N8 - 1); let j = clamp(i32((W_HALF - z) / C8), 0, N8 - 1);
  let a = unpack4x8unorm(biomeA[j * N8 + i]);
  return a.x / max(a.x + a.y, 0.01);
}
fn gWind(x: f32, z: f32) -> vec2f {
  let i = clamp(i32((x + W_HALF) / CW), 0, NW - 1); let j = clamp(i32((W_HALF - z) / CW), 0, NW - 1);
  let w = (unpack4x8unorm(windMap[j * NW + i]).xy * 255.0 - 128.0) / 127.0;
  let l = length(w);
  return select(vec2f(1.0, 0.0), w / l, l > 1e-4);
}
fn vn(p: vec2f) -> f32 {
  let i = floor(p); let f = p - i; let u = f * f * (3.0 - 2.0 * f);
  let a = gh2(i32(i.x), i32(i.y), 7u); let b = gh2(i32(i.x) + 1, i32(i.y), 7u);
  let c = gh2(i32(i.x), i32(i.y) + 1, 7u); let d = gh2(i32(i.x) + 1, i32(i.y) + 1, 7u);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

`;

export const grassVertexWGSL = /* wgsl */ `
attribute position: vec3f;           // x = clump id, y = blade, z = vertex in blade (row*2 + side)
uniform viewProjection: mat4x4f;
uniform cameraPosition: vec3f;
uniform levels: array<vec4f,16>;
uniform grassRing: vec4f;            // x = cell (m), y = grid cells per side, z = inner skip half (m), w = segments
uniform grassParams: vec4f;          // x = time (s), y = wind strength (0 stilled … 1), z = density ×, w = ring index
uniform grassErg: vec4f;             // x = the Dunes' restoration (0 stilled: the oasis's reeds stand dead); y = the eruption's ash 0..1
uniform grassPush: array<vec4f,8>;  // the Wraith and its trail: x, y, z, strength (render/grass.js)
${WIND_DECL}var<storage, read> levelData: array<vec4f>;
var<storage, read> biomeA: array<u32>;
var<storage, read> windMap: array<u32>;
var<storage, read> surfaceMat: array<u32>;
var canopyTex: texture_2d<f32>;
var canopyTexSampler: sampler;
${CLEAR_VERTEX_WGSL}
${ASH_WGSL}
${VILLAGE_VERTEX_WGSL}${WATER_LEVEL_DECL}varying vT: f32;                     // 0 root … 1 tip
varying vSide: f32;                  // −1 … 1 across
varying vWorldPos: vec3f;
varying vNormal: vec3f;
varying vSeed: f32;
varying vDry: f32;
varying vStraw: f32;     // the erg's margin: the meadow's grass dried to straw (Phase 9 D8)
varying vFar: f32;                   // 0 near … 1 far: the blade settles to the turf's colour and brightness
varying vFrost: f32;                 // rime from the frost verbs (terrain state, frozen)
varying vAsh: f32;                   // the eruption's ash on the blade (shaders/ash.wgsl.js)

${STATE_SAMPLE_WGSL}
${STATE_COMPACTION_WGSL}

const OASIS: vec3f = vec3f(${OASIS_POOL.x}.0, ${OASIS_POOL.z}.0, ${OASIS_POOL.r}.0);
${FIELD_WGSL}${BARE_WGSL}
${WIND_WGSL}
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  let id = u32(vertexInputs.position.x + 0.5);
  let blade = u32(vertexInputs.position.y + 0.5);
  let vtx = u32(vertexInputs.position.z + 0.5);
  let cell = uniforms.grassRing.x; let n = u32(uniforms.grassRing.y); let skip = uniforms.grassRing.z;
  let S = uniforms.grassRing.w;
  let cam = uniforms.cameraPosition;
  // The clump's world cell (camera-snapped grid) and its stable hash seeds.
  let c0 = vec2i(floor(cam.xz / cell)) - vec2i(i32(n / 2u));
  let gx = c0.x + i32(id % n); let gz = c0.y + i32(id / n);
  let h1 = gh2(gx, gz, 1u + blade * 7u); let h2 = gh2(gx, gz, 2u + blade * 7u); let h3 = gh2(gx, gz, 3u + blade * 7u);
  let h4 = gh2(gx, gz, 4u + blade * 7u); let h5 = gh2(gx, gz, 5u);
  let cx = (f32(gx) + 0.5) * cell; let cz = (f32(gz) + 0.5) * cell;
  // Blade root: around the clump centre.
  let ang = h1 * 6.2831853; let rr = sqrt(h2) * cell * 0.7;
  var root = vec2f(cx + h5 * cell * 0.4 + cos(ang) * rr, cz + gh2(gx, gz, 6u) * cell * 0.4 + sin(ang) * rr);
  let toCam = root - cam.xz; let dc = max(abs(toCam.x), abs(toCam.y));
  let half = f32(n) * 0.5 * cell;
  // Inside the finer ring's square: skip. Toward this ring's edge: thin out (the coarser takes over).
  var keep = select(1.0, 0.0, dc < skip);
  let edge = smoothstep(half * 0.72, half * 0.95, dc);
  // Density: the meadow, patches, not on steep ground.
  // At the frost border the meadow is wherever the snow has gone (its patches), not the 8 m weight.
  let bsn = borderSnow(root, gFrostShare(root.x, root.y));
  // (the frost border's patches only where there is frost or meadow to speak of: not across the dune basin)
  // The Sow's valley (world/sow.js): the one green ground in the Ember Waste, autumn-dry.
  // (Only in the ember biome: the farms' distances are not paid for by every blade in the meadow.)
  let sowE = smoothstep(0.4, 0.8, gEmber(root.x, root.y));
  var sowG = 0.0;
  if (sowE > 0.0) { sowG = sowE * sowFertile(root) * (1.0 - sowYard(root)); }
  let mw = max(max(gMeadow(root.x, root.y), sowG), (1.0 - bsn.x) * 0.85 * step(0.02, 1.0 - gFrostShare(root.x, root.y)) * smoothstep(0.2, 0.5, gFrostMeadow(root.x, root.y))) * (1.0 - gBareMaterial(root.x, root.y));
  let patchN = vn(root * 0.05) * 0.7 + vn(root * 0.21) * 0.3;
  // Under the crowns the grass thins to a few shade-tolerant tufts (the forest floor shows).
  let canopy = textureSampleLevel(canopyTex, canopyTexSampler, (root + 4096.0) / 8192.0, 0.0).r;
  // The oasis (world/oasis.js): a belt of reeds round its pool, out on the bare playa.
  let reed = (1.0 - smoothstep(OASIS.z + 3.0, OASIS.z + 11.0, length(root - OASIS.xy))) * smoothstep(OASIS.z - 6.0, OASIS.z - 1.0, length(root - OASIS.xy));
  // The erg's margin (Phase 9 D8): the meadow gives out into straw tussocks, clumped and sparse,
  // on the sand too, thinning away into the open dunes.
  let dw = gDunes(root.x, root.y);
  let tussock = smoothstep(0.12, 0.3, dw) * (1.0 - smoothstep(0.5, 0.75, dw)) * smoothstep(0.58, 0.8, vn(root * 0.11 + 17.0) * 0.7 + vn(root * 0.4 + 3.0) * 0.3) * 0.5;
  // Toward the erg the meadow's own grass dries: straw-coloured, shorter, thinning in patches.
  let straw = max(smoothstep(0.06, 0.35, dw), 0.45 * sowG);
  let dens = max(max(smoothstep(0.45, 0.8, mw) * smoothstep(-0.15, 0.25, patchN + 0.2) * (1.0 - 0.55 * straw * smoothstep(0.7, 0.3, patchN)), reed * (0.6 + 0.4 * patchN)), tussock) * uniforms.grassParams.z
           * (1.0 - 0.85 * smoothstep(0.2, 0.65, canopy));
  // The village's ground (villageAt): none on cobbles (a few tufts in the joints near the edge), sparse
  // along the earth road's edge, short and thin trampled grass in the yards.
  let vil = villageAtV(root);
  let vPave = vil.x;
  let vKeep = (1.0 - smoothstep(0.1, 0.45, vPave)) + 0.22 * smoothstep(0.1, 0.45, vPave) * (1.0 - smoothstep(0.45, 0.95, vPave));
  let vEarth = 1.0 - 0.95 * smoothstep(0.12, 0.7, vil.y);
  let dens2 = dens * vKeep * vEarth * (1.0 - 0.35 * vil.z);
  // No grass out of the border's snow patches; short and bleached in the melt band round them.
  if (h3 > dens2 * (1.0 - bsn.x)) { keep = 0.0; }
  let gy = gGround(root.x, root.y) + stateOffset(root.x, root.y);
  let gy2 = gGround(root.x + 0.7, root.y); let gy3 = gGround(root.x, root.y + 0.7);
  let slope = length(vec2f(gy2 - gy, gy3 - gy)) / 0.7;
  keep *= 1.0 - smoothstep(0.55, 0.8, slope);
  // Not through the rocks (render/clearance.js): none on a boulder or outcrop, shorter round its foot.
  let clr = clearAt(root, cam.xz);
  keep *= 1.0 - smoothstep(0.55, 0.85, clr);
  if (gy < waterLevelV(root) + 0.04) { keep = 0.0; } // not under water
  // Pressed and ploughed ground lays the grass down (footprints, the surf's groove, compaction).
  let st = stateSurface(root.x, root.y);
  let dep = stateHeights(root.x, root.y).x;
  let flat = clamp(st.x * 1.4 + dep * 6.0, 0.0, 1.0);
  // Blade dimensions: tall, thin near; wider and denser-looking clumps further out.
  let ring = uniforms.grassParams.w;
  var hgt = (1.0 - 0.35 * straw * (1.0 - reed)) * (1.0 - 0.4 * sowG) * (0.18 + 0.32 * h4 + 0.35 * h4 * h4 * h4 * h4 + reed * (0.9 + 0.8 * h4) * (0.55 + 0.45 * uniforms.grassErg.x)) * (0.55 + 0.7 * patchN) * (1.0 - 0.8 * flat) * (1.0 - 0.5 * canopy) * (1.0 - 0.45 * bsn.y) * (1.0 - 0.55 * vil.z) * (1.0 - 0.6 * clr);
  hgt *= 1.0 - 0.45 * ashCover(root, uniforms.grassErg.y);   // (bowed under the eruption's ash)
  // Blades right at the lens thin away (a blade a hand from the camera fills the screen).
  let nearCam = smoothstep(0.7, 1.9, length(vec3f(root.x, gGround(root.x, root.y), root.y) - cam));
  let wid = (0.009 + 0.011 * h2) * (1.0 + ring * 1.6) * (1.0 - 0.45 * canopy) * (1.0 - edge) * nearCam;   // (finer in the shade of a wood)
  if (keep < 0.5 || wid <= 1e-4) {
    vertexOutputs.position = vec4f(0.0, 0.0, -2.0, 1.0);
    vertexOutputs.vT = 0.0; vertexOutputs.vSide = 0.0; vertexOutputs.vWorldPos = vec3f(0.0); vertexOutputs.vNormal = vec3f(0.0, 1.0, 0.0); vertexOutputs.vSeed = 0.0; vertexOutputs.vDry = 0.0; vertexOutputs.vFar = 0.0; vertexOutputs.vFrost = 0.0; vertexOutputs.vStraw = 0.0; vertexOutputs.vAsh = 0.0;
    return vertexOutputs;
  }
  let row = f32(vtx / 2u); let side = select(-1.0, 1.0, (vtx & 1u) == 1u);
  let t = row / S;
  // Facing and lean (each blade its own); the wind bends it further, in travelling gusts.
  let yaw = h3 * 6.2831853 + h1;
  let face = vec2f(cos(yaw), sin(yaw));
  // The wind field (world/wind.js): direction and strength here, gust fronts rolling through; each
  // blade adds its own flutter.
  let wf = windField(root);
  let wd = wf.xy;
  let time = uniforms.grassParams.x;
  let windAmt = min(1.6, wf.z * 1.4) * (0.88 + 0.12 * sin(time * 3.1 + h1 * 6.28));
  var lean = vec2f(sin(yaw * 1.7), cos(yaw * 1.3)) * (0.15 + 0.35 * h2) + wd * windAmt * 0.9 + vec2f(face.y, -face.x) * flat * 1.6;
  // Parted by the Wraith: blades within ~1.3 m of it (and of where it just was) lean away and
  // spring back as the trail fades.
  if (ring < 1.5) {
    var pv = vec2f(0.0);
    for (var i = 0u; i < 8u; i++) {
      let P = uniforms.grassPush[i];
      if (P.w <= 0.0) { continue; }
      let dv = root - P.xz; let d = length(dv);
      if (d < 1.3 && abs(gy - P.y) < 2.5) {
        let k = 1.0 - d / 1.3;
        pv += dv / max(d, 0.05) * k * (0.6 + 0.4 * k) * P.w;
      }
    }
    let pl = length(pv);
    if (pl > 1.0) { pv /= pl; }
    lean += pv * 2.2;
    hgt *= 1.0 - 0.25 * min(length(pv), 1.0);
  }
  // Blade spine: bend grows with t² (stiff root), length preserved roughly.
  let bend = lean * t * t;
  let up = sqrt(max(1.0 - dot(bend, bend) * 0.5, 0.15));
  var p = vec3f(root.x + bend.x * hgt, gy + t * hgt * up, root.y + bend.y * hgt);
  // Width tapers to the tip; the blade faces its yaw.
  let w = wid * (1.0 - t * 0.85);
  let across = vec3f(-face.y, 0.0, face.x);
  p += across * side * w;
  // Normal: the blade's face, rolled across its width (a rounded blade), tilted up with distance
  // so a far field shades like the turf under it.
  // The roll fades with distance: on the wide outer-ring blades it split each one into a lit half
  // and a black half (dark wedges across the mid field).
  let far = smoothstep(8.0, 40.0, length(p - cam));
  var nrm = normalize(vec3f(face.x, 0.4, face.y) + across * side * 0.6 * (1.0 - 0.8 * smoothstep(3.0, 15.0, length(p - cam))));
  nrm = normalize(mix(nrm, vec3f(0.0, 1.0, 0.0), 0.35 + 0.45 * far));
  vertexOutputs.position = uniforms.viewProjection * vec4f(p, 1.0);
  vertexOutputs.vT = t;
  vertexOutputs.vSide = side;
  vertexOutputs.vWorldPos = p;
  vertexOutputs.vNormal = nrm;
  vertexOutputs.vSeed = h4;
  vertexOutputs.vFar = far;
  vertexOutputs.vFrost = st.z;
  vertexOutputs.vStraw = straw * (1.0 - reed);
  // The eruption's ash: blades greyed and bowed down by it.
  let ashB = ashCover(root, uniforms.grassErg.y);
  vertexOutputs.vAsh = ashB;
  vertexOutputs.vDry = max(max(max(smoothstep(0.75, 1.0, vn(root * 0.031 + 5.0) + 0.25 * h1), bsn.y), step(0.001, tussock) * (1.0 - smoothstep(0.45, 0.8, mw))), reed * (1.0 - uniforms.grassErg.x));
}
`;

export const grassFragmentWGSL = /* wgsl */ `
${ENV_DECL}
${SPELL_LIGHT_DECL}
varying vT: f32;
varying vSide: f32;
varying vWorldPos: vec3f;
varying vNormal: vec3f;
varying vSeed: f32;
varying vDry: f32;
varying vStraw: f32;     // the erg's margin: the meadow's grass dried to straw (Phase 9 D8)
varying vFar: f32;                   // 0 near … 1 far: the blade settles to the turf's colour and brightness
varying vFrost: f32;                 // rime from the frost verbs (terrain state, frozen)
varying vAsh: f32;                   // the eruption's ash on the blade (shaders/ash.wgsl.js)
${COMMON_WGSL}
${SPELL_LIGHT_WGSL}
${ATMO_MATERIAL_WGSL}
${SHADOW_RECEIVE_WGSL}
${BRDF_WGSL()}
${MEADOW_TINT_WGSL}

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let wp = fragmentInputs.vWorldPos;
  let camPos = uniforms.cameraPosition;
  let V = normalize(camPos - wp);
  var N = normalize(fragmentInputs.vNormal);
  // Two-sided: flip toward the viewer across the blade only — a blade's normal never points into
  // the ground (seen from behind, a flipped normal faced down and the blade went black).
  if (dot(N, V) < 0.0) { N = vec3f(-N.x, N.y, -N.z); }
  let far = fragmentInputs.vFar;
  N = normalize(vec3f(N.x, max(N.y, mix(0.25, 0.6, far)), N.z));
  let t = fragmentInputs.vT;
  let sd = fragmentInputs.vSeed;
  // Colour: dark at the root, green through the body, paler and warmer at the tip; patches of
  // dry, straw-coloured grass; per-blade variation.
  // A living blade's green (olive, not neon: red about two thirds of green, as the reference's field), in the turf's own swathes (MEADOW_TINT_WGSL, shared).
  let green = mix(vec3f(0.070, 0.112, 0.026), vec3f(0.112, 0.160, 0.038), sd) * meadowTint(wp.xz);
  let dry = mix(vec3f(0.2, 0.19, 0.09), vec3f(0.25, 0.23, 0.12), sd);
  var albedo = mix(green, dry, fragmentInputs.vDry * (0.25 + 0.45 * t));
  // Ash on the blade: grey, most on the upper side and the tip where it settled.
  albedo = mix(albedo, vec3f(0.09, 0.087, 0.084), fragmentInputs.vAsh * (0.55 + 0.4 * t));
  // The margin's straw: pale gold, bleached toward the tip.
  let strawC = mix(vec3f(0.3, 0.25, 0.13), vec3f(0.4, 0.34, 0.19), sd) * (0.75 + 0.35 * t);
  albedo = mix(albedo, strawC, fragmentInputs.vStraw * (0.55 + 0.45 * t));
  // Root darkening fades with distance: a far blade is mostly its root wedge, and left dark it reads
  // as a black spike on the (undarkened) turf; far off the blade is the turf's own tone.
  albedo *= mix(mix(0.35, 1.0, smoothstep(0.0, 0.45, t)), 1.0, far);
  albedo = mix(albedo, albedo * vec3f(1.15, 1.1, 0.8), t * t * 0.5);
  // Seed heads (realism plan A3): in drifts of the uncut sward the tall blades' tips go to pale,
  // buff seed — early summer's haze over a meadow.
  let seedP = smoothstep(0.52, 0.8, mtNoise(wp.xz * 0.08 + 5.0)) * smoothstep(0.8, 0.97, t) * (1.0 - far);
  albedo = mix(albedo, vec3f(0.34, 0.3, 0.19) * (0.8 + 0.4 * sd), seedP * 0.7);
  // Blade texture: a lighter midrib, fine lengthwise veins, darker edges, and pale dry flecks
  // toward the tip (grass up close is striped, not flat).
  let sd2 = fragmentInputs.vSide;
  albedo *= 0.9 + 0.14 * (1.0 - abs(sd2));
  albedo *= 0.88 + 0.14 * (0.5 + 0.5 * sin(sd2 * 11.0 + sd * 40.0));
  albedo *= 1.0 - 0.25 * (1.0 - far) * smoothstep(0.75, 1.0, abs(sd2));
  let fleck = step(0.86, fract(sin(floor(t * 28.0) * 12.9898 + sd * 78.233) * 43758.5453)) * smoothstep(0.4, 1.0, t);
  albedo = mix(albedo, albedo * vec3f(1.5, 1.4, 0.9), fleck * 0.5);
  // Rime (frost verbs on turf, BRIEF §4.4): the blades whiten, palest toward the tips; it thaws
  // with the frozen channel.
  let rime = fragmentInputs.vFrost;
  albedo = mix(albedo, vec3f(0.6, 0.66, 0.72) * (0.85 + 0.3 * fleck), rime * (0.55 + 0.45 * t));
  // Rain: wet blades are darker and more saturated, and catch a sheen.
  let wetG = uniforms.wetParams.x;
  albedo *= mix(1.0, 0.8, wetG);
  let L = uniforms.keyDir;
  let key = atmoKeyColor();
  let nl = dot(N, L);
  let vis = shadowVisibility(wp, N, camPos, fragmentInputs.position.xy);
  let ao = mix(mix(0.35, 1.0, smoothstep(0.0, 0.6, t)), 1.0, far);
  let diff = clamp((nl + 0.3) / 1.3, 0.0, 1.0);
  let canopy = canopyAt(wp.xz);
  let sky = shIrradiance(N) * uniforms.envMisc.w * ao * canopySky(canopy);
  // Transmission: a blade passes about a third of the light on it, so its shaded face glows
  // yellow-green instead of going black.
  let trans = clamp(-nl, 0.0, 1.0) * 0.35 * vec3f(0.9, 1.1, 0.6);
  var col = albedo * (key * (diff + trans) * vis / PI + sky + canopyFill(canopy, N) * ao);
  // Light through the blade: strongest looking toward the sun (the reference's glowing grass).
  // (realism plan R5: a blade between the eye and a low sun passes about a third of the light on its
  // back — a narrow bright lobe and a wide soft one; the tips and seed heads light up gold, the
  // reference's glowing field)
  let fwd = clamp(dot(-V, L), 0.0, 1.0);
  // (/PI as every diffuse term: without it a field against the sun glowed three times too bright)
  let back = (pow(fwd, 6.0) * 1.1 + pow(fwd, 1.5) * 0.3) / PI * (0.3 + 0.7 * t) * (1.0 + 1.2 * seedP);
  col += key * albedo * mix(vec3f(0.95, 1.3, 0.8), vec3f(1.2, 1.25, 0.66), t * t) * back * vis;
  // The shared BRDF (realism plan R1): a blade's waxy cuticle (rough ~0.5) catches the sun and the
  // sky at grazing angles (the silvery sheen across a field); glossier wet, rougher rimed. The root's
  // own shade (ao) holds the sky's reflection down in the sward.
  let gRough = mix(mix(0.5, 0.22, wetG), 0.65, rime);
  let gF0 = vec3f(0.04);
  col += (key * vis * brdfSunSpec(N, V, L, gRough, gF0) * aggregateMask(V, L, vec3f(0.0, 1.0, 0.0)) + skySpec(N, V, gRough, gF0, ao) * uniforms.envMisc.w * canopySky(canopy) * aggregateOcc(N, V, vec3f(0.0, 1.0, 0.0)) * t) * mix(0.5, 1.0, t);
  let ex = uniforms.fogParams.z * atmoExposure();
  col += spellLit(wp, N, albedo, 0.4, ex);
  col = atmoApply(col, fragmentInputs.position.xy * uniforms.screenInfo.zw, length(camPos - wp) * 0.001);
  fragmentOutputs.color = vec4f(displayTransform(col, ex), 0.0);
}
`;
