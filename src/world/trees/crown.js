// Broadleaf and pine crowns grown toward the light (docs/vegetation-realism.md). The older generator
// (generator.js branch()) sent a few long limbs out and hung leaf cards on their ends: bare sticks with
// tufts. Here the crown comes first, as in a real tree: a set of lobes says where the foliage stands, points
// scattered through them stand for the light, and the wood grows to reach every one of them (space
// colonisation: Runions, Lane & Prusinkiewicz 2007). Every branch therefore ends in leaves, and a branch
// is as thick as what it carries (the pipe model). Pure geometry, deterministic, Node-testable.
//
//   growSkeleton(form, R)  → { nodes: { p, parent, r, kids, tip }, H, r0 }   (cached per variant: both details share it)
//   foliage(sk, form, R)   → sprays { p, axis, nrm, size, seed }
//   foliageLight(sprays)   → per spray: sky visibility 0..1 and the foliage mass's outward normal, from a voxel grid

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * The four meadow forms. Lengths are shares of the tree's height unless marked (m).
 *  crown: [centre height, half width, half height]; lobes: [min, max] count; lobeR: a lobe's radius as a share
 *  of the half width; hollow: how far toward the lobes' skins the points sit (1 = skin only).
 *  leader: how far up the trunk runs on as one stem. step (m): a shoot's length per growth step.
 *  up / droop: how growth bends to the light and with its own weight. tip (m): a twig's radius.
 */
export const FORMS = {
  oak: { crown: [0.63, 0.40, 0.35], lobes: [15, 20], lobeR: [0.36, 0.52], points: 620, hollow: 0.55, leader: 0.52, step: 0.42, up: 0.10, droop: 0.06, wander: 0.34, tip: 0.013,
    spray: [0.70, 1.00], sprays: 3500, flat: 0.55, hang: 0.12, back: 3 },
  birch: { crown: [0.60, 0.185, 0.40], lobes: [18, 25], lobeR: [0.36, 0.58], points: 460, hollow: 0.4, leader: 0.93, step: 0.40, up: 0.16, droop: 0.10, wander: 0.24, tip: 0.0085,
    spray: [0.58, 0.88], sprays: 2000, flat: 0.15, hang: 0.85, back: 3 },
  // Scots pine: a tall clean stem, the foliage in level pads high up on crooked limbs.
  pine: { crown: [0.72, 0.20, 0.27], lobes: [13, 18], lobeR: [0.42, 0.62], points: 360, hollow: 0.35, leader: 0.95, step: 0.40, up: 0.07, droop: 0.02, wander: 0.2, tip: 0.013,
    spray: [0.60, 0.88], sprays: 2700, flat: 0.3, hang: -0.5, back: 2, pads: 0.34, leafy: 0.32 },
  shrub: { crown: [0.52, 0.56, 0.46], lobes: [8, 12], lobeR: [0.40, 0.58], points: 170, hollow: 0.35, leader: 0, step: 0.20, up: 0.14, droop: 0.05, wander: 0.3, tip: 0.0055,
    spray: [0.36, 0.54], sprays: 1050, flat: 0.45, hang: 0.1, back: 3, stems: [6, 10] },
};

/** The crown's lobes: ellipsoids round the crown's skin (a cauliflower's florets), and one in its middle. */
function crownLobes(f, H, R) {
  const [cy, w, h] = f.crown, n = Math.round(lerp(f.lobes[0], f.lobes[1], R())), lobes = [];
  const W = w * H * lerp(0.88, 1.12, R()), HH = h * H, C = [(R() - 0.5) * 0.12 * W, cy * H, (R() - 0.5) * 0.12 * W];
  const spin = R() * TAU;
  // One side of a crown always has more light than the other: a lean of the whole mass, never symmetric.
  const la = R() * TAU, lx = Math.cos(la) * 0.16, lz = Math.sin(la) * 0.16;
  for (let k = 0; k < n; k++) {
    const y = 1 - (k + 0.5) / n * 1.62;                      // top … a little under the widest part
    const rr = Math.sqrt(Math.max(0, 1 - y * y)), a = k * 2.39996 + spin + (R() - 0.5) * 0.7;
    const reach = lerp(0.52, 0.80, R());
    const side = 1 + (Math.cos(a) * lx + Math.sin(a) * lz) * 1.6;
    const r = W * lerp(f.lobeR[0], f.lobeR[1], R()) * (f.pads ? 1 : lerp(1.05, 0.82, Math.max(0, y)));
    lobes.push({ c: [C[0] + Math.cos(a) * rr * W * reach * side, C[1] + y * HH * lerp(0.62, 0.78, R()), C[2] + Math.sin(a) * rr * W * reach * side], r, ry: r * (f.pads ?? lerp(0.62, 0.84, R())) });
  }
  if (!f.pads) lobes.push({ c: C, r: W * 0.5, ry: HH * 0.55 });
  return lobes;
}

/** Grow the wood. Returns nodes parent-first (a node's parent always comes before it). */
export function growSkeleton(f, H, r0, lean, R) {
  const lobes = crownLobes(f, H, R), vol = lobes.map((l) => l.r * l.r * l.ry), total = vol.reduce((a, b) => a + b, 0);
  const pts = [];
  lobes.forEach((l, i) => {
    const n = Math.max(4, Math.round(f.points * vol[i] / total));
    for (let k = 0; k < n; k++) {
      const u = R() * 2 - 1, a = R() * TAU, s = Math.sqrt(1 - u * u), rad = Math.pow(lerp(f.hollow ** 3, 1, R()), 1 / 3);
      const p = [l.c[0] + Math.cos(a) * s * rad * l.r, l.c[1] + u * rad * l.ry, l.c[2] + Math.sin(a) * s * rad * l.r];
      if (p[1] > H * 0.06) pts.push(p);
    }
  });
  const P = [], parent = [], kids = [];
  const node = (p, pr) => { P.push(p); parent.push(pr); kids.push(0); if (pr >= 0) kids[pr]++; return P.length - 1; };
  // The stem(s): a wandering column up to the crown, and on through it as far as the form keeps one leader.
  if (f.stems) {
    const ns = Math.round(lerp(f.stems[0], f.stems[1], R())), root = node([0, -0.12, 0], -1);
    for (let k = 0; k < ns; k++) {
      const a = k * 2.39996 + R() * 0.6, sp = lerp(0.12, 0.5, R());
      let q = [Math.cos(a) * 0.07, 0.02, Math.sin(a) * 0.07], pr = node(q, root);
      for (let i = 0; i < 3; i++) { q = add(q, norm([Math.cos(a) * sp + (R() - 0.5) * 0.2, 1, Math.sin(a) * sp + (R() - 0.5) * 0.2]), f.step); pr = node(q, pr); }
    }
  } else {
    let q = [0, -0.4, 0], d = norm(lean), pr = node(q, -1);
    const top = H * f.leader, ph = R() * TAU, amp = f.wander * 0.16;
    while (q[1] < top) {
      const t = q[1] / H;
      d = norm([d[0] + (R() - 0.5) * 0.09 + Math.cos(ph + q[1] * 0.55) * amp * 0.3 - q[0] * 0.012, 1, d[2] + (R() - 0.5) * 0.09 + Math.sin(ph * 1.7 + q[1] * 0.47) * amp * 0.3 - q[2] * 0.012]);
      q = add(q, d, f.step * (t < f.crown[0] - f.crown[2] ? 1.35 : 1)); pr = node(q, pr);
    }
  }
  // Colonise: each light point pulls on the node nearest to it; a node grows toward the mean of its pulls.
  const n = pts.length, near = new Int32Array(n), dist = new Float64Array(n).fill(1e9), alive = new Uint8Array(n).fill(1);
  const kill = f.step * 1.25;
  // Only wood already inside the crown (or just under it) may sprout: no limbs from the bare lower trunk.
  const sprout = f.stems ? 0 : H * Math.max(0.12, f.crown[0] - f.crown[2] * 1.12);
  const consider = (from) => {
    for (let i = 0; i < n; i++) if (alive[i]) for (let k = from; k < P.length; k++) {
      if (P[k][1] < sprout) continue;
      const dx = pts[i][0] - P[k][0], dy = pts[i][1] - P[k][1], dz = pts[i][2] - P[k][2];
      // A point under the wood pulls less than one above: limbs leave the stem climbing.
      const d2 = dx * dx + dz * dz + dy * dy * (dy < 0 ? 2.6 : 0.85);
      if (d2 < dist[i]) { dist[i] = d2; near[i] = k; }
    }
  };
  consider(0);
  const dirOf = (k) => (parent[k] >= 0 ? norm(add(P[k], P[parent[k]], -1)) : [0, 1, 0]);
  const pull = new Map();
  for (let it = 0; it < 90; it++) {
    pull.clear();
    let left = 0;
    for (let i = 0; i < n; i++) if (alive[i]) {
      if (dist[i] < kill * kill) { alive[i] = 0; continue; }
      left++;
      const k = near[i], v = norm(add(pts[i], P[k], -1)), o = pull.get(k);
      if (o) { o[0] += v[0]; o[1] += v[1]; o[2] += v[2]; } else pull.set(k, v);
    }
    if (!left) break;
    const from = P.length;
    for (const [k, v] of pull) {
      if (kids[k] > 3) { for (let i = 0; i < n; i++) if (alive[i] && near[i] === k) alive[i] = 0; continue; }
      const d0 = dirOf(k), w = f.wander;
      let d = norm(v);
      d = norm([d[0] + d0[0] * 0.55 + (R() - 0.5) * w * 2, d[1] + d0[1] * 0.55 + f.up - f.droop * 2 * (1 - Math.abs(d0[1])) + (R() - 0.5) * w * 1.4, d[2] + d0[2] * 0.55 + (R() - 0.5) * w * 2]);
      node(add(P[k], d, f.step * lerp(0.8, 1.2, R())), k);
    }
    if (P.length === from || P.length > 4200) break;
    consider(from);
  }
  // Thickness by what is carried: r^e = Σ r_child^e, e chosen so the base comes out at the trunk's radius.
  const N = P.length, load = new Float64Array(N), r = new Float64Array(N);
  let tips = 0; for (let k = 0; k < N; k++) if (!kids[k]) tips++;
  const e = Math.min(3, Math.max(1.55, Math.log(Math.max(tips, 2)) / Math.log(Math.max(r0 / f.tip, 2))));
  for (let k = N - 1; k >= 0; k--) { if (!kids[k]) load[k] = 1; r[k] = f.tip * Math.pow(load[k], 1 / e) * 1.0; if (parent[k] >= 0) load[parent[k]] += load[k]; }
  // The clean stem swells to its root flare and thins a little between limbs.
  for (let k = 0; k < N; k++) if (!f.stems) { const y = P[k][1]; if (r[k] > r0 * 0.6) r[k] *= 1.06 - 0.10 * Math.min(1, Math.max(0, y) / (H * 0.5)) + 0.65 * Math.max(0, 1 - Math.max(0, y) / 0.9) ** 2; }
  // Steps from the nearest tip (0 = a shoot's end): where leaves grow.
  const tip = new Int32Array(N).fill(1e6);
  for (let k = N - 1; k >= 0; k--) { if (!kids[k]) tip[k] = 0; if (parent[k] >= 0) tip[parent[k]] = Math.min(tip[parent[k]], tip[k] + 1); }
  return { P, parent, kids, r, tip, H, lobes, step: f.step };
}

/** Bark as chains: each runs on along its thickest child; the others start new chains, set into the parent. */
export function woodChains(sk) {
  const { P, parent, r } = sk, N = P.length, heir = new Int32Array(N).fill(-1);
  for (let k = 1; k < N; k++) { const q = parent[k]; if (q >= 0 && (heir[q] < 0 || r[k] > r[heir[q]])) heir[q] = k; }
  const chains = [];
  for (let k = 0; k < N; k++) {
    if (parent[k] >= 0 && heir[parent[k]] === k) continue;
    const c = [];
    // A side branch starts inside its parent, a little flared (the collar), so no gap or step shows.
    if (parent[k] >= 0) c.push({ p: P[parent[k]], r: Math.min(r[parent[k]] * 0.8, r[k] * 1.45) });
    for (let q = k; q >= 0; q = heir[q]) c.push({ p: P[q], r: r[q] });
    if (c.length > 1) chains.push(c);
  }
  return chains;
}

/** Leaf sprays on the shoots: more toward the ends, laid to the light, no two alike. */
export function foliage(sk, f, R) {
  const { P, parent, tip } = sk, sites = [];
  let sum = 0;
  for (let k = 1; k < P.length; k++) if (tip[k] <= f.back && parent[k] >= 0) { const w = 1 - 0.55 * tip[k] / (f.back + 1); sites.push([k, w]); sum += w; }
  const out = [];
  for (const [k, w] of sites) {
    const want = f.sprays * w / sum, n = Math.floor(want) + (R() < want % 1 ? 1 : 0), a = P[parent[k]], b = P[k], d = norm(add(b, a, -1));
    for (let i = 0; i < n; i++) {
      const p = add(a, add(b, a, -1), R());
      // Out along the shoot, thrown to one side of it, hanging or climbing as the species does.
      const th = R() * TAU, u = norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), v = cross(d, u), s = lerp(0.35, 1.25, R());
      const axis = norm([d[0] * 0.7 + (u[0] * Math.cos(th) + v[0] * Math.sin(th)) * s, d[1] * 0.7 + (u[1] * Math.cos(th) + v[1] * Math.sin(th)) * s - f.hang, d[2] * 0.7 + (u[2] * Math.cos(th) + v[2] * Math.sin(th)) * s]);
      // The blade side: toward the sky by `flat`, the rest at random.
      let nn = [(R() - 0.5) * 2, (R() - 0.5) * 1.2 + f.flat * 1.8, (R() - 0.5) * 2];
      const k0 = nn[0] * axis[0] + nn[1] * axis[1] + nn[2] * axis[2]; nn = add(nn, axis, -k0);
      if (Math.hypot(nn[0], nn[1], nn[2]) < 1e-3) nn = u;
      out.push({ p, axis, nrm: norm(nn), size: lerp(f.spray[0], f.spray[1], R()), seed: Math.floor(R() * 997), v: Math.floor(R() * 4) });
    }
  }
  return out;
}

/**
 * Light in the crown. The sprays' leaf area goes into a voxel grid; each spray then looks out through it in a
 * dozen directions over the sky (Beer's law), which gives the sky it sees, and takes the blurred density's
 * downhill direction as the normal of the foliage mass it belongs to. So lobes shade as lobes, their undersides
 * and the crown's heart go dark, and gaps stay open, for any shape of crown. Writes s.sky (0..1) and s.mass.
 */
export function foliageLight(sprays, { cell = 0.55, k = 0.62, leafy = 0.5 } = {}) {
  if (!sprays.length) return sprays;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  const mid = sprays.map((s) => add(s.p, s.axis, s.size * 0.42));
  for (const m of mid) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], m[a]); hi[a] = Math.max(hi[a], m[a]); }
  const nx = Math.ceil((hi[0] - lo[0]) / cell) + 5, ny = Math.ceil((hi[1] - lo[1]) / cell) + 5, nz = Math.ceil((hi[2] - lo[2]) / cell) + 5;
  let D = new Float32Array(nx * ny * nz);
  const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? 0 : D[(y * nz + z) * nx + x]);
  const g = (p, a) => (p[a] - lo[a]) / cell + 2;
  mid.forEach((m, i) => {
    const x = g(m, 0) - 0.5, y = g(m, 1) - 0.5, z = g(m, 2) - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const A = sprays[i].size ** 2 * leafy / cell ** 3;                 // leaf area per volume (leafy: how much of a card is leaf)
    for (let c = 0; c < 8; c++) {
      const cx = x0 + (c & 1), cy = y0 + ((c >> 1) & 1), cz = z0 + (c >> 2);
      if (cx < 0 || cy < 0 || cz < 0 || cx >= nx || cy >= ny || cz >= nz) continue;
      D[(cy * nz + cz) * nx + cx] += A * (1 - Math.abs(x - cx)) * (1 - Math.abs(y - cy)) * (1 - Math.abs(z - cz));
    }
  });
  const dirs = [];
  for (let i = 0; i < 12; i++) { const y = 0.12 + 0.86 * (i + 0.5) / 12, s = Math.sqrt(1 - y * y), a = i * 2.39996; dirs.push([Math.cos(a) * s, y, Math.sin(a) * s, 0.35 + y]); }
  const wS = dirs.reduce((a, d) => a + d[3], 0);
  // The shape's normal, from a wide central difference (a lobe's scale, about 1.6 m).
  const blur = (x, y, z) => { let s = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) s += at(x + a, y + b, z + c); return s; };
  sprays.forEach((s, i) => {
    const m = mid[i], x = g(m, 0) - 0.5, y = g(m, 1) - 0.5, z = g(m, 2) - 0.5;
    let sky = 0;
    for (const d of dirs) {
      let tau = 0;
      for (let t = 1.1; t < 13; t += 1.5) {
        const X = Math.round(x + d[0] * t), Y = Math.round(y + d[1] * t), Z = Math.round(z + d[2] * t);
        if (Y >= ny || X < 0 || Z < 0 || X >= nx || Z >= nz) break;
        tau += at(X, Y, Z) * cell * 1.5;
        if (tau > 7) break;
      }
      sky += Math.exp(-k * tau) * d[3];
    }
    s.sky = sky / wS;
    const X = Math.round(x), Y = Math.round(y), Z = Math.round(z);
    const gr = [blur(X - 2, Y, Z) - blur(X + 2, Y, Z), blur(X, Y - 2, Z) - blur(X, Y + 2, Z), blur(X, Y, Z - 2) - blur(X, Y, Z + 2)];
    s.mass = Math.hypot(gr[0], gr[1], gr[2]) > 1e-4 ? norm(gr) : [0, 1, 0];
  });
  return sprays;
}
