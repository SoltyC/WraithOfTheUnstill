// One leaf-lighting model for every tree (docs/vegetation-realism.md): the near leaves, their reflection in the
// water (shaders/trees.wgsl.js) and the far impostors (shaders/impostor.wgsl.js), so a tree keeps its look from
// the trunk to the horizon.
//
// A leaf reflects about a tenth of green light and lets about as much through, less of the red and least of the
// blue. The earlier shaders added the light through the leaves without the 1/π every diffuse term carries, about
// twice as bright as the sunlit side: a crown against the sun glowed neon. Here both sides of a leaf are lit the
// same way: irradiance × (reflectance or transmittance) / π.
//
//   leafSky(z)                 the sky a leaf sees through the crown, 0..1 (packed round the atlas cell in info.z)
//   leafTint(hue, seed)        colour variation: tree to tree, and spray to spray
//   leafSun(…), leafAmbient(…) sun and sky on the leaf's two sides
//   groundLight(…)             sunlight off the ground round the tree, on what faces down (bark and leaves)
//   leafDeep(…)                sunlight that reaches the shaded leaves through and off the others
// Needs PI, shIrradiance() (irradiance/π).

/** The part the impostor bake needs too (no sky, no light). */
export const LEAF_TINT_WGSL = /* wgsl */ `
fn leafSky(z: f32) -> f32 { let s = clamp(0.5 - (z - floor(z + 0.5)) / 0.9, 0.0, 1.0); return s * s; }
/** Tree to tree (hue 0..1): deep blue-green to olive, some darker, some paler. Muted: a wood is many greens, none loud. */
fn leafTreeTint(hue: f32) -> vec3f {
  let k = fract(hue * 7.31);
  return mix(vec3f(0.84, 0.95, 1.08), vec3f(1.14, 1.03, 0.80), k) * mix(0.80, 1.14, fract(hue * 3.17));
}
/** Spray to spray: young and old growth, the odd yellowing one. */
fn leafSprayTint(seed: f32) -> vec3f {
  let a = fract(seed * 0.0137); let b = fract(seed * 0.0731 + 0.37);
  let t = mix(vec3f(0.88, 0.95, 0.98), vec3f(1.12, 1.04, 0.86), a) * mix(0.86, 1.13, b);
  return mix(t, t * vec3f(1.38, 1.10, 0.66), smoothstep(0.94, 1.0, b));
}
`;

/** Sunlit ground lights what stands on it from below. In noon sun turf sends up more than twice what the sky
 *  sends down (7 × 0.75 × 0.1 / π against 0.07 in the game's own light buffer), and the sky's harmonics do not
 *  carry it: without it trunks and undersides go blue-black. irradiance/π, like shIrradiance(). */
export const GROUND_LIGHT_WGSL = /* wgsl */ `
fn groundLight(N: vec3f, key: vec3f, L: vec3f, canopy: f32) -> vec3f {
  return key * max(L.y, 0.0) * vec3f(0.082, 0.098, 0.044) * (0.5 - 0.5 * N.y) * (1.0 - 0.8 * canopy) * (0.75 / PI);
}
`;

export const LEAF_WGSL = LEAF_TINT_WGSL + GROUND_LIGHT_WGSL + /* wgsl */ `
/** What passes through a leaf of this reflectance: warmer and yellower; veins and twigs (thick → 1) stop it. */
fn leafThrough(albedo: vec3f, thick: f32) -> vec3f { return albedo * vec3f(0.92, 1.08, 0.42) * (1.0 - 0.75 * thick); }
/** Sun on a leaf. Nf = the leaf's own normal turned to the eye, Nm = the normal of the foliage mass it is part of.
 *  Leaves face every way: in full sun one is bright beside another edge-on and dark, and that sparkle is what makes
 *  a crown read as leaves. own = how much of it is resolved; the rest is the mean over all those facings, a soft
 *  lobe on the mass. A leaf turned away from the sun shows the light coming through it. */
fn leafSun(albedo: vec3f, thru: vec3f, Nf: vec3f, Nm: vec3f, V: vec3f, L: vec3f, own: f32) -> vec3f {
  let nf = dot(normalize(Nf + Nm * 0.25), L); let nm = dot(Nm, L);
  let face = mix(clamp(nm * 0.60 + 0.30, 0.0, 1.0), smoothstep(-0.04, 0.10, nf) * max(nf, 0.0) * 1.12, own);
  let back = mix(clamp(0.34 - nm * 0.40, 0.0, 1.0) * 0.8, max(-nf, 0.0), own);
  // Transmission leans forward: a leaf between the eye and the sun is brightest.
  let fwd = 0.85 + 1.4 * pow(clamp(dot(-V, L), 0.0, 1.0), 4.0);
  return (albedo * face + thru * back * fwd) / PI;
}
/** The sun's light inside the crown: what falls on a shaded leaf has been through and off others, so it goes
 *  green and dim, never grey or black. */
fn leafDeep(albedo: vec3f, L: vec3f, open: f32) -> vec3f { return albedo * vec3f(0.95, 1.10, 0.55) * (0.10 + 0.16 * open) * (0.4 + 0.6 * max(L.y, 0.0)) / PI; }
/** Sky on both sides of the leaf, cut down by the crown round it, with the same green dimness left inside. */
fn leafAmbient(albedo: vec3f, thru: vec3f, Nm: vec3f, sky: f32) -> vec3f {
  let open = shIrradiance(Nm) * albedo + shIrradiance(-Nm) * thru * 0.6;
  let deep = shIrradiance(vec3f(0.0, 1.0, 0.0)) * albedo * vec3f(0.80, 1.0, 0.62);
  return open * sky + deep * 0.34 * (1.0 - sky) * (0.35 + 0.65 * sqrt(sky));
}
`;
