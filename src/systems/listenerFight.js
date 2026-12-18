// The Listener's fight in play (Phase 10 F9 part 2; docs/phase-10/listener-design.md part 2; logic in game/listener/fight.js).
// Inside Ebbhold, once the Wraith comes down to the hall's water:
//  - it wakes (Tide and the skim are lent), sinks off its plinth and hunts by ear (g.noise: the Wraith's body, a Surge's front);
//  - its course is written on the still water (a V of ripples); before a strike the water runs out from under the spot and its
//    hooded head breaks the surface, then the hand comes up and down;
//  - Crystallize in a sluice of the tide-wall plugs it (a solid box in the city, the frost's own crystals at the waterline);
//    plugs melt on the fight's clock;
//  - penned in the bay, Draw from the bay lowers its own water (the city's pool, the bay's water mesh); stranded, it leans on the
//    wall, and the last breath is taken at its face: the long Draw, then the Undertow;
//  - the release hands over to the release cutscene (director.playCutscene('release')).
// A death resets everything (user rule). Progress within the fight is not saved: a load starts it again; the release is
// (flag 'ebb:listener-released').

import { createListenerFight, LF, STRIKE, ARENA as A } from '../game/listener/fight.js';
import { EBB_ORIGIN as O, HALL } from '../world/ebbhold.js';
import { LISTENER } from '../world/listener.js';
import { crystalTuning } from '../game/bending/frost.js';

const FLAG = { WOKE: 'ebb:listener-woke', DONE: 'ebb:listener-released', PENNED: 'ebb:listener-penned' };
/** The figure's feet (local y) by what it is doing: on its plinth, sunk (its head under), rising to strike, on the bay's floor. */
const BASE = { home: LISTENER.base, sunk: A.water - 36, strike: A.water - 30, floor: A.floor };

/** @param {any} g  shared boot context */
export function addListenerFightSystem(g) {
  const { loop, controller, clock, chapter, hud, capture } = g;
  const city = g.ebbhold, L = g.listener;
  if (!city || !L || capture) return null;
  const flags = chapter.graph.flags, has = (f) => flags.has(f);
  const S = city.S, st = L.st, bay = g.ebbholdView && g.ebbholdView.bayWater;
  const fight = createListenerFight();
  const told = new Set();
  const tell = (key, title, sub, text, secs = 8) => { if (told.has(key) || !hud) return; told.add(key); hud.notice(title, sub, text, secs); };
  const sound = (k, x, y, z, gain = 1) => { const sfx = g.sfx; if (!sfx || !g.SFX) return; sfx.x = x + O.x; sfx.y = y + O.y; sfx.z = z + O.z; sfx.gain = gain; sfx.play(g.SFX[k]); };
  // Which frost formations (pool indices) make each plug's ice: hidden when it thaws.
  const plugIce = [[], [], []];
  let restored = false, wasDying = false, wasCrystal = false, wasUnder = false, ripT = 0, tellT = 0, releasePending = false;
  let yaw = LISTENER.yaw, base = O.y + BASE.home, faceDim = 0.35;
  const hands = [0, 0, 0, 0, 0, 0];

  function restore() {
    restored = true;
    if (has(FLAG.DONE)) { fight.released(); st.still = true; }
  }

  function hurt(k, nx, nz) {
    const co = g.combat; if (!co || co.dying > 0 || controller.god) return;
    co.hurtRaw ? co.hurtRaw(co.maxHealth * k) : (co.health -= co.maxHealth * k);
    controller.vel.x = nx * 12; controller.vel.z = nz * 12; controller.vel.y = 6;
    co.shake = Math.max(co.shake || 0, 0.08);
  }

  /** The ice of a plug: the latest formation (cast at the sluice) lifted from the bay's floor to the waterline. */
  function freezeIce(i) {
    const fr = g.frost; if (!fr) return;
    const C = fr.crystals, CK = crystalTuning.perCluster, CC = crystalTuning.clusters, fx = Math.fround(fr.crystalX), fz = Math.fround(fr.crystalZ);
    for (let c = 0; c < CC; c++) {
      const o = c * CK * 12;
      if (C[o] !== fx || C[o + 2] !== fz) continue;
      const lift = O.y + A.wall.top + 0.05 - C[o + 1];
      for (let k = 0; k < CK; k++) C[o + k * 12 + 1] += lift;
      plugIce[i].push([c, fx, fz]);
      fr.crystalsDirty = true;
      return;
    }
  }
  function thawIce(i) {
    const fr = g.frost; if (!fr) return;
    const C = fr.crystals, CK = crystalTuning.perCluster;
    for (const [c, fx, fz] of plugIce[i]) {
      const o = c * CK * 12;
      if (C[o] !== fx || C[o + 2] !== fz) continue;   // (the pool has reused it for another cast)
      for (let k = 0; k < CK; k++) C[o + k * 12 + 1] = -1e4;
    }
    plugIce[i].length = 0;
    fr.crystalsDirty = true;
  }

  function onEvents() {
    const P = controller.pos;
    for (const ev of fight.events) {
      if (ev.e === 'wake') {
        flags.add(FLAG.WOKE); chapter.raise?.('ebb:listener-woke');
        const fresh = g.elements && !g.elements.unlocked.has('tide');
        g.elements?.unlock('tide'); g.elements?.select('tide');
        g.music?.sting?.('wake');
        sound('RUMBLE', fight.x, A.water, fight.z, 2);
        tell('wake', 'The Listener', 'It hears you', 'It goes under, and comes to every sound loud enough to hear. The quiet walk (Shift) it lets pass.'
          + (fresh ? ' Tide is lent to you (key 4); the skim rides the water (hold the traverse key, at a run).' : ''), 11);
      } else if (ev.e === 'tell') {
        tellT = 0;
        sound('RUMBLE', ev.x, A.water, ev.z, 1.2);
      } else if (ev.e === 'strike') {
        const surf = ev.x > A.wall.x0 - 1 && ev.x < A.wall.x1 + 1 ? A.wall.top : fight.level;
        sound('BOOM', ev.x, surf, ev.z, 1.6);
        const w = g.water;
        if (w) { w.ripple(ev.x + O.x, ev.z + O.z, clock.simTime, 3.9); w.splash(ev.x + O.x, ev.z + O.z, 4, 0.35); }
        if (g.combat) g.combat.shake = Math.max(g.combat.shake || 0, ev.hit ? 0.1 : 0.04);
        if (ev.hit) { const dx = P.x - O.x - ev.x, dz = P.z - O.z - ev.z, l = Math.hypot(dx, dz) || 1; hurt(0.4, dx / l, dz / l); }
        if (!ev.hit) tell('miss', 'The Listener', 'It strikes where the sound was', 'The water runs out from under the place first. A Surge is a sound too: throw it where you want it to go.', 9);
      } else if (ev.e === 'plug' || ev.e === 'renew') {
        S.toggle('plug' + ev.i, true); freezeIce(ev.i);
        if (ev.e === 'plug') tell('plug', 'The tide-wall', 'The sluice is shut with ice', 'It holds for a while, then melts. Bring it into the bay and shut all three behind it.', 9);
      } else if (ev.e === 'crack') {
        sound('CRUNCH', (A.wall.x0 + A.wall.x1) / 2, A.wall.top, A.sluices[ev.i], 1.2);
        tell('crack' + Math.floor(clock.simTime / 20), 'The tide-wall', 'The ice is cracking', 'Crystallize the sluice again, or it gives.', 5);
      } else if (ev.e === 'thaw') {
        S.toggle('plug' + ev.i, false); thawIce(ev.i);
        sound('SHATTER', (A.wall.x0 + A.wall.x1) / 2, A.wall.top, A.sluices[ev.i], 1.1);
      } else if (ev.e === 'penned') {
        flags.add(FLAG.PENNED); chapter.raise?.('ebb:listener-penned');
        sound('TOLL', 240, A.water, 0, 1.4);
        tell('penned', 'The Listener', 'Shut in', "The bay's water is its own now. Draw (hold, with Tide) from it to take it out. Throw what you draw away from you: it lands loud.", 11);
      } else if (ev.e === 'breach') {
        sound('RUMBLE', (A.wall.x0 + A.wall.x1) / 2, A.water, A.sluices[ev.i], 2);
        tell('breach' + Math.floor(clock.simTime / 30), 'The tide-wall', 'The water comes back', 'A sluice has thawed. It is free again.', 6);
      } else if (ev.e === 'stranded') {
        sound('THUD', A.lean[0], A.floor, A.lean[1], 2);
        tell('stranded', 'The Listener', 'Stranded', 'It leans on the wall, breathing. Go to its face, quietly. Draw the water out of it there, and hold it.', 11);
      } else if (ev.e === 'drawn') {
        sound('CHIME', A.face[0], A.wall.top, A.face[1], 1.2);
        tell('drawn', 'The Listener', 'Its last breath', 'Now the Undertow (Heavy), at its feet.', 7);
      } else if (ev.e === 'lost') {
        tell('lost' + Math.floor(clock.simTime / 30), 'The Listener', 'The water goes back into it', 'Draw it again, then the Undertow straight after.', 6);
      } else if (ev.e === 'release') {
        release();
      } else if (ev.e === 'reset') {
        for (let i = 0; i < 3; i++) { S.toggle('plug' + i, false); thawIce(i); }
        for (const f of [FLAG.WOKE, FLAG.PENNED]) flags.delete(f);
        told.delete('wake'); told.delete('penned'); told.delete('stranded'); told.delete('drawn');
      }
    }
    fight.clear();
  }

  function release() {
    flags.add(FLAG.DONE); chapter.raise?.('ebb:listener-released');
    g.elements?.unlock('tide');
    for (let i = 0; i < 3; i++) { S.toggle('plug' + i, false); thawIce(i); }
    fight.released();
    // Back on its plinth for the release's shots (they find it there), its head up; spent once they are over.
    st.x = LISTENER.x + O.x; st.z = LISTENER.z + O.z; st.yaw = yaw = LISTENER.yaw; st.base = base = O.y + BASE.home; st.hands = null;
    releasePending = true;
    if (g.director && g.director.playCutscene) g.director.playCutscene('release');
    g.game?.saves?.requestAutosave?.();
  }

  /** The figure, from the fight: where it is, how deep, where its hands are, what it looks at. */
  function pose(dt) {
    const F = fight, k = 1 - Math.exp(-dt * 0.9), kf = 1 - Math.exp(-dt * 3);
    if (F.phase === LF.IDLE || F.phase === LF.DONE) {
      if (F.phase === LF.IDLE) { st.x += (LISTENER.x + O.x - st.x) * kf; st.z += (LISTENER.z + O.z - st.z) * kf; yaw = LISTENER.yaw; base += (BASE.home + O.y - base) * k; st.hands = null; }
      st.yaw = yaw; st.base = base; L.lookAt = null;
      return;
    }
    // Where it is (it follows the fight's point; facing where it goes).
    st.x = F.x + O.x; st.z = F.z + O.z;
    const sp = Math.hypot(F.vx, F.vz);
    let want = yaw;
    if (F.phase === LF.BREATH) want = -Math.PI / 2;
    else if (F.strike !== STRIKE.NONE) want = Math.atan2(F.mx - F.x, F.mz - F.z);
    else if (sp > 0.5) want = Math.atan2(F.vx, F.vz);
    let dy = want - yaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
    yaw += dy * Math.min(1, dt * 0.8);
    st.yaw = yaw;
    // How deep: sunk while it hunts, up out of the water at a strike's telegraph, on the bay's floor once penned.
    let b = F.penned ? BASE.floor : F.strike === STRIKE.TELL || F.strike === STRIKE.RISE ? BASE.strike : BASE.sunk;
    base += (b + O.y - base) * (F.strike === STRIKE.TELL ? 1 - Math.exp(-dt * 2.5) : k);
    st.base = base;
    // Its hands: forward under the water as it goes; the right one up and down over the mark at a strike; on the wall, stranded.
    const sy = Math.sin(yaw), cy = Math.cos(yaw), wl = O.y + (F.penned ? F.level : A.water);
    const fx = st.x + sy * 6, fz = st.z + cy * 6;
    hands[0] = fx + cy * 3; hands[1] = wl - 5; hands[2] = fz - sy * 3;
    hands[3] = fx - cy * 3; hands[4] = wl - 5; hands[5] = fz + sy * 3;
    if (F.phase === LF.BREATH) {
      const top = O.y + A.wall.top + 0.4;
      hands[0] = O.x + A.wall.x1 + 0.6; hands[1] = top; hands[2] = O.z + A.handZ;
      hands[3] = O.x + A.wall.x1 + 0.6; hands[4] = top; hands[5] = O.z - A.handZ;
    }
    if (F.strike !== STRIKE.NONE) {
      const surf = O.y + (F.mx > A.wall.x0 - 1 && F.mx < A.wall.x1 + 1 ? A.wall.top : F.level);
      const lift = F.strike === STRIKE.TELL ? Math.min(1, F.st / 1.3) * 4 - 4 : F.strike === STRIKE.RISE ? Math.sin(Math.PI * Math.min(1, F.st / 0.5)) * 9 : -3;
      hands[0] = F.mx + O.x; hands[1] = surf + lift; hands[2] = F.mz + O.z;
    }
    st.hands = hands;
    // What it looks at: the face it bows to, stranded; else it listens (systems/listener.js, by g.noise).
    L.lookAt = F.phase === LF.BREATH && F.strike === STRIKE.NONE ? FACE : null;
    // Drawn dry: the faint light under its veil goes out.
    faceDim += ((F.window >= 0 ? 0.03 : 0.35) - faceDim) * kf;
    if (L.npc && L.npc.view) L.npc.view.cowlLight = faceDim;
  }
  const FACE = [A.face[0], A.wall.top + 0.5, A.face[1]];

  /** The water: the V of its course, the trough before a strike, and the bay's level. */
  function waterFx(dt) {
    const F = fight, w = g.water;
    S.setPoolLevel('bay', F.level);
    if (bay && bay.setLevel) bay.setLevel(F.level + O.y);
    if (!w || F.phase === LF.IDLE || F.phase === LF.DONE || F.phase === LF.BREATH) return;
    const sp = Math.hypot(F.vx, F.vz);
    if ((ripT -= dt) <= 0 && sp > 0.8 && !F.penned) {
      ripT = 0.22;
      w.ripple(F.x + O.x, F.z + O.z, clock.simTime, 0.6 + 0.12 * sp, F.vx / sp, F.vz / sp);
    }
    if (F.strike === STRIKE.TELL) {
      // The water runs out from under the spot: a trough opening, ringed.
      tellT += dt;
      if (tellT >= 0.12) { tellT -= 0.12; w.splash(F.mx + O.x, F.mz + O.z, 3.5 + 3 * Math.min(1, F.st / 1.3), 0.06); w.ripple(F.mx + O.x, F.mz + O.z, clock.simTime, 0.5 + F.st); }
    }
  }

  const api = g.listenerFight = { fight, FLAG,
    /** (Bots and tests) where the arena is, in world metres. */
    world(x, y, z) { return [x + O.x, y + O.y, z + O.z]; },
  };

  loop.add({ name: 'listenerFight', update: () => {
    if (g.npcs && !restored) restore();
    const dt = Math.min(clock.dt, 0.1), P = controller.pos;
    if (releasePending && !(g.director && g.director.active)) { releasePending = false; st.still = true; }
    if (!city.active) {
      // Out of the city mid-fight (the sea-doors): it starts again next time.
      if (fight.phase !== LF.IDLE && fight.phase !== LF.DONE) { fight.reset(); onEvents(); }
      return;
    }
    const lx = P.x - O.x, ly = P.y - O.y, lz = P.z - O.z;
    const dying = !!(g.combat && g.combat.dying > 0);
    // A death in the fight resets all of it.
    if (dying && !wasDying) { fight.reset(); onEvents(); }
    wasDying = dying;
    // Woken by the Wraith coming down to the hall's water.
    if (fight.phase === LF.IDLE && !dying && !(g.director && g.director.active) && ly < A.water + 1.2 && lx > 0 && lx < HALL.L) { fight.wake(); onEvents(); }
    if (fight.phase === LF.IDLE || fight.phase === LF.DONE) { pose(dt); waterFx(dt); return; }
    // The Wraith's verbs: a Crystallize (edge), an Undertow (edge), the Draw held now.
    const fr = g.frost, td = g.tide;
    const ev = !!(fr && fr.crystalEvent) && !wasCrystal; wasCrystal = !!(fr && fr.crystalEvent);
    if (ev) fight.crystal(fr.crystalX - O.x, fr.crystalZ - O.z);
    const under = !!(td && td.undertowStrength > 0);
    if (under && !wasUnder) fight.undertow(td.undertowX - O.x, td.undertowZ - O.z);
    wasUnder = under;
    const nz = g.noise;
    const decoy = !!(td && nz && td.noiseLevel > 0 && td.noiseLevel >= nz.level - 1e-6);
    const dm = td ? td.drawMass : 0;
    fight.update(dt, lx, ly, lz, nz ? nz.level : 0, nz ? nz.x : 0, nz ? nz.y : 0, nz ? nz.z : 0, decoy,
      dm > 0 ? td.drawX - O.x : 0, dm > 0 ? td.drawZ - O.z : 0, dm);
    if (fight.phase === LF.HUNT && Math.abs(lx - (A.wall.x0 + A.wall.x1) / 2) < 16 && ly < A.water + 4)
      tell('wall', 'The tide-wall', 'Three sluices into the bay', 'Crystallize (F, with Frost) in a sluice to shut it with ice. Bring the Listener into the bay, and shut it in.', 10);
    onEvents();
    pose(dt);
    waterFx(dt);
  } });
  return api;
}
