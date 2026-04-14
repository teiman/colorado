/**
 * FPS-style camera with mouse look and WASD movement.
 * Produces a view-projection matrix for the renderer.
 */

const DEG2RAD = Math.PI / 180;

export class Camera {
  constructor() {
    // Position in Quake coordinates (x=right, y=forward, z=up)
    this.pos = new Float32Array([0, 0, 0]);
    this.yaw = 0;   // degrees, around Z axis
    this.pitch = 0;  // degrees, up/down

    this.fov = 90;
    this.near = 4;
    this.far = 16384;
    this.aspect = 1;

    this.moveSpeed = 320; // units/sec
    this.sensitivity = 0.15;

    // Input state
    this.keys = {};
    this.locked = false;
  }

  attach(canvas) {
    this.canvas = canvas;

    document.addEventListener('keydown', e => {
      this.keys[e.code] = true;
    });
    document.addEventListener('keyup', e => {
      this.keys[e.code] = false;
    });

    canvas.addEventListener('click', () => {
      if (!this.locked) canvas.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
    });

    document.addEventListener('mousemove', e => {
      if (!this.locked) return;
      this.yaw   -= e.movementX * this.sensitivity;
      this.pitch -= e.movementY * this.sensitivity;
      if (this.pitch > 89) this.pitch = 89;
      if (this.pitch < -89) this.pitch = -89;
    });
  }

  update(dt) {
    const speed = this.moveSpeed * dt;
    const yawRad = this.yaw * DEG2RAD;

    // Forward vector (in Quake coords: Y is forward)
    const fx = -Math.sin(yawRad);
    const fy =  Math.cos(yawRad);

    // Right vector
    const rx =  Math.cos(yawRad);
    const ry =  Math.sin(yawRad);

    let mx = 0, my = 0, mz = 0;

    if (this.keys['KeyW']) { mx += fx; my += fy; }
    if (this.keys['KeyS']) { mx -= fx; my -= fy; }
    if (this.keys['KeyD']) { mx += rx; my += ry; }
    if (this.keys['KeyA']) { mx -= rx; my -= ry; }
    if (this.keys['Space'])    mz += 1;
    if (this.keys['ShiftLeft'] || this.keys['ControlLeft']) mz -= 1;

    // Normalize horizontal movement
    const len = Math.sqrt(mx * mx + my * my + mz * mz);
    if (len > 0) {
      const inv = speed / len;
      this.pos[0] += mx * inv;
      this.pos[1] += my * inv;
      this.pos[2] += mz * inv;
    }
  }

  /**
   * Build the combined view-projection matrix.
   * Quake coordinate system: X=right, Y=forward, Z=up
   */
  getViewProjMatrix(aspect) {
    this.aspect = aspect;

    const proj = perspective(this.fov * DEG2RAD, aspect, this.near, this.far);
    const view = this._viewMatrix();

    return mat4Multiply(proj, view);
  }

  _viewMatrix() {
    const yawRad = this.yaw * DEG2RAD;
    const pitchRad = this.pitch * DEG2RAD;

    const cp = Math.cos(pitchRad);
    const sp = Math.sin(pitchRad);
    const cy = Math.cos(yawRad);
    const sy = Math.sin(yawRad);

    // Camera axes in Quake world space
    // Forward (into screen = -Z in GL) mapped from Quake Y-forward
    const fwdX = -sy * cp;
    const fwdY =  cy * cp;
    const fwdZ =  sp;

    // Right (GL +X)
    const rightX =  cy;
    const rightY =  sy;
    const rightZ =  0;

    // Up (GL +Y)
    const upX =  sy * sp;
    const upY = -cy * sp;
    const upZ =  cp;

    // View matrix: rotate then translate
    const px = this.pos[0], py = this.pos[1], pz = this.pos[2];

    return new Float32Array([
      rightX,  upX,  -fwdX, 0,
      rightY,  upY,  -fwdY, 0,
      rightZ,  upZ,  -fwdZ, 0,
      -(rightX*px + rightY*py + rightZ*pz),
      -(upX*px + upY*py + upZ*pz),
       (fwdX*px + fwdY*py + fwdZ*pz),
      1,
    ]);
  }
}

// --- Math helpers ---

function perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad / 2);
  const rangeInv = 1.0 / (near - far);

  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (near + far) * rangeInv, -1,
    0, 0, near * far * rangeInv * 2, 0,
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      out[j * 4 + i] =
        a[0 * 4 + i] * b[j * 4 + 0] +
        a[1 * 4 + i] * b[j * 4 + 1] +
        a[2 * 4 + i] * b[j * 4 + 2] +
        a[3 * 4 + i] * b[j * 4 + 3];
    }
  }
  return out;
}
