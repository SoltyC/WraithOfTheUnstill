import { describe, it, expect } from 'vitest';
import { createListenerFight, LF, STRIKE, ARENA as A, lfTuning as T } from '../src/game/listener/fight.js';

const W = A.water;
/** Run the fight for s seconds at 60 Hz with a constant Wraith / noise / draw. */
function run(F, s, o = {}) {
  const w = o.w || [100, W, 0], n = o.n || [0, 0, 0, 0], d = o.d || [0, 0, 0];
  const evs = [];
  for (let t = 0; t < s; t += 1 / 60) {
    F.update(1 / 60, w[0], w[1], w[2], n[0], n[1], n[2], n[3], !!o.decoy, d[0], d[1], d[2]);
    evs.push(...F.events); F.clear();
    if (o.until && o.until(F)) break;
  }
  return evs;
}
const woken = () => { const F = createListenerFight({ rand: () => 0.5 }); F.wake(); F.clear(); return F; };

describe('the Listener fight: waking and hearing', () => {
  it('sleeps until woken, then hunts', () => {
    const F = createListenerFight();
    run(F, 2, { n: [0.8, 100, W, 0] });
    expect(F.phase).toBe(LF.IDLE);
    expect(F.wake()).toBe(true);
    expect(F.phase).toBe(LF.HUNT);
    expect(F.wake()).toBe(false);
  });

  it('lets the quiet walk pass', () => {
    const F = woken();
    const evs = run(F, 10, { w: [100, W, 0], n: [0.1, 100, W, 0] });
    expect(evs.some((e) => e.e === 'tell')).toBe(false);
  });

  it('does not hear the causeway, 50 m up', () => {
    const F = woken();
    const evs = run(F, 10, { w: [100, 0, 0], n: [0.8, 100, 0, 0] });
    expect(evs.some((e) => e.e === 'tell')).toBe(false);
  });

  it('comes to a loud sound and strikes there after the telegraph', () => {
    const F = woken();
    const evs = run(F, 30, { w: [100, W, 0], n: [0.8, 100, W, 0], until: (f) => f.strike === STRIKE.TELL });
    const tell = evs.find((e) => e.e === 'tell');
    expect(tell).toBeTruthy();
    expect(Math.hypot(F.x - 100, F.z)).toBeLessThan(T.strikeR + 0.5);
    // Held still for the whole telegraph, then the blow: on the Wraith still standing there.
    const x0 = F.x;
    const after = run(F, T.tell + T.rise + 0.1, { w: [100, W, 0] });
    expect(F.x).toBe(x0);
    const hit = after.find((e) => e.e === 'strike');
    expect(hit.hit).toBe(true);
  });

  it('misses a Wraith that moved off in the telegraph', () => {
    const F = woken();
    run(F, 30, { n: [0.8, 100, W, 0], until: (f) => f.strike === STRIKE.TELL });
    const after = run(F, T.tell + T.rise + 0.1, { w: [100, W, 12] });
    expect(after.find((e) => e.e === 'strike').hit).toBe(false);
  });

  it('counts a strike at a Surge as a decoy', () => {
    const F = woken();
    run(F, 30, { w: [100, W, 30], n: [0.7, 100, W, 0], decoy: true, until: (f) => f.strike === STRIKE.TELL });
    expect(F.stats.decoys).toBe(1);
  });

  it('is outrun by a skim but catches a swim', () => {
    expect(T.hunt).toBeLessThan(12);   // the skim at speed (character/skimTuning.js: ~12.7 m/s in deep water)
    expect(T.hunt).toBeGreaterThan(3);  // a swim
  });
});

describe('the Listener fight: the pen', () => {
  const sluice = (i) => [(A.wall.x0 + A.wall.x1) / 2, A.sluices[i]];

  it('plugs a sluice with a Crystallize there, and only there', () => {
    const F = woken();
    expect(F.crystal(150, 0)).toBe(-1);
    expect(F.crystal(...sluice(1))).toBe(1);
    expect(F.plugs[1]).toBe(T.plugLife);
    expect(F.events.at(-1).e).toBe('plug');
  });

  it('goes into the bay only through an open sluice', () => {
    const F = woken();
    F.crystal(...sluice(0)); F.crystal(...sluice(1)); F.clear();
    const evs = run(F, 60, { w: [240, W, 0], n: [0.8, 240, W, 0], until: (f) => f.inBay });
    const into = evs.find((e) => e.e === 'in');
    expect(into && into.i).toBe(2);
  });

  it('stays out when every sluice is shut', () => {
    const F = woken();
    for (let i = 0; i < 3; i++) F.crystal(...sluice(i));
    run(F, 40, { w: [240, W, 0], n: [0.8, 240, W, 0] });
    expect(F.inBay).toBe(false);
    expect(F.x).toBeLessThanOrEqual(A.hall.x1);
  });

  it('is penned when the last sluice is plugged behind it', () => {
    const F = woken();
    run(F, 60, { w: [240, W, 0], n: [0.8, 240, W, 0], until: (f) => f.inBay });
    expect(F.inBay).toBe(true);
    F.crystal(...sluice(0)); F.crystal(...sluice(1));
    expect(F.phase).toBe(LF.HUNT);
    F.crystal(...sluice(2));
    expect(F.phase).toBe(LF.STRAND);
    expect(F.events.some((e) => e.e === 'penned')).toBe(true);
  });

  it('melts: a plug that goes frees it, and the hall water comes back', () => {
    const F = woken();
    run(F, 60, { w: [240, W, 0], n: [0.8, 240, W, 0], until: (f) => f.inBay });
    for (let i = 0; i < 3; i++) F.crystal(...sluice(i));
    run(F, 6, { w: [224, A.wall.top, -16], d: [240, 0, 1] });
    expect(F.level).toBeLessThan(W - 5);
    const evs = run(F, T.plugLife, { w: [224, A.wall.top, -16] });
    expect(evs.some((e) => e.e === 'crack')).toBe(true);
    expect(evs.some((e) => e.e === 'breach')).toBe(true);
    expect(F.phase).toBe(LF.HUNT);
    expect(F.level).toBe(W);
  });
});

describe('the Listener fight: strand and the last breath', () => {
  function penned() {
    const F = woken();
    run(F, 60, { w: [240, W, 0], n: [0.8, 240, W, 0], until: (f) => f.inBay });
    for (let i = 0; i < 3; i++) F.crystal((A.wall.x0 + A.wall.x1) / 2, A.sluices[i]);
    F.clear();
    return F;
  }

  it('falls only while the Draw is held in the bay', () => {
    const F = penned();
    run(F, 5, { w: [224, A.wall.top, -16], d: [150, 0, 1] });
    expect(F.level).toBe(W);
    run(F, 5, { w: [224, A.wall.top, -16], d: [240, 0, 0.2] });
    expect(F.level).toBe(W);
    run(F, 5, { w: [224, A.wall.top, -16], d: [240, 0, 1] });
    expect(F.level).toBeCloseTo(W - T.drain * 5, 0);
  });

  it('is stranded once the bay is low, and leans on the wall', () => {
    const F = penned();
    const evs = run(F, 30, { w: [224, A.wall.top, -16], d: [240, 0, 1], until: (f) => f.phase === LF.BREATH });
    expect(evs.some((e) => e.e === 'stranded')).toBe(true);
    expect(F.level).toBeLessThanOrEqual(T.stranded);
    run(F, 30, { w: [224, A.wall.top, -16] });
    expect(Math.hypot(F.x - A.lean[0], F.z - A.lean[1])).toBeLessThan(0.1);
    // The last clock: all the ice renewed at the stranding.
    expect(Math.min(...F.plugs)).toBeGreaterThan(T.plugLife - 31);
  });

  function stranded() {
    const F = penned();
    run(F, 30, { w: [224, A.wall.top, -16], d: [240, 0, 1], until: (f) => f.phase === LF.BREATH });
    F.clear();
    return F;
  }

  it('lashes at a sound on the wall near its face', () => {
    const F = stranded();
    const evs = run(F, 0.5, { w: [224, A.wall.top, -6], n: [0.42, 224, A.wall.top, -6] });
    expect(evs.find((e) => e.e === 'tell')).toBeTruthy();
    const s = run(F, 2, { w: [224, A.wall.top, -6] }).find((e) => e.e === 'strike');
    expect(s.hit).toBe(true);
  });

  it('takes the long Draw at its face, then the Undertow, to release', () => {
    const F = stranded();
    // Not from the far end of the wall.
    run(F, 4, { w: [224, A.wall.top, -16], d: [234, 0, 1] });
    expect(F.window).toBe(-1);
    const evs = run(F, T.drawHold + 0.2, { w: [224, A.wall.top, 0], d: [234, 0, 1] });
    expect(evs.some((e) => e.e === 'drawn')).toBe(true);
    expect(F.undertow(150, 0)).toBe(false);
    expect(F.undertow(232, 0)).toBe(true);
    expect(F.phase).toBe(LF.DONE);
    expect(F.events.some((e) => e.e === 'release')).toBe(true);
  });

  it('loses the drawn breath if the Undertow does not come', () => {
    const F = stranded();
    run(F, T.drawHold + 0.2, { w: [224, A.wall.top, 0], d: [234, 0, 1] });
    const evs = run(F, T.undertowWindow + 0.5, { w: [224, A.wall.top, 0] });
    expect(evs.some((e) => e.e === 'lost')).toBe(true);
    expect(F.undertow(232, 0)).toBe(false);
  });
});

describe('the Listener fight: a death', () => {
  it('resets everything', () => {
    const F = woken();
    run(F, 60, { w: [240, W, 0], n: [0.8, 240, W, 0], until: (f) => f.inBay });
    for (let i = 0; i < 3; i++) F.crystal((A.wall.x0 + A.wall.x1) / 2, A.sluices[i]);
    run(F, 4, { w: [224, A.wall.top, -16], d: [240, 0, 1] });
    F.reset();
    expect(F.phase).toBe(LF.IDLE);
    expect([F.x, F.z]).toEqual(A.home);
    expect(F.level).toBe(W);
    expect(Math.max(...F.plugs)).toBe(0);
    expect(F.inBay).toBe(false);
  });

  it('allocates nothing per update', () => {
    const F = woken();
    const before = F.events.length;
    for (let k = 0; k < 600; k++) F.update(1 / 60, 100, W, 0, 0, 0, 0, 0, false, 0, 0, 0);
    expect(F.events.length).toBe(before);
  });
});
