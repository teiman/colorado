#pragma once
#include "math_utils.h"
#include <cstdint>
#include <vector>

typedef unsigned int GLuint;
typedef int GLint;

class ParticleEngine {
public:
    ParticleEngine();
    void init();
    void explosion(float x, float y, float z);
    void smokeTrail(float x, float y, float z);
    void wizTrail(float x, float y, float z);
    void update(float dt);
    void render(const Mat4& viewProj, int screenWidth, int screenHeight);
    void dispose();

private:
    static constexpr int MAX_PARTICLES = 4096;
    static constexpr int FLOATS_PER_PARTICLE = 13;
    static constexpr int INSTANCE_FLOATS = 8;

    // Particle field offsets
    enum {
        P_X=0, P_Y=1, P_Z=2, P_VX=3, P_VY=4, P_VZ=5,
        P_LIFE=6, P_MAXLIFE=7, P_R=8, P_G=9, P_B=10,
        P_SIZE=11, P_GRAV=12
    };

    int count_ = 0;
    std::vector<float> pool_;
    std::vector<float> gpuBuf_;

    GLuint program_ = 0;
    GLint uViewProj_ = -1, uScreenSize_ = -1;
    GLuint vao_ = 0, quadVbo_ = 0, instanceVbo_ = 0;

    void spawn(int n, void(*initFn)(float* pool, int offset, int index));
};
