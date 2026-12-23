// Tree look-dev: the game's own trees (world/trees/generator.js), leaf atlas (render/leafAtlas.js)
// and tree shaders (shaders/trees.wgsl.js) on a plain lawn, without starting the game. Only the sky,
// shadows, terrain and wind are stand-ins; the tonemapper is the game's ACES fit and shade lift.
//
//   npx vite            then  http://127.0.0.1:5173/tools/lookdev/trees.html
//   ?t=oak,0,0;birch,9,2   trees: species,x,z[,variant[,lod]]    ?cam=x,y,z,lookx,looky,lookz,fov
//   ?sun=az,el (degrees)   ?res=960x540   ?ss=2 (supersampling)  
//
// The Babylon-flavoured WGSL (uniform / varying / attribute declarations) is translated here to plain
// WGSL, so what is seen is the shading the game runs.

import { boot } from '../../src/core/graphics.js';
import { growTree, growLog, SPECIES } from '../../src/world/trees/generator.js';
import { preloadLeafAtlas } from '../../src/render/leafAtlas.js';
import * as T from '../../src/shaders/trees.wgsl.js';
import { ATMO_MATERIAL_WGSL } from '../../src/shaders/atmoMaterial.wgsl.js';
import { SHADOW_RECEIVE_WGSL } from '../../src/shaders/shadows.wgsl.js';
import { SPELL_LIGHT_DECL, SPELL_LIGHT_WGSL } from '../../src/shaders/common.wgsl.js';
import { WIND_DECL, WIND_WGSL } from '../../src/shaders/wind.wgsl.js';

const q = new URLSearchParams(location.search);
const SID = ['pine', 'oak', 'birch', 'shrub', 'log', 'acacia', 'deadwood', 'tamarisk', 'palm'];
const [W, H] = (q.get('res') || '960x540').split('x').map(Number), SS = Number(q.get('ss') || 2);
const log = (s) => { document.getElementById('log').textContent += s + '\n'; console.log(s); };

const ENV_STUB = /* wgsl */ `
// The game's own numbers, read back from its light buffer at noon in the meadow (clear, 12.5 h).
fn atmoKeyColor() -> vec3f { return vec3f(7.41, 6.68, 5.67); }
fn shIrradiance(n: vec3f) -> vec3f {
  let x = n.x; let y = n.y; let z = n.z;
  let e = vec3f(0.4845, 0.7939, 0.9505) * 0.282095 + vec3f(0.0171, 0.0296, 0.3404) * 0.488603 * y + vec3f(-0.0424, -0.0474, -0.0571) * 0.488603 * z + vec3f(-0.0349, -0.0391, -0.0470) * 0.488603 * x
        + vec3f(-0.0148, -0.0163, -0.0197) * 1.092548 * x * y + vec3f(-0.0180, -0.0198, -0.0239) * 1.092548 * y * z + vec3f(0.0167, 0.0268, 0.0371) * 0.315392 * (3.0 * z * z - 1.0)
        + vec3f(0.0140, 0.0160, 0.0183) * 1.092548 * x * z + vec3f(0.0235, 0.0402, 0.0571) * 0.546274 * (x * x - y * y);
  return max(e / 3.14159265, vec3f(0.0));
}
fn atmoSky(d: vec3f) -> vec3f { return mix(vec3f(0.42, 0.52, 0.62), vec3f(0.10, 0.19, 0.38), pow(clamp(d.y, 0.0, 1.0), 0.5)) * 1.6; }
fn canopyAt(p: vec2f) -> f32 { return 0.0; }
fn canopySky(c: f32) -> f32 { return 1.0 - 0.82 * c; }
fn canopyFill(c: f32, N: vec3f) -> vec3f { return atmoKeyColor() * c * (0.6 + 0.4 * clamp(N.y, 0.0, 1.0)) * vec3f(0.85, 1.0, 0.58) * (0.13 / PI); }
fn atmoExposure() -> f32 { return 1.0; }
fn atmoApply(c: vec3f, uv: vec2f, km: f32) -> vec3f { let t = exp(-km * vec3f(0.35, 0.5, 0.85)); return c * t + vec3f(0.42, 0.52, 0.62) * (1.0 - t); }
`;
const SHADOW_STUB = /* wgsl */ `
var smap: texture_2d<f32>;
uniform shadowVP: mat4x4f;
uniform shadowAxis: vec4f;
fn smAt(wp: vec3f) -> f32 {
  let c = uniforms.shadowVP * vec4f(wp, 1.0); let uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0))) { return 1.0; }
  let d = dot(wp, -uniforms.shadowAxis.xyz) - 0.12; let sz = vec2f(textureDimensions(smap)); let p = uv * sz - 0.5; let i = vec2i(floor(p)); let f = fract(p);
  let s = vec4f(textureLoad(smap, i, 0).r, textureLoad(smap, i + vec2i(1, 0), 0).r, textureLoad(smap, i + vec2i(0, 1), 0).r, textureLoad(smap, i + vec2i(1, 1), 0).r);
  let l = select(vec4f(0.0), vec4f(1.0), vec4f(d) < s);
  return mix(mix(l.x, l.y, f.x), mix(l.z, l.w, f.x), f.y);
}
fn shadowVisibilityFast(wp: vec3f, cam: vec3f) -> f32 { return smAt(wp); }
fn shadowVisibility(wp: vec3f, n: vec3f, cam: vec3f, xy: vec2f) -> f32 { return smAt(wp + n * 0.05); }
`;
const stub = (s) => s.replace(ATMO_MATERIAL_WGSL, ENV_STUB).replace(SHADOW_RECEIVE_WGSL, SHADOW_STUB)
  .replace(SPELL_LIGHT_DECL, '').replace(SPELL_LIGHT_WGSL, 'fn spellLit(wp: vec3f, N: vec3f, a: vec3f, w: f32, e: f32) -> vec3f { return vec3f(0.0); }')
  .replace(WIND_DECL, '').replace(WIND_WGSL, 'fn windField(p: vec2f) -> vec3f { return vec3f(1.0, 0.0, 0.25); }');

/** Babylon WGSL → plain WGSL: { code, uniforms: [name, type], res: [name, kind] }. */
function translate(src, stage, vary, base) {
  src = stub(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const U = [], A = [], R = [];
  src = src.replace(/^\s*uniform\s+(\w+)\s*:\s*([^;]+);/gm, (_, n, t) => { if (!U.some((u) => u[0] === n)) U.push([n, t]); return ''; });
  src = src.replace(/^\s*attribute\s+(\w+)\s*:\s*([^;]+);/gm, (_, n, t) => { A.push([n, t]); return ''; });
  src = src.replace(/^\s*varying\s+(\w+)\s*:\s*([^;]+);/gm, (_, n, t) => { if (!vary.some((v) => v[0] === n)) vary.push([n, t]); return ''; });
  src = src.replace(/^\s*var(<storage, read>)?\s+(\w+)\s*:\s*((?:texture|sampler|array)[^;]*);/gm, (_, st, n, t) => { R.push([n, st ? 'buf' : t]); return `@group(0) @binding(${base + R.length}) var${st || ''} ${n}: ${t};`; });
  const io = (l) => l.map(([n, t], i) => `@location(${i}) ${n}: ${t}`).join(', ');
  const head = `diagnostic(off, derivative_uniformity);\nstruct Uniforms { ${U.map(([n, t]) => `${n}: ${t}`).join(', ')} };\n@group(0) @binding(${base}) var<uniform> uniforms: Uniforms;\n`;
  const varyS = (nm) => `struct ${nm} { @invariant @builtin(position) position: vec4f${vary.length ? ', ' + io(vary) : ''} };\n`;
  if (stage === 'v') {
    src = head + `struct VertexInputs { ${io(A)} };\n` + varyS('FragmentInputs') + 'var<private> vertexInputs: VertexInputs; var<private> vertexOutputs: FragmentInputs;\n'
      + src.replace(/fn main\(input: VertexInputs\) -> FragmentInputs \{/, 'fn main(input: VertexInputs) -> FragmentInputs { vertexInputs = input;');
    src = src.replace(/\}\s*$/, '  return vertexOutputs;\n}');
  } else {
    src = head + varyS('FragmentInputs') + 'struct FragmentOutputs { @location(0) color: vec4f };\nvar<private> fragmentInputs: FragmentInputs; var<private> fragmentOutputs: FragmentOutputs;\n'
      + src.replace(/fn main\(input: FragmentInputs\) -> FragmentOutputs \{/, 'fn main(input: FragmentInputs) -> FragmentOutputs { fragmentInputs = input;');
    src = src.replace(/\}\s*$/, '  return fragmentOutputs;\n}');
  }
  return { code: src, U, A, R, base };
}
const SIZE = { f32: [4, 4], vec2f: [8, 8], vec3f: [16, 12], vec4f: [16, 16], mat4x4f: [16, 64] };
function packUniforms(U, vals) {
  let o = 0; const parts = [];
  for (const [n, t] of U) {
    const m = /^array<vec4f,\s*(\d+)>/.exec(t), [al, sz] = m ? [16, 16 * m[1]] : SIZE[t];
    o = Math.ceil(o / al) * al; parts.push([o, vals[n], n]); o += sz;
  }
  const f = new Float32Array(Math.max(4, Math.ceil(o / 16) * 4));
  for (const [at, v, n] of parts) { if (v === undefined) { console.warn('uniform unset: ' + n); continue; } f.set(v, at / 4); }
  return f;
}

// ── Maths (column-major, depth 0..1) ─────────────────────────────────────────────────────────────
const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const view = (e, t) => { const f = nrm(sub(t, e)), r = nrm(cross(f, Math.abs(f[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0])), u = cross(r, f); return new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, e), -dot(u, e), dot(f, e), 1]); };
const persp = (fov, as, n, f) => { const t = 1 / Math.tan(fov * Math.PI / 360); return new Float32Array([t / as, 0, 0, 0, 0, t, 0, 0, 0, 0, f / (n - f), -1, 0, 0, n * f / (n - f), 0]); };
const ortho = (s, n, f) => new Float32Array([1 / s, 0, 0, 0, 0, 1 / s, 0, 0, 0, 0, 1 / (n - f), 0, 0, 0, n / (n - f), 1]);

async function main() {
  const t0 = performance.now();
  const ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const dev = await ad.requestDevice({ requiredLimits: { maxTextureDimension2D: 8192 } });
  dev.addEventListener('uncapturederror', (e) => log('GPU: ' + e.error.message.slice(0, 900)));
  const atl = await preloadLeafAtlas();
  log('atlas ' + (performance.now() - t0).toFixed(0) + ' ms');

  // Mip chain by linear blits, one layer at a time (as Babylon's helper does).
  const blitM = dev.createShaderModule({ code: `@group(0)@binding(0) var t:texture_2d<f32>;@group(0)@binding(1) var s:sampler;struct V{@builtin(position)p:vec4f,@location(0)u:vec2f};
    @vertex fn v(@builtin(vertex_index)i:u32)->V{let q=vec2f(f32((i<<1u)&2u),f32(i&2u));return V(vec4f(q*2.-1.,0.,1.),vec2f(q.x,1.-q.y));}@fragment fn f(i:V)->@location(0)vec4f{return textureSampleLevel(t,s,i.u,0.);}` });
  const lin = dev.createSampler({ magFilter: 'linear', minFilter: 'linear' }), pipes = {};
  function mips(tex, n, layers = 1) {
    const p = pipes[tex.format] ??= dev.createRenderPipeline({ layout: 'auto', vertex: { module: blitM }, fragment: { module: blitM, targets: [{ format: tex.format }] } });
    const e = dev.createCommandEncoder();
    for (let l = 0; l < layers; l++) for (let m = 1; m < n; m++) {
      const v = (k) => tex.createView({ dimension: '2d', baseMipLevel: k, mipLevelCount: 1, baseArrayLayer: l, arrayLayerCount: 1 });
      const r = e.beginRenderPass({ colorAttachments: [{ view: v(m), loadOp: 'clear', storeOp: 'store' }] });
      r.setPipeline(p); r.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: v(m - 1) }, { binding: 1, resource: lin }] })); r.draw(3); r.end();
    }
    dev.queue.submit([e.finish()]);
  }
  function tex2d(cv, srgb) {
    const n = Math.floor(Math.log2(cv.width)) + 1, t = dev.createTexture({ size: [cv.width, cv.height], format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', mipLevelCount: n, usage: 0x16 });
    dev.queue.copyExternalImageToTexture({ source: cv }, { texture: t }, [cv.width, cv.height]); mips(t, n); return t.createView();
  }
  const leafA = tex2d(atl.color, true), leafS = tex2d(atl.surface, false);
  const BARKS = ['bark-pine', 'bark-oak', 'bark-smooth'];
  async function barkArr(suf, srgb) {
    const bm = await Promise.all(BARKS.map(async (b) => createImageBitmap(await (await fetch(`/textures/${b}.${suf}.webp`)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })));
    const s = bm[0].width, n = Math.floor(Math.log2(s)) + 1, t = dev.createTexture({ size: [s, s, 3], format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', mipLevelCount: n, usage: 0x16 });
    bm.forEach((b, l) => dev.queue.copyExternalImageToTexture({ source: b }, { texture: t, origin: [0, 0, l] }, [s, s])); mips(t, n, 3); return t.createView({ dimension: '2d-array' });
  }
  const [bA, bN, bH] = await Promise.all([barkArr('alb', true), barkArr('nrm', false), barkArr('hgt', false)]);
  log('textures ' + (performance.now() - t0).toFixed(0) + ' ms');

  // ── Scene ─────────────────────────────────────────────────────────────────────────────────────
  const list = (q.get('t') || 'oak,0,0').split(';').map((s) => { const p = s.split(','); return { sid: p[0], x: +p[1] || 0, z: +p[2] || 0, v: +p[3] || 0, lod: +p[4] || 0 }; });
  const [ex, ey, ez, lx, ly, lz, fov] = (q.get('cam') || '0,2,26,0,8,0,45').split(',').map(Number);
  const [az, el] = (q.get('sun') || '40,42').split(',').map((v) => v * Math.PI / 180);
  const L = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)], eye = [ex, ey, ez];
  const RW = W * SS, RH = H * SS, sBox = Number(q.get('sbox') || 26), SM = 2048;
  const sc = [lx, 8, Math.min(lz, ez)], sEye = sc.map((v, i) => v + L[i] * 60);
  const svp = mul(ortho(sBox, 1, 140), view(sEye, sc));
  const mk = (a, u) => { const b = dev.createBuffer({ size: Math.ceil(a.byteLength / 4) * 4, usage: u | 8 }); dev.queue.writeBuffer(b, 0, a); return b; };
  let tris = 0;
  const parts = [];
  for (const t of list) {
    const si = SID.indexOf(t.sid), g = t.sid === 'log' ? growLog(1000 + t.v * 7, t.lod) : growTree(t.sid, 1000 + si * 131 + t.v * 17, t.lod);
    const hue = ((t.x * 0.37 + t.z * 0.73 + t.v * 0.41) % 1 + 1) % 1, yaw = hue * 6.283;
    const inst = new Float32Array([t.x, t.z, Number(q.get('sc') || 1), yaw, hue, q.has('hue') ? +q.get('hue') : hue, 0, 0, -10, 1, t.sid === 'log' ? 1 : 0, 0, 0, 0, 0, 0]);
    const idx = [[], []];
    for (let i = 0; i < g.indices.length; i += 3) idx[g.info[g.indices[i] * 4] > 0.5 ? 1 : 0].push(g.indices[i], g.indices[i + 1], g.indices[i + 2]);
    const vb = [g.positions, g.normals, g.uvs, g.info].map((a) => mk(a, 0x20)), ib = mk(inst, 0x20);
    for (const k of [0, 1]) if (idx[k].length) { tris += idx[k].length / 3; parts.push({ leaf: k === 1, si, lod: t.lod, vb, ib, idx: mk(new Uint32Array(idx[k]), 0x10), n: idx[k].length, bark: BARKS.indexOf(SPECIES[t.sid].bark) }); }
  }
  log(`${list.length} trees, ${tris} triangles`);
  const zeros = mk(new Float32Array(64 * 1024), 0x80);
  const aniso = dev.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 4, addressModeU: 'repeat', addressModeV: 'repeat' });
  const smapT = dev.createTexture({ size: [SM, SM], format: 'r32float', usage: 0x14 }), smapV = smapT.createView();
  const texOf = { leafAtlas: leafA, leafSurface: leafS, matAlb: bA, matNrm: bN, matHgt: bH, smap: smapV };
  const levels = new Float32Array(64); for (let i = 0; i < 16; i++) levels[i * 4 + 2] = 1e-9;
  const uni = (vp, p, pass, jit) => ({ viewProjection: vp, levels, treeParams: [Number(q.get('time') || 3), 1, 1, 0], treeLod: [0, 0, pass, 10], treeMat: [p.bark ?? 0, p.si ?? 0, 1, 0],
    keyDir: L, keyColor: [1, 1, 1], skyZenith: [0, 0, 0], skyHorizon: [0, 0, 0], groundBounce: [0, 0, 0], sunDir: L, sunHalo: [0, 0, 0], fogParams: [0, 0, Number(q.get('ex') || 0.554), 0], cameraPosition: eye, envMisc: [0, 1, 0, 1.5],
    screenInfo: [RW, RH, 1 / RW, 1 / RH], artParams: [0, 0, jit, 0], wetParams: [Number(q.get('wet') || 0), 0, 0, 0], shadowVP: svp, shadowAxis: [...L, 0], shadowLight: [...L, 0], shadowOrigin: [0, 0, 0, 0], vegParams: [1, 0, 0, 0] });
  const layoutE = (d, R, base) => [{ binding: base, visibility: 3, buffer: { type: 'uniform' } }, ...R.map(([n, k], i) => ({ binding: base + 1 + i, visibility: 3,
    ...(k === 'buf' ? { buffer: { type: 'read-only-storage' } } : k === 'sampler' ? { sampler: { type: 'filtering' } } : { texture: { sampleType: n === 'smap' ? 'unfilterable-float' : 'float', viewDimension: k.includes('array') ? '2d-array' : '2d' } }) }))];
  function program(vs, fs, target, depth, cull) {
    const vary = []; const f0 = translate(fs, 'f', vary, 20), v = translate(vs, 'v', vary, 0), f = translate(fs, 'f', vary, 20);
    void f0;
    const bgl = dev.createBindGroupLayout({ entries: [...layoutE(0, v.R, 0), ...layoutE(0, f.R, 20)] });
    const step = (l, i, m) => ({ arrayStride: l, stepMode: m, attributes: i });
    const F = { vec2f: 'float32x2', vec3f: 'float32x3', vec4f: 'float32x4' }, loc = Object.fromEntries(v.A.map(([n, t], i) => [n, { shaderLocation: i, offset: 0, format: F[t] }]));
    const w = [0, 1, 2, 3].map((k) => ({ ...loc['world' + k], offset: k * 16 }));
    const sm = (c) => { const m = dev.createShaderModule({ code: c }); m.getCompilationInfo().then((i) => { for (const x of i.messages.slice(0, 3)) if (x.type === 'error') log(`WGSL ${x.lineNum}: ${x.message} | ${c.split('\n')[x.lineNum - 1]}`); }); return m; };
    const pipe = dev.createRenderPipeline({ layout: dev.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: { module: sm(v.code), buffers: [step(12, [loc.position], 'vertex'), step(12, [loc.normal], 'vertex'), step(8, [loc.uv], 'vertex'), step(16, [loc.info], 'vertex'), step(64, w, 'instance')] },
      fragment: { module: sm(f.code), targets: [{ format: target.format, writeMask: target.mask ?? 15 }] }, primitive: { cullMode: cull ? 'back' : 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: depth !== 'equal', depthCompare: depth } });
    return (vals) => { const e = []; for (const d of [v, f]) { e.push({ binding: d.base, resource: { buffer: mk(packUniforms(d.U, vals), 0x40) } }); d.R.forEach(([n, k], i) => e.push({ binding: d.base + 1 + i, resource: k === 'buf' ? { buffer: zeros } : k === 'sampler' ? aniso : texOf[n] })); }
      return { pipe, bg: dev.createBindGroup({ layout: bgl, entries: e }) }; };
  }
  const HDR = { format: 'rgba16float' };
  const pSB = program(T.treeVertexWGSL, T.treeBarkShadowFragmentWGSL, { format: 'r32float' }, 'less'), pSL = program(T.treeVertexWGSL, T.treeShadowFragmentWGSL, { format: 'r32float' }, 'less');
  const pZ = program(T.treeVertexWGSL, T.treeLeafDepthFragmentWGSL, { ...HDR, mask: 0 }, 'less'), pL = program(T.treeVertexWGSL, T.treeLeafFragmentWGSL, HDR, 'equal'), pB = program(T.treeVertexWGSL, T.treeBarkFragmentWGSL, HDR, 'less');
  const draw = (r, P, p) => { r.setPipeline(P.pipe); r.setBindGroup(0, P.bg); p.vb.forEach((b, i) => r.setVertexBuffer(i, b)); r.setVertexBuffer(4, p.ib); r.setIndexBuffer(p.idx, 'uint32'); r.drawIndexed(p.n); };
  // Sky and lawn (the turf's own base albedo, given by ?turf=r,g,b).
  const bgM = dev.createShaderModule({ code: `struct U{vp:mat4x4f,svp:mat4x4f,eye:vec4f,L:vec4f,r:vec4f,u:vec4f,f:vec4f,turf:vec4f,ex:vec4f};@group(0)@binding(0) var<uniform> g:U;@group(0)@binding(1) var smap:texture_2d<f32>;const PI=3.14159265;${ENV_STUB}
    struct V{@builtin(position)p:vec4f,@location(0)u:vec2f};@vertex fn v(@builtin(vertex_index)i:u32)->V{let q=vec2f(f32((i<<1u)&2u),f32(i&2u))*2.-1.;return V(vec4f(q,0.,1.),q);}
    struct O{@location(0)c:vec4f,@builtin(frag_depth)d:f32};
    fn h(p:vec2f)->f32{return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453);}
    fn n(p:vec2f)->f32{let i=floor(p);let f=fract(p);let u=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2f(1.,0.)),u.x),mix(h(i+vec2f(0.,1.)),h(i+1.),u.x),u.y);}
    @fragment fn f(i:V)->O{let d=normalize(g.f.xyz+g.r.xyz*i.u.x*g.r.w+g.u.xyz*i.u.y*g.u.w);var o:O;o.d=0.99999;
      if(d.y>=0.){o.c=vec4f(atmoSky(d)*g.ex.x,1.);return o;}
      let t=-g.eye.y/d.y;let w=g.eye.xyz+d*t;let c=g.vp*vec4f(w,1.);o.d=clamp(c.z/c.w,0.,0.99999);
      let s=g.svp*vec4f(w,1.);let uv=vec2f(s.x*.5+.5,.5-s.y*.5);var vis=1.;if(all(uv>vec2f(0.))&&all(uv<vec2f(1.))){vis=0.;let sz=vec2f(textureDimensions(smap));for(var a=0;a<9;a++){let q=vec2i(uv*sz)+vec2i(a%3-1,a/3-1);if(dot(w,-g.L.xyz)-.12<textureLoad(smap,clamp(q,vec2i(0),vec2i(sz)-1),0).r){vis+=1./9.;}}}
      let nn=n(w.xz*3.)*.5+n(w.xz*17.)*.3+n(w.xz*60.)*.2;let alb=g.turf.rgb*(.6+.8*nn);
      let col=alb*(atmoKeyColor()*max(g.L.y,0.)*vis/PI+shIrradiance(vec3f(0.,1.,0.))*1.5);o.c=vec4f(atmoApply(col,vec2f(0.),t*.001)*g.ex.x,1.);return o;}` });
  const bgP = dev.createRenderPipeline({ layout: 'auto', vertex: { module: bgM }, fragment: { module: bgM, targets: [HDR] }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' } });

  const enc = dev.createCommandEncoder();
  const sd = dev.createTexture({ size: [SM, SM], format: 'depth32float', usage: 0x10 });
  let r = enc.beginRenderPass({ colorAttachments: [{ view: smapV, loadOp: 'clear', storeOp: 'store', clearValue: [1e6, 0, 0, 0] }], depthStencilAttachment: { view: sd.createView(), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1 } });
  for (const p of parts) draw(r, (p.leaf ? pSL : pSB)(uni(svp, p, 1, 0)), p);
  r.end();
  const hdr = dev.createTexture({ size: [RW, RH], format: 'rgba16float', usage: 0x14 }), dep = dev.createTexture({ size: [RW, RH], format: 'depth32float', usage: 0x10 });
  const V = view(eye, [lx, ly, lz]), VP = mul(persp(fov || 45, W / H, 0.1, 2000), V), th = Math.tan((fov || 45) * Math.PI / 360);
  const turf = (q.get('turf') || '0.076,0.112,0.030').split(',').map(Number);
  const gU = new Float32Array(60); gU.set(VP, 0); gU.set(svp, 16); gU.set([...eye, 0, ...L, 0, V[0], V[4], V[8], th * W / H, V[1], V[5], V[9], th, -V[2], -V[6], -V[10], 0, ...turf, 0, Number(q.get('ex') || 0.554), 0, 0, 0], 32);
  r = enc.beginRenderPass({ colorAttachments: [{ view: hdr.createView(), loadOp: 'clear', storeOp: 'store' }], depthStencilAttachment: { view: dep.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 } });
  const u0 = parts.map((p) => uni(VP, p, 0, 1));
  parts.forEach((p, i) => { if (p.leaf) draw(r, pZ(u0[i]), p); });
  parts.forEach((p, i) => draw(r, (p.leaf ? pL : pB)(u0[i]), p));
  r.setPipeline(bgP); r.setBindGroup(0, dev.createBindGroup({ layout: bgP.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: mk(gU, 0x40) } }, { binding: 1, resource: smapV }] })); r.draw(3); r.end();
  // Resolve (box over SS²), the game's shade lift and ACES (shaders/post/display.wgsl.js), sRGB.
  const oM = dev.createShaderModule({ code: `@group(0)@binding(0) var t:texture_2d<f32>;@vertex fn v(@builtin(vertex_index)i:u32)->@builtin(position)vec4f{return vec4f(vec2f(f32((i<<1u)&2u),f32(i&2u))*2.-1.,0.,1.);}
    fn tm(h:vec3f)->vec3f{let l=dot(h,vec3f(.2126,.7152,.0722));let x=h*(1.+1.6*.035/(.035+l));return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0.),vec3f(1.));}
    @fragment fn f(@builtin(position)p:vec4f)->@location(0)vec4f{var c=vec3f(0.);for(var y=0;y<${SS};y++){for(var x=0;x<${SS};x++){c+=tm(textureLoad(t,vec2i(p.xy)*${SS}+vec2i(x,y),0).rgb);}}c/=${SS * SS}.;return vec4f(select(1.055*pow(c,vec3f(1./2.4))-.055,c*12.92,c<=vec3f(.0031308)),1.);}` });
  const oP = dev.createRenderPipeline({ layout: 'auto', vertex: { module: oM }, fragment: { module: oM, targets: [{ format: 'rgba8unorm' }] } });
  const cv = document.getElementById('c'); cv.width = W; cv.height = H;
  const cx = cv.getContext('webgpu'); cx.configure({ device: dev, format: 'rgba8unorm', usage: 0x11 });
  r = enc.beginRenderPass({ colorAttachments: [{ view: cx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
  r.setPipeline(oP); r.setBindGroup(0, dev.createBindGroup({ layout: oP.getBindGroupLayout(0), entries: [{ binding: 0, resource: hdr.createView() }] })); r.draw(3); r.end();
  dev.queue.submit([enc.finish()]); await dev.queue.onSubmittedWorkDone();
  log('done ' + (performance.now() - t0).toFixed(0) + ' ms'); window.__done = true;
}
void boot;
main().catch((e) => { log('ERROR ' + (e.stack || e)); window.__done = 'error'; });
