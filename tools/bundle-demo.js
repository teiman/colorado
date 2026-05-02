#!/usr/bin/env node
/**
 * bundle-demo — Package a Quake 1 demo into a single standalone HTML file.
 *
 * Usage:
 *   node tools/bundle-demo.js <demo-name> [output.html]
 *
 * Example:
 *   node tools/bundle-demo.js demo1        → demo1.html
 *   node tools/bundle-demo.js demo1 out.html
 *
 * The tool reads PAK_PATH from .env (or falls back to ./PAK0.PAK),
 * extracts the DEM, its map BSP, and all precached MDL models,
 * bundles them with the viewer JS into one self-contained HTML file
 * that plays the demo in a loop with no UI.
 */

const fs = require('fs');
const path = require('path');

// ── .env loader (same as server.js) ──────────────────────────────────────────

const ENV_PATH = path.join(__dirname, '..', '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] === '#') continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = val;
  }
}

const PAK_PATH = process.env.PAK_PATH || path.join(__dirname, '..', 'PAK0.PAK');
const ROOT = path.join(__dirname, '..');

// ── PAK reader (server-side, same logic as pak-reader.js) ────────────────────

function readPakDirectory(fd, fileSize) {
  const headerBuf = Buffer.alloc(12);
  fs.readSync(fd, headerBuf, 0, 12, 0);
  const magic = headerBuf.readInt32LE(0);
  if (magic !== 0x4B434150) throw new Error('Not a valid PAK file');
  const dirOffset = headerBuf.readInt32LE(4);
  const dirLength = headerBuf.readInt32LE(8);
  const numEntries = (dirLength / 64) | 0;
  const dirBuf = Buffer.alloc(dirLength);
  fs.readSync(fd, dirBuf, 0, dirLength, dirOffset);

  const entries = [];
  for (let i = 0; i < numEntries; i++) {
    const base = i * 64;
    let name = '';
    for (let c = 0; c < 56; c++) {
      const ch = dirBuf[base + c];
      if (ch === 0) break;
      name += String.fromCharCode(ch);
    }
    entries.push({
      name,
      offset: dirBuf.readInt32LE(base + 56),
      length: dirBuf.readInt32LE(base + 60),
    });
  }
  return entries;
}

function extractEntry(fd, entry) {
  const buf = Buffer.alloc(entry.length);
  fs.readSync(fd, buf, 0, entry.length, entry.offset);
  return buf;
}

// ── DEM serverinfo parser (extract map path + model precache) ────────────────

function parseDemServerinfo(demBuf) {
  // Skip header line (CD track)
  let ofs = 0;
  while (ofs < demBuf.length && ofs < 64) {
    if (demBuf[ofs++] === 0x0A) break;
  }

  // Scan frames for svc_serverinfo (cmd 11)
  while (ofs + 16 <= demBuf.length) {
    const msgSize = demBuf.readInt32LE(ofs);
    ofs += 4;
    ofs += 12; // skip view angles

    if (msgSize <= 0 || ofs + msgSize > demBuf.length) break;

    const msgEnd = ofs + msgSize;
    let p = ofs;

    while (p < msgEnd) {
      const cmd = demBuf[p++];
      if (cmd === 11) { // svc_serverinfo
        const protocol = demBuf.readInt32LE(p); p += 4;
        p++; // maxClients
        p++; // gameType
        // skip level name string
        while (p < msgEnd && demBuf[p] !== 0) p++;
        p++; // null terminator

        // Read model precache
        const models = [];
        while (p < msgEnd) {
          let s = '';
          while (p < msgEnd && demBuf[p] !== 0) {
            s += String.fromCharCode(demBuf[p++]);
          }
          p++; // null terminator
          if (s === '') break;
          models.push(s);
        }

        return { mapPath: models[0] || null, models };
      }
      // Can't reliably skip other commands, try next frame
      break;
    }
    ofs = msgEnd;
  }
  return null;
}

// ── JS source bundler ────────────────────────────────────────────────────────

// Topological order (leaves first, main.js last)
// main.js is excluded — the standalone player has its own init/frame loop.
const JS_MODULES = [
  'src/quake-palette.js',
  'src/lightmap-atlas.js',
  'src/bsp-parser.js',
  'src/bsp-mesh.js',
  'src/pak-reader.js',
  'src/camera.js',
  'src/dem-parser.js',
  'src/protocol-parser.js',
  'src/dem-player.js',
  'src/mdl-parser.js',
  'src/entity-renderer.js',
  'src/gl-renderer.js',
  'src/particle-engine.js',
];

function readJsModule(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

/**
 * Bundle all JS modules into a single script.
 * Strips import/export statements and wraps each in an IIFE
 * that populates a shared namespace object.
 */
function bundleJS(loopMode) {
  // We'll use a simple namespace: window.__M = {}
  // Each module's exports go into __M.moduleName
  // Imports are resolved to __M.otherModule.symbolName

  const moduleContents = [];

  for (const relPath of JS_MODULES) {
    let code = readJsModule(relPath);
    const modName = path.basename(relPath, '.js').replace(/-/g, '_');

    // Collect exports: "export function foo" → "foo", "export const foo" → "foo"
    // "export class Foo" → "Foo", "export { foo }" → skip (not used)
    const exports = [];
    code = code.replace(/^export\s+(function|class|const|let|var)\s+(\w+)/gm, (m, kind, name) => {
      exports.push(name);
      return `${kind} ${name}`;
    });

    // Replace "import { A, B } from './whatever.js'" with destructuring from __M
    code = code.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/([^'"]+)['"]\s*;?\s*$/gm,
      (m, symbols, fromPath) => {
        const fromMod = path.basename(fromPath, '.js').replace(/-/g, '_');
        const syms = symbols.split(',').map(s => s.trim()).filter(Boolean);
        return `const { ${syms.join(', ')} } = __M.${fromMod};`;
      }
    );

    // Build export object
    const exportObj = exports.length > 0
      ? `\n__M.${modName} = { ${exports.join(', ')} };`
      : '';

    moduleContents.push(`// ── ${relPath} ──\n(function() {\n${code}\n${exportObj}\n})();`);
  }

  // The main module needs special handling: replace init() behavior
  // We'll override the auto-init at the bottom
  let bundle = `window.__M = {};\nwindow.__DEMO_DATA = null;\nwindow.__LOOP_MODE = ${loopMode ? 'true' : 'false'};\n\n`;
  bundle += moduleContents.join('\n\n');
  return bundle;
}

// ── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: node tools/bundle-demo.js <demo-name> [output.html]');
    console.error('  demo-name: e.g. "demo1" (looks for demo1.dem in PAK)');
    process.exit(1);
  }

  const demoName = args[0].replace(/\.dem$/i, '');
  const outputPath = args[1] || `${demoName}.html`;

  // Open PAK
  if (!fs.existsSync(PAK_PATH)) {
    console.error(`PAK not found: ${PAK_PATH}`);
    console.error('Set PAK_PATH in .env or place PAK0.PAK in project root');
    process.exit(1);
  }

  const fd = fs.openSync(PAK_PATH, 'r');
  const entries = readPakDirectory(fd, fs.statSync(PAK_PATH).size);
  console.log(`PAK: ${entries.length} entries`);

  // Find demo
  const demEntry = entries.find(e => e.name.toLowerCase() === `${demoName}.dem`);
  if (!demEntry) {
    console.error(`Demo not found in PAK: ${demoName}.dem`);
    console.error('Available demos:', entries.filter(e => e.name.endsWith('.dem')).map(e => e.name).join(', '));
    fs.closeSync(fd);
    process.exit(1);
  }

  const demBuf = extractEntry(fd, demEntry);
  console.log(`DEM: ${demEntry.name} (${(demBuf.length / 1024).toFixed(0)} KB)`);

  // Parse serverinfo to get map + models
  const info = parseDemServerinfo(demBuf);
  if (!info || !info.mapPath) {
    console.error('Could not extract serverinfo from demo');
    fs.closeSync(fd);
    process.exit(1);
  }
  console.log(`Map: ${info.mapPath}`);
  console.log(`Models: ${info.models.length} precached`);

  // Collect all files to embed
  const dataMap = {}; // name -> base64

  // DEM
  dataMap[demEntry.name] = demBuf.toString('base64');

  // BSP map
  const bspEntry = entries.find(e => e.name.toLowerCase() === info.mapPath.toLowerCase());
  if (!bspEntry) {
    console.error(`Map not found in PAK: ${info.mapPath}`);
    fs.closeSync(fd);
    process.exit(1);
  }
  const bspBuf = extractEntry(fd, bspEntry);
  dataMap[info.mapPath] = bspBuf.toString('base64');
  console.log(`BSP: ${info.mapPath} (${(bspBuf.length / 1024).toFixed(0)} KB)`);

  // MDL models
  let mdlCount = 0;
  let mdlBytes = 0;
  for (const modelPath of info.models) {
    if (!modelPath.toLowerCase().endsWith('.mdl')) continue;
    if (modelPath.startsWith('*')) continue; // BSP submodel reference

    const mdlEntry = entries.find(e => e.name.toLowerCase() === modelPath.toLowerCase());
    if (mdlEntry) {
      const mdlBuf = extractEntry(fd, mdlEntry);
      dataMap[modelPath] = mdlBuf.toString('base64');
      mdlCount++;
      mdlBytes += mdlBuf.length;
    } else {
      console.warn(`  MDL not found: ${modelPath}`);
    }
  }
  console.log(`MDLs: ${mdlCount} models (${(mdlBytes / 1024).toFixed(0)} KB)`);

  fs.closeSync(fd);

  // Bundle JS
  const jsBundle = bundleJS(true);

  // Build standalone HTML
  const html = buildHTML(demoName, demEntry.name, jsBundle, dataMap);
  fs.writeFileSync(outputPath, html);

  const sizeMB = (Buffer.byteLength(html) / (1024 * 1024)).toFixed(1);
  console.log(`\nOutput: ${outputPath} (${sizeMB} MB)`);
}

function buildHTML(demoName, demFileName, jsBundle, dataMap) {
  const dataJSON = JSON.stringify(dataMap);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${demoName} - Colorado Quake Demo</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: #000; overflow: hidden; }
    canvas { display: block; width: 100vw; height: 100vh; }
    #loading {
      position: fixed; inset: 0; display: flex; align-items: center;
      justify-content: center; flex-direction: column; gap: 18px;
      background: #000; z-index: 100; transition: opacity 0.4s;
    }
    #loading.done { opacity: 0; pointer-events: none; }
    #loading span { color: #888; font: 14px/1 monospace; letter-spacing: 0.08em; }
    .spinner {
      width: 28px; height: 28px; border: 3px solid #333;
      border-top-color: #aaa; border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div id="loading"><div class="spinner"></div><span>Loading...</span></div>
  <canvas id="gl-canvas"></canvas>
  <script>
  // ── Embedded data (base64) ──
  window.__BUNDLE_DATA = ${dataJSON};
  window.__DEMO_FILE = ${JSON.stringify(demFileName)};

  // Decode base64 → ArrayBuffer
  function b64toArrayBuffer(b64) {
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return buf.buffer;
  }

  // Override fetch to serve from embedded data
  const _origFetch = window.fetch;
  window.fetch = function(url, opts) {
    if (typeof url === 'string') {
      // /api/pak0/path → lookup in bundle data
      if (url.startsWith('/api/pak0/')) {
        const entryName = url.slice('/api/pak0/'.length);
        const b64 = window.__BUNDLE_DATA[entryName];
        if (b64) {
          const buf = b64toArrayBuffer(b64);
          return Promise.resolve(new Response(buf, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' }
          }));
        }
        return Promise.resolve(new Response('Not found', { status: 404 }));
      }
      // /api/maps → empty list (not needed)
      if (url === '/api/maps') {
        return Promise.resolve(new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      }
      // /api/demos → empty
      if (url === '/api/demos') {
        return Promise.resolve(new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      }
    }
    return _origFetch.apply(this, arguments);
  };
  </script>
  <script type="module">
  ${jsBundle}

  // ── Standalone player (no UI, loop mode) ──

  const { GLRenderer } = __M.gl_renderer;
  const { Camera } = __M.camera;
  const { DemPlayer } = __M.dem_player;
  const { EntityRenderer, entityModelMatrix } = __M.entity_renderer;
  const { ParticleEngine } = __M.particle_engine;
  const { TE } = __M.protocol_parser;
  const { parseBSP } = __M.bsp_parser;
  const { buildBSPMesh, buildSubmodelMesh, textureToRGBA } = __M.bsp_mesh;

  const canvas = document.getElementById('gl-canvas');
  const renderer = new GLRenderer(canvas);
  const camera = new Camera();
  const entityRenderer = new EntityRenderer(renderer.gl);
  const particles = new ParticleEngine(renderer.gl);
  const demPlayer = new DemPlayer();

  const prevTrailPos = new Map();
  const entLerp = new Map();
  let camPrev = { x:0, y:0, z:0, pitch:0, yaw:0, time:0 };
  let camCurr = { x:0, y:0, z:0, pitch:0, yaw:0, time:0 };
  let running = false;
  let lastTime = 0;

  function findSpawnPoint(entStr) {
    const re = /\\{[^}]*classname\\s+info_player_start[^}]*\\}/i;
    const m = entStr.match(re);
    if (!m) return null;
    const om = m[0].match(/origin\\s+"?\\s*(-?[\\d.]+)\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)/i);
    const am = m[0].match(/angle\\s+"?\\s*(-?[\\d.]+)/i);
    if (!om) return null;
    return [parseFloat(om[1]), parseFloat(om[2]), parseFloat(om[3]), am ? parseFloat(am[1]) : 0];
  }

  function uploadBSP(bsp) {
    const mesh = buildBSPMesh(bsp);
    const texMap = new Map();
    for (const g of mesh.groups) {
      if (!texMap.has(g.texIndex)) {
        const tex = bsp.textures[g.texIndex];
        const rgba = textureToRGBA(tex);
        if (rgba) texMap.set(g.texIndex, { width: tex.width, height: tex.height, rgba });
      }
    }
    renderer.uploadMesh(mesh, texMap);
    for (let i = 1; i < bsp.models.length; i++) {
      const smMesh = buildSubmodelMesh(bsp, i);
      if (smMesh) {
        for (const g of smMesh.groups) {
          const tex = bsp.textures[g.texIndex];
          const rgba = textureToRGBA(tex);
          if (rgba) renderer.uploadTextureIfNeeded(g.texIndex, tex.width, tex.height, rgba);
        }
        renderer.uploadSubmodel('*' + i, smMesh);
      }
    }
    const sp = findSpawnPoint(bsp.entities);
    if (sp) { camera.pos[0] = sp[0]; camera.pos[1] = sp[1]; camera.pos[2] = sp[2] + 22; if (sp[3] !== undefined) camera.yaw = sp[3]; }
  }

  function onDemoStateChange(state, frameIndex) {
    camPrev.x = camCurr.x; camPrev.y = camCurr.y; camPrev.z = camCurr.z;
    camPrev.pitch = camCurr.pitch; camPrev.yaw = camCurr.yaw; camPrev.time = camCurr.time;
    const ve = state.entities.get(state.viewEntity);
    if (ve) { camCurr.x = ve.origin[0]; camCurr.y = ve.origin[1]; camCurr.z = ve.origin[2] + 22; }
    camCurr.pitch = -state.viewAngles[0]; camCurr.yaw = state.viewAngles[1] - 90; camCurr.time = state.time;
    if (camPrev.time === 0) { camPrev.x=camCurr.x; camPrev.y=camCurr.y; camPrev.z=camCurr.z; camPrev.pitch=camCurr.pitch; camPrev.yaw=camCurr.yaw; camPrev.time=camCurr.time; }
    for (const [num, ent] of state.entities) {
      if (!ent.active) { entLerp.delete(num); continue; }
      let snap = entLerp.get(num);
      if (!snap) {
        snap = { prev: [ent.origin[0],ent.origin[1],ent.origin[2],ent.angles[0],ent.angles[1],ent.angles[2]],
                 curr: [ent.origin[0],ent.origin[1],ent.origin[2],ent.angles[0],ent.angles[1],ent.angles[2]] };
        entLerp.set(num, snap);
      } else {
        const tmp = snap.prev; snap.prev = snap.curr; snap.curr = tmp;
        snap.curr[0]=ent.origin[0]; snap.curr[1]=ent.origin[1]; snap.curr[2]=ent.origin[2];
        snap.curr[3]=ent.angles[0]; snap.curr[4]=ent.angles[1]; snap.curr[5]=ent.angles[2];
        const dx=snap.curr[0]-snap.prev[0], dy=snap.curr[1]-snap.prev[1], dz=snap.curr[2]-snap.prev[2];
        if (dx*dx+dy*dy+dz*dz > 512*512) { for(let i=0;i<6;i++) snap.prev[i]=snap.curr[i]; }
      }
    }
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    if (demPlayer.playing) {
      demPlayer.tick(dt);
      // Loop: restart when done
      if (!demPlayer.playing) {
        demPlayer.seekTo(0);
        demPlayer.play();
        prevTrailPos.clear(); entLerp.clear();
        camPrev.time = 0; camCurr.time = 0;
      }
    }

    // Camera interpolation
    const span = camCurr.time - camPrev.time;
    if (span > 0.001) {
      let t = Math.max(0, Math.min(1, (demPlayer.playbackTime - camPrev.time) / span));
      camera.pos[0] = camPrev.x + (camCurr.x - camPrev.x) * t;
      camera.pos[1] = camPrev.y + (camCurr.y - camPrev.y) * t;
      camera.pos[2] = camPrev.z + (camCurr.z - camPrev.z) * t;
      camera.pitch = camPrev.pitch + (camCurr.pitch - camPrev.pitch) * t;
      let dy = camCurr.yaw - camPrev.yaw; if (dy > 180) dy -= 360; if (dy < -180) dy += 360;
      camera.yaw = camPrev.yaw + dy * t;
    } else {
      camera.pos[0]=camCurr.x; camera.pos[1]=camCurr.y; camera.pos[2]=camCurr.z;
      camera.pitch=camCurr.pitch; camera.yaw=camCurr.yaw;
    }

    const { width, height } = renderer.resize();
    const viewProj = camera.getViewProjMatrix(width / height);
    renderer.render(viewProj);

    if (demPlayer.state && demPlayer.state.entities.size > 0) {
      const state = demPlayer.state;
      let entT = 1;
      if (demPlayer.playing) {
        const s = camCurr.time - camPrev.time;
        if (s > 0.001) entT = Math.max(0, Math.min(1, (demPlayer.playbackTime - camPrev.time) / s));
      }
      entityRenderer.render(viewProj, state.entities, state.modelPrecache, state.viewEntity, entLerp, entT);

      for (const evt of state.tempEvents) {
        const [x,y,z] = evt.pos;
        if (evt.type === TE.EXPLOSION || evt.type === TE.TAREXPLOSION || evt.type === TE.EXPLOSION2) particles.explosion(x,y,z);
        else if (evt.type === TE.WIZSPIKE) particles.wizTrail(x,y,z);
      }
      state.tempEvents.length = 0;

      if (demPlayer.playing) {
        const activeTrails = new Set();
        for (const [num, ent] of state.entities) {
          if (!ent.active || ent.modelindex <= 0) continue;
          const mp = state.modelPrecache[ent.modelindex]; if (!mp) continue;
          const isSmoke = mp.includes('rocket') || mp.includes('grenade');
          const isWiz = mp.includes('w_spike');
          if (!isSmoke && !isWiz) continue;
          activeTrails.add(num);
          const emitFn = isWiz ? particles.wizTrail.bind(particles) : particles.smokeTrail.bind(particles);
          const prev = prevTrailPos.get(num);
          if (prev) {
            const dx=ent.origin[0]-prev[0], dy=ent.origin[1]-prev[1], dz=ent.origin[2]-prev[2];
            const dist=Math.sqrt(dx*dx+dy*dy+dz*dz); const steps=Math.min(Math.ceil(dist/16),8);
            for (let s=0;s<steps;s++) { const t=(s+1)/steps; emitFn(prev[0]+dx*t,prev[1]+dy*t,prev[2]+dz*t); }
          } else { emitFn(ent.origin[0],ent.origin[1],ent.origin[2]); }
          prevTrailPos.set(num, [ent.origin[0],ent.origin[1],ent.origin[2]]);
        }
        for (const num of prevTrailPos.keys()) { if (!activeTrails.has(num)) prevTrailPos.delete(num); }
      }

      // BSP submodels
      for (const [num, ent] of state.entities) {
        if (!ent.active || ent.modelindex <= 0) continue;
        const mp = state.modelPrecache[ent.modelindex]; if (!mp || mp[0] !== '*') continue;
        let origin = ent.origin, angles = ent.angles;
        const snap = entLerp.get(num);
        if (snap && demPlayer.playing) {
          const s = camCurr.time - camPrev.time;
          const t = s > 0.001 ? Math.max(0,Math.min(1,(demPlayer.playbackTime-camPrev.time)/s)) : 1;
          const p = snap.prev, c = snap.curr;
          origin = [p[0]+(c[0]-p[0])*t, p[1]+(c[1]-p[1])*t, p[2]+(c[2]-p[2])*t];
          angles = [0,0,0];
          for (let i=0;i<3;i++) { let da=c[3+i]-p[3+i]; if(da>180)da-=360; if(da<-180)da+=360; angles[i]=p[3+i]+da*t; }
        }
        renderer.renderSubmodel(viewProj, mp, entityModelMatrix(origin, angles));
      }
    }

    // Static entities
    if (demPlayer.state && demPlayer.state.staticEntities.length > 0) {
      entityRenderer.renderStatic(viewProj, demPlayer.state.staticEntities, demPlayer.state.modelPrecache);
    }

    particles.update(dt);
    particles.render(viewProj, width, height);
  }

  // ── Init ──
  async function init() {
    renderer.resize();
    demPlayer.onMapNeeded = async (mapPath) => {
      const res = await fetch('/api/pak0/' + mapPath);
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      const bsp = parseBSP(buf);
      uploadBSP(bsp);
    };
    demPlayer.onStateChange = onDemoStateChange;

    // Load the embedded demo
    const res = await fetch('/api/pak0/' + window.__DEMO_FILE);
    if (!res.ok) { console.error('Demo not found'); return; }
    const buf = await res.arrayBuffer();
    demPlayer.load(buf);

    if (demPlayer.state.modelPrecache.length > 0) {
      await entityRenderer.preloadModels(demPlayer.state.modelPrecache);
    }

    demPlayer.play();
    lastTime = performance.now();
    requestAnimationFrame(frame);

    // Hide loading overlay
    document.getElementById('loading').classList.add('done');
    setTimeout(() => document.getElementById('loading').remove(), 500);
  }

  init();
  </script>
</body>
</html>`;
}

main();
