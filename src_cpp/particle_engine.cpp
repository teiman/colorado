#include "particle_engine.h"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif
#include <SDL.h>
#include <SDL_opengl.h>
#include <SDL_opengl_glext.h>

#include <cmath>
#include <cstring>
#include <cstdlib>
#include <stdexcept>
#include <algorithm>

// GL function pointers
static bool part_gl_loaded = false;
static PFNGLCREATESHADERPROC p_glCreateShader;
static PFNGLSHADERSOURCEPROC p_glShaderSource;
static PFNGLCOMPILESHADERPROC p_glCompileShader;
static PFNGLGETSHADERIVPROC p_glGetShaderiv;
static PFNGLGETSHADERINFOLOGPROC p_glGetShaderInfoLog;
static PFNGLDELETESHADERPROC p_glDeleteShader;
static PFNGLCREATEPROGRAMPROC p_glCreateProgram;
static PFNGLATTACHSHADERPROC p_glAttachShader;
static PFNGLLINKPROGRAMPROC p_glLinkProgram;
static PFNGLGETPROGRAMIVPROC p_glGetProgramiv;
static PFNGLGETPROGRAMINFOLOGPROC p_glGetProgramInfoLog;
static PFNGLDELETEPROGRAMPROC p_glDeleteProgram;
static PFNGLUSEPROGRAMPROC p_glUseProgram;
static PFNGLGETUNIFORMLOCATIONPROC p_glGetUniformLocation;
static PFNGLUNIFORM2FPROC p_glUniform2f;
static PFNGLUNIFORMMATRIX4FVPROC p_glUniformMatrix4fv;
static PFNGLGENVERTEXARRAYSPROC p_glGenVertexArrays;
static PFNGLBINDVERTEXARRAYPROC p_glBindVertexArray;
static PFNGLDELETEVERTEXARRAYSPROC p_glDeleteVertexArrays;
static PFNGLGENBUFFERSPROC p_glGenBuffers;
static PFNGLBINDBUFFERPROC p_glBindBuffer;
static PFNGLBUFFERDATAPROC p_glBufferData;
static PFNGLBUFFERSUBDATAPROC p_glBufferSubData;
static PFNGLDELETEBUFFERSPROC p_glDeleteBuffers;
static PFNGLENABLEVERTEXATTRIBARRAYPROC p_glEnableVertexAttribArray;
static PFNGLVERTEXATTRIBPOINTERPROC p_glVertexAttribPointer;
static PFNGLVERTEXATTRIBDIVISORPROC p_glVertexAttribDivisor;
static PFNGLDRAWARRAYSINSTANCEDPROC p_glDrawArraysInstanced;

static void load_part_gl() {
    if (part_gl_loaded) return;
    #define LOAD(name) p_##name = (decltype(p_##name))SDL_GL_GetProcAddress(#name);
    LOAD(glCreateShader) LOAD(glShaderSource) LOAD(glCompileShader)
    LOAD(glGetShaderiv) LOAD(glGetShaderInfoLog) LOAD(glDeleteShader)
    LOAD(glCreateProgram) LOAD(glAttachShader) LOAD(glLinkProgram)
    LOAD(glGetProgramiv) LOAD(glGetProgramInfoLog) LOAD(glDeleteProgram)
    LOAD(glUseProgram) LOAD(glGetUniformLocation)
    LOAD(glUniform2f) LOAD(glUniformMatrix4fv)
    LOAD(glGenVertexArrays) LOAD(glBindVertexArray) LOAD(glDeleteVertexArrays)
    LOAD(glGenBuffers) LOAD(glBindBuffer) LOAD(glBufferData) LOAD(glBufferSubData)
    LOAD(glDeleteBuffers) LOAD(glEnableVertexAttribArray) LOAD(glVertexAttribPointer)
    LOAD(glVertexAttribDivisor) LOAD(glDrawArraysInstanced)
    #undef LOAD
    part_gl_loaded = true;
}

static const char* PART_VERT_SRC = R"(#version 330 core
uniform mat4 u_viewProj;
uniform vec2 u_screenSize;

layout(location = 0) in vec2 a_quadPos;
layout(location = 1) in vec3 a_position;
layout(location = 2) in float a_life;
layout(location = 3) in vec3 a_color;
layout(location = 4) in float a_size;

out vec2 v_uv;
out float v_alpha;
out vec3 v_color;

void main() {
  vec4 clipCenter = u_viewProj * vec4(a_position, 1.0);
  float dist = max(clipCenter.w, 1.0);
  float halfSize = clamp(a_size * u_screenSize.y * 0.25 / dist, 0.5, 32.0);
  vec2 pixelOffset = a_quadPos * halfSize;
  vec2 ndcOffset = pixelOffset * 2.0 / u_screenSize;
  gl_Position = clipCenter;
  gl_Position.xy += ndcOffset * clipCenter.w;
  v_uv = a_quadPos;
  v_alpha = a_life * a_life;
  v_color = a_color;
}
)";

static const char* PART_FRAG_SRC = R"(#version 330 core
in vec2 v_uv;
in float v_alpha;
in vec3 v_color;
out vec4 fragColor;

void main() {
  float r2 = dot(v_uv, v_uv);
  if (r2 > 1.0) discard;
  float soft = 1.0 - r2;
  fragColor = vec4(v_color, v_alpha * soft);
}
)";

static float randf() { return (float)rand() / (float)RAND_MAX; }

ParticleEngine::ParticleEngine()
    : pool_(MAX_PARTICLES * FLOATS_PER_PARTICLE, 0.0f)
    , gpuBuf_(MAX_PARTICLES * INSTANCE_FLOATS, 0.0f) {}

void ParticleEngine::init() {
    load_part_gl();

    GLuint vs = p_glCreateShader(GL_VERTEX_SHADER);
    p_glShaderSource(vs, 1, &PART_VERT_SRC, nullptr);
    p_glCompileShader(vs);

    GLuint fs = p_glCreateShader(GL_FRAGMENT_SHADER);
    p_glShaderSource(fs, 1, &PART_FRAG_SRC, nullptr);
    p_glCompileShader(fs);

    program_ = p_glCreateProgram();
    p_glAttachShader(program_, vs);
    p_glAttachShader(program_, fs);
    p_glLinkProgram(program_);
    p_glDeleteShader(vs);
    p_glDeleteShader(fs);

    uViewProj_ = p_glGetUniformLocation(program_, "u_viewProj");
    uScreenSize_ = p_glGetUniformLocation(program_, "u_screenSize");

    p_glGenVertexArrays(1, &vao_);
    p_glBindVertexArray(vao_);

    float quadVerts[] = {-1,-1, 1,-1, -1,1, 1,1};
    p_glGenBuffers(1, &quadVbo_);
    p_glBindBuffer(GL_ARRAY_BUFFER, quadVbo_);
    p_glBufferData(GL_ARRAY_BUFFER, sizeof(quadVerts), quadVerts, GL_STATIC_DRAW);

    p_glEnableVertexAttribArray(0);
    p_glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, 0);

    const int INST_STRIDE = INSTANCE_FLOATS * 4;
    p_glGenBuffers(1, &instanceVbo_);
    p_glBindBuffer(GL_ARRAY_BUFFER, instanceVbo_);
    p_glBufferData(GL_ARRAY_BUFFER, gpuBuf_.size() * sizeof(float), nullptr, GL_STREAM_DRAW);

    p_glEnableVertexAttribArray(1);
    p_glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, INST_STRIDE, (void*)0);
    p_glVertexAttribDivisor(1, 1);

    p_glEnableVertexAttribArray(2);
    p_glVertexAttribPointer(2, 1, GL_FLOAT, GL_FALSE, INST_STRIDE, (void*)12);
    p_glVertexAttribDivisor(2, 1);

    p_glEnableVertexAttribArray(3);
    p_glVertexAttribPointer(3, 3, GL_FLOAT, GL_FALSE, INST_STRIDE, (void*)16);
    p_glVertexAttribDivisor(3, 1);

    p_glEnableVertexAttribArray(4);
    p_glVertexAttribPointer(4, 1, GL_FLOAT, GL_FALSE, INST_STRIDE, (void*)28);
    p_glVertexAttribDivisor(4, 1);

    p_glBindVertexArray(0);
}

void ParticleEngine::spawn(int n, void(*initFn)(float*, int, int)) {
    for (int i = 0; i < n; i++) {
        if (count_ >= MAX_PARTICLES) return;
        int off = count_ * FLOATS_PER_PARTICLE;
        initFn(pool_.data(), off, i);
        count_++;
    }
}

void ParticleEngine::explosion(float x, float y, float z) {
    struct Data { float x, y, z; };
    static Data d;
    d = {x, y, z};
    spawn(80, [](float* p, int o, int) {
        float theta = randf() * PI * 2;
        float phi = randf() * PI;
        float speed = 60 + randf() * 200;
        float sp = std::sin(phi);
        p[o+0] = d.x + (randf()-0.5f)*4;
        p[o+1] = d.y + (randf()-0.5f)*4;
        p[o+2] = d.z + (randf()-0.5f)*4;
        p[o+3] = std::cos(theta)*sp*speed;
        p[o+4] = std::sin(theta)*sp*speed;
        p[o+5] = std::cos(phi)*speed + 40;
        float life = 0.3f + randf()*0.5f;
        p[o+6] = life; p[o+7] = life;
        float t = randf();
        p[o+8] = 1.0f; p[o+9] = 0.4f+t*0.5f; p[o+10] = t*0.15f;
        p[o+11] = 3.0f + randf()*5.0f;
        p[o+12] = 1.0f;
    });
}

void ParticleEngine::smokeTrail(float x, float y, float z) {
    struct Data { float x, y, z; };
    static Data d;
    d = {x, y, z};
    spawn(5, [](float* p, int o, int) {
        p[o+0] = d.x + (randf()-0.5f)*6;
        p[o+1] = d.y + (randf()-0.5f)*6;
        p[o+2] = d.z + (randf()-0.5f)*6;
        p[o+3] = (randf()-0.5f)*8;
        p[o+4] = (randf()-0.5f)*8;
        p[o+5] = 8 + randf()*12;
        float life = 1.2f + randf()*1.5f;
        p[o+6] = life; p[o+7] = life;
        float g = 0.12f + randf()*0.08f;
        p[o+8] = g; p[o+9] = g; p[o+10] = g;
        p[o+11] = 5.0f + randf()*8.0f;
        p[o+12] = 0.05f;
    });
}

void ParticleEngine::wizTrail(float x, float y, float z) {
    struct Data { float x, y, z; };
    static Data d;
    d = {x, y, z};
    spawn(3, [](float* p, int o, int) {
        p[o+0] = d.x + (randf()-0.5f)*3;
        p[o+1] = d.y + (randf()-0.5f)*3;
        p[o+2] = d.z + (randf()-0.5f)*3;
        p[o+3] = (randf()-0.5f)*8;
        p[o+4] = (randf()-0.5f)*8;
        p[o+5] = 5 + randf()*15;
        float life = 0.4f + randf()*0.6f;
        p[o+6] = life; p[o+7] = life;
        p[o+8] = 0.1f+randf()*0.1f; p[o+9] = 0.7f+randf()*0.3f; p[o+10] = 0.1f+randf()*0.15f;
        p[o+11] = 3.0f + randf()*4.0f;
        p[o+12] = 0.0f;
    });
}

void ParticleEngine::update(float dt) {
    float gravity = -350.0f;
    int i = 0;
    while (i < count_) {
        int o = i * FLOATS_PER_PARTICLE;
        pool_[o+P_LIFE] -= dt;
        if (pool_[o+P_LIFE] <= 0) {
            count_--;
            if (i < count_) {
                int last = count_ * FLOATS_PER_PARTICLE;
                std::memcpy(&pool_[o], &pool_[last], FLOATS_PER_PARTICLE * sizeof(float));
            }
            continue;
        }
        pool_[o+P_X] += pool_[o+P_VX]*dt;
        pool_[o+P_Y] += pool_[o+P_VY]*dt;
        pool_[o+P_Z] += pool_[o+P_VZ]*dt;
        pool_[o+P_VZ] += gravity * pool_[o+P_GRAV] * dt;
        float drag = 1.0f - 1.5f*dt;
        pool_[o+P_VX] *= drag;
        pool_[o+P_VY] *= drag;
        pool_[o+P_VZ] *= drag;
        i++;
    }
}

void ParticleEngine::render(const Mat4& viewProj, int screenWidth, int screenHeight) {
    if (count_ == 0) return;

    float* p = pool_.data();
    float* gpu = gpuBuf_.data();
    for (int i = 0; i < count_; i++) {
        int src = i * FLOATS_PER_PARTICLE;
        int dst = i * INSTANCE_FLOATS;
        gpu[dst]   = p[src+P_X];
        gpu[dst+1] = p[src+P_Y];
        gpu[dst+2] = p[src+P_Z];
        gpu[dst+3] = p[src+P_LIFE] / p[src+P_MAXLIFE];
        gpu[dst+4] = p[src+P_R];
        gpu[dst+5] = p[src+P_G];
        gpu[dst+6] = p[src+P_B];
        gpu[dst+7] = p[src+P_SIZE];
    }

    p_glUseProgram(program_);
    p_glUniformMatrix4fv(uViewProj_, 1, GL_FALSE, viewProj.data());
    p_glUniform2f(uScreenSize_, (float)screenWidth, (float)screenHeight);

    glEnable(GL_BLEND);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE);
    glDepthMask(GL_FALSE);
    glDisable(GL_CULL_FACE);

    p_glBindVertexArray(vao_);
    p_glBindBuffer(GL_ARRAY_BUFFER, instanceVbo_);
    p_glBufferSubData(GL_ARRAY_BUFFER, 0, count_ * INSTANCE_FLOATS * sizeof(float), gpu);

    p_glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, count_);

    p_glBindVertexArray(0);
    glDepthMask(GL_TRUE);
    glDisable(GL_BLEND);
    glEnable(GL_CULL_FACE);
}

void ParticleEngine::dispose() {
    if (quadVbo_) p_glDeleteBuffers(1, &quadVbo_);
    if (instanceVbo_) p_glDeleteBuffers(1, &instanceVbo_);
    if (vao_) p_glDeleteVertexArrays(1, &vao_);
    if (program_) p_glDeleteProgram(program_);
}
