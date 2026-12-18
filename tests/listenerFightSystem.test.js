// The Listener's fight system (systems/listenerFight.js) over the real city (world/ebbhold.js), with the renderer, the verbs and
// the body stood in for: a whole fight played through its inputs (the Wraith's place, the noise, a Crystallize, the Draw, the
// Undertow), checking what the system does to the world — the plugs' collision, the bay's water, the figure, the release.
import { describe, it, expect } from 'vitest';
import { addListenerFightSystem } from '../src/systems/listenerFight.js';
import { createEbbholdSolids, EBB_ORIGIN as O, TIDE_WALL, BAY } from '../src/world/ebbhold.js';
import { createElements } from '../src/game/elements.js';
import { createNoise } from '../src/game/noise.js';
import { crystalTuning } from '../src/game/bending/frost.js';
import { LF, ARENA as A, lfTuning as T } from '../src/game/listener/fight.js';

function world() {
  const loop = { list: [], add(s) { this.list.push(s); } };
  const S = createEbbholdSolids();
  const g = {
    loop, capture: false,
    controller: { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, god: false },
    clock: { dt: 1 / 30, simTime: 0 },
    chapter: { graph: { flags: new Set() }, raised: [], raise(f) { this.raised.push(f); } },
    hud: { notices: [], notice(t, s) { this.notices.push(s); } },
    ebbhold: { active: true, S },
    listener: { st: { x: 0, z: 0, yaw: 0, base: 0, hands: null, still: false }, npc: { view: { cowlLight: 0.35 } }, lookAt: null },
    ebbholdView: { bayWater: { level: NaN, setLevel(l) { this.level = l; } } },
    frost: { crystals: new Float32Array(crystalTuning.clusters * crystalTuning.perCluster * 12), crystalEvent: false, crystalX: 0, crystalZ: 0, crystalsDirty: false },
    tide: { drawMass: 0, drawX: 0, drawZ: 0, undertowStrength: 0, undertowX: 0, undertowZ: 0, noiseLevel: 0 },
    noise: createNoise(),
    combat: { dying: 0, maxHealth: 100, health: 100, hurtRaw(a) { this.health -= a; } },
    elements: createElements(['frost']),
    director: { active: false, played: null, playCutscene(n) { this.played = n; this.active = true; return true; } },
    water: { ripples: 0, splashes: 0, ripple() { this.ripples++; }, splash() { this.splashes++; } },
    npcs: {},
  };
  const sys = addListenerFightSystem(g);
  const up = loop.list.find((s) => s.name === 'listenerFight');
  /** The Wraith at local (x, y, z), making a sound of `level` there, for s seconds. */
  const at = (x, y, z, level = 0, s = 1 / 30, also) => {
    for (let t = 0; t < s; t += g.clock.dt) {
      g.controller.pos.x = x + O.x; g.controller.pos.y = y + O.y; g.controller.pos.z = z + O.z;
      const n = g.noise; n.level = level; n.x = x; n.y = y; n.z = z; n.r = level * 32;
      if (also) also();
      g.clock.simTime += g.clock.dt;
      up.update();
      g.frost.crystalEvent = false;
      if (sys.fight.phase === LF.DONE) break;
    }
  };
  /** A Crystallize at local (x, z): the frost's formation (centre crystal first) as frost.js writes it, then its event. */
  let next = 0;
  const crystal = (x, z) => {
    const C = g.frost.crystals, o = (next++ % crystalTuning.clusters) * crystalTuning.perCluster * 12;
    for (let k = 0; k < crystalTuning.perCluster; k++) { C[o + k * 12] = x + O.x + (k ? 0.3 : 0); C[o + k * 12 + 1] = A.floor + O.y; C[o + k * 12 + 2] = z + O.z; }
    g.frost.crystalEvent = true; g.frost.crystalX = x + O.x; g.frost.crystalZ = z + O.z;
    return o;
  };
  return { g, S, sys, fight: sys.fight, at, crystal };
}
const wallX = (TIDE_WALL.x0 + TIDE_WALL.x1) / 2, W = A.water;
const floorAt = (S, x, z, ref) => { S.qx = x + O.x; S.qz = z + O.z; S.ref = ref + O.y; S.floorQ(); return S.h - O.y; };
const levelAt = (S, x, y, z) => { S.qx = x + O.x; S.qz = z + O.z; S.ref = y + O.y; S.levelQ(); return S.lv - O.y; };

describe('the city: the tide-wall and the bay', () => {
  it('the wall is walked on, a sluice is open water until its plug is on', () => {
    const S = createEbbholdSolids();
    expect(floorAt(S, wallX, -6, TIDE_WALL.top)).toBeCloseTo(TIDE_WALL.top, 3);
    expect(floorAt(S, wallX, 0, TIDE_WALL.top)).toBeLessThan(-79);
    S.toggle('plug1', true);
    expect(S.isOn('plug1')).toBe(true);
    expect(floorAt(S, wallX, 0, TIDE_WALL.top)).toBeCloseTo(TIDE_WALL.top + 0.1, 3);
    S.toggle('plug1', false);
    expect(floorAt(S, wallX, 0, TIDE_WALL.top)).toBeLessThan(-79);
  });

  it("the bay's water is its own, at every height in it", () => {
    const S = createEbbholdSolids();
    expect(levelAt(S, 240, -60, 0)).toBeCloseTo(W, 3);
    S.setPoolLevel('bay', -70);
    expect(levelAt(S, 240, -60, 0)).toBeCloseTo(-70, 3);
    expect(levelAt(S, 240, -75, 0)).toBeCloseTo(-70, 3);
    // The hall in front of the wall keeps its own.
    expect(levelAt(S, 200, -50, 0)).toBeCloseTo(W, 3);
    expect(BAY.x0).toBe(TIDE_WALL.x1);
  });
});

describe('the fight in play', () => {
  it('wakes when the Wraith comes down to the water, and lends Tide', () => {
    const { g, fight, at } = world();
    at(130, 0, 0, 0, 1);
    expect(fight.phase).toBe(LF.IDLE);
    at(130, W + 0.4, -30, 0, 0.2);
    expect(fight.phase).toBe(LF.HUNT);
    expect(g.elements.unlocked.has('tide')).toBe(true);
    expect(g.elements.active).toBe('tide');
    expect(g.chapter.graph.flags.has('ebb:listener-woke')).toBe(true);
  });

  it('plays through: lured into the bay, shut in, drawn down, the last breath, the release', () => {
    const { g, S, fight, at, crystal } = world();
    at(130, W + 0.4, -30, 0, 0.2);
    // Plug two sluices first (it is far off, at its plinth in the west).
    for (const i of [0, 2]) { crystal(wallX, TIDE_WALL.sluices[i]); at(wallX, TIDE_WALL.top, TIDE_WALL.sluices[i] + 4, 0, 0.1); }
    expect(S.isOn('plug0') && S.isOn('plug2') && !S.isOn('plug1')).toBe(true);
    // The ice at the waterline, not on the bay's floor.
    expect(g.frost.crystals[1]).toBeCloseTo(TIDE_WALL.top + 0.05 + O.y, 1);
    // Be the bait: skim loud in the bay until it comes through the open sluice.
    for (let k = 0; k < 120 && !fight.inBay; k++) at(244, W + 0.1, 8, 0.8, 0.5);
    expect(fight.inBay).toBe(true);
    // Out by the stair, then shut the last sluice behind it.
    at(250, -10, -22, 0, 1);
    crystal(wallX, 0); at(wallX, TIDE_WALL.top, 4, 0, 0.1);
    expect(fight.phase).toBe(LF.STRAND);
    expect(g.hud.notices).toContain('Shut in');
    // Draw from the bay, from the wall: its water falls, and the bay's mesh with it.
    const draw = () => { g.tide.drawMass = 1; g.tide.drawX = 240 + O.x; g.tide.drawZ = O.z; };
    for (let k = 0; k < 60 && fight.phase === LF.STRAND; k++) at(wallX, TIDE_WALL.top, -18, 0, 0.5, draw);
    g.tide.drawMass = 0;
    expect(fight.phase).toBe(LF.BREATH);
    expect(g.ebbholdView.bayWater.level - O.y).toBeLessThanOrEqual(T.stranded + 0.01);
    { S.qx = 240 + O.x; S.qz = O.z; S.ref = -60 + O.y; S.levelQ(); expect(S.lv - O.y).toBeLessThanOrEqual(T.stranded + 0.01); }
    // It leans on the wall, its hands on its top.
    at(wallX, TIDE_WALL.top, -18, 0, 8);
    const st = g.listener.st;
    expect(st.hands).not.toBe(null);
    expect(st.hands[1] - O.y).toBeCloseTo(A.wall.top + 0.4, 1);
    expect(g.listener.lookAt).not.toBe(null);
    // At its face: the long Draw from it, then the Undertow.
    const drawIt = () => { g.tide.drawMass = 1; g.tide.drawX = 234 + O.x; g.tide.drawZ = O.z; };
    at(A.face[0], TIDE_WALL.top, 0, 0, T.drawHold + 0.3, drawIt);
    g.tide.drawMass = 0;
    expect(fight.window).toBeGreaterThanOrEqual(0);
    at(A.face[0], TIDE_WALL.top, 0, 0, 0.1, () => { g.tide.undertowStrength = 1; g.tide.undertowX = 233 + O.x; g.tide.undertowZ = O.z; });
    expect(fight.phase).toBe(LF.DONE);
    expect(g.chapter.graph.flags.has('ebb:listener-released')).toBe(true);
    expect(g.director.played).toBe('release');
    // The ice gone, the bay full, the figure back on its plinth for the cutscene; spent once it is over.
    expect(S.isOn('plug0') || S.isOn('plug1') || S.isOn('plug2')).toBe(false);
    expect(g.ebbholdView.bayWater.level - O.y).toBeCloseTo(W, 3);
    g.director.active = false;
    at(A.face[0], TIDE_WALL.top, 0, 0, 0.1);
    expect(st.still).toBe(true);
  });

  it('a strike that lands hurts the Wraith', () => {
    const { g, fight, at } = world();
    at(130, W + 0.4, -30, 0, 0.2);
    for (let k = 0; k < 80 && fight.stats.hits === 0; k++) at(100, W, 0, 0.6, 0.5);
    expect(fight.stats.hits).toBeGreaterThan(0);
    expect(g.combat.health).toBeLessThan(100);
  });

  it('a death puts everything back', () => {
    const { g, S, fight, at, crystal } = world();
    at(130, W + 0.4, -30, 0, 0.2);
    crystal(wallX, 0); at(wallX, TIDE_WALL.top, 4, 0, 0.1);
    expect(S.isOn('plug1')).toBe(true);
    g.combat.dying = 0.1;
    at(wallX, TIDE_WALL.top, 4, 0, 0.1);
    expect(fight.phase).toBe(LF.IDLE);
    expect(S.isOn('plug1')).toBe(false);
    expect(g.chapter.graph.flags.has('ebb:listener-woke')).toBe(false);
  });

  it('a saved release stays released', () => {
    const w = world();
    w.g.chapter.graph.flags.add('ebb:listener-released');
    w.at(130, W + 0.4, -30, 0, 1);
    expect(w.fight.phase).toBe(LF.DONE);
    expect(w.g.listener.st.still).toBe(true);
  });
});
