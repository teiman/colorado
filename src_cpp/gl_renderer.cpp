#include "gl_renderer.h"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif
#include <SDL.h>
#include <SDL_opengl.h>
#include <SDL_opengl_glext.h>

#include <cstdio>
#include <cstring>
#include <stdexcept>

// GL function pointers (loaded at runtime for portability)
static PFNGLCREATESHADERPROC glCreateShader_;
static PFNGLSHADERSOURCEPROC glShaderSource_;
static PFNGLCOMPILESHADERPROC glCompileShader_;
static PFNGLGETSHADERIVPROC glGetShaderiv_;
static PFNGLGETSHADERINFOLOGPROC glGetShaderInfoLog_;
static PFNGLDELETESHADERPROC glDeleteShader_;
static PFNGLCREATEPROGRAMPROC glCreateProgram_;
static PFNGLATTACHSHADERPROC glAttachShader_;
static PFNGLLINKPROGRAMPROC glLinkProgram_;
static PFNGLGETPROGRAMIVPROC glGetProgramiv_;
static PFNGLGETPROGRAMINFOLOGPROC glGetProgramInfoLog_;
static PFNGLDELETEPROGRAMPROC glDeleteProgram_;
static PFNGLUSEPROGRAMPROC glUseProgram_;
static PFNGLGETUNIFORMLOCATIONPROC glGetUniformLocation_;
static PFNGLUNIFORM1IPROC glUniform1i_;
static PFNGLUNIFORM1FPROC glUniform1f_;
static PFNGLUNIFORM2FPROC glUniform2f_;
static PFNGLUNIFORMMATRIX4FVPROC glUniformMatrix4fv_;
static PFNGLGENVERTEXARRAYSPROC glGenVertexArrays_;
static PFNGLBINDVERTEXARRAYPROC glBindVertexArray_;
static PFNGLDELETEVERTEXARRAYSPROC glDeleteVertexArrays_;
static PFNGLGENBUFFERSPROC glGenBuffers_;
static PFNGLBINDBUFFERPROC glBindBuffer_;
static PFNGLBUFFERDATAPROC glBufferData_;
static PFNGLBUFFERSUBDATAPROC glBufferSubData_;
static PFNGLDELETEBUFFERSPROC glDeleteBuffers_;
static PFNGLENABLEVERTEXATTRIBARRAYPROC glEnableVertexAttribArray_;
static PFNGLVERTEXATTRIBPOINTERPROC glVertexAttribPointer_;
static PFNGLACTIVETEXTUREPROC glActiveTexture_;
static PFNGLGENERATEMIPMAPPROC glGenerateMipmap_;
static PFNGLVERTEXATTRIBDIVISORPROC glVertexAttribDivisor_;
static PFNGLDRAWARRAYSINSTANCEDPROC glDrawArraysInstanced_;

static bool gl_loaded = false;

static void load_gl_functions() {
    if (gl_loaded) return;
    #define LOAD(name) name##_ = (decltype(name##_))SDL_GL_GetProcAddress(#name); \
        if (!name##_) std::fprintf(stderr, "Warning: failed to load %s\n", #name);
    LOAD(glCreateShader) LOAD(glShaderSource) LOAD(glCompileShader)
    LOAD(glGetShaderiv) LOAD(glGetShaderInfoLog) LOAD(glDeleteShader)
    LOAD(glCreateProgram) LOAD(glAttachShader) LOAD(glLinkProgram)
    LOAD(glGetProgramiv) LOAD(glGetProgramInfoLog) LOAD(glDeleteProgram)
    LOAD(glUseProgram) LOAD(glGetUniformLocation)
    LOAD(glUniform1i) LOAD(glUniform1f) LOAD(glUniform2f) LOAD(glUniformMatrix4fv)
    LOAD(glGenVertexArrays) LOAD(glBindVertexArray) LOAD(glDeleteVertexArrays)
    LOAD(glGenBuffers) LOAD(glBindBuffer) LOAD(glBufferData) LOAD(glBufferSubData)
    LOAD(glDeleteBuffers) LOAD(glEnableVertexAttribArray) LOAD(glVertexAttribPointer)
    LOAD(glActiveTexture) LOAD(glGenerateMipmap) LOAD(glVertexAttribDivisor)
    LOAD(glDrawArraysInstanced)
    #undef LOAD
    gl_loaded = true;
}

static const char* BSP_VERT_SRC = R"(#version 330 core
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
)";

static const char* BSP_FRAG_SRC = R"(#version 330 core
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
)";

static GLuint compile_shader(GLenum type, const char* source) {
    GLuint s = glCreateShader_(type);
    glShaderSource_(s, 1, &source, nullptr);
    glCompileShader_(s);
    GLint ok;
    glGetShaderiv_(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[512];
        glGetShaderInfoLog_(s, sizeof(log), nullptr, log);
        glDeleteShader_(s);
        throw std::runtime_error(std::string("Shader compile error: ") + log);
    }
    return s;
}

static GLuint create_program(const char* vert, const char* frag) {
    GLuint vs = compile_shader(GL_VERTEX_SHADER, vert);
    GLuint fs = compile_shader(GL_FRAGMENT_SHADER, frag);
    GLuint prog = glCreateProgram_();
    glAttachShader_(prog, vs);
    glAttachShader_(prog, fs);
    glLinkProgram_(prog);
    GLint ok;
    glGetProgramiv_(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[512];
        glGetProgramInfoLog_(prog, sizeof(log), nullptr, log);
        glDeleteProgram_(prog);
        throw std::runtime_error(std::string("Program link error: ") + log);
    }
    glDeleteShader_(vs);
    glDeleteShader_(fs);
    return prog;
}

GLRenderer::GLRenderer() {}
GLRenderer::~GLRenderer() { dispose(); }

void GLRenderer::init() {
    load_gl_functions();
    program_ = create_program(BSP_VERT_SRC, BSP_FRAG_SRC);
    uViewProj_ = glGetUniformLocation_(program_, "u_viewProj");
    uModel_ = glGetUniformLocation_(program_, "u_model");
    uTexture_ = glGetUniformLocation_(program_, "u_texture");
    uLightmap_ = glGetUniformLocation_(program_, "u_lightmap");
    uLightmapEnabled_ = glGetUniformLocation_(program_, "u_lightmapEnabled");

    fallbackTex_ = createFallback();

    glEnable(GL_DEPTH_TEST);
    glDepthFunc(GL_LEQUAL);
    glEnable(GL_CULL_FACE);
    glCullFace(GL_FRONT);
    glClearColor(0.05f, 0.05f, 0.08f, 1.0f);
}

GLuint GLRenderer::createFallback() {
    uint8_t pixel[4] = {128, 128, 128, 255};
    return uploadTexture(1, 1, pixel, true, false);
}

GLuint GLRenderer::uploadTexture(int w, int h, const uint8_t* rgba, bool repeat, bool smooth) {
    GLuint tex;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
    glGenerateMipmap_(GL_TEXTURE_2D);

    if (smooth) {
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    } else {
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST_MIPMAP_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    }
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, repeat ? GL_REPEAT : GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, repeat ? GL_REPEAT : GL_CLAMP_TO_EDGE);
    return tex;
}

void GLRenderer::uploadMesh(const BSPMesh& mesh,
                            const std::unordered_map<int, std::vector<uint8_t>>& textures,
                            const std::unordered_map<int, std::pair<int,int>>& texSizes) {
    dispose();
    totalTriangles = mesh.totalTriangles;

    // Upload diffuse textures
    for (auto& [idx, rgba] : textures) {
        auto it = texSizes.find(idx);
        if (it != texSizes.end()) {
            gpuTextures_[idx] = uploadTexture(it->second.first, it->second.second, rgba.data(), true, false);
        }
    }

    // Upload lightmap atlas
    if (!mesh.lightmapAtlas.atlasData.empty()) {
        int sz = mesh.lightmapAtlas.atlasSize;
        lightmapTex_ = uploadTexture(sz, sz, mesh.lightmapAtlas.atlasData.data(), false, true);
    }

    // Create VAOs
    const int STRIDE = 7 * 4;
    for (auto& group : mesh.groups) {
        DrawGroup dg;
        dg.texIndex = group.texIndex;
        dg.indexCount = group.indexCount;

        glGenVertexArrays_(1, &dg.vao);
        glBindVertexArray_(dg.vao);

        glGenBuffers_(1, &dg.vbo);
        glBindBuffer_(GL_ARRAY_BUFFER, dg.vbo);
        glBufferData_(GL_ARRAY_BUFFER, group.vertexData.size() * sizeof(float), group.vertexData.data(), GL_STATIC_DRAW);

        glEnableVertexAttribArray_(0);
        glVertexAttribPointer_(0, 3, GL_FLOAT, GL_FALSE, STRIDE, (void*)0);
        glEnableVertexAttribArray_(1);
        glVertexAttribPointer_(1, 2, GL_FLOAT, GL_FALSE, STRIDE, (void*)12);
        glEnableVertexAttribArray_(2);
        glVertexAttribPointer_(2, 2, GL_FLOAT, GL_FALSE, STRIDE, (void*)20);

        glGenBuffers_(1, &dg.ibo);
        glBindBuffer_(GL_ELEMENT_ARRAY_BUFFER, dg.ibo);
        glBufferData_(GL_ELEMENT_ARRAY_BUFFER, group.indexData.size() * sizeof(uint32_t), group.indexData.data(), GL_STATIC_DRAW);

        glBindVertexArray_(0);
        drawGroups_.push_back(dg);
    }
}

void GLRenderer::render(const Mat4& viewProj) {
    static const Mat4 IDENTITY = mat4_identity();

    glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    glUseProgram_(program_);
    glUniformMatrix4fv_(uViewProj_, 1, GL_FALSE, viewProj.data());
    glUniformMatrix4fv_(uModel_, 1, GL_FALSE, IDENTITY.data());

    glActiveTexture_(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, lightmapTex_ ? lightmapTex_ : fallbackTex_);
    glUniform1i_(uLightmap_, 1);

    glUniform1f_(uLightmapEnabled_, lightmapEnabled ? 1.0f : 0.0f);

    glActiveTexture_(GL_TEXTURE0);
    glUniform1i_(uTexture_, 0);

    for (auto& group : drawGroups_) {
        GLuint tex = fallbackTex_;
        auto it = gpuTextures_.find(group.texIndex);
        if (it != gpuTextures_.end()) tex = it->second;

        glBindTexture(GL_TEXTURE_2D, tex);
        glBindVertexArray_(group.vao);
        glDrawElements(GL_TRIANGLES, group.indexCount, GL_UNSIGNED_INT, 0);
    }
    glBindVertexArray_(0);
}

void GLRenderer::uploadTextureIfNeeded(int texIndex, int width, int height, const uint8_t* rgba) {
    if (gpuTextures_.count(texIndex)) return;
    gpuTextures_[texIndex] = uploadTexture(width, height, rgba, true, false);
}

void GLRenderer::uploadSubmodel(const std::string& name, const BSPMesh& mesh) {
    const int STRIDE = 7 * 4;
    SubmodelData sm;

    for (auto& group : mesh.groups) {
        DrawGroup dg;
        dg.texIndex = group.texIndex;
        dg.indexCount = group.indexCount;

        glGenVertexArrays_(1, &dg.vao);
        glBindVertexArray_(dg.vao);

        glGenBuffers_(1, &dg.vbo);
        glBindBuffer_(GL_ARRAY_BUFFER, dg.vbo);
        glBufferData_(GL_ARRAY_BUFFER, group.vertexData.size() * sizeof(float), group.vertexData.data(), GL_STATIC_DRAW);

        glEnableVertexAttribArray_(0);
        glVertexAttribPointer_(0, 3, GL_FLOAT, GL_FALSE, STRIDE, (void*)0);
        glEnableVertexAttribArray_(1);
        glVertexAttribPointer_(1, 2, GL_FLOAT, GL_FALSE, STRIDE, (void*)12);
        glEnableVertexAttribArray_(2);
        glVertexAttribPointer_(2, 2, GL_FLOAT, GL_FALSE, STRIDE, (void*)20);

        glGenBuffers_(1, &dg.ibo);
        glBindBuffer_(GL_ELEMENT_ARRAY_BUFFER, dg.ibo);
        glBufferData_(GL_ELEMENT_ARRAY_BUFFER, group.indexData.size() * sizeof(uint32_t), group.indexData.data(), GL_STATIC_DRAW);

        glBindVertexArray_(0);
        sm.groups.push_back(dg);
    }

    if (!mesh.lightmapAtlas.atlasData.empty()) {
        int sz = mesh.lightmapAtlas.atlasSize;
        sm.lmTex = uploadTexture(sz, sz, mesh.lightmapAtlas.atlasData.data(), false, true);
    }

    submodels_[name] = std::move(sm);
}

void GLRenderer::renderSubmodel(const Mat4& viewProj, const std::string& name, const Mat4& modelMatrix) {
    auto it = submodels_.find(name);
    if (it == submodels_.end()) return;
    auto& sm = it->second;

    static const Mat4 IDENTITY = mat4_identity();

    glUseProgram_(program_);
    glUniformMatrix4fv_(uViewProj_, 1, GL_FALSE, viewProj.data());
    glUniformMatrix4fv_(uModel_, 1, GL_FALSE, modelMatrix.data());
    glUniform1f_(uLightmapEnabled_, lightmapEnabled ? 1.0f : 0.0f);
    glUniform1i_(uTexture_, 0);
    glUniform1i_(uLightmap_, 1);

    glActiveTexture_(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, sm.lmTex ? sm.lmTex : (lightmapTex_ ? lightmapTex_ : fallbackTex_));

    glActiveTexture_(GL_TEXTURE0);
    for (auto& group : sm.groups) {
        GLuint tex = fallbackTex_;
        auto tit = gpuTextures_.find(group.texIndex);
        if (tit != gpuTextures_.end()) tex = tit->second;

        glBindTexture(GL_TEXTURE_2D, tex);
        glBindVertexArray_(group.vao);
        glDrawElements(GL_TRIANGLES, group.indexCount, GL_UNSIGNED_INT, 0);
    }
    glBindVertexArray_(0);
    glUniformMatrix4fv_(uModel_, 1, GL_FALSE, IDENTITY.data());
}

void GLRenderer::dispose() {
    for (auto& g : drawGroups_) {
        glDeleteVertexArrays_(1, &g.vao);
        glDeleteBuffers_(1, &g.vbo);
        glDeleteBuffers_(1, &g.ibo);
    }
    for (auto& [k, tex] : gpuTextures_) glDeleteTextures(1, &tex);
    if (lightmapTex_) { glDeleteTextures(1, &lightmapTex_); lightmapTex_ = 0; }
    for (auto& [name, sm] : submodels_) {
        for (auto& g : sm.groups) {
            glDeleteVertexArrays_(1, &g.vao);
            glDeleteBuffers_(1, &g.vbo);
            glDeleteBuffers_(1, &g.ibo);
        }
        if (sm.lmTex) glDeleteTextures(1, &sm.lmTex);
    }
    submodels_.clear();
    drawGroups_.clear();
    gpuTextures_.clear();
    totalTriangles = 0;
}
