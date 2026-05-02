#pragma once
#include "math_utils.h"

class Camera {
public:
    float pos[3] = {0, 0, 0};
    float yaw = 0;    // degrees
    float pitch = 0;  // degrees
    float fov = 90;
    float nearPlane = 4;
    float farPlane = 16384;
    float moveSpeed = 320;
    float sensitivity = 0.15f;

    // Input state
    bool keyW = false, keyS = false, keyA = false, keyD = false;
    bool keySpace = false, keyShift = false;
    bool mouseLocked = false;

    void handleMouseMotion(float dx, float dy);
    void update(float dt);
    Mat4 getViewProjMatrix(float aspect);

private:
    Mat4 viewMatrix();
};
