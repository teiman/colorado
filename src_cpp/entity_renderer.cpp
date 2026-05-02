#include "entity_renderer.h"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif
#include <SDL.h>
#include <SDL_opengl.h>
#include <SDL_opengl_glext.h>

#include <cstring>
#include <stdexcept>

// Reuse GL function pointers from gl_renderer.cpp (they're in the same translation unit at link time)
#define GL_FUNC(name) static decltype(&name) name##_ent = nullptr;
// We'll load them lazily
static bool ent_gl_loaded = false;

static PFNGLCREATESHADERPROC ent_glCreateShader;
static PFNGLSHADERSOURCEPROC ent_glShaderSource;
static PFNGLCOMPILESHADERPROC ent_glCompileShader;
static PFNGLGETSHADERIVPROC ent_glGetShaderiv;
static PFNGLGETSHADERINFOLOGPROC ent_glGetShaderInfoLog;
static PFNGLDELETESHADERPROC ent_glDeleteShader;
static PFNGLCREATEPROGRAMPROC ent_glCreateProgram;
static PFNGLATTACHSHADERPROC ent_glAttachShader;
static PFNGLLINKPROGRAMPROC ent_glLinkProgram;
static PFNGLGETPROGRAMIVPROC ent_glGetProgramiv;
static PFNGLGETPROGRAMINFOLOGPROC ent_glGetProgramInfoLog;
static PFNGLDELETEPROGRAMPROC ent_glDeleteProgram;
static PFNGLUSEPROGRAMPROC ent_glUseProgram;
static PFNGLGETUNIFORMLOCATIONPROC ent_glGetUniformLocation;
static PFNGLUNIFORM1IPROC ent_glUniform1i;
static PFNGLUNIFORMMATRIX4FVPROC ent_glUniformMatrix4fv;
static PFNGLGENVERTEXARRAYSPROC ent_glGenVertexArrays;
static PFNGLBINDVERTEXARRAYPROC ent_glBindVertexArray;
static PFNGLDELETEVERTEXARRAYSPROC ent_glDeleteVertexArrays;
static PFNGLGENBUFFERSPROC ent_glGenBuffers;
static PFNGLBINDBUFFERPROC ent_glBindBuffer;
static PFNGLBUFFERDATAPROC ent_glBufferData;
static PFNGLDELETEBUFFERSPROC ent_glDeleteBuffers;
static PFNGLENABLEVERTEXATTRIBARRAYPROC ent_glEnableVertexAttribArray;
static PFNGLVERTEXATTRIBPOINTERPROC ent_glVertexAttribPointer;
static PFNGLACTIVETEXTUREPROC ent_glActiveTexture;
static PFNGLGENERATEMIPMAPPROC ent_glGenerateMipmap;

static void load_ent_gl() {
    if (ent_gl_loaded) return;
    #define LOAD(name) ent_##name = (decltype(ent_##name))SDL_GL_GetProcAddress(#name);
    LOAD(glCreateShader) LOAD(glShaderSource) LOAD(glCompileShader)
    LOAD(glGetShaderiv) LOAD(glGetShaderInfoLog) LOAD(glDeleteShader)
    LOAD(glCreateProgram) LOAD(glAttachShader) LOAD(glLinkProgram)
    LOAD(glGetProgramiv) LOAD(glGetProgramInfoLog) LOAD(glDeleteProgram)
    LOAD(glUseProgram) LOAD(glGetUniformLocation)
    LOAD(glUniform1i) LOAD(glUniformMatrix4fv)
    LOAD(glGenVertexArrays) LOAD(glBindVertexArray) LOAD(glDeleteVertexArrays)
    LOAD(glGenBuffers) LOAD(glBindBuffer) LOAD(glBufferData) LOAD(glDeleteBuffers)
    LOAD(glEnableVertexAttribArray) LOAD(glVertexAttribPointer)
    LOAD(glActiveTexture) LOAD(glGenerateMipmap)
    #undef LOAD
    ent_gl_loaded = true;
}

static const char* ENT_VERT_SRC = R"(#version 330 core
uniform mat4 u_viewProj;
uniform mat4 u_model;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_texCoord;

out vec2 v_texCoord;

void main() {
  v_texCoord = a_texCoord;
  gl_Position = u_viewProj * u_model * vec4(a_position, 1.0);
}
)";

static const char* ENT_FRAG_SRC = R"(#version 330 core
uniform sampler2D u_texture;

in vec2 v_texCoord;
out vec4 fragColor;

void main() {
  fragColor = texture(u_texture, v_texCoord);
}
)";

static GLuint compile_ent_shader(GLenum type, const char* source) {
    GLuint s = ent_glCreateShader(type);
    ent_glShaderSource(s, 1, &source, nullptr);
    ent_glCompileShader(s);
    GLint ok;
    ent_glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[512];
        ent_glGetShaderInfoLog(s, sizeof(log), nullptr, log);
        ent_glDeleteShader(s);
        throw std::runtime_error(std::string("Entity shader error: ") + log);
    }
    return s;
}

EntityRenderer::EntityRenderer() {}

void EntityRenderer::init() {
    load_ent_gl();

    GLuint vs = compile_ent_shader(GL_VERTEX_SHADER, ENT_VERT_SRC);
    GLuint fs = compile_ent_shader(GL_FRAGMENT_SHADER, ENT_FRAG_SRC);
    program_ = ent_glCreateProgram();
    ent_glAttachShader(program_, vs);
    ent_glAttachShader(program_, fs);
    ent_glLinkProgram(program_);
    ent_glDeleteShader(vs);
    ent_glDeleteShader(fs);

    uViewProj_ = ent_glGetUniformLocation(program_, "u_viewProj");
    uModel_ = ent_glGetUniformLocation(program_, "u_model");
    uTexture_ = ent_glGetUniformLocation(program_, "u_texture");

    // Fallback magenta texture
    uint8_t pixel[4] = {255, 0, 255, 255};
    glGenTextures(1, &fallbackTex_);
    glBindTexture(GL_TEXTURE_2D, fallbackTex_);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, pixel);
}

void EntityRenderer::loadModelFromData(const std::string& path, const uint8_t* data, size_t size) {
    if (models_.count(path)) return;

    try {
        GPUModel gm;
        gm.mdl = parse_mdl(data, size);

        if (!gm.mdl.skins.empty()) {
            auto rgba = skin_to_rgba(gm.mdl.skins[0], gm.mdl.header.skinWidth, gm.mdl.header.skinHeight);
            glGenTextures(1, &gm.texture);
            glBindTexture(GL_TEXTURE_2D, gm.texture);
            glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, gm.mdl.header.skinWidth, gm.mdl.header.skinHeight,
                         0, GL_RGBA, GL_UNSIGNED_BYTE, rgba.data());
            ent_glGenerateMipmap(GL_TEXTURE_2D);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST_MIPMAP_LINEAR);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        }

        models_[path] = std::move(gm);
    } catch (const std::exception& e) {
        std::fprintf(stderr, "Failed to load model %s: %s\n", path.c_str(), e.what());
    }
}

GPUFrameData& EntityRenderer::getFrame(GPUModel& gm, int frameIndex) {
    auto it = gm.frameVAOs.find(frameIndex);
    if (it != gm.frameVAOs.end()) return it->second;

    auto mesh = build_mdl_mesh(gm.mdl, frameIndex);

    GPUFrameData fd;
    const int STRIDE = 5 * 4;

    ent_glGenVertexArrays(1, &fd.vao);
    ent_glBindVertexArray(fd.vao);

    ent_glGenBuffers(1, &fd.vbo);
    ent_glBindBuffer(GL_ARRAY_BUFFER, fd.vbo);
    ent_glBufferData(GL_ARRAY_BUFFER, mesh.vertexData.size() * sizeof(float), mesh.vertexData.data(), GL_STATIC_DRAW);

    ent_glEnableVertexAttribArray(0);
    ent_glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, STRIDE, (void*)0);
    ent_glEnableVertexAttribArray(1);
    ent_glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, STRIDE, (void*)12);

    ent_glGenBuffers(1, &fd.ibo);
    ent_glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, fd.ibo);
    ent_glBufferData(GL_ELEMENT_ARRAY_BUFFER, mesh.indexData.size() * sizeof(uint16_t), mesh.indexData.data(), GL_STATIC_DRAW);

    ent_glBindVertexArray(0);

    fd.indexCount = mesh.indexCount;
    gm.frameVAOs[frameIndex] = fd;
    return gm.frameVAOs[frameIndex];
}

void EntityRenderer::renderEntity(const Mat4& viewProj, const float* origin, const float* angles,
                                  GPUModel& gm, int frame) {
    auto& fd = getFrame(gm, frame);
    Mat4 modelMat = entity_model_matrix(origin, angles);

    ent_glUniformMatrix4fv(uModel_, 1, GL_FALSE, modelMat.data());
    glBindTexture(GL_TEXTURE_2D, gm.texture ? gm.texture : fallbackTex_);
    ent_glBindVertexArray(fd.vao);
    glDrawElements(GL_TRIANGLES, fd.indexCount, GL_UNSIGNED_SHORT, 0);
}

void EntityRenderer::render(const Mat4& viewProj, const std::unordered_map<int, EntityState>& entities,
                            const std::vector<std::string>& modelPrecache, int viewEntity,
                            const std::unordered_map<int, LerpSnap>* lerpData, float lerpT) {
    ent_glUseProgram(program_);
    ent_glUniformMatrix4fv(uViewProj_, 1, GL_FALSE, viewProj.data());
    ent_glActiveTexture(GL_TEXTURE0);
    ent_glUniform1i(uTexture_, 0);
    glDisable(GL_CULL_FACE);

    for (auto& [num, ent] : entities) {
        if (!ent.active || ent.modelindex <= 0 || num == viewEntity) continue;
        if (ent.modelindex >= (int)modelPrecache.size()) continue;
        const auto& modelPath = modelPrecache[ent.modelindex];
        if (modelPath.empty()) continue;
        // Only render .mdl files
        if (modelPath.size() < 4 || modelPath.substr(modelPath.size()-4) != ".mdl") continue;

        auto mit = models_.find(modelPath);
        if (mit == models_.end()) continue;

        float origin[3] = {ent.origin[0], ent.origin[1], ent.origin[2]};
        float angles[3] = {ent.angles[0], ent.angles[1], ent.angles[2]};

        if (lerpData) {
            auto lit = lerpData->find(num);
            if (lit != lerpData->end()) {
                auto& s = lit->second;
                for (int i = 0; i < 3; i++)
                    origin[i] = s.prev[i] + (s.curr[i] - s.prev[i]) * lerpT;
                for (int i = 0; i < 3; i++) {
                    float da = s.curr[3+i] - s.prev[3+i];
                    if (da > 180) da -= 360;
                    if (da < -180) da += 360;
                    angles[i] = s.prev[3+i] + da * lerpT;
                }
            }
        }

        renderEntity(viewProj, origin, angles, mit->second, ent.frame);
    }

    ent_glBindVertexArray(0);
    glEnable(GL_CULL_FACE);
}

void EntityRenderer::renderStatic(const Mat4& viewProj, const std::vector<EntityState>& staticEntities,
                                  const std::vector<std::string>& modelPrecache) {
    if (staticEntities.empty()) return;

    ent_glUseProgram(program_);
    ent_glUniformMatrix4fv(uViewProj_, 1, GL_FALSE, viewProj.data());
    ent_glActiveTexture(GL_TEXTURE0);
    ent_glUniform1i(uTexture_, 0);
    glDisable(GL_CULL_FACE);

    for (auto& ent : staticEntities) {
        if (ent.modelindex <= 0 || ent.modelindex >= (int)modelPrecache.size()) continue;
        const auto& modelPath = modelPrecache[ent.modelindex];
        if (modelPath.size() < 4 || modelPath.substr(modelPath.size()-4) != ".mdl") continue;

        auto mit = models_.find(modelPath);
        if (mit == models_.end()) continue;

        renderEntity(viewProj, ent.origin, ent.angles, mit->second, ent.frame);
    }

    ent_glBindVertexArray(0);
    glEnable(GL_CULL_FACE);
}

void EntityRenderer::dispose() {
    for (auto& [path, gm] : models_) {
        for (auto& [fi, fd] : gm.frameVAOs) {
            ent_glDeleteVertexArrays(1, &fd.vao);
            ent_glDeleteBuffers(1, &fd.vbo);
            ent_glDeleteBuffers(1, &fd.ibo);
        }
        if (gm.texture) glDeleteTextures(1, &gm.texture);
    }
    models_.clear();
    if (fallbackTex_) { glDeleteTextures(1, &fallbackTex_); fallbackTex_ = 0; }
}
