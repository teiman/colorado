/**
 * Build GPU-ready mesh data from parsed BSP.
 * Converts BSP faces into triangle arrays suitable for WebGL.
 *
 * Output: interleaved vertex buffer with:
 *   position (3 floats) + texcoord (2 floats) + lightmap_uv (2 floats) = 7 floats per vertex
 *
 * Faces are fan-triangulated from their edge loops.
 */

import { QUAKE_PALETTE } from './quake-palette.js';
import { buildLightmapAtlas } from './lightmap-atlas.js';

/**
 * For each face, reconstruct the vertex loop from edges/surfedges.
 */
function getFaceVertices(bsp, face) {
  const verts = [];
  for (let e = 0; e < face.numEdges; e++) {
    const surfedge = bsp.surfedges[face.firstEdge + e];
    let vertIdx;
    if (surfedge >= 0) {
      vertIdx = bsp.edges[surfedge * 2];
    } else {
      vertIdx = bsp.edges[(-surfedge) * 2 + 1];
    }
    verts.push([
      bsp.vertices[vertIdx * 3],
      bsp.vertices[vertIdx * 3 + 1],
      bsp.vertices[vertIdx * 3 + 2],
    ]);
  }
  return verts;
}

/**
 * Compute texture coordinates for a vertex given texinfo.
 */
function texCoord(pos, ti, texW, texH) {
  const s = (ti.vecs[0][0] * pos[0] + ti.vecs[0][1] * pos[1] + ti.vecs[0][2] * pos[2] + ti.vecs[0][3]) / texW;
  const t = (ti.vecs[1][0] * pos[0] + ti.vecs[1][1] * pos[1] + ti.vecs[1][2] * pos[2] + ti.vecs[1][3]) / texH;
  return [s, t];
}

/**
 * Build renderable mesh from BSP data.
 * Groups faces by texture for efficient batched drawing.
 * Builds a lightmap atlas and computes atlas UVs.
 *
 * Returns { groups, totalTriangles, lightmapAtlas }
 */
export function buildBSPMesh(bsp) {
  const facesByTex = new Map();

  const worldModel = bsp.models[0];
  const firstFace = worldModel.firstFace;
  const numFaces = worldModel.numFaces;

  // Collect all face indices for atlas building
  const allFaceIndices = [];

  for (let fi = firstFace; fi < firstFace + numFaces; fi++) {
    const face = bsp.faces[fi];
    if (face.numEdges < 3) continue;

    const ti = bsp.texinfo[face.texinfo];
    if (ti.flags & 1) continue; // TEX_SPECIAL

    const tex = bsp.textures[ti.miptex];
    if (!tex) continue;

    const texKey = ti.miptex;
    if (!facesByTex.has(texKey)) {
      facesByTex.set(texKey, []);
    }
    facesByTex.get(texKey).push(fi);
    allFaceIndices.push(fi);
  }

  // Build lightmap atlas
  const lightmapAtlas = buildLightmapAtlas(bsp, allFaceIndices);
  const atlasSize = lightmapAtlas.atlasSize;

  const groups = [];
  let totalTriangles = 0;

  for (const [texIndex, faceIndices] of facesByTex) {
    const tex = bsp.textures[texIndex];
    const texW = tex ? tex.width : 64;
    const texH = tex ? tex.height : 64;

    const positions = [];
    const uvs = [];
    const indices = [];
    let vertCount = 0;

    for (const fi of faceIndices) {
      const face = bsp.faces[fi];
      const ti = bsp.texinfo[face.texinfo];
      const verts = getFaceVertices(bsp, face);
      const baseVert = vertCount;

      // Get atlas info for this face's lightmap
      const atlasInfo = lightmapAtlas.faceAtlasInfo.get(fi);

      // Compute raw S/T for lightmap UV mapping
      const rawST = [];
      let sMin = Infinity, tMin = Infinity;
      let sMax = -Infinity, tMax = -Infinity;
      for (const v of verts) {
        const s = ti.vecs[0][0] * v[0] + ti.vecs[0][1] * v[1] + ti.vecs[0][2] * v[2] + ti.vecs[0][3];
        const t = ti.vecs[1][0] * v[0] + ti.vecs[1][1] * v[1] + ti.vecs[1][2] * v[2] + ti.vecs[1][3];
        rawST.push([s, t]);
        if (s < sMin) sMin = s;
        if (s > sMax) sMax = s;
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }

      for (let vi = 0; vi < verts.length; vi++) {
        const v = verts[vi];
        const [s, t] = texCoord(v, ti, texW, texH);

        // Default: point to reserved fullbright pixel at (0,0)
        let lmU = 0.5 / atlasSize, lmV = 0.5 / atlasSize;

        if (atlasInfo) {
          // Map vertex to atlas UV
          // rawST is in texel space; lightmap covers bmins..bmins+w in 16-texel blocks
          const localU = (rawST[vi][0] / 16 - atlasInfo.bmins) / atlasInfo.w;
          const localV = (rawST[vi][1] / 16 - atlasInfo.bmint) / atlasInfo.h;

          // Convert to atlas coordinates (center of texels, with 0.5 offset)
          lmU = (atlasInfo.x + localU * atlasInfo.w + 0.5) / atlasSize;
          lmV = (atlasInfo.y + localV * atlasInfo.h + 0.5) / atlasSize;
        }

        positions.push(v[0], v[1], v[2]);
        uvs.push(s, t, lmU, lmV);
        vertCount++;
      }

      for (let i = 1; i < verts.length - 1; i++) {
        indices.push(baseVert, baseVert + i, baseVert + i + 1);
      }
    }

    const stride = 7;
    const vertexData = new Float32Array(vertCount * stride);
    for (let i = 0; i < vertCount; i++) {
      vertexData[i * stride]     = positions[i * 3];
      vertexData[i * stride + 1] = positions[i * 3 + 1];
      vertexData[i * stride + 2] = positions[i * 3 + 2];
      vertexData[i * stride + 3] = uvs[i * 4];
      vertexData[i * stride + 4] = uvs[i * 4 + 1];
      vertexData[i * stride + 5] = uvs[i * 4 + 2];
      vertexData[i * stride + 6] = uvs[i * 4 + 3];
    }

    const indexData = new Uint32Array(indices);
    totalTriangles += (indices.length / 3) | 0;

    groups.push({
      texIndex,
      texName: tex ? tex.name : '?',
      vertexData,
      indexData,
      vertexCount: vertCount,
      indexCount: indices.length,
    });
  }

  return { groups, totalTriangles, lightmapAtlas };
}

/**
 * Build mesh for a BSP submodel (doors, platforms, etc.).
 * Same pipeline as world mesh but for a specific model index.
 * Submodels get their own lightmap atlas.
 */
export function buildSubmodelMesh(bsp, modelIndex) {
  const model = bsp.models[modelIndex];
  if (!model) return null;

  const facesByTex = new Map();
  const firstFace = model.firstFace;
  const numFaces = model.numFaces;
  const allFaceIndices = [];

  for (let fi = firstFace; fi < firstFace + numFaces; fi++) {
    const face = bsp.faces[fi];
    if (face.numEdges < 3) continue;

    const ti = bsp.texinfo[face.texinfo];
    if (ti.flags & 1) continue;

    const tex = bsp.textures[ti.miptex];
    if (!tex) continue;

    const texKey = ti.miptex;
    if (!facesByTex.has(texKey)) facesByTex.set(texKey, []);
    facesByTex.get(texKey).push(fi);
    allFaceIndices.push(fi);
  }

  if (allFaceIndices.length === 0) return null;

  const lightmapAtlas = buildLightmapAtlas(bsp, allFaceIndices);
  const atlasSize = lightmapAtlas.atlasSize;

  const groups = [];
  let totalTriangles = 0;

  for (const [texIndex, faceIndices] of facesByTex) {
    const tex = bsp.textures[texIndex];
    const texW = tex ? tex.width : 64;
    const texH = tex ? tex.height : 64;

    const positions = [];
    const uvs = [];
    const indices = [];
    let vertCount = 0;

    for (const fi of faceIndices) {
      const face = bsp.faces[fi];
      const ti = bsp.texinfo[face.texinfo];
      const verts = getFaceVertices(bsp, face);
      const baseVert = vertCount;

      const atlasInfo = lightmapAtlas.faceAtlasInfo.get(fi);

      const rawST = [];
      for (const v of verts) {
        const s = ti.vecs[0][0] * v[0] + ti.vecs[0][1] * v[1] + ti.vecs[0][2] * v[2] + ti.vecs[0][3];
        const t = ti.vecs[1][0] * v[0] + ti.vecs[1][1] * v[1] + ti.vecs[1][2] * v[2] + ti.vecs[1][3];
        rawST.push([s, t]);
      }

      for (let vi = 0; vi < verts.length; vi++) {
        const v = verts[vi];
        const [s, t] = texCoord(v, ti, texW, texH);

        let lmU = 0.5 / atlasSize, lmV = 0.5 / atlasSize;
        if (atlasInfo) {
          const localU = (rawST[vi][0] / 16 - atlasInfo.bmins) / atlasInfo.w;
          const localV = (rawST[vi][1] / 16 - atlasInfo.bmint) / atlasInfo.h;
          lmU = (atlasInfo.x + localU * atlasInfo.w + 0.5) / atlasSize;
          lmV = (atlasInfo.y + localV * atlasInfo.h + 0.5) / atlasSize;
        }

        positions.push(v[0], v[1], v[2]);
        uvs.push(s, t, lmU, lmV);
        vertCount++;
      }

      for (let i = 1; i < verts.length - 1; i++) {
        indices.push(baseVert, baseVert + i, baseVert + i + 1);
      }
    }

    const stride = 7;
    const vertexData = new Float32Array(vertCount * stride);
    for (let i = 0; i < vertCount; i++) {
      vertexData[i * stride]     = positions[i * 3];
      vertexData[i * stride + 1] = positions[i * 3 + 1];
      vertexData[i * stride + 2] = positions[i * 3 + 2];
      vertexData[i * stride + 3] = uvs[i * 4];
      vertexData[i * stride + 4] = uvs[i * 4 + 1];
      vertexData[i * stride + 5] = uvs[i * 4 + 2];
      vertexData[i * stride + 6] = uvs[i * 4 + 3];
    }

    const indexData = new Uint32Array(indices);
    totalTriangles += (indices.length / 3) | 0;

    groups.push({ texIndex, vertexData, indexData, vertexCount: vertCount, indexCount: indices.length });
  }

  return { groups, totalTriangles, lightmapAtlas };
}

/**
 * Convert palette-indexed texture pixels to RGBA for GPU upload.
 */
export function textureToRGBA(tex) {
  if (!tex || !tex.pixels) return null;
  const rgba = new Uint8Array(tex.width * tex.height * 4);
  for (let i = 0; i < tex.pixels.length; i++) {
    const color = QUAKE_PALETTE[tex.pixels[i]];
    rgba[i * 4]     = color[0];
    rgba[i * 4 + 1] = color[1];
    rgba[i * 4 + 2] = color[2];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}
