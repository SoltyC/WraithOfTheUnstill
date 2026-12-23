import { describe, it, expect } from 'vitest';
import { growTree, SPECIES } from '../src/world/trees/generator.js';
import { FORMS, growSkeleton, foliage, foliageLight } from '../src/world/trees/crown.js';

const rng = (seed) => { let s = seed >>> 0 || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
const KINDS = Object.keys(FORMS);

describe('trees grown to their light (world/trees/crown.js)', () => {
  it('grows the same tree from the same seed, and another from another', () => {
    const a = growTree('oak', 11, 1), b = growTree('oak', 11, 1), c = growTree('oak', 12, 1);
    expect(a.positions).toEqual(b.positions);
    expect(a.positions).not.toEqual(c.positions);
  });
  it.each(KINDS)('%s: finite geometry, valid indices, unit normals, both details', (id) => {
    for (const lod of [0, 1]) {
      const t = growTree(id, 1000, lod), n = t.positions.length / 3;
      expect(t.positions.every(Number.isFinite) && t.info.every(Number.isFinite) && t.uvs.every(Number.isFinite)).toBe(true);
      expect(Math.max(...t.indices.slice(0, 60000))).toBeLessThan(n);
      for (let i = 0; i < n; i += 97) expect(Math.hypot(t.normals[i * 3], t.normals[i * 3 + 1], t.normals[i * 3 + 2])).toBeCloseTo(1, 2);
    }
  });
  it.each(KINDS)('%s: every leaf corner stays on its own atlas cell, its light packed beside it', (id) => {
    const t = growTree(id, 1000, 0), row = SPECIES[id].cell;
    for (let i = 0; i < t.info.length; i += 4) if (t.info[i] > 0.5) {
      const cell = Math.round(t.info[i + 2]);
      expect(Math.floor(cell / 4) === row).toBe(true);
      expect(Math.abs(t.info[i + 2] - cell)).toBeLessThanOrEqual(0.451);
    }
  });
  it.each(KINDS)('%s: within the triangle budget', (id) => {
    const leaves = (t) => { let k = 0; for (let i = 0; i < t.indices.length; i += 3) if (t.info[t.indices[i] * 4] > 0.5) k++; return k; };
    const n0 = growTree(id, 1000, 0), n1 = growTree(id, 1000, 1);
    expect(leaves(n0)).toBeLessThan(23000);                     // the old oak's 22 254 was the heaviest
    expect(leaves(n1)).toBeLessThan(2700);
    expect(n1.indices.length).toBeLessThan(n0.indices.length * 0.35);
  });
  it('sends every limb into leaves: no bare wood far out of the crown', () => {
    for (const id of ['oak', 'birch', 'pine']) {
      const f = FORMS[id], R = rng(5), H = 17, sk = growSkeleton(f, H, 0.4, [0, 1, 0], R), sp = foliage(sk, f, R);
      const t = growTree(id, 1000, 0), leaf = [], tips = [];
      for (let i = 0; i < t.info.length / 4; i++) (t.info[i * 4] > 0.5 ? leaf : tips).push([t.positions[i * 3], t.positions[i * 3 + 1], t.positions[i * 3 + 2]]);
      const far = tips.filter((p) => Math.hypot(p[0], p[2]) > 3 && !leaf.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1.6));
      expect(far.length).toBe(0);
      expect(sp.length).toBeGreaterThan(f.sprays * 0.7);
    }
  });
  it('lights the crown’s skin and leaves its heart dark', () => {
    const f = FORMS.oak, R = rng(9), H = 17, sk = growSkeleton(f, H, 0.5, [0, 1, 0], R), s = foliageLight(foliage(sk, f, R));
    const mean = (l) => l.reduce((a, x) => a + x.sky, 0) / l.length;
    const top = s.filter((x) => x.p[1] > H * 0.85), low = s.filter((x) => Math.hypot(x.p[0], x.p[2]) < 2 && x.p[1] < H * 0.6);
    expect(s.every((x) => x.sky >= 0 && x.sky <= 1)).toBe(true);
    expect(mean(top)).toBeGreaterThan(mean(low) * 2.5);
  });
});
