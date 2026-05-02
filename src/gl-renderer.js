/**
 * High-performance WebGL2 renderer for BSP maps.
 * Pipeline:
 *  - VAO per texture group (interleaved VBO + IBO)
 *  - Diffuse texture (TEXTURE0) + lightmap atlas (TEXTURE1)
 *  - Shader multiplies diffuse * lightmap * 2.0 (overbright)
 *  - Depth test, back-face culling
 */

const VERT_SRC = `#version 300 es
precision highp float;

uniform mat4 u_viewProj;
uniform mat4 u_model;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_texCoord;
layout(location = 2) in vec2 a_lmCoord;

out vec2 v_texCoord;
out vec2 v_lmCoord;

void main() {
  v_texCoord = a_texCoord;
  v_lmCoord = a_lmCoord;
  gl_Position = u_viewProj * u_model * vec4(a_position, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;

uniform sampler2D u_texture;
uniform sampler2D u_lightmap;
uniform float u_lightmapEnabled;

in vec2 v_texCoord;
in vec2 v_lmCoord;

out vec4 fragColor;

void main() {
  vec4 texColor = texture(u_texture, v_texCoord);
  if (u_lightmapEnabled > 0.5) {
    vec4 lmColor = texture(u_lightmap, v_lmCoord);
    fragColor = vec4(texColor.rgb * lmColor.rgb * 2.0, 1.0);
  } else {
    fragColor = texColor;
  }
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
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error('Program link error: ' + log);
  }
  return prog;
}

function uploadTexture(gl, width, height, rgba, { repeat = true, smooth = false } = {}) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  gl.generateMipmap(gl.TEXTURE_2D);
  if (smooth) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  } else {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  return tex;
}

function createFallbackTexture(gl) {
  return uploadTexture(gl, 1, 1, new Uint8Array([128, 128, 128, 255]));
}

const IDENTITY_MAT4 = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);

export class GLRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
    });

    if (!this.gl) throw new Error('WebGL2 not available');

    this.program = null;
    this.uViewProj = null;
    this.uModel = null;
    this.uTexture = null;
    this.uLightmap = null;
    this.uLightmapEnabled = null;
    this.lightmapEnabled = true;
    this.drawGroups = [];
    this.gpuTextures = new Map();
    this.lightmapTex = null;
    this.fallbackTex = null;
    this.totalTriangles = 0;
    this.submodels = new Map(); // "*N" -> { groups: [{vao, ibo, indexCount, texIndex}] }

    this._init();
  }

  _init() {
    const gl = this.gl;

    this.program = createProgram(gl, VERT_SRC, FRAG_SRC);
    this.uViewProj = gl.getUniformLocation(this.program, 'u_viewProj');
    this.uModel = gl.getUniformLocation(this.program, 'u_model');
    this.uTexture = gl.getUniformLocation(this.program, 'u_texture');
    this.uLightmap = gl.getUniformLocation(this.program, 'u_lightmap');
    this.uLightmapEnabled = gl.getUniformLocation(this.program, 'u_lightmapEnabled');

    this.fallbackTex = createFallbackTexture(gl);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    gl.clearColor(0.05, 0.05, 0.08, 1.0);
  }

  /**
   * Upload BSP mesh data to GPU.
   * @param {object} mesh - from buildBSPMesh()
   * @param {Map<number, {width, height, rgba}>} textures
   */
  uploadMesh(mesh, textures) {
    const gl = this.gl;

    this.dispose();
    this.totalTriangles = mesh.totalTriangles;

    // Upload diffuse textures
    for (const [idx, tex] of textures) {
      if (tex && tex.rgba) {
        this.gpuTextures.set(idx, uploadTexture(gl, tex.width, tex.height, tex.rgba, true));
      }
    }

    // Upload lightmap atlas
    if (mesh.lightmapAtlas) {
      const lm = mesh.lightmapAtlas;
      this.lightmapTex = uploadTexture(gl, lm.atlasSize, lm.atlasSize, lm.atlasData, { repeat: false, smooth: true });
    }

    // Create VAOs
    const STRIDE = 7 * 4;

    for (const group of mesh.groups) {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, group.vertexData, gl.STATIC_DRAW);

      // position: location 0
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);

      // texcoord: location 1
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 12);

      // lightmap coord: location 2
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE, 20);

      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, group.indexData, gl.STATIC_DRAW);

      gl.bindVertexArray(null);

      this.drawGroups.push({
        vao, vbo, ibo,
        indexCount: group.indexCount,
        texIndex: group.texIndex,
      });
    }
  }

  render(viewProjMatrix) {
    const gl = this.gl;
    const IDENTITY = IDENTITY_MAT4;

    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, viewProjMatrix);
    gl.uniformMatrix4fv(this.uModel, false, IDENTITY);

    // Bind lightmap atlas to TEXTURE1
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lightmapTex || this.fallbackTex);
    gl.uniform1i(this.uLightmap, 1);

    // Bind diffuse to TEXTURE0
    gl.uniform1f(this.uLightmapEnabled, this.lightmapEnabled ? 1.0 : 0.0);

    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTexture, 0);

    for (const group of this.drawGroups) {
      const tex = this.gpuTextures.get(group.texIndex) || this.fallbackTex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindVertexArray(group.vao);
      gl.drawElements(gl.TRIANGLES, group.indexCount, gl.UNSIGNED_INT, 0);
    }

    gl.bindVertexArray(null);
  }

  /**
   * Upload a texture by index if not already present.
   */
  uploadTextureIfNeeded(texIndex, width, height, rgba) {
    if (this.gpuTextures.has(texIndex)) return;
    this.gpuTextures.set(texIndex, uploadTexture(this.gl, width, height, rgba));
  }

  /**
   * Upload a BSP submodel mesh. Call after uploadMesh so textures are ready.
   * @param {string} name - e.g. "*1"
   * @param {object} mesh - from buildSubmodelMesh()
   */
  uploadSubmodel(name, mesh) {
    const gl = this.gl;
    const STRIDE = 7 * 4;
    const groups = [];

    for (const group of mesh.groups) {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, group.vertexData, gl.STATIC_DRAW);

      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE, 20);

      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, group.indexData, gl.STATIC_DRAW);

      gl.bindVertexArray(null);
      groups.push({ vao, vbo, ibo, indexCount: group.indexCount, texIndex: group.texIndex });
    }

    // Submodel lightmap atlas (separate from world)
    let lmTex = null;
    if (mesh.lightmapAtlas) {
      const lm = mesh.lightmapAtlas;
      lmTex = uploadTexture(gl, lm.atlasSize, lm.atlasSize, lm.atlasData, { repeat: false, smooth: true });
    }

    this.submodels.set(name, { groups, lmTex });
  }

  /**
   * Render a BSP submodel at a given model matrix.
   */
  renderSubmodel(viewProjMatrix, name, modelMatrix) {
    const sm = this.submodels.get(name);
    if (!sm) return;
    const gl = this.gl;

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, viewProjMatrix);
    gl.uniformMatrix4fv(this.uModel, false, modelMatrix);
    gl.uniform1f(this.uLightmapEnabled, this.lightmapEnabled ? 1.0 : 0.0);
    gl.uniform1i(this.uTexture, 0);
    gl.uniform1i(this.uLightmap, 1);

    // Bind submodel lightmap (or fallback)
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sm.lmTex || this.lightmapTex || this.fallbackTex);

    gl.activeTexture(gl.TEXTURE0);

    for (const group of sm.groups) {
      const tex = this.gpuTextures.get(group.texIndex) || this.fallbackTex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindVertexArray(group.vao);
      gl.drawElements(gl.TRIANGLES, group.indexCount, gl.UNSIGNED_INT, 0);
    }

    gl.bindVertexArray(null);
    // Reset model matrix to identity
    gl.uniformMatrix4fv(this.uModel, false, IDENTITY_MAT4);
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth * dpr;
    const h = this.canvas.clientHeight * dpr;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
    return { width: w, height: h };
  }

  dispose() {
    const gl = this.gl;
    for (const g of this.drawGroups) {
      gl.deleteVertexArray(g.vao);
      gl.deleteBuffer(g.vbo);
      gl.deleteBuffer(g.ibo);
    }
    for (const tex of this.gpuTextures.values()) {
      gl.deleteTexture(tex);
    }
    if (this.lightmapTex) {
      gl.deleteTexture(this.lightmapTex);
      this.lightmapTex = null;
    }
    for (const sm of this.submodels.values()) {
      for (const g of sm.groups) {
        gl.deleteVertexArray(g.vao);
        gl.deleteBuffer(g.vbo);
        gl.deleteBuffer(g.ibo);
      }
      if (sm.lmTex) gl.deleteTexture(sm.lmTex);
    }
    this.submodels.clear();
    this.drawGroups = [];
    this.gpuTextures.clear();
    this.totalTriangles = 0;
  }
}
