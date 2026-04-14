/**
 * Lightmap atlas builder.
 * Packs per-face lightmap blocks into a single GPU texture.
 *
 * Quake lightmaps: each face has a small rectangle of light samples.
 * Size = ceil((texExtentS / 16) + 1) x ceil((texExtentT / 16) + 1)
 * Each sample is 1 byte (grayscale) per lightstyle. Style 0 is the main one.
 *
 * We pack all face lightmaps into a single ATLAS_SIZE x ATLAS_SIZE texture
 * and return atlas UVs per face.
 */

const ATLAS_SIZE = 4096;

/**
 * Compute lightmap dimensions for a face.
 */
function faceLightmapSize(bsp, faceIdx) {
  const face = bsp.faces[faceIdx];
  const ti = bsp.texinfo[face.texinfo];

  let sMin = Infinity, sMax = -Infinity;
  let tMin = Infinity, tMax = -Infinity;

  for (let e = 0; e < face.numEdges; e++) {
    const surfedge = bsp.surfedges[face.firstEdge + e];
    let vertIdx;
    if (surfedge >= 0) {
      vertIdx = bsp.edges[surfedge * 2];
    } else {
      vertIdx = bsp.edges[(-surfedge) * 2 + 1];
    }
    const vx = bsp.vertices[vertIdx * 3];
    const vy = bsp.vertices[vertIdx * 3 + 1];
    const vz = bsp.vertices[vertIdx * 3 + 2];

    const s = ti.vecs[0][0] * vx + ti.vecs[0][1] * vy + ti.vecs[0][2] * vz + ti.vecs[0][3];
    const t = ti.vecs[1][0] * vx + ti.vecs[1][1] * vy + ti.vecs[1][2] * vz + ti.vecs[1][3];

    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }

  const bmins = Math.floor(sMin / 16);
  const bmint = Math.floor(tMin / 16);
  const bmaxs = Math.ceil(sMax / 16);
  const bmaxt = Math.ceil(tMax / 16);

  const w = bmaxs - bmins + 1;
  const h = bmaxt - bmint + 1;

  return { w, h, bmins, bmint };
}

/**
 * Simple shelf-based rectangle packer.
 */
class ShelfPacker {
  constructor(size) {
    this.size = size;
    this.shelfY = 0;
    this.shelfH = 0;
    this.curX = 0;
  }

  pack(w, h) {
    // 1px padding to avoid bleeding
    const pw = w + 1;
    const ph = h + 1;

    if (this.curX + pw > this.size) {
      // New shelf
      this.shelfY += this.shelfH;
      this.shelfH = 0;
      this.curX = 0;
    }

    if (this.shelfY + ph > this.size) {
      return null; // atlas full
    }

    const x = this.curX;
    const y = this.shelfY;
    this.curX += pw;
    if (ph > this.shelfH) this.shelfH = ph;

    return { x, y };
  }
}

/**
 * Build a lightmap atlas from BSP data.
 *
 * @param {object} bsp - parsed BSP
 * @param {number[]} faceIndices - which faces to include
 * @returns {{ atlasData: Uint8Array, atlasSize: number, faceAtlasInfo: Map<number, {x,y,w,h,bmins,bmint}> }}
 */
export function buildLightmapAtlas(bsp, faceIndices) {
  const packer = new ShelfPacker(ATLAS_SIZE);
  const atlasData = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4); // RGBA
  const faceAtlasInfo = new Map();

  // Fill atlas with black
  atlasData.fill(0);
  for (let i = 3; i < atlasData.length; i += 4) {
    atlasData[i] = 255;
  }

  // Reserve pixel (0,0) as "fullbright" (127 = neutral with *2.0 overbright)
  // Used for faces without lightmap data
  atlasData[0] = 127;
  atlasData[1] = 127;
  atlasData[2] = 127;
  atlasData[3] = 255;
  // Start packing after the reserved pixel
  packer.curX = 2;

  for (const fi of faceIndices) {
    const face = bsp.faces[fi];

    if (face.lightofs < 0 || !bsp.lighting) {
      continue; // no lightmap data
    }

    const ti = bsp.texinfo[face.texinfo];
    if (ti.flags & 1) continue; // TEX_SPECIAL

    const { w, h, bmins, bmint } = faceLightmapSize(bsp, fi);
    if (w <= 0 || h <= 0 || w > 128 || h > 128) continue;

    const pos = packer.pack(w, h);
    if (!pos) continue; // atlas full

    // Copy lightmap samples into atlas
    // Only use first lightstyle (style 0)
    const numStyles = face.styles.filter(s => s !== 255).length || 1;
    const sampleSize = w * h;
    const srcOfs = face.lightofs;

    for (let ty = 0; ty < h; ty++) {
      for (let tx = 0; tx < w; tx++) {
        const srcIdx = srcOfs + ty * w + tx;
        if (srcIdx >= bsp.lighting.length) continue;

        const lum = bsp.lighting[srcIdx];
        const dstIdx = ((pos.y + ty) * ATLAS_SIZE + (pos.x + tx)) * 4;
        atlasData[dstIdx]     = lum;
        atlasData[dstIdx + 1] = lum;
        atlasData[dstIdx + 2] = lum;
        atlasData[dstIdx + 3] = 255;
      }
    }

    faceAtlasInfo.set(fi, {
      x: pos.x,
      y: pos.y,
      w,
      h,
      bmins,
      bmint,
    });
  }

  const packed = faceAtlasInfo.size;
  const skipped = faceIndices.length - packed;
  if (skipped > 0) {
    console.warn(`Lightmap atlas: ${packed} faces packed, ${skipped} skipped (atlas full or no data)`);
  } else {
    console.log(`Lightmap atlas: ${packed}/${faceIndices.length} faces packed into ${ATLAS_SIZE}x${ATLAS_SIZE}`);
  }

  return { atlasData, atlasSize: ATLAS_SIZE, faceAtlasInfo };
}
