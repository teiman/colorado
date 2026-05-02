#include "camera.h"
#include <cmath>
#include <algorithm>

void Camera::handleMouseMotion(float dx, float dy) {
    if (!mouseLocked) return;
    yaw -= dx * sensitivity;
    pitch -= dy * sensitivity;
    pitch = std::clamp(pitch, -89.0f, 89.0f);
}

void Camera::update(float dt) {
    float speed = moveSpeed * dt;
    float yawRad = yaw * DEG2RAD;

    float fx = -std::sin(yawRad);
    float fy =  std::cos(yawRad);
    float rx =  std::cos(yawRad);
    float ry =  std::sin(yawRad);

    float mx = 0, my = 0, mz = 0;
    if (keyW) { mx += fx; my += fy; }
    if (keyS) { mx -= fx; my -= fy; }
    if (keyD) { mx += rx; my += ry; }
    if (keyA) { mx -= rx; my -= ry; }
    if (keySpace) mz += 1;
    if (keyShift) mz -= 1;

    float len = std::sqrt(mx*mx + my*my + mz*mz);
    if (len > 0) {
        float inv = speed / len;
        pos[0] += mx * inv;
        pos[1] += my * inv;
        pos[2] += mz * inv;
    }
}

Mat4 Camera::viewMatrix() {
    float yawRad = yaw * DEG2RAD;
    float pitchRad = pitch * DEG2RAD;

    float cp = std::cos(pitchRad), sp = std::sin(pitchRad);
    float cy = std::cos(yawRad),   sy = std::sin(yawRad);

    float fwdX = -sy * cp, fwdY = cy * cp, fwdZ = sp;
    float rightX = cy, rightY = sy, rightZ = 0;
    float upX = sy * sp, upY = -cy * sp, upZ = cp;

    float px = pos[0], py = pos[1], pz = pos[2];

    return {
        rightX,  upX,  -fwdX, 0,
        rightY,  upY,  -fwdY, 0,
        rightZ,  upZ,  -fwdZ, 0,
        -(rightX*px + rightY*py + rightZ*pz),
        -(upX*px + upY*py + upZ*pz),
         (fwdX*px + fwdY*py + fwdZ*pz),
        1,
    };
}

Mat4 Camera::getViewProjMatrix(float aspect) {
    Mat4 proj = mat4_perspective(fov * DEG2RAD, aspect, nearPlane, farPlane);
    Mat4 view = viewMatrix();
    return mat4_multiply(proj, view);
}
