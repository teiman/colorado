/**
 * Quake 1 MDL file parser (browser version).
 * Adapted from modelcatalog/src/mdl-parser.js
 * Magic: "IDPO" (0x4F504449), Version: 6
 */

import { QUAKE_PALETTE } from './quake-palette.js';

const MDL_MAGIC = 0x4F504449;
const MDL_VERSION = 6;

/**
 * Parse a Quake 1 .mdl file from an ArrayBuffer.
 */
export function parseMDL(buffer) {
  const view = new DataView(buffer);
  let offset = 0;

  const readInt32  = () => { const v = view.getInt32(offset, true);   offset += 4; return v; };
  const readFloat  = () => { const v = view.getFloat32(offset, true); offset += 4; return v; };
  const readUint8  = () => { const v = view.getUint8(offset);         offset += 1; return v; };

  const ident = readInt32();
  if (ident !== MDL_MAGIC) throw new Error('Not a valid MDL file');
  const version = readInt32();
  if (version !== MDL_VERSION) throw new Error(`MDL version ${version} not supported`);

  const scale  = [readFloat(), readFloat(), readFloat()];
  const origin = [readFloat(), readFloat(), readFloat()];
  const boundingRadius = readFloat();
  const eyePosition = [readFloat(), readFloat(), readFloat()];

  const numSkins   = readInt32();
  const skinWidth  = readInt32();
  const skinHeight = readInt32();
  const numVerts   = readInt32();
  const numTris    = readInt32();
  const numFrames  = readInt32();
  const syncType   = readInt32();
  const flags      = readInt32();
  const size       = readFloat();

  const header = {
    scale, origin, boundingRadius, eyePosition,
    numSkins, skinWidth, skinHeight, numVerts, numTris, numFrames,
    syncType, flags, size,
  };

  // Skins
  const skins = [];
  for (let i = 0; i < numSkins; i++) {
    const group = readInt32();
    if (group === 0) {
      const indices = new Uint8Array(buffer, offset, skinWidth * skinHeight);
      skins.push({ indices: new Uint8Array(indices) });
      offset += skinWidth * skinHeight;
    } else {
      const numGroupSkins = readInt32();
      offset += numGroupSkins * 4; // skip intervals
      for (let j = 0; j < numGroupSkins; j++) {
        const indices = new Uint8Array(buffer, offset, skinWidth * skinHeight);
        skins.push({ indices: new Uint8Array(indices) });
        offset += skinWidth * skinHeight;
      }
    }
  }

  // Texture coordinates
  const texCoords = [];
  for (let i = 0; i < numVerts; i++) {
    texCoords.push({ onseam: readInt32(), s: readInt32(), t: readInt32() });
  }

  // Triangles
  const triangles = [];
  for (let i = 0; i < numTris; i++) {
    const facesFront = readInt32();
    triangles.push({ facesFront, vertices: [readInt32(), readInt32(), readInt32()] });
  }

  // Frames
  const frames = [];
  for (let i = 0; i < numFrames; i++) {
    const frameType = readInt32();
    if (frameType === 0) {
      frames.push(readSimpleFrame());
    } else {
      const numGroupFrames = readInt32();
      offset += 4 + 4; // bboxmin + bboxmax
      offset += numGroupFrames * 4; // intervals
      for (let j = 0; j < numGroupFrames; j++) {
        frames.push(readSimpleFrame());
      }
    }
  }

  function readSimpleFrame() {
    offset += 4; // bboxmin + normal
    offset += 4; // bboxmax + normal
    let name = '';
    let terminated = false;
    for (let c = 0; c < 16; c++) {
      const ch = readUint8();
      if (ch === 0) terminated = true;
      if (!terminated) name += String.fromCharCode(ch);
    }
    const vertices = [];
    for (let v = 0; v < numVerts; v++) {
      const cx = readUint8(), cy = readUint8(), cz = readUint8();
      readUint8(); // normal index
      vertices.push([
        cx * scale[0] + origin[0],
        cy * scale[1] + origin[1],
        cz * scale[2] + origin[2],
      ]);
    }
    return { name: name.trim(), vertices };
  }

  return { header, skins, texCoords, triangles, frames };
}

/**
 * Build GPU-ready mesh from MDL for a specific frame.
 * Returns { vertexData (Float32Array), indexData (Uint16Array), vertexCount, indexCount }
 * Vertex layout: pos(3) + uv(2) = 5 floats
 */
export function buildMDLMesh(mdl, frameIndex = 0) {
  const frame = mdl.frames[Math.min(frameIndex, mdl.frames.length - 1)];
  const { texCoords, triangles, header } = mdl;
  const { skinWidth, skinHeight } = header;

  const vertCount = triangles.length * 3;
  const vertexData = new Float32Array(vertCount * 5);
  const indexData = new Uint16Array(vertCount);

  let vi = 0;
  for (let ti = 0; ti < triangles.length; ti++) {
    const tri = triangles[ti];
    for (let j = 0; j < 3; j++) {
      const vIdx = tri.vertices[j];
      const pos = frame.vertices[vIdx];
      const tc = texCoords[vIdx];

      let s = tc.s;
      let t = tc.t;
      if (tc.onseam && !tri.facesFront) {
        s += skinWidth / 2;
      }
      const u = (s + 0.5) / skinWidth;
      const v = (t + 0.5) / skinHeight;

      const base = vi * 5;
      vertexData[base]     = pos[0];
      vertexData[base + 1] = pos[1];
      vertexData[base + 2] = pos[2];
      vertexData[base + 3] = u;
      vertexData[base + 4] = v;

      indexData[vi] = vi;
      vi++;
    }
  }

  return { vertexData, indexData, vertexCount: vertCount, indexCount: vertCount };
}

/**
 * Convert MDL skin (palette indices) to RGBA.
 */
export function skinToRGBA(skin, width, height) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < skin.indices.length; i++) {
    const c = QUAKE_PALETTE[skin.indices[i]];
    rgba[i * 4]     = c[0];
    rgba[i * 4 + 1] = c[1];
    rgba[i * 4 + 2] = c[2];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}
