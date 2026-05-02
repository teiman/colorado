#pragma once

// Prevent Windows.h from defining min/max/near/far macros
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#endif

#include <cmath>
#include <cstring>
#include <array>
#include <algorithm>

constexpr float DEG2RAD = 3.14159265358979323846f / 180.0f;
constexpr float PI = 3.14159265358979323846f;

using Mat4 = std::array<float, 16>;
using Vec3 = std::array<float, 3>;

inline Mat4 mat4_identity() {
    return {1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1};
}

inline Mat4 mat4_multiply(const Mat4& a, const Mat4& b) {
    Mat4 out{};
    for (int i = 0; i < 4; i++) {
        for (int j = 0; j < 4; j++) {
            out[j * 4 + i] =
                a[0 * 4 + i] * b[j * 4 + 0] +
                a[1 * 4 + i] * b[j * 4 + 1] +
                a[2 * 4 + i] * b[j * 4 + 2] +
                a[3 * 4 + i] * b[j * 4 + 3];
        }
    }
    return out;
}

inline Mat4 mat4_perspective(float fovRad, float aspect, float zNear, float zFar) {
    float f = 1.0f / std::tan(fovRad / 2.0f);
    float rangeInv = 1.0f / (zNear - zFar);
    Mat4 m{};
    m[0]  = f / aspect;
    m[5]  = f;
    m[10] = (zNear + zFar) * rangeInv;
    m[11] = -1.0f;
    m[14] = zNear * zFar * rangeInv * 2.0f;
    return m;
}

// Build entity model matrix: translate + RotZ(yaw) * RotY(-pitch) * RotX(roll)
inline Mat4 entity_model_matrix(const float* origin, const float* angles) {
    float yaw   =  angles[1] * DEG2RAD;
    float pitch = -angles[0] * DEG2RAD;
    float roll  =  angles[2] * DEG2RAD;

    float cy = std::cos(yaw),   sy = std::sin(yaw);
    float cp = std::cos(pitch), sp = std::sin(pitch);
    float cr = std::cos(roll),  sr = std::sin(roll);

    float m00 = cy * cp;
    float m01 = sy * cp;
    float m02 = -sp;

    float m10 = cy * sp * sr - sy * cr;
    float m11 = sy * sp * sr + cy * cr;
    float m12 = cp * sr;

    float m20 = cy * sp * cr + sy * sr;
    float m21 = sy * sp * cr - cy * sr;
    float m22 = cp * cr;

    Mat4 mat{};
    mat[0] = m00; mat[1] = m01; mat[2]  = m02;
    mat[4] = m10; mat[5] = m11; mat[6]  = m12;
    mat[8] = m20; mat[9] = m21; mat[10] = m22;
    mat[12] = origin[0]; mat[13] = origin[1]; mat[14] = origin[2]; mat[15] = 1.0f;
    return mat;
}
