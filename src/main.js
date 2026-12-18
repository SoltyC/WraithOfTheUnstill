// Entry point: WebGPU check → instrumentation → engine → world → actors → systems → warm-up → loop.
// URL parameters:
//   ?spot=<id>      apply a photo spot after loading
//   &capture=1      capture mode: frozen clock, no overlay, sets window.__wraith.captureReady
//   &overlay=1      open the dev overlay at start
//   &shots=<prefix> gate shots on the target GPU (core/shots.js); &bench=… benchmarks (core/bench.js)
//
// Boot is split by concern (keep each module focused; BRIEF §16):
//   boot/engine.js   the WebGPU engine and the render-size policy
//   boot/world.js    scene, camera, streaming, atmosphere, terrain, shadows, post, world meshes
//   boot/actors.js   player, camera rig, verbs, creatures, cinematic pieces, weather, writers
//   boot/game.js     the `game` facade (photo spots, dev tools, saves)
//   systems/*.js     the per-frame systems, registered below in their run order
// Everything shared travels on one context object `g`; systems read what they need from it once.

import { installGpuInstrumentation, armLatePipelineDetector, gpuStats } from './core/gpuInstrument.js';

if (!navigator.gpu) {
  document.getElementById('loading')?.remove();
  const line = document.createElement('div');
  line.className = 'nogpu';
  line.textContent = 'The Wraith of the Unstill needs a WebGPU browser.';
  document.body.append(line);
} else {
  installGpuInstrumentation();
  boot().catch(async (e) => {
    console.error(e);
    window.__wraith = { ...(window.__wraith || {}), error: String(e && e.stack || e) };
    const qs = new URLSearchParams(location.search);
    if (qs.get('shots')) (await import('./core/shots.js')).shotsBootFailed(qs, e);
    // A bot page that fails to boot would just never say hello: put the reason in the preview's log.
    if (qs.get('bot') === '1') fetch('/__wraith/shot-log?dir=bot', { method: 'POST', body: 'BOOT FAILED ' + String(e && e.stack || e) }).catch(() => {});
  });
}

/** Frames for TAA to converge from a history reset before a capture (3 jitter cycles). */
const TAA_SETTLE = 24;

async function boot() {
  const qs = new URLSearchParams(location.search);
  // Gate shots on the target GPU (?shots=<spot prefix>): one page load per spot.
  const shotsMod = qs.get('shots') ? await import('./core/shots.js') : null;
  if (shotsMod && shotsMod.shotsRedirect(qs)) return;
  const capture = qs.get('capture') === '1' || !!shotsMod;
  const fill = document.getElementById('loading-fill');
  const progress = (f) => { if (fill) fill.style.width = Math.round(f * 100) + '%'; };
  window.__wraith = { ready: false, captureReady: false, capture };
  // Load phases (ms since navigation): for the loading-time work (docs/perf/performance-plan.md).
  const loadTimes = window.__wraith.loadTimes = {}, mark = (k) => { loadTimes[k] = Math.round(performance.now()); };
  mark('boot');

  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('view'));
  // The graphics preset (core/graphics.js): a first start picks one from the GPU; its boot settings
  // (shadow maps, grass, trees) are fixed before anything that reads them is built.
  const gfxMod = await import('./core/graphics.js');
  await gfxMod.detectPreset(); gfxMod.freezeBoot(); mark('preset');
  const { createEngine } = await import('./boot/engine.js');
  const { engine, gpuTimer, setRenderScale } = await createEngine(canvas, qs);
  progress(0.2); mark('engine');
  // Last load's pipelines, compiled in parallel while the world builds (core/pipelineCache.js).
  const pipelineSet = gfxMod.graphics.preset;
  const pipelineCache = await import('./core/pipelineCache.js');
  const pipelinesMade = qs.get('pipelines') === '0' || capture ? Promise.resolve(0) : pipelineCache.replayPipelines((await import('./core/gpuInstrument.js')).gpuStats.device, pipelineSet);

  /** The shared boot context. */
  const g = { qs, capture, progress, engine, setRenderScale, canvas };
  await (await import('./boot/world.js')).createWorld(g);
  progress(0.4); mark('world');
  await (await import('./boot/actors.js')).createActors(g);
  mark('actors');

  const [loopMod, inputMod, paramsMod, systemsMod, spots, overlayMod] = await Promise.all([
    import('./core/loop.js'),
    import('./input/actions.js'),
    import('./core/params.js'),
    import('./core/systems.js'),
    import('./ui/photoSpots.js'),
    import('./ui/overlay/devOverlay.js'),
  ]);
  const loop = new loopMod.Loop(engine, g.scene);
  if (qs.get('sysprof') === '1') {
    loop.enableProfiler(Number(qs.get('sysprofMs') || 8));
    // Count snapshot re-records (each one rebuilds every render bundle) and who asked.
    const r0 = engine.snapshotRenderingReset.bind(engine), resets = {};
    engine.snapshotRenderingReset = () => { const k = (new Error().stack.split('\n')[2] || '').trim().replace(/\(.*\/([^/]+)\)/, '$1'); resets[k] = (resets[k] || 0) + 1; r0(); };
    loop.prof.resets = resets; loop.prof.engine = engine;
  }
  inputMod.attachInput(canvas);
  Object.assign(g, {
    loop, input: inputMod.input, Action: inputMod.Action, paramsMod, params: paramsMod.params,
    toggles: systemsMod.toggles, registerToggle: systemsMod.registerToggle, setToggle: systemsMod.setToggle, spots,
  });
  const game = g.game = await (await import('./boot/game.js')).createGame(g);

  // Per-frame systems, in run order: environment and streaming, the climb (it owns the Wraith
  // while gripping), the player, the verbs, the Wraith, the creatures and combat, the release
  // cinematic, then the world's rendering inputs (atmosphere … terrain state).
  const [sysWorld, sysClimb, playerMod, sysBending, sysWraith, sysCreatures, sysCinematic, sysEnv] = await Promise.all([
    import('./systems/world.js'), import('./systems/climb.js'), import('./character/playerSystem.js'),
    import('./systems/bending.js'), import('./systems/wraith.js'), import('./systems/creatures.js'),
    import('./systems/cinematic.js'), import('./systems/environment.js'),
  ]);
  sysWorld.addWorldSystems(g);
  sysClimb.addClimbSystem(g);
  await (await import('./systems/puzzles.js')).addPuzzleBody(g);
  await (await import('./systems/longWalker.js')).addLongWalkerBody(g); // the Long Walker's body: before the player (the Wraith rides this frame's pose)
  if (g.water) { g.controller.water = g.water; g.arm.water = g.water; } // swimming; the camera stays above the surface
  g.streams = new (await import('./game/restored/streams.js')).Streams((await import('../data/restored.json')).default.streams, g.restoration); // the restored biomes' rising air (docs §7)
  (await import('./systems/ebbhold.js')).addEbbholdSystem(g); // before the player: the city's floors know this frame's feet
  loop.add(playerMod.createPlayerSystem({ controller: g.controller, arm: g.arm, ...g.content, material: g.streamer, wind: g.wind, streams: g.streams, world: g }));
  (await import('./systems/flow.js')).addFlowSystem(g); // after the player (it reads this frame's motion), before the verbs (they read what Flow gives)
  sysBending.addBendingSystem(g);
  (await import('./systems/emberBending.js')).addEmberBendingSystem(g);   // Ember's flames, light and burning (after the verbs: they read this frame's)
  (await import('./systems/weapons.js')).addWeaponSystem(g); // before the Wraith (the attack pose) and the creatures (the blows it lands)
  (await import('./systems/economy.js')).addEconomySystem(g); // right after: it reads their `able`, takes the hands for a drink
  sysWraith.addWraithSystem(g);
  (await import('./systems/weaponView.js')).addWeaponViewSystem(g); // after it: the weapon follows the hand
  sysCreatures.addCreatureSystems(g);
  sysCinematic.addCinematicSystem(g);
  (await import('./systems/director.js')).addDirectorSystem(g); // cutscenes: shot lists on the camera (Phase 10 U6)
  await sysEnv.addEnvironmentSystems(g);
  (await import('./systems/chapter.js')).addChapterSystem(g);
  await (await import('./systems/releaseLines.js')).addReleaseLines(g); // release lines (M4): read the chapter's restorations; the player reads g.currents next frame
  (await import('./systems/lights.js')).addLightSystem(g);
  await (await import('./systems/architecture.js')).addArchitectureSystem(g);
  (await import('./systems/villageFire.js')).addVillageFireSystem(g); // after architecture (it feeds fire slots 8.. and the sites' char) and the combat system
  (await import('./systems/rockSolids.js')).addRockSolidSystem(g);
  if (!capture) (await import('./ui/windView.js')).addWindView(g); // dev: overlay toggle 'wind field (map)'
  (await import('./systems/npcs.js')).addNpcSystems(g);
  (await import('./systems/nav.js')).addNavSystem(g);
  (await import('./systems/trials.js')).addTrialsSystem(g);
  (await import('./systems/encounterLog.js')).addEncounterLog(g); // ?bot=1 telemetry; before the spawners that call it
  (await import('./systems/encounters.js')).addEncounterSystem(g);
  (await import('./systems/ergHaunts.js')).addErgHauntSystem(g); // the erg's Shaped on their own ground, and Skitters riding the storms
  (await import('./systems/villagers.js')).addVillagerSystem(g);
  (await import('./systems/clues.js')).addClueSystem(g);   // things to look at (the stair gate's rag, the hall window)
  (await import('./systems/doran.js')).addDoranSystem(g);   // Doran's story: Bryn at the window, his fate at the release
  (await import('./systems/flue.js')).addFlueSystem(g);     // the old kiln flue in the forest (M1: The Cold Forge)
  (await import('./systems/windGap.js')).addWindGapSystem(g); // the Wind Gap on the Western Edge (M1: the gale's lesson; Senna)
  (await import('./systems/beacon.js')).addBeaconSystem(g);   // the Lake Beacon (M1: the climb's lesson; Ketil)
  (await import('./systems/stuck.js')).addStuckSystem(g);     // one more piece for a player stuck at a goal (M3b, data/quests/stuck.json)
  (await import('./systems/shrineWind.js')).addShrineWindSystem(g); // a rested shrine's wind runs toward the nearest held Warden (M4)
  (await import('./systems/volcano.js')).addVolcanoSystem(g);   // the volcano's plume and night glow, seen from afar
  (await import('./systems/emberClock.js')).addEmberClockSystem(g);   // the mountain's stages; the thread given at the summit
  await (await import('./systems/emberWarden.js')).addEmberWardenSystem(g);   // the Ember Warden in the crater: its hold, its fight (docs/phase-11/ember-warden.md)
  (await import('./systems/sow.js')).addSowSystem(g);
  (await import('./systems/campLife.js')).addCampLifeSystem(g);   // the survivors' camp alive: everyone else who got out, in the kit's places
  (await import('./systems/cinderhold.js')).addCinderholdSystem(g);
  (await import('./systems/ashChapel.js')).addAshChapelSystem(g);   // the pilgrims, their Seer and their scripture (world/ashChapel.js)   // the miners and their guild (world/cinderhold.js)       // the Sow: the Ember slice's six farms and the new steam (world/sow.js, data/quests/ember.json)
  if (!qs.get('nodestr')) (await import('./systems/destruction.js')).addDestructionSystem(g);
  (await import('./systems/scenes.js')).addSceneSystem(g);   // directed scenes: live cameras on what they film, the world loaded ahead of the cut
  (await import('./systems/eruption.js')).addEruptionSystem(g);   // the mountain's fifth stage: the flows, the surges, the last rescues   // buildings that come down: pieces, physics, dust (world/fracture.js, game/collapse.js)
  (await import('./systems/travel.js')).addTravelSystem(g);   // Wenna (and Doran) go south after the release, out of sight (M3b)
  (await import('./systems/drowned.js')).addDrownedSystem(g); // Ebbhold's people (after the npcs: their bodies)
  (await import('./systems/sefa.js')).addSefaSystem(g); // the child who follows the Wraith (the cutscenes' Sefa for now)
  (await import('./systems/morrow.js')).addMorrowSystem(g); // the diver on the jetty (the cutscenes' Morrow for now)
  (await import('./systems/listener.js')).addListenerSystem(g); // the Warden in the great well, listening (F9 part 1)
  (await import('./systems/listenerFight.js')).addListenerFightSystem(g); // its fight: hunt, pen, strand, the last breath (F9 part 2)
  (await import('./systems/lung.js')).addLungSystem(g); // the Lung and the descent: air, the kelp's tear, the column (U2)
  (await import('./systems/echoTrials.js')).addEchoTrialSystem(g);
  (await import('./systems/wardenFight.js')).addWardenFightSystem(g);
  (await import('./systems/bellwetherFight.js')).addBellwetherFightSystem(g);
  (await import('./systems/longWalker.js')).addLongWalkerSystem(g); // the dune Warden (after the chapter's interactables and the nav's goals)
  (await import('./systems/dunesChoice.js')).addDunesChoiceSystem(g);   // the dunes' choice, after: who stays in the erg (docs/phase-9/dunes-choice.md)
  (await import('./systems/timeSweep.js')).addTimeSweep(g); // resting at a shrine: the light sweeps across the land
  (await import('./systems/puzzles.js')).addPuzzleSystem(g); // the dunes' instruments: their moving parts and machines
  (await import('./systems/puzzleSled.js')).addPuzzleSledSystem(g); // the Wellhouse's buried sled (dunes-design §4.1)
  (await import('./systems/flame.js')).addFlameSystem(g);
  (await import('./systems/sideQuests.js')).addSideQuestSystem(g); // after the flame (the Fen Lamp) and the architecture (its sites)
  (await import('./systems/story.js')).addStorySystem(g); // the story state (docs/storyline.md §4): days, the order of the releases
  (await import('./systems/remembrance.js')).addRemembranceSystem(g); // before the nooks (their views remember)
  (await import('./systems/nooks.js')).addNookSystem(g); // after the architecture (their sites) and the nav (their places)
  (await import('./systems/bellLedge.js')).addBellLedgeSystem(g); // the Bell Ledge's sleeping hounds (after the architecture: its site)
  (await import('./systems/glassGround.js')).addGlassGroundSystem(g); // the sand fused under the battle glass (terrain state)
  (await import('./systems/restored.js')).addRestoredSystem(g); // after the architecture (its sites), the quests' places and the side quests' goals
  (await import('./systems/robes.js')).addRobesSystem(g);
  (await import('./systems/barks.js')).addBarksSystem(g);
  (await import('./systems/bestiary.js')).addBestiarySystem(g);
  (await import('./systems/visibility.js')).addVisibilitySystem(g);
  (await import('./systems/audio.js')).addAudioSystem(g);
  if (!capture && !qs.get('bench')) (await import('./systems/titleCam.js')).addTitleCamSystem(g);

  // The graphics preset's live settings (render scale, post effects, particles): after every toggle exists, before the warm-up.
  g.graphics = gfxMod; gfxMod.bindGraphics(g);
  const overlay = new overlayMod.DevOverlay(game);
  overlay.refreshToggles(); overlay.addFlowTools(g);
  loop.addLate(overlay);
  // A playtest (a photo spot played live: ?spot=…&title=0, playtest.html) never autosaves over the real game.
  const playtest = !!qs.get('spot') && !capture;
  loop.addLate({ name: 'saves', update: () => { if (systemsMod.toggles.on.autosave && !capture && !playtest) game.saves.tick(); } });
  const bench = qs.get('bench') ? await import('./core/bench.js') : null;
  if (bench) loop.addLate(bench.benchSystem);
  // Screens (title, codex pages): live play only.
  const menus = !capture && !bench ? (await import('./ui/menus/menus.js')).createMenus(g) : null;
  if (menus) {
    g.menus = menus;
    g.openShrine = (t) => menus.open('shrine', t);
    const ch = g.chapter;
    g.progress = {
      collect(s) { ch.collect(s); s.journal.map = menus.map.serialize(); g.economy.collect(s); },
      apply(s) { ch.apply(s); menus.map.restore(s.journal.map); g.economy.apply(s); },
    };
    loop.addLate({ name: 'menus', update: () => menus.update() });
  }
  loop.addLate({ name: 'inputEnd', update: inputMod.endInputFrame });

  const { env, clock, atmosphere, post, scene, streamer, controller } = g;
  const spotId = qs.get('spot');
  if (spotId) {
    const spot = spots.findSpot(spotId);
    if (!spot) throw new Error('unknown photo spot ' + spotId);
    game.applySpot(spot);
  }
  if (capture) { clock.frozen = true; atmosphere.alwaysSnap = true; }
  // Benches and bots measure and solve at a fixed hour: the day runs for players (and their playtest spots).
  if (qs.get('bench') || qs.get('bot')) paramsMod.params.v.timeScale = 0;
  env.updateEnvironment();

  // Warm-up (BRIEF §15): make every material ready, then render frames behind the loading
  // screen so all pipelines exist before the late-pipeline detector arms. The world streams
  // meanwhile; loading ends once the player stands on ground with every nearby tile resident.
  // A spot that hides the Wraith still warms its pipelines: shown through the warm-up, hidden after
  // (otherwise its fur and FX variants compile late the first time it is shown).
  const hideAfterWarm = !g.wraithView.isEnabled();
  if (hideAfterWarm) game.setPlayerVisible(true);
  mark('systems');
  window.__wraith.pipelinesReplayed = await pipelinesMade; mark('pipelines');
  await scene.whenReadyAsync();
  progress(0.5); mark('shaders');
  loop.start();
  await waitFrames(engine, 1); mark('frame1');
  await waitFrames(engine, 3); mark('frame4');
  await waitUntil(engine, () => {
    // (When each part of "settled" first held: the loading-time work, docs/perf/performance-plan.md.)
    const ts0 = g.terrainState;
    if (!loadTimes.tiles && streamer.pendingNear(controller.pos.x, controller.pos.z) === 0) mark('tiles');
    if (!loadTimes.pages && ts0 && ts0.pendingPages === 0) mark('pages');
    if (!loadTimes.relax && ts0 && (!ts0.relaxation || ts0.relaxation.ready) && (!ts0.coarseRelaxation || ts0.coarseRelaxation.ready)) mark('relax');
    if (!loadTimes.collision && ts0 && (!ts0.collision || ts0.collision.ready)) mark('collision');
    const need = streamer.pendingNear(controller.pos.x, controller.pos.z);
    progress(0.5 + 0.5 * (1 - Math.min(1, need / 36)));
    return game.worldSettled();
  });
  progress(1); mark('settled');
  pipelineCache.savePipelines(pipelineSet);
  if (hideAfterWarm) { game.setPlayerVisible(false); await waitFrames(engine, 2); }
  g.trees?.warmed();
  g.waterReflect?.warmed();
  // A test link into the sealed city (?ebbhold=undercroft | gate | tideHall | gallery) until the whirlpool brings the Wraith there (U2).
  if (qs.get('ebbhold') && g.ebbhold) g.ebbhold.enter(qs.get('ebbhold'));
  // A cutscene to watch (?cutscene=bakehouse): played a few seconds after the start, blended out of the player's camera.
  if (qs.get('cutscene') && g.director) setTimeout(() => g.director.playCutscene(qs.get('cutscene')), 6000);
  armLatePipelineDetector();
  // Snapshot rendering (standard mode): Babylon records render bundles once and replays them,
  // skipping its per-draw JS path (pipeline-cache lookups, labels, iterators) — most of the
  // engine's per-frame allocations. Uniforms and camera still update every frame.
  systemsMod.registerToggle({ key: 'snapshot', label: 'snapshot render', group: 'System', on: true, onChange: (on) => { engine.snapshotRendering = on; } });
  engine.snapshotRendering = qs.get('snapshot') !== '0';
  systemsMod.toggles.on.snapshot = engine.snapshotRendering;
  overlay.refreshToggles();

  const loading = document.getElementById('loading');
  if (capture) loading.remove();
  else { loading.classList.add('done'); setTimeout(() => loading.remove(), 1600); }
  if (qs.get('overlay') === '1') overlay.toggle(true);
  // The title over the living world; Begin plays the waking.
  if (menus && qs.get('title') !== '0') menus.showTitle(); else if (menus) menus.started = true;

  window.__wraith = Object.assign(window.__wraith, {
    ready: true, game, titleCam: g.titleCam, shadows: g.shadows, terrainState: g.terrainState, wraithView: g.wraithView, frost: g.frost, shaped: g.shaped,
    combat: g.combat, warden: g.warden, climb: g.climb, env: env.env, g,
    /** Automation: drive an action (Action name, down) as if from the keyboard/mouse. */
    inject(name, down) { inputMod.injectAction(inputMod.Action[name], down); }, gpuStats, gpuTimer, frameStats: loopMod.frameStats, params: paramsMod.params, clock,
    /** Capture hook: apply a spot, render settle frames, then resolve. */
    async prepareSpot(id, frames = 6) {
      game.applySpot(spots.findSpot(id));
      env.updateEnvironment();
      await waitUntil(engine, () => game.worldSettled() && game.stateSettled());
      post.post.resetHistory = true; // TAA converges from here, the same way every load
      await waitFrames(engine, frames + TAA_SETTLE);
      return true;
    },
  });
  if (capture) {
    await waitUntil(engine, () => game.worldSettled() && game.stateSettled());
    post.post.resetHistory = true;
    await waitFrames(engine, 6 + TAA_SETTLE);
    window.__wraith.captureReady = true;
    if (shotsMod) shotsMod.shotsTake(engine, qs);
  }
  if (bench) bench.runBench(game, qs);
  if (qs.get('bot') === '1') (await import('./core/bot.js')).startBot(window.__wraith, qs);
}

/** Resolve on the first end-of-frame where test() is true. */
function waitUntil(engine, test) {
  return new Promise((resolve) => {
    const obs = engine.onEndFrameObservable.add(() => {
      if (test()) { engine.onEndFrameObservable.remove(obs); resolve(); }
    });
  });
}

function waitFrames(engine, n) {
  return new Promise((resolve) => {
    let left = n;
    const obs = engine.onEndFrameObservable.add(() => {
      if (--left <= 0) { engine.onEndFrameObservable.remove(obs); resolve(); }
    });
  });
}
