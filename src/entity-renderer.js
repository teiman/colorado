/**
 * Entity renderer - loads MDL models and draws them at entity positions.
 * Uses the same shader as the BSP renderer but with per-entity model matrix.
 */

import { parseMDL, buildMDLMesh, skinToRGBA } from './mdl-parser.js';

const DEG2RAD = Math.PI / 180;

// Vertex shader with model matrix for entity transforms
const VERT_SRC = `#version 300 es
precision highp float;

uniform mat4 u_viewProj;
uniform mat4 u_model;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_texCoord;

out vec2 v_texCoord;

void main() {
  v_texCoord = a_texCoord;
  gl_Position = u_viewProj * u_model * vec4(a_position, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;

uniform sampler2D u_texture;

in vec2 v_texCoord;
out vec4 fragColor;

void main() {
  fragColor = texture(u_texture, v_texCoord);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('Shader compile error: ' + log);
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error('Program link error: ' + gl.getProgramInfoLog(prog));
  }
  return prog;
}

/**
 * Cached GPU model: VAO, texture, frame data.
 */
class GPUModel {
  constructor(gl, mdl) {
    this.gl = gl;
    this.mdl = mdl;
    this.frameVAOs = new Map(); // frameIndex -> { vao, vbo, indexCount }
    this.texture = null;

    this._uploadTexture();
  }

  _uploadTexture() {
    const gl = this.gl;
    const { skins, header } = this.mdl;
    if (skins.length === 0) return;

    const rgba = skinToRGBA(skins[0], header.skinWidth, header.skinHeight);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, header.skinWidth, header.skinHeight, 0,
                  gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  getFrame(frameIndex) {
    if (this.frameVAOs.has(frameIndex)) return this.frameVAOs.get(frameIndex);

    const gl = this.gl;
    const mesh = buildMDLMesh(this.mdl, frameIndex);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertexData, gl.STATIC_DRAW);

    const STRIDE = 5 * 4; // pos(3) + uv(2)
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 12);

    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indexData, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    const entry = { vao, vbo, ibo, indexCount: mesh.indexCount };
    this.frameVAOs.set(frameIndex, entry);
    return entry;
  }

  dispose() {
    const gl = this.gl;
    for (const f of this.frameVAOs.values()) {
      gl.deleteVertexArray(f.vao);
      gl.deleteBuffer(f.vbo);
      gl.deleteBuffer(f.ibo);
    }
    if (this.texture) gl.deleteTexture(this.texture);
    this.frameVAOs.clear();
  }
}

export class EntityRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = createProgram(gl, VERT_SRC, FRAG_SRC);
    this.uViewProj = gl.getUniformLocation(this.program, 'u_viewProj');
    this.uModel = gl.getUniformLocation(this.program, 'u_model');
    this.uTexture = gl.getUniformLocation(this.program, 'u_texture');

    this.models = new Map();     // modelPath -> GPUModel
    this.loadingSet = new Set(); // paths currently being fetched
    this.fallbackTex = this._createFallback();
  }

  _createFallback() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                  new Uint8Array([255, 0, 255, 255]));
    return tex;
  }

  /**
   * Ensure a model is loaded (async). Returns immediately if already cached.
   */
  async loadModel(modelPath) {
    if (this.models.has(modelPath) || this.loadingSet.has(modelPath)) return;
    // Only load .mdl files
    if (!modelPath.toLowerCase().endsWith('.mdl')) return;

    this.loadingSet.add(modelPath);
    try {
      const res = await fetch(`/api/pak0/${modelPath}`);
      if (!res.ok) return;
      const buffer = await res.arrayBuffer();
      const mdl = parseMDL(buffer);
      this.models.set(modelPath, new GPUModel(this.gl, mdl));
    } catch (e) {
      console.warn(`Failed to load model ${modelPath}:`, e);
    } finally {
      this.loadingSet.delete(modelPath);
    }
  }

  /**
   * Preload all models from the precache list.
   */
  async preloadModels(modelPrecache) {
    const promises = [];
    for (const path of modelPrecache) {
      if (path && path.endsWith('.mdl')) {
        promises.push(this.loadModel(path));
      }
    }
    await Promise.all(promises);
  }

  /**
   * Render all active entities.
   * @param {Float32Array} viewProjMatrix
   * @param {Map} entities - from DemoState
   * @param {string[]} modelPrecache - model index -> path
   * @param {number} viewEntity - entity num to skip (first person)
   * @param {Map} [lerpData] - num -> { prev: [x,y,z,a0,a1,a2], curr: [...] }
   * @param {number} [lerpT] - interpolation factor 0..1
   */
  render(viewProjMatrix, entities, modelPrecache, viewEntity = 0, lerpData = null, lerpT = 0) {
    const gl = this.gl;

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, viewProjMatrix);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTexture, 0);

    // Disable face culling for MDL (different winding than BSP)
    gl.disable(gl.CULL_FACE);

    for (const [num, ent] of entities) {
      if (!ent.active || ent.modelindex <= 0 || num === viewEntity) continue;

      const modelPath = modelPrecache[ent.modelindex];
      if (!modelPath || !modelPath.endsWith('.mdl')) continue;

      const gpuModel = this.models.get(modelPath);
      if (!gpuModel) continue;

      // Interpolate origin/angles if lerp data available
      let origin = ent.origin;
      let angles = ent.angles;
      if (lerpData) {
        const snap = lerpData.get(num);
        if (snap) {
          const p = snap.prev, c = snap.curr, t = lerpT;
          origin = [
            p[0] + (c[0] - p[0]) * t,
            p[1] + (c[1] - p[1]) * t,
            p[2] + (c[2] - p[2]) * t,
          ];
          // Shortest-path angle interpolation
          const a = new Array(3);
          for (let i = 0; i < 3; i++) {
            let da = c[3 + i] - p[3 + i];
            if (da > 180) da -= 360;
            if (da < -180) da += 360;
            a[i] = p[3 + i] + da * t;
          }
          angles = a;
        }
      }

      const frameData = gpuModel.getFrame(ent.frame);
      const modelMatrix = entityModelMatrix(origin, angles);

      gl.uniformMatrix4fv(this.uModel, false, modelMatrix);
      gl.bindTexture(gl.TEXTURE_2D, gpuModel.texture || this.fallbackTex);
      gl.bindVertexArray(frameData.vao);
      gl.drawElements(gl.TRIANGLES, frameData.indexCount, gl.UNSIGNED_SHORT, 0);
    }

    gl.bindVertexArray(null);
    // Re-enable for BSP
    gl.enable(gl.CULL_FACE);
  }

  /**
   * Render static entities (from svc_spawnstatic). Always visible, no interpolation.
   */
  renderStatic(viewProjMatrix, staticEntities, modelPrecache) {
    if (staticEntities.length === 0) return;
    const gl = this.gl;

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, viewProjMatrix);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTexture, 0);
    gl.disable(gl.CULL_FACE);

    for (const ent of staticEntities) {
      if (ent.modelindex <= 0) continue;
      const modelPath = modelPrecache[ent.modelindex];
      if (!modelPath || !modelPath.endsWith('.mdl')) continue;

      const gpuModel = this.models.get(modelPath);
      if (!gpuModel) continue;

      const frameData = gpuModel.getFrame(ent.frame);
      const modelMatrix = entityModelMatrix(ent.origin, ent.angles);

      gl.uniformMatrix4fv(this.uModel, false, modelMatrix);
      gl.bindTexture(gl.TEXTURE_2D, gpuModel.texture || this.fallbackTex);
      gl.bindVertexArray(frameData.vao);
      gl.drawElements(gl.TRIANGLES, frameData.indexCount, gl.UNSIGNED_SHORT, 0);
    }

    gl.bindVertexArray(null);
    gl.enable(gl.CULL_FACE);
  }

  dispose() {
    for (const m of this.models.values()) m.dispose();
    this.models.clear();
  }
}

/**
 * Build a 4x4 model matrix from entity origin and angles.
 * Replicates R_RotateForEntity from gl_rmain.cpp:
 *   glTranslatef(origin)
 *   glRotatef(yaw,    0, 0, 1)  -- around Z
 *   glRotatef(-pitch, 0, 1, 0)  -- around Y (negated)
 *   glRotatef(roll,   1, 0, 0)  -- around X
 */
export function entityModelMatrix(origin, angles) {
  const yaw   =  angles[1] * DEG2RAD;
  const pitch = -angles[0] * DEG2RAD; // negated like Quake
  const roll  =  angles[2] * DEG2RAD;

  const cy = Math.cos(yaw),   sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll),  sr = Math.sin(roll);

  // Combined: RotZ(yaw) * RotY(pitch) * RotX(roll)
  // Column-major for WebGL
  const m00 = cy * cp;
  const m01 = sy * cp;
  const m02 = -sp;

  const m10 = cy * sp * sr - sy * cr;
  const m11 = sy * sp * sr + cy * cr;
  const m12 = cp * sr;

  const m20 = cy * sp * cr + sy * sr;
  const m21 = sy * sp * cr - cy * sr;
  const m22 = cp * cr;

  return new Float32Array([
    m00, m01, m02, 0,
    m10, m11, m12, 0,
    m20, m21, m22, 0,
    origin[0], origin[1], origin[2], 1,
  ]);
}
