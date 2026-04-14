/**
 * Ultra-optimized particle engine for Quake demo viewer.
 *
 * Design:
 *  - Single pre-allocated Float32Array pool (zero GC pressure)
 *  - One GL_POINTS draw call per frame (no per-particle VAO/VBO swap)
 *  - GPU-side size attenuation + alpha fade in shaders
 *  - Hybrid: CPU updates positions, GPU handles visual decay
 *
 * Particle types:
 *  - EXPLOSION: burst of orange/yellow sparks
 *  - SMOKE_TRAIL: gray smoke behind rockets/grenades
 *  - WIZ_TRAIL: green glowing trail for wizard spike
 */

const MAX_PARTICLES = 4096;

// Particle struct layout in Float32Array:
// [x, y, z, vx, vy, vz, life, maxLife, r, g, b, size, grav] = 13 floats
const FLOATS_PER_PARTICLE = 13;
const P_X = 0, P_Y = 1, P_Z = 2;
const P_VX = 3, P_VY = 4, P_VZ = 5;
const P_LIFE = 6, P_MAXLIFE = 7;
const P_R = 8, P_G = 9, P_B = 10;
const P_SIZE = 11;
const P_GRAV = 12; // per-particle gravity multiplier (0 = floats, 1 = full gravity)

// --- Shader: point sprites with distance attenuation ---

const VERT_SRC = `#version 300 es
precision highp float;

uniform mat4 u_viewProj;
uniform vec2 u_screenSize;

layout(location = 0) in vec3 a_position;
layout(location = 1) in float a_life;    // 0..1 normalized remaining life
layout(location = 2) in vec3 a_color;
layout(location = 3) in float a_size;

out float v_alpha;
out vec3 v_color;

void main() {
  gl_Position = u_viewProj * vec4(a_position, 1.0);

  // Distance-based size attenuation
  float dist = gl_Position.w;
  gl_PointSize = clamp(a_size * u_screenSize.y * 0.5 / max(dist, 1.0), 1.0, 64.0);

  // Fade out as life decreases
  v_alpha = a_life * a_life; // quadratic fade for snappy disappearance
  v_color = a_color;
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;

in float v_alpha;
in vec3 v_color;

out vec4 fragColor;

void main() {
  // Soft circular point sprite
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;

  float soft = 1.0 - r2; // radial falloff
  fragColor = vec4(v_color, v_alpha * soft);
}
`;

function compileShader(gl, type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('Particle shader error: ' + log);
  }
  return s;
}

export class ParticleEngine {
  constructor(gl) {
    this.gl = gl;
    this.count = 0; // active particle count
    this.pool = new Float32Array(MAX_PARTICLES * FLOATS_PER_PARTICLE);

    // GPU upload buffer — only the live portion gets uploaded each frame
    this.gpuBuf = new Float32Array(MAX_PARTICLES * 8); // x,y,z, life, r,g,b, size

    this._initGL();
  }

  _initGL() {
    const gl = this.gl;
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Particle program link: ' + gl.getProgramInfoLog(prog));
    }
    this.program = prog;
    this.uViewProj = gl.getUniformLocation(prog, 'u_viewProj');
    this.uScreenSize = gl.getUniformLocation(prog, 'u_screenSize');

    // Single VBO, streamed each frame
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.gpuBuf.byteLength, gl.STREAM_DRAW);

    // Stride: 8 floats = 32 bytes
    // a_position: loc 0, 3 floats, offset 0
    // a_life:     loc 1, 1 float,  offset 12
    // a_color:    loc 2, 3 floats, offset 16
    // a_size:     loc 3, 1 float,  offset 28
    const STRIDE = 32;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, STRIDE, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRIDE, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STRIDE, 28);

    gl.bindVertexArray(null);
  }

  /**
   * Spawn N particles. Returns false if pool is full.
   * initFn(pool, offset) is called per particle to set initial values.
   */
  _spawn(n, initFn) {
    for (let i = 0; i < n; i++) {
      if (this.count >= MAX_PARTICLES) return;
      const off = this.count * FLOATS_PER_PARTICLE;
      initFn(this.pool, off, i);
      this.count++;
    }
  }

  // --- Effect emitters ---

  /**
   * Explosion burst at position.
   */
  explosion(x, y, z) {
    this._spawn(80, (p, o) => {
      // Random direction, biased upward
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI;
      const speed = 60 + Math.random() * 200;
      const sp = Math.sin(phi);
      p[o + P_X] = x + (Math.random() - 0.5) * 4;
      p[o + P_Y] = y + (Math.random() - 0.5) * 4;
      p[o + P_Z] = z + (Math.random() - 0.5) * 4;
      p[o + P_VX] = Math.cos(theta) * sp * speed;
      p[o + P_VY] = Math.sin(theta) * sp * speed;
      p[o + P_VZ] = Math.cos(phi) * speed + 40; // upward bias
      const life = 0.3 + Math.random() * 0.5;
      p[o + P_LIFE] = life;
      p[o + P_MAXLIFE] = life;
      // Orange-yellow palette
      const t = Math.random();
      p[o + P_R] = 1.0;
      p[o + P_G] = 0.4 + t * 0.5;
      p[o + P_B] = t * 0.15;
      p[o + P_SIZE] = 3.0 + Math.random() * 5.0;
      p[o + P_GRAV] = 1.0;
    });
  }

  /**
   * Smoke trail puff at position (for rockets/grenades).
   */
  smokeTrail(x, y, z) {
    this._spawn(5, (p, o) => {
      p[o + P_X] = x + (Math.random() - 0.5) * 6;
      p[o + P_Y] = y + (Math.random() - 0.5) * 6;
      p[o + P_Z] = z + (Math.random() - 0.5) * 6;
      p[o + P_VX] = (Math.random() - 0.5) * 8;
      p[o + P_VY] = (Math.random() - 0.5) * 8;
      p[o + P_VZ] = 8 + Math.random() * 12; // slow rise
      const life = 1.2 + Math.random() * 1.5;
      p[o + P_LIFE] = life;
      p[o + P_MAXLIFE] = life;
      // Dark gray smoke
      const g = 0.12 + Math.random() * 0.08;
      p[o + P_R] = g;
      p[o + P_G] = g;
      p[o + P_B] = g;
      p[o + P_SIZE] = 5.0 + Math.random() * 8.0;
      p[o + P_GRAV] = 0.05; // smoke floats, barely sinks
    });
  }

  /**
   * Wizard spike trail puff (green glow).
   */
  wizTrail(x, y, z) {
    this._spawn(3, (p, o) => {
      p[o + P_X] = x + (Math.random() - 0.5) * 3;
      p[o + P_Y] = y + (Math.random() - 0.5) * 3;
      p[o + P_Z] = z + (Math.random() - 0.5) * 3;
      p[o + P_VX] = (Math.random() - 0.5) * 8;
      p[o + P_VY] = (Math.random() - 0.5) * 8;
      p[o + P_VZ] = 5 + Math.random() * 15;
      const life = 0.4 + Math.random() * 0.6;
      p[o + P_LIFE] = life;
      p[o + P_MAXLIFE] = life;
      // Green glow
      p[o + P_R] = 0.1 + Math.random() * 0.1;
      p[o + P_G] = 0.7 + Math.random() * 0.3;
      p[o + P_B] = 0.1 + Math.random() * 0.15;
      p[o + P_SIZE] = 3.0 + Math.random() * 4.0;
      p[o + P_GRAV] = 0.0; // wiz particles float freely
    });
  }

  /**
   * Update all particles. Call once per frame with dt in seconds.
   * Uses swap-with-last removal for O(1) kills — no array splice.
   */
  update(dt) {
    const p = this.pool;
    const gravity = -350; // Quake-like downward pull
    let i = 0;

    while (i < this.count) {
      const o = i * FLOATS_PER_PARTICLE;
      p[o + P_LIFE] -= dt;

      if (p[o + P_LIFE] <= 0) {
        // Swap with last alive particle (O(1) removal)
        this.count--;
        if (i < this.count) {
          const lastOff = this.count * FLOATS_PER_PARTICLE;
          for (let j = 0; j < FLOATS_PER_PARTICLE; j++) {
            p[o + j] = p[lastOff + j];
          }
        }
        continue; // re-check this index (now holds swapped particle)
      }

      // Integrate velocity
      p[o + P_X] += p[o + P_VX] * dt;
      p[o + P_Y] += p[o + P_VY] * dt;
      p[o + P_Z] += p[o + P_VZ] * dt;

      // Gravity on Z (per-particle multiplier)
      p[o + P_VZ] += gravity * p[o + P_GRAV] * dt;

      // Drag (exponential decay)
      const drag = 1.0 - 1.5 * dt;
      p[o + P_VX] *= drag;
      p[o + P_VY] *= drag;
      p[o + P_VZ] *= drag;

      i++;
    }
  }

  /**
   * Render all live particles. Single draw call.
   */
  render(viewProjMatrix, screenWidth, screenHeight) {
    if (this.count === 0) return;

    const gl = this.gl;
    const p = this.pool;
    const gpu = this.gpuBuf;

    // Pack live particles into gpu buffer
    for (let i = 0; i < this.count; i++) {
      const src = i * FLOATS_PER_PARTICLE;
      const dst = i * 8;
      gpu[dst]     = p[src + P_X];
      gpu[dst + 1] = p[src + P_Y];
      gpu[dst + 2] = p[src + P_Z];
      gpu[dst + 3] = p[src + P_LIFE] / p[src + P_MAXLIFE]; // normalized 0..1
      gpu[dst + 4] = p[src + P_R];
      gpu[dst + 5] = p[src + P_G];
      gpu[dst + 6] = p[src + P_B];
      gpu[dst + 7] = p[src + P_SIZE];
    }

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, viewProjMatrix);
    gl.uniform2f(this.uScreenSize, screenWidth, screenHeight);

    // Additive blending
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false); // don't write depth

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    // Upload only the live portion
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, gpu.subarray(0, this.count * 8));
    gl.drawArrays(gl.POINTS, 0, this.count);

    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
