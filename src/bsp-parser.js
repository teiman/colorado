/**
 * Full Quake 1 BSP parser (version 29).
 * Reference: carviary/src_cpp/headers/bspfile.h + gl_model.cpp
 *
 * Parses all geometry lumps needed for rendering:
 * vertices, edges, surfedges, faces, texinfo, planes, textures, lightmaps.
 */

const BSP_VERSION = 29;
const HEADER_LUMPS = 15;

// Lump indices
const LUMP = {
  ENTITIES:     0,
  PLANES:       1,
  TEXTURES:     2,
  VERTEXES:     3,
  VISIBILITY:   4,
  NODES:        5,
  TEXINFO:      6,
  FACES:        7,
  LIGHTING:     8,
  CLIPNODES:    9,
  LEAFS:       10,
  MARKSURFACES: 11,
  EDGES:       12,
  SURFEDGES:   13,
  MODELS:      14,
};

function readLump(view, buffer, lumpIndex) {
  const base = 4 + lumpIndex * 8;
  const offset = view.getInt32(base, true);
  const length = view.getInt32(base + 4, true);
  return { offset, length, data: new DataView(buffer, offset, length) };
}

function readString(bytes, offset, maxLen) {
  let s = '';
  for (let i = 0; i < maxLen; i++) {
    const ch = bytes[offset + i];
    if (ch === 0) break;
    s += String.fromCharCode(ch);
  }
  return s;
}

function parseVertices(lump) {
  const count = (lump.length / 12) | 0;
  const verts = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    verts[i * 3]     = lump.data.getFloat32(i * 12, true);
    verts[i * 3 + 1] = lump.data.getFloat32(i * 12 + 4, true);
    verts[i * 3 + 2] = lump.data.getFloat32(i * 12 + 8, true);
  }
  return verts;
}

function parseEdges(lump) {
  const count = (lump.length / 4) | 0;
  const edges = new Uint16Array(count * 2);
  for (let i = 0; i < count; i++) {
    edges[i * 2]     = lump.data.getUint16(i * 4, true);
    edges[i * 2 + 1] = lump.data.getUint16(i * 4 + 2, true);
  }
  return edges;
}

function parseSurfedges(lump) {
  const count = (lump.length / 4) | 0;
  const surfedges = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    surfedges[i] = lump.data.getInt32(i * 4, true);
  }
  return surfedges;
}

function parsePlanes(lump) {
  const count = (lump.length / 20) | 0;
  const planes = [];
  for (let i = 0; i < count; i++) {
    const base = i * 20;
    planes.push({
      normal: [
        lump.data.getFloat32(base, true),
        lump.data.getFloat32(base + 4, true),
        lump.data.getFloat32(base + 8, true),
      ],
      dist: lump.data.getFloat32(base + 12, true),
      type: lump.data.getInt32(base + 16, true),
    });
  }
  return planes;
}

function parseTexinfo(lump) {
  // 40 bytes each: float vecs[2][4] + int miptex + int flags
  const count = (lump.length / 40) | 0;
  const infos = [];
  for (let i = 0; i < count; i++) {
    const base = i * 40;
    const vecs = [new Float32Array(4), new Float32Array(4)];
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 4; c++) {
        vecs[r][c] = lump.data.getFloat32(base + (r * 4 + c) * 4, true);
      }
    }
    infos.push({
      vecs,
      miptex: lump.data.getInt32(base + 32, true),
      flags: lump.data.getInt32(base + 36, true),
    });
  }
  return infos;
}

function parseFaces(lump) {
  // 20 bytes each (dface_t)
  const count = (lump.length / 20) | 0;
  const faces = [];
  for (let i = 0; i < count; i++) {
    const base = i * 20;
    faces.push({
      planeNum:  lump.data.getInt16(base, true),
      side:      lump.data.getInt16(base + 2, true),
      firstEdge: lump.data.getInt32(base + 4, true),
      numEdges:  lump.data.getInt16(base + 8, true),
      texinfo:   lump.data.getInt16(base + 10, true),
      styles: [
        lump.data.getUint8(base + 12),
        lump.data.getUint8(base + 13),
        lump.data.getUint8(base + 14),
        lump.data.getUint8(base + 15),
      ],
      lightofs: lump.data.getInt32(base + 16, true),
    });
  }
  return faces;
}

function parseTextures(buffer, lump) {
  if (lump.length < 4) return [];
  const numMiptex = lump.data.getInt32(0, true);
  if (numMiptex <= 0 || numMiptex > 4096) return [];

  const bytes = new Uint8Array(buffer, lump.offset, lump.length);
  const textures = [];

  for (let i = 0; i < numMiptex; i++) {
    const dataOffset = lump.data.getInt32(4 + i * 4, true);
    if (dataOffset < 0 || dataOffset + 40 > lump.length) {
      textures.push(null); // external WAD reference
      continue;
    }

    const name = readString(bytes, dataOffset, 16);
    const width  = lump.data.getUint32(dataOffset + 16, true);
    const height = lump.data.getUint32(dataOffset + 20, true);

    // Read mip level 0 pixel data (palette indices)
    const mipOfs = lump.data.getUint32(dataOffset + 24, true);
    let pixels = null;
    if (mipOfs > 0 && dataOffset + mipOfs + width * height <= lump.length) {
      pixels = new Uint8Array(buffer, lump.offset + dataOffset + mipOfs, width * height);
    }

    textures.push({ name, width, height, pixels });
  }
  return textures;
}

function parseNodes(lump) {
  // 24 bytes each (dnode_t)
  const count = (lump.length / 24) | 0;
  const nodes = [];
  for (let i = 0; i < count; i++) {
    const base = i * 24;
    nodes.push({
      planeNum: lump.data.getInt32(base, true),
      children: [
        lump.data.getInt16(base + 4, true),
        lump.data.getInt16(base + 6, true),
      ],
      mins: [
        lump.data.getInt16(base + 8, true),
        lump.data.getInt16(base + 10, true),
        lump.data.getInt16(base + 12, true),
      ],
      maxs: [
        lump.data.getInt16(base + 14, true),
        lump.data.getInt16(base + 16, true),
        lump.data.getInt16(base + 18, true),
      ],
      firstFace: lump.data.getUint16(base + 20, true),
      numFaces:  lump.data.getUint16(base + 22, true),
    });
  }
  return nodes;
}

function parseLeafs(lump) {
  // 28 bytes each (dleaf_t)
  const count = (lump.length / 28) | 0;
  const leafs = [];
  for (let i = 0; i < count; i++) {
    const base = i * 28;
    leafs.push({
      contents: lump.data.getInt32(base, true),
      visofs:   lump.data.getInt32(base + 4, true),
      mins: [
        lump.data.getInt16(base + 8, true),
        lump.data.getInt16(base + 10, true),
        lump.data.getInt16(base + 12, true),
      ],
      maxs: [
        lump.data.getInt16(base + 14, true),
        lump.data.getInt16(base + 16, true),
        lump.data.getInt16(base + 18, true),
      ],
      firstMarkSurface: lump.data.getUint16(base + 20, true),
      numMarkSurfaces:  lump.data.getUint16(base + 22, true),
    });
  }
  return leafs;
}

function parseMarksurfaces(lump) {
  const count = (lump.length / 2) | 0;
  const marks = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    marks[i] = lump.data.getUint16(i * 2, true);
  }
  return marks;
}

function parseModels(lump) {
  // 64 bytes each (dmodel_t)
  const count = (lump.length / 64) | 0;
  const models = [];
  for (let i = 0; i < count; i++) {
    const base = i * 64;
    models.push({
      mins: [
        lump.data.getFloat32(base, true),
        lump.data.getFloat32(base + 4, true),
        lump.data.getFloat32(base + 8, true),
      ],
      maxs: [
        lump.data.getFloat32(base + 12, true),
        lump.data.getFloat32(base + 16, true),
        lump.data.getFloat32(base + 20, true),
      ],
      origin: [
        lump.data.getFloat32(base + 24, true),
        lump.data.getFloat32(base + 28, true),
        lump.data.getFloat32(base + 32, true),
      ],
      headnode: [
        lump.data.getInt32(base + 36, true),
        lump.data.getInt32(base + 40, true),
        lump.data.getInt32(base + 44, true),
        lump.data.getInt32(base + 48, true),
      ],
      visleafs:  lump.data.getInt32(base + 52, true),
      firstFace: lump.data.getInt32(base + 56, true),
      numFaces:  lump.data.getInt32(base + 60, true),
    });
  }
  return models;
}

function parseEntities(lump) {
  const bytes = new Uint8Array(lump.data.buffer, lump.data.byteOffset, lump.length);
  let text = '';
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) break;
    text += String.fromCharCode(bytes[i]);
  }
  return text;
}

/**
 * Parse a complete Quake 1 BSP file.
 * @param {ArrayBuffer} buffer
 * @returns {object} BSP data with all lumps parsed
 */
export function parseBSP(buffer) {
  if (buffer.byteLength < 4 + HEADER_LUMPS * 8) {
    throw new Error('BSP: fichero demasiado pequeño');
  }

  const view = new DataView(buffer);
  const version = view.getInt32(0, true);
  if (version !== BSP_VERSION) {
    throw new Error(`BSP: version ${version} no soportada (esperada ${BSP_VERSION})`);
  }

  const lumps = {};
  for (const [name, idx] of Object.entries(LUMP)) {
    lumps[name] = readLump(view, buffer, idx);
  }

  const vertices    = parseVertices(lumps.VERTEXES);
  const edges       = parseEdges(lumps.EDGES);
  const surfedges   = parseSurfedges(lumps.SURFEDGES);
  const planes      = parsePlanes(lumps.PLANES);
  const texinfo     = parseTexinfo(lumps.TEXINFO);
  const faces       = parseFaces(lumps.FACES);
  const textures    = parseTextures(buffer, lumps.TEXTURES);
  const nodes       = parseNodes(lumps.NODES);
  const leafs       = parseLeafs(lumps.LEAFS);
  const marksurfaces = parseMarksurfaces(lumps.MARKSURFACES);
  const models      = parseModels(lumps.MODELS);
  const entities    = parseEntities(lumps.ENTITIES);

  // Raw lighting data (RGB or grayscale)
  const lighting = lumps.LIGHTING.length > 0
    ? new Uint8Array(buffer, lumps.LIGHTING.offset, lumps.LIGHTING.length)
    : null;

  // Raw visibility data
  const visibility = lumps.VISIBILITY.length > 0
    ? new Uint8Array(buffer, lumps.VISIBILITY.offset, lumps.VISIBILITY.length)
    : null;

  return {
    vertices,
    edges,
    surfedges,
    planes,
    texinfo,
    faces,
    textures,
    nodes,
    leafs,
    marksurfaces,
    models,
    entities,
    lighting,
    visibility,
  };
}
