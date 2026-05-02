#pragma once
#include "bsp_mesh.h"
#include "math_utils.h"
#include <unordered_map>
#include <cstdint>

// Forward declare GL types to avoid including GL headers in the header
typedef unsigned int GLuint;
typedef int GLint;

struct DrawGroup {
    GLuint vao, vbo, ibo;
    int indexCount;
    int texIndex;
};

struct SubmodelData {
    std::vector<DrawGroup> groups;
    GLuint lmTex = 0;
};

class GLRenderer {
public:
    GLRenderer();
    ~GLRenderer();

    void init();
    void uploadMesh(const BSPMesh& mesh, const std::unordered_map<int, std::vector<uint8_t>>& textures,
                    const std::unordered_map<int, std::pair<int,int>>& texSizes);
    void render(const Mat4& viewProj);
    void uploadSubmodel(const std::string& name, const BSPMesh& mesh);
    void renderSubmodel(const Mat4& viewProj, const std::string& name, const Mat4& modelMatrix);
    void uploadTextureIfNeeded(int texIndex, int width, int height, const uint8_t* rgba);
    void dispose();

    bool lightmapEnabled = true;
    int totalTriangles = 0;

private:
    GLuint program_ = 0;
    GLint uViewProj_ = -1, uModel_ = -1, uTexture_ = -1, uLightmap_ = -1, uLightmapEnabled_ = -1;
    std::vector<DrawGroup> drawGroups_;
    std::unordered_map<int, GLuint> gpuTextures_;
    GLuint lightmapTex_ = 0;
    GLuint fallbackTex_ = 0;
    std::unordered_map<std::string, SubmodelData> submodels_;

    GLuint uploadTexture(int w, int h, const uint8_t* rgba, bool repeat, bool smooth);
    GLuint createFallback();
};
