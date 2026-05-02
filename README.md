# Colorado

A web-based Quake 1 demo (.DEM) viewer built with WebGL2. Loads BSP maps and plays back demo recordings with full entity rendering, smooth interpolation, and particle effects.

## Features

- **BSP map rendering** with lightmap atlas and texture grouping
- **MDL entity rendering** with per-frame VAO caching
- **BSP submodel rendering** for doors, platforms, lifts, and other brush entities
- **Static entities** (torches, pickups, decorations) via `svc_spawnstatic`
- **Demo playback** with play/pause, seeking, and speed control
- **Camera interpolation** between demo ticks for smooth 60fps playback
- **Entity interpolation** with teleport detection and shortest-path angle lerp
- **Particle engine** (pre-allocated pool, single draw call, zero GC):
  - Explosion bursts (orange/yellow sparks with gravity)
  - Soft smoke puffs for rockets and grenades (dark gray, floating)
  - Green glowing puffs for wizard spikes
- **Drag & drop** support for .PAK, .BSP, and .DEM files

## Requirements

- [Node.js](https://nodejs.org/) (any recent version)
- A copy of Quake 1 (the game). You need the file `PAK0.PAK` from the game folder.

## Getting started

1. **Tell the app where your Quake files are.** Open the `.env` file with any text editor and change the path to match where `PAK0.PAK` is on your computer:

   ```env
   PORT=8090
   PAK_PATH=D:\quake\ID1\PAK0.PAK
   ```

   For example, if your Quake is installed in `C:\Games\Quake`, change it to:
   ```
   PAK_PATH=C:\Games\Quake\ID1\PAK0.PAK
   ```

2. **Start the viewer.** Open a terminal in this folder and run:

   ```bash
   npm start
   ```

3. **Open your browser** at [http://localhost:8090](http://localhost:8090). You should see the map load automatically.

You can also drag and drop `.dem`, `.bsp`, or `.pak` files directly onto the viewer window.

### Controls

| Key | Action |
|-----|--------|
| WASD | Move camera |
| Mouse (click to lock) | Look around |
| Escape | Release mouse |
| Play/Pause button | Toggle demo playback |
| Slider | Seek through demo frames |

When a demo is playing, the camera follows the recorded viewpoint. Click to take manual control.

## Standalone demo bundler

You can package any demo into a single self-contained HTML file. It will play in a loop with no UI, and works offline — just open it in a browser.

```bash
npm run bundle -- demo1
```

This creates `demo1.html` (~4 MB) with the demo, map, and all models embedded. You can share this file with anyone — no server or Quake installation needed.

To specify a custom output name:
```bash
npm run bundle -- demo1 my-replay.html
```

## Architecture

```
index.html              UI shell (toolbar, canvas, drop overlay)
server.js               Node.js server (static files + PAK entry extraction)
src/
  main.js               Entry point, render loop, demo/entity integration
  gl-renderer.js        WebGL2 BSP renderer (world + submodels)
  entity-renderer.js    MDL model loader and per-entity renderer
  particle-engine.js    GPU particle system (instanced quads, additive blending)
  protocol-parser.js    Quake network protocol decoder (svc_* messages)
  dem-player.js         Demo frame sequencer and playback clock
  dem-parser.js         Low-level DEM file parser
  bsp-parser.js         BSP file format parser (all lumps)
  bsp-mesh.js           BSP face triangulation and lightmap UV computation
  lightmap-atlas.js     Lightmap atlas builder
  mdl-parser.js         MDL model format parser
  pak-reader.js         PAK archive reader
  camera.js             FPS camera (WASD + mouse look)
  quake-palette.js      Quake 256-color palette
tools/
  bundle-demo.js        Standalone HTML bundler for demos
```

## Rendering pipeline

1. **BSP world** -- VAO per texture group, diffuse * lightmap * 2.0 overbright
2. **BSP submodels** -- same shader with per-entity model matrix
3. **MDL entities** -- separate shader, interpolated positions/angles
4. **Static entities** -- MDL models at fixed positions
5. **Particles** -- single draw call, additive blending, depth-read only

## Protocol support

Parses Quake protocol 15 (standard). Handles entity updates with delta compression, temp entities (explosions, wizard spikes), static entities, and client data.
