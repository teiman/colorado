/**
 * Colorado - Quake DEM Editor
 * Main entry point.
 */

import { listPakEntries, extractPakEntry, findPakEntry } from './pak-reader.js';
import { parseBSP } from './bsp-parser.js';
import { buildBSPMesh, buildSubmodelMesh, textureToRGBA } from './bsp-mesh.js';
import { GLRenderer } from './gl-renderer.js';
import { Camera } from './camera.js';
import { DemPlayer } from './dem-player.js';
import { EntityRenderer, entityModelMatrix } from './entity-renderer.js';
import { ParticleEngine } from './particle-engine.js';
import { TE } from './protocol-parser.js';

// --- DOM refs ---
const canvas      = document.getElementById('gl-canvas');
const statusEl    = document.getElementById('status');
const fpsEl       = document.getElementById('fps');
const btnOpen     = document.getElementById('btn-open');
const fileInput   = document.getElementById('file-input');
const dropOverlay = document.getElementById('drop-overlay');
const mapSelect   = document.getElementById('map-select');
const chkLightmap = document.getElementById('chk-lightmap');
const demControls = document.getElementById('dem-controls');
const btnPlay     = document.getElementById('btn-play');
const demSlider   = document.getElementById('dem-slider');
const demFrameEl  = document.getElementById('dem-frame');

// --- State ---
let renderer = null;
let camera = null;
let lastTime = 0;
let running = false;
let demPlayer = null;
let entityRenderer = null;
let particles = null;
let followDemo = false; // camera follows demo viewpoint

// Trail tracking: entity num -> [prevX, prevY, prevZ]
const prevTrailPos = new Map();

// Camera interpolation snapshots
let camPrev = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, time: 0 };
let camCurr = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, time: 0 };

// Entity interpolation: num -> { prev: [x,y,z, a0,a1,a2], curr: [x,y,z, a0,a1,a2] }
const entLerp = new Map();

// FPS tracking
let frameCount = 0;
let fpsAccum = 0;

function setStatus(text) { statusEl.textContent = text; }

// --- Init ---
async function init() {
  renderer = new GLRenderer(canvas);
  camera = new Camera();
  camera.attach(canvas);
  renderer.resize();

  entityRenderer = new EntityRenderer(renderer.gl);
  particles = new ParticleEngine(renderer.gl);
  demPlayer = new DemPlayer();

  chkLightmap.addEventListener('change', () => {
    renderer.lightmapEnabled = chkLightmap.checked;
  });
  demPlayer.onMapNeeded = (mapPath) => loadMapFromServer(mapPath);
  demPlayer.onStateChange = onDemoStateChange;

  // Load map list from server
  try {
    const res = await fetch('/api/maps');
    if (res.ok) {
      const maps = await res.json();
      populateMapSelect(maps);
    }
  } catch (e) {
    console.warn('Server not available:', e);
  }

  // Try to load demo1.dem from PAK automatically
  try {
    const res = await fetch('/api/pak0/demo1.dem');
    if (res.ok) {
      const buffer = await res.arrayBuffer();
      loadDEM(buffer, 'demo1.dem');
      return;
    }
  } catch (e) {
    console.warn('No demo1.dem found:', e);
  }

  // Fallback: load first map
  if (mapSelect.options.length > 0 && mapSelect.options[0].value) {
    await loadMapFromServer(mapSelect.options[0].value);
  } else {
    setStatus('Drag a .PAK, .BSP or .DEM here');
  }
}

function populateMapSelect(maps) {
  mapSelect.innerHTML = '';
  for (const m of maps) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m.replace(/^maps\//, '').replace(/\.bsp$/, '');
    mapSelect.appendChild(opt);
  }
}

mapSelect.addEventListener('change', () => {
  if (mapSelect.value) {
    hideDemControls();
    loadMapFromServer(mapSelect.value);
  }
});

async function loadMapFromServer(mapPath) {
  setStatus(`Loading ${mapPath}...`);
  try {
    const res = await fetch(`/api/pak0/${mapPath}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();
    loadBSP(buffer, mapPath);
  } catch (e) {
    setStatus('Error loading map:' + e.message);
    console.error(e);
  }
}

// --- DEM controls ---

btnPlay.addEventListener('click', () => {
  if (!demPlayer) return;
  demPlayer.toggle();
  btnPlay.textContent = demPlayer.playing ? 'Pause' : 'Play';
  followDemo = demPlayer.playing;
});

demSlider.addEventListener('input', () => {
  if (!demPlayer) return;
  demPlayer.pause();
  btnPlay.textContent = 'Play';
  prevTrailPos.clear(); // avoid false interpolation after seek
  camPrev.time = 0; camCurr.time = 0; // reset camera lerp
  entLerp.clear();
  demPlayer.seekTo(parseInt(demSlider.value));
});

function showDemControls(totalFrames) {
  demControls.style.display = '';
  demSlider.max = totalFrames - 1;
  demSlider.value = 0;
  demFrameEl.textContent = `0/${totalFrames}`;
  btnPlay.textContent = 'Play';
}

function hideDemControls() {
  demControls.style.display = 'none';
  if (demPlayer) demPlayer.pause();
  followDemo = false;
}

function onDemoStateChange(state, frameIndex) {
  demSlider.value = frameIndex;
  demFrameEl.textContent = `${frameIndex}/${demPlayer.totalFrames}`;

  // Snapshot camera state for interpolation
  if (followDemo) {
    // Shift current → previous
    camPrev.x = camCurr.x; camPrev.y = camCurr.y; camPrev.z = camCurr.z;
    camPrev.pitch = camCurr.pitch; camPrev.yaw = camCurr.yaw;
    camPrev.time = camCurr.time;

    // Capture new current
    const viewEnt = state.entities.get(state.viewEntity);
    if (viewEnt) {
      camCurr.x = viewEnt.origin[0];
      camCurr.y = viewEnt.origin[1];
      camCurr.z = viewEnt.origin[2] + 22;
    }
    camCurr.pitch = -state.viewAngles[0];
    camCurr.yaw = state.viewAngles[1] - 90;
    camCurr.time = state.time;

    // First frame: no prev yet, snap directly
    if (camPrev.time === 0) {
      camPrev.x = camCurr.x; camPrev.y = camCurr.y; camPrev.z = camCurr.z;
      camPrev.pitch = camCurr.pitch; camPrev.yaw = camCurr.yaw;
      camPrev.time = camCurr.time;
    }
  }

  // Snapshot entity positions for interpolation
  for (const [num, ent] of state.entities) {
    if (!ent.active) { entLerp.delete(num); continue; }
    let snap = entLerp.get(num);
    if (!snap) {
      snap = {
        prev: [ent.origin[0], ent.origin[1], ent.origin[2], ent.angles[0], ent.angles[1], ent.angles[2]],
        curr: [ent.origin[0], ent.origin[1], ent.origin[2], ent.angles[0], ent.angles[1], ent.angles[2]],
      };
      entLerp.set(num, snap);
    } else {
      // Shift curr → prev
      const tmp = snap.prev;
      snap.prev = snap.curr;
      snap.curr = tmp;
      snap.curr[0] = ent.origin[0]; snap.curr[1] = ent.origin[1]; snap.curr[2] = ent.origin[2];
      snap.curr[3] = ent.angles[0]; snap.curr[4] = ent.angles[1]; snap.curr[5] = ent.angles[2];

      // If entity teleported (large jump), snap prev to curr to avoid streaking
      const dx = snap.curr[0] - snap.prev[0];
      const dy = snap.curr[1] - snap.prev[1];
      const dz = snap.curr[2] - snap.prev[2];
      if (dx * dx + dy * dy + dz * dz > 512 * 512) {
        snap.prev[0] = snap.curr[0]; snap.prev[1] = snap.curr[1]; snap.prev[2] = snap.curr[2];
        snap.prev[3] = snap.curr[3]; snap.prev[4] = snap.curr[4]; snap.prev[5] = snap.curr[5];
      }
    }
  }
}

// --- File loading ---

btnOpen.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => {
  if (e.target.files.length > 0) handleFile(e.target.files[0]);
});

document.addEventListener('dragover', e => {
  e.preventDefault();
  dropOverlay.style.display = 'flex';
});
document.addEventListener('dragleave', e => {
  if (e.relatedTarget === null) dropOverlay.style.display = 'none';
});
document.addEventListener('drop', e => {
  e.preventDefault();
  dropOverlay.style.display = 'none';
  if (e.dataTransfer.files.length > 0) handleFile(e.dataTransfer.files[0]);
});

async function handleFile(file) {
  const name = file.name.toLowerCase();
  setStatus(`Loading ${file.name}...`);
  const buffer = await file.arrayBuffer();

  if (name.endsWith('.bsp')) {
    hideDemControls();
    loadBSP(buffer, file.name);
  } else if (name.endsWith('.pak')) {
    hideDemControls();
    loadPAK(buffer, file.name);
  } else if (name.endsWith('.dem')) {
    loadDEM(buffer, file.name);
  } else {
    setStatus('Unsupported format. Use .bsp, .pak or .dem');
  }
}

function loadBSP(buffer, filename) {
  try {
    const bsp = parseBSP(buffer);
    setStatus(`${filename} - ${bsp.faces.length} faces, ${bsp.textures.length} textures`);
    uploadBSP(bsp);
  } catch (e) {
    setStatus('Error: ' + e.message);
    console.error(e);
  }
}

function loadPAK(buffer, filename) {
  const entries = listPakEntries(buffer);
  const bspFiles = entries.filter(e => e.name.toLowerCase().endsWith('.bsp'));
  if (bspFiles.length === 0) {
    setStatus(`PAK: ${filename} - ${entries.length} files, no BSP maps`);
    return;
  }
  const bspBuffer = extractPakEntry(buffer, bspFiles[0]);
  loadBSP(bspBuffer, bspFiles[0].name);
}

function loadDEM(buffer, filename) {
  try {
    const info = demPlayer.load(buffer);
    if (!info.mapPath) {
      setStatus(`DEM: ${filename} - ${info.totalFrames} frames, map not found`);
      return;
    }

    setStatus(`DEM: ${filename} - ${info.totalFrames} frames, ${info.levelName || info.mapPath}`);
    showDemControls(info.totalFrames);

    // Preload entity models from precache
    if (demPlayer.state.modelPrecache.length > 0) {
      entityRenderer.preloadModels(demPlayer.state.modelPrecache);
    }
  } catch (e) {
    setStatus('DEM error:' + e.message);
    console.error(e);
  }
}

function uploadBSP(bsp) {
  const mesh = buildBSPMesh(bsp);

  const texMap = new Map();
  for (const group of mesh.groups) {
    if (!texMap.has(group.texIndex)) {
      const tex = bsp.textures[group.texIndex];
      const rgba = textureToRGBA(tex);
      if (rgba) {
        texMap.set(group.texIndex, { width: tex.width, height: tex.height, rgba });
      }
    }
  }

  renderer.uploadMesh(mesh, texMap);

  // Build and upload BSP submodels (*1, *2, etc. — doors, platforms, lifts)
  for (let i = 1; i < bsp.models.length; i++) {
    const smMesh = buildSubmodelMesh(bsp, i);
    if (smMesh) {
      for (const group of smMesh.groups) {
        const tex = bsp.textures[group.texIndex];
        const rgba = textureToRGBA(tex);
        if (rgba) renderer.uploadTextureIfNeeded(group.texIndex, tex.width, tex.height, rgba);
      }
      renderer.uploadSubmodel(`*${i}`, smMesh);
    }
  }

  const spawn = findSpawnPoint(bsp.entities);
  if (spawn) {
    camera.pos[0] = spawn[0];
    camera.pos[1] = spawn[1];
    camera.pos[2] = spawn[2] + 22;
    if (spawn[3] !== undefined) camera.yaw = spawn[3];
  } else {
    const m = bsp.models[0];
    camera.pos[0] = (m.mins[0] + m.maxs[0]) / 2;
    camera.pos[1] = (m.mins[1] + m.maxs[1]) / 2;
    camera.pos[2] = (m.mins[2] + m.maxs[2]) / 2;
  }

  setStatus(`${mesh.totalTriangles} tris, ${mesh.groups.length} groups`);
  if (!running) startLoop();
}

function findSpawnPoint(entitiesStr) {
  const re = /\{[^}]*classname\s+info_player_start[^}]*\}/i;
  const match = entitiesStr.match(re);
  if (!match) return null;

  const originMatch = match[0].match(/origin\s+"?\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/i);
  const angleMatch = match[0].match(/angle\s+"?\s*(-?[\d.]+)/i);
  if (!originMatch) return null;

  return [
    parseFloat(originMatch[1]),
    parseFloat(originMatch[2]),
    parseFloat(originMatch[3]),
    angleMatch ? parseFloat(angleMatch[1]) : 0,
  ];
}

// --- Render loop ---

function startLoop() {
  running = true;
  lastTime = performance.now();
  frameCount = 0;
  fpsAccum = 0;
  requestAnimationFrame(frame);

  const loadEl = document.getElementById('loading');
  if (loadEl) {
    loadEl.classList.add('done');
    setTimeout(() => loadEl.remove(), 500);
  }
}

function frame(now) {
  if (!running) return;
  requestAnimationFrame(frame);

  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  // FPS counter
  frameCount++;
  fpsAccum += dt;
  if (fpsAccum >= 0.5) {
    fpsEl.textContent = `${Math.round(frameCount / fpsAccum)} fps`;
    frameCount = 0;
    fpsAccum = 0;
  }

  // Demo playback
  if (demPlayer && demPlayer.playing) {
    demPlayer.tick(dt);
  }

  // Camera movement (only when not following demo, or when pointer is locked)
  if (!followDemo || camera.locked) {
    camera.update(dt);
    if (camera.locked) followDemo = false; // user took control
  }

  // Interpolate camera between demo snapshots for smooth 60fps playback
  if (followDemo && demPlayer && demPlayer.playing) {
    const span = camCurr.time - camPrev.time;
    if (span > 0.001) {
      let t = (demPlayer.playbackTime - camPrev.time) / span;
      t = Math.max(0, Math.min(1, t));
      camera.pos[0] = camPrev.x + (camCurr.x - camPrev.x) * t;
      camera.pos[1] = camPrev.y + (camCurr.y - camPrev.y) * t;
      camera.pos[2] = camPrev.z + (camCurr.z - camPrev.z) * t;
      camera.pitch = camPrev.pitch + (camCurr.pitch - camPrev.pitch) * t;
      // Shortest-path yaw interpolation (handle 359→1 wraparound)
      let dyaw = camCurr.yaw - camPrev.yaw;
      if (dyaw > 180) dyaw -= 360;
      if (dyaw < -180) dyaw += 360;
      camera.yaw = camPrev.yaw + dyaw * t;
    } else {
      camera.pos[0] = camCurr.x;
      camera.pos[1] = camCurr.y;
      camera.pos[2] = camCurr.z;
      camera.pitch = camCurr.pitch;
      camera.yaw = camCurr.yaw;
    }
  }

  const { width, height } = renderer.resize();
  const viewProj = camera.getViewProjMatrix(width / height);
  renderer.render(viewProj);

  // Render entities from demo state
  if (demPlayer && demPlayer.state && demPlayer.state.entities.size > 0) {
    const state = demPlayer.state;

    // Compute entity interpolation factor (same timebase as camera lerp)
    let entT = 1;
    if (demPlayer.playing) {
      const span = camCurr.time - camPrev.time;
      if (span > 0.001) {
        entT = Math.max(0, Math.min(1, (demPlayer.playbackTime - camPrev.time) / span));
      }
    }

    const skipEntity = followDemo ? state.viewEntity : 0;
    entityRenderer.render(viewProj, state.entities, state.modelPrecache, skipEntity, entLerp, entT);

    // Process temp entity events → particle effects
    for (const evt of state.tempEvents) {
      const [x, y, z] = evt.pos;
      switch (evt.type) {
        case TE.EXPLOSION:
        case TE.TAREXPLOSION:
        case TE.EXPLOSION2:
          particles.explosion(x, y, z);
          break;
        case TE.WIZSPIKE:
          particles.wizTrail(x, y, z);
          break;
      }
    }
    state.tempEvents.length = 0; // consume events

    // Emit trails for projectile entities with interpolation across gaps
    if (demPlayer.playing) {
      const activeTrails = new Set();
      for (const [num, ent] of state.entities) {
        if (!ent.active || ent.modelindex <= 0) continue;
        const modelPath = state.modelPrecache[ent.modelindex];
        if (!modelPath) continue;
        const isSmoke = modelPath.includes('rocket') || modelPath.includes('grenade');
        const isWiz = modelPath.includes('w_spike');
        if (!isSmoke && !isWiz) continue;

        activeTrails.add(num);
        const ox = ent.origin[0], oy = ent.origin[1], oz = ent.origin[2];
        const emitFn = isWiz ? particles.wizTrail.bind(particles) : particles.smokeTrail.bind(particles);

        const prev = prevTrailPos.get(num);
        if (prev) {
          // Interpolate puffs along the path from prev to current
          const dx = ox - prev[0], dy = oy - prev[1], dz = oz - prev[2];
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const step = 16; // one puff every 16 units
          const steps = Math.min(Math.ceil(dist / step), 8);
          for (let s = 0; s < steps; s++) {
            const t = (s + 1) / steps;
            emitFn(prev[0] + dx * t, prev[1] + dy * t, prev[2] + dz * t);
          }
        } else {
          emitFn(ox, oy, oz);
        }
        prevTrailPos.set(num, [ox, oy, oz]);
      }
      // Clean up trails for entities that disappeared
      for (const num of prevTrailPos.keys()) {
        if (!activeTrails.has(num)) prevTrailPos.delete(num);
      }
    }
  }

  // Render BSP submodel entities (doors, platforms, lifts, triggers)
  if (demPlayer && demPlayer.state && demPlayer.state.entities.size > 0) {
    const state = demPlayer.state;
    for (const [num, ent] of state.entities) {
      if (!ent.active || ent.modelindex <= 0) continue;
      const modelPath = state.modelPrecache[ent.modelindex];
      if (!modelPath || modelPath[0] !== '*') continue;

      // Interpolate if lerp data available
      let origin = ent.origin;
      let angles = ent.angles;
      const snap = entLerp.get(num);
      if (snap && demPlayer.playing) {
        const span = camCurr.time - camPrev.time;
        const t = span > 0.001
          ? Math.max(0, Math.min(1, (demPlayer.playbackTime - camPrev.time) / span))
          : 1;
        const p = snap.prev, c = snap.curr;
        origin = [
          p[0] + (c[0] - p[0]) * t,
          p[1] + (c[1] - p[1]) * t,
          p[2] + (c[2] - p[2]) * t,
        ];
        angles = new Array(3);
        for (let i = 0; i < 3; i++) {
          let da = c[3 + i] - p[3 + i];
          if (da > 180) da -= 360;
          if (da < -180) da += 360;
          angles[i] = p[3 + i] + da * t;
        }
      }

      const mat = entityModelMatrix(origin, angles);
      renderer.renderSubmodel(viewProj, modelPath, mat);
    }
  }

  // Render static entities (torches, armor, ammo, etc.)
  if (demPlayer && demPlayer.state && demPlayer.state.staticEntities.length > 0) {
    entityRenderer.renderStatic(viewProj, demPlayer.state.staticEntities, demPlayer.state.modelPrecache);
  }

  // Update & render particles
  particles.update(dt);
  particles.render(viewProj, width, height);
}

// --- Start ---
init();
