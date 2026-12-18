// The Listener's fight (docs/phase-10/listener-design.md, part 2): pure logic, tested in Node (tests/listenerFight.test.js).
// All positions are the city's local metres (world/ebbhold.js EBB_ORIGIN subtracted), like g.noise.
//
//   IDLE   — on its plinth in the west, listening (systems/listener.js part 1). The Wraith coming down to the water wakes it.
//   HUNT   — sunk, it moves unseen under the water to the last sound loud enough to hear, and strikes there. The player pens
//            it in the bay behind the tide-wall: it goes through a sluice only while that sluice is open; Crystallize in a
//            sluice plugs it with ice (which melts on a clock).
//   STRAND — penned (in the bay, all three sluices plugged): Draw from the bay's water lowers its level for real. A plug that
//            melts lets the hall's water back in, and it is free again (HUNT).
//   BREATH — stranded (the bay below STRANDED): it leans on the tide-wall, its head bowed to the middle. At its face: one long
//            Draw (held DRAW_HOLD s at full mass), then Undertow at its feet.
//   DONE   — released.
// A strike: TELL (the water runs out from under the spot; it has stopped there) → RISE (the hand comes up and down) → SINK
// (back under; a cooldown). A death resets the whole fight (user rule, 2026-11-25). Allocation-free per update; events in
// `events` (the owner clears them with clear()).

export const LF = { IDLE: 0, HUNT: 1, STRAND: 2, BREATH: 3, DONE: 4 };
export const STRIKE = { NONE: 0, TELL: 1, RISE: 2, SINK: 3 };

/** The arena (local metres): the hall's water, the tide-wall across the bay's mouth and its three sluices, the bay. */
export const ARENA = {
  water: -50, floor: -80,
  /** Where it swims in the hall (its centre; the pillars are ignored: it is under them). */
  hall: { x0: 8, x1: 219, z0: -40, z1: 40 },
  /** The tide-wall: its faces, and its top (just awash: walked on). */
  wall: { x0: 222, x1: 226, top: -49.6 },
  /** The sluices through it: centre z, half width. */
  sluices: [-12, 0, 12], sluiceHW: 3,
  /** The bay behind the wall: its water (for the level and the Draw), and where its centre can be in it. */
  bay: { x0: 226, x1: 258, z0: -20, z1: 20 },
  inBay: { x0: 230, x1: 252, z0: -13, z1: 13 },
  /** Its plinth (where it sleeps) and where it leans once stranded (its hands on the wall at ±handZ, its face at the middle). */
  home: [62, 22], lean: [234, 0], face: [224, 0], handZ: 9,
};

export const lfTuning = {
  heard: 0.14,          // the loudest sound it lets pass (the quiet walk is 0.1)
  hearDepth: 20,        // m above the water a sound can be and still be heard below (not the causeway, 50 m up)
  hunt: 6.5,            // m/s towards a sound (a skim outruns it; a swim does not)
  drift: 1.4,           // m/s with nothing heard
  forget: 8,            // s a sound is followed after it has gone
  fresh: 3,             // s a sound is struck at after it was last heard
  strikeR: 3.5,         // m from the sound it strikes
  tell: 1.3,            // s: the water running out (the telegraph)
  rise: 0.5,            // s: up and down
  sink: 1.6,            // s
  cooldown: 2.5,        // s between strikes
  hitR: 6,              // m from the mark the blow catches the Wraith
  hitY: 6,              // m above the water the blow reaches
  damage: 0.4,          // of the Wraith's health
  plugLife: 75,         // s an ice plug holds
  crackAt: 12,          // s left when it shows cracks
  plugR: 5,             // m from a sluice's middle a Crystallize plugs it
  drain: 1.4,           // m/s the bay falls while a full Draw is held in it
  refill: 5,            // m/s the hall's water comes back through a breach
  stranded: -68,        // the bay's level at which it is stranded
  slowFrom: -58,        // the level under which it moves slower (less water)
  lashR: 16,            // m from its head a sound on the wall makes it lash, once stranded
  faceR: 5,             // m from its face the Wraith must stand for the last breath
  drawR: 9,             // m from its lean point the Draw's source must be
  drawHold: 3,          // s of full Draw
  undertowR: 10,        // m from its lean point
  undertowWindow: 8,    // s after the Draw for the Undertow
};

/** @param {{ rand?: () => number }} [ctx] */
export function createListenerFight(ctx = {}) {
  const T = lfTuning, A = ARENA, rand = ctx.rand || Math.random;
  const F = {
    phase: LF.IDLE, time: 0, events: [],
    /** Where it is (its centre under the water), its velocity, which side of the wall. */
    x: A.home[0], z: A.home[1], vx: 0, vz: 0, inBay: false,
    /** The sound it is following: where, how long since it was last heard (Infinity: none), whether it was a decoy. */
    tx: 0, tz: 0, age: Infinity, decoy: false,
    /** Its way through a sluice (−1: none): the sluice, and the leg (0: to its mouth, 1: through). */
    via: -1, leg: 0,
    /** The strike. */
    strike: STRIKE.NONE, st: 0, mx: 0, mz: 0, cool: 0,
    /** The ice plugs: life left (s; 0 open), and whether their cracks have been told. */
    plugs: new Float64Array(3), cracked: new Uint8Array(3),
    /** The bay's water level (the hall's while it is open). */
    level: A.water,
    /** The last breath: s of full Draw held, s left for the Undertow after it (−1: not drawn). */
    drawn: 0, window: -1,
    /** For the playtest: strikes, strikes at a decoy, hits; seconds in each phase. */
    stats: { strikes: 0, decoys: 0, hits: 0, hunt: 0, strand: 0, breath: 0 },

    /** The Wraith came down to the water. */
    wake() {
      if (F.phase !== LF.IDLE) return false;
      F.phase = LF.HUNT; F.age = Infinity; F.events.push({ e: 'wake' });
      return true;
    },

    /**
     * One step. w: the Wraith (local x, y, z); n: the noise now (level, x, y, z) and whether its loudest source is not the
     * Wraith (a Surge's front: decoy). draw: the Draw held now — source (x, z) and mass 0..1 (mass 0: not held).
     */
    update(dt, wx, wy, wz, nLevel, nx, ny, nz, decoy, drawX, drawZ, drawMass) {
      F.time += dt;
      if (F.phase === LF.IDLE || F.phase === LF.DONE) return F;
      if (F.phase === LF.HUNT) F.stats.hunt += dt; else if (F.phase === LF.STRAND) F.stats.strand += dt; else F.stats.breath += dt;
      plugsStep(dt);
      if (F.phase === LF.DONE) return F;
      hear(dt, nLevel, nx, ny, nz, decoy);
      if (F.phase === LF.BREATH) breathStep(dt, wx, wy, wz, drawX, drawZ, drawMass);
      else {
        if (F.phase === LF.STRAND) drainStep(dt, drawX, drawZ, drawMass);
        if (F.phase === LF.STRAND && F.level <= T.stranded) strand();
        else if (F.strike === STRIKE.NONE) move(dt);
      }
      strikeStep(dt, wx, wy, wz);
      return F;
    },

    /** A Crystallize landed at (x, z): the sluice it plugs (−1: none). Plugging the last one with it in the bay pens it. */
    crystal(x, z) {
      if (F.phase !== LF.HUNT && F.phase !== LF.STRAND && F.phase !== LF.BREATH) return -1;
      const i = sluiceAt(x, z);
      if (i < 0) return -1;
      const was = F.plugs[i] > 0;
      F.plugs[i] = T.plugLife; F.cracked[i] = 0;
      F.events.push({ e: was ? 'renew' : 'plug', i });
      if (F.phase === LF.HUNT) penCheck();
      return i;
    },

    /** An Undertow cast at (x, z). True if it released it. */
    undertow(x, z) {
      if (F.phase !== LF.BREATH || F.window < 0) return false;
      if (Math.hypot(x - A.lean[0], z - A.lean[1]) > T.undertowR) return false;
      F.phase = LF.DONE; F.events.push({ e: 'release' });
      return true;
    },

    /** The Wraith died: the whole fight from its start (user rule) — back on its plinth, the ice gone, the bay full. */
    reset() {
      if (F.phase === LF.IDLE || F.phase === LF.DONE) return;
      F.phase = LF.IDLE; F.x = A.home[0]; F.z = A.home[1]; F.vx = 0; F.vz = 0; F.inBay = false;
      F.age = Infinity; F.via = -1; F.strike = STRIKE.NONE; F.st = 0; F.cool = 0;
      F.plugs.fill(0); F.cracked.fill(0); F.level = A.water; F.drawn = 0; F.window = -1;
      F.events.push({ e: 'reset' });
    },

    /** Put it straight into the released state (a save loaded after the release). */
    released() { F.phase = LF.DONE; F.x = A.lean[0]; F.z = A.lean[1]; F.level = A.water; F.plugs.fill(0); },

    clear() { F.events.length = 0; },
    /** Its head (local), for the figure's look and the last breath: over its lean point once stranded. */
    get penned() { return F.phase === LF.STRAND || F.phase === LF.BREATH; },
    get sealed() { return F.plugs[0] > 0 && F.plugs[1] > 0 && F.plugs[2] > 0; },
  };

  function sluiceAt(x, z) {
    if (x < A.wall.x0 - T.plugR || x > A.wall.x1 + T.plugR) return -1;
    let best = -1, bd = T.plugR;
    for (let i = 0; i < 3; i++) { const d = Math.hypot(x - (A.wall.x0 + A.wall.x1) * 0.5, z - A.sluices[i]); if (d < bd) { bd = d; best = i; } }
    return best;
  }

  function penCheck() {
    if (F.phase === LF.HUNT && F.inBay && F.via < 0 && F.sealed) {
      F.phase = LF.STRAND; F.events.push({ e: 'penned' });
    }
  }

  function plugsStep(dt) {
    for (let i = 0; i < 3; i++) {
      if (F.plugs[i] <= 0) continue;
      F.plugs[i] = Math.max(0, F.plugs[i] - dt);
      if (!F.cracked[i] && F.plugs[i] < T.crackAt) { F.cracked[i] = 1; F.events.push({ e: 'crack', i }); }
      if (F.plugs[i] === 0) {
        F.events.push({ e: 'thaw', i });
        if (F.phase === LF.STRAND || F.phase === LF.BREATH) {
          // The hall's water comes back in through the breach, and it is free.
          F.phase = LF.HUNT; F.drawn = 0; F.window = -1; F.events.push({ e: 'breach', i });
        }
      }
    }
    // A breach refills the bay; open, its level is the hall's.
    if (F.phase === LF.HUNT && F.level < A.water) F.level = Math.min(A.water, F.level + T.refill * dt);
  }

  function hear(dt, level, nx, ny, nz, decoy) {
    F.age += dt;
    if (level >= T.heard && ny < A.water + T.hearDepth) {
      // Penned, it hears only what is in the bay or on the wall (its reach).
      if (F.penned && !(nx > A.wall.x0 - 2 && nx < A.bay.x1 && nz > A.bay.z0 - 4 && nz < A.bay.z1 + 4)) return;
      F.tx = nx; F.tz = nz; F.age = 0; F.decoy = decoy;
    }
  }

  /** Towards (x, z) at speed s; true once there. */
  function toward(dt, x, z, s) {
    const dx = x - F.x, dz = z - F.z, d = Math.hypot(dx, dz);
    if (d < 0.05) { F.vx = 0; F.vz = 0; return true; }
    const k = Math.min(d, s * dt) / d;
    F.vx = dx / d * s; F.vz = dz / d * s;
    F.x += dx * k; F.z += dz * k;
    return d <= s * dt;
  }

  function move(dt) {
    const following = F.age < T.forget;
    let s = following ? T.hunt : T.drift;
    if (F.phase === LF.STRAND) s *= Math.max(0.25, Math.min(1, (F.level - T.stranded) / (T.slowFrom - T.stranded)));
    if (F.cool > 0) F.cool -= dt;
    // Through a sluice: to its mouth on this side, then across to the far side.
    if (F.via >= 0) {
      const z = A.sluices[F.via];
      if (F.plugs[F.via] > 0) { F.via = -1; }   // shut in its face: it stays this side
      else if (F.leg === 0) { if (toward(dt, F.inBay ? A.inBay.x0 : A.hall.x1, z, s)) F.leg = 1; return; }
      else {
        const x = F.inBay ? A.hall.x1 : A.inBay.x0;
        if (toward(dt, x, z, s)) { const i = F.via; F.inBay = !F.inBay; F.via = -1; F.events.push({ e: F.inBay ? 'in' : 'out', i }); penCheck(); }
        return;
      }
    }
    if (!following) {
      // Nothing heard: back towards its plinth (in the hall), or idling in the bay.
      if (!F.inBay) toward(dt, A.home[0], A.home[1], s); else { F.vx *= 0.9; F.vz *= 0.9; }
      return;
    }
    const goalBay = F.tx > A.wall.x0;
    if (goalBay !== F.inBay && F.phase === LF.HUNT) {
      // The sound is on the other side: the nearest open sluice, else as close as the wall lets it come.
      let best = -1, bd = Infinity;
      for (let i = 0; i < 3; i++) { if (F.plugs[i] > 0) continue; const d = Math.abs(A.sluices[i] - F.z) + Math.abs(A.sluices[i] - F.tz); if (d < bd) { bd = d; best = i; } }
      if (best >= 0) { F.via = best; F.leg = 0; return; }
    }
    const R = F.inBay ? A.inBay : A.hall;
    const gx = Math.max(R.x0, Math.min(R.x1, F.tx)), gz = Math.max(R.z0, Math.min(R.z1, F.tz));
    toward(dt, gx, gz, s);
    // Close enough to where the sound was, and it is fresh: strike.
    if (F.cool <= 0 && F.age < T.fresh && Math.hypot(F.tx - F.x, F.tz - F.z) < T.strikeR + edge(R)) begin(F.tx, F.tz);
  }

  /** How far a sound can be outside the region it swims in and still be struck (the tide-wall, a little way up the stair). */
  function edge(R) { return Math.max(0, Math.min(4, Math.max(R.x0 - F.tx, F.tx - R.x1, R.z0 - F.tz, F.tz - R.z1))); }

  function begin(x, z) {
    F.strike = STRIKE.TELL; F.st = 0; F.mx = x; F.mz = z; F.vx = 0; F.vz = 0;
    F.stats.strikes++; if (F.decoy) F.stats.decoys++;
    F.events.push({ e: 'tell', x, z, decoy: F.decoy });
  }

  function strikeStep(dt, wx, wy, wz) {
    if (F.strike === STRIKE.NONE) return;
    F.st += dt;
    if (F.strike === STRIKE.TELL && F.st >= T.tell) { F.strike = STRIKE.RISE; F.st = 0; }
    else if (F.strike === STRIKE.RISE && F.st >= T.rise) {
      // (On the tide-wall the blow comes down on its top; elsewhere on the water.)
      const surf = F.mx > A.wall.x0 - 1 && F.mx < A.wall.x1 + 1 ? A.wall.top : F.level;
      const d = Math.hypot(wx - F.mx, wz - F.mz), hit = d < T.hitR && wy < surf + T.hitY && wy > surf - T.hitY - 4;
      if (hit) F.stats.hits++;
      F.events.push({ e: 'strike', x: F.mx, z: F.mz, hit, d });
      F.strike = STRIKE.SINK; F.st = 0; F.age = Infinity;   // (it has struck that sound: it listens again)
    } else if (F.strike === STRIKE.SINK && F.st >= T.sink) { F.strike = STRIKE.NONE; F.st = 0; F.cool = T.cooldown; }
  }

  function drainStep(dt, dx, dz, mass) {
    if (mass < 0.3 || !F.sealed) return;
    if (dx < A.bay.x0 || dx > A.bay.x1 || dz < A.bay.z0 || dz > A.bay.z1) return;
    F.level = Math.max(A.floor + 2, F.level - T.drain * mass * dt);
  }

  function strand() {
    F.phase = LF.BREATH; F.strike = STRIKE.NONE; F.st = 0; F.age = Infinity; F.drawn = 0; F.window = -1;
    // The last clock: every plug renewed (the breath must be taken before the ice goes).
    for (let i = 0; i < 3; i++) { F.plugs[i] = T.plugLife; F.cracked[i] = 0; }
    F.events.push({ e: 'stranded' });
  }

  function breathStep(dt, wx, wy, wz, dx, dz, mass) {
    toward(dt, A.lean[0], A.lean[1], T.drift * 2);
    if (F.cool > 0) F.cool -= dt;
    if (F.window >= 0) {
      // Drawn dry: no breath left to lash with. The Undertow, or the water goes back into it.
      F.window += dt;
      if (F.window > T.undertowWindow) { F.window = -1; F.drawn = 0; F.events.push({ e: 'lost' }); }
      return;
    }
    // A sound on the wall near its head: it lifts its head and sweeps a hand there.
    if (F.strike === STRIKE.NONE && F.cool <= 0 && F.age < T.fresh && Math.hypot(F.tx - A.face[0], F.tz - A.face[1]) < T.lashR) begin(F.tx, F.tz);
    const atFace = Math.hypot(wx - A.face[0], wz - A.face[1]) < T.faceR && wy > A.wall.top - 1.5;
    const onIt = mass >= 0.95 && Math.hypot(dx - A.lean[0], dz - A.lean[1]) < T.drawR;
    if (atFace && onIt && F.strike === STRIKE.NONE) {
      F.drawn += dt;
      if (F.drawn >= T.drawHold) { F.window = 0; F.events.push({ e: 'drawn' }); }
    } else F.drawn = Math.max(0, F.drawn - dt * 1.5);
  }

  return F;
}
