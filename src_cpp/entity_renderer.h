#pragma once
#include "mdl_parser.h"
#include "protocol_parser.h"
#include "math_utils.h"
#include <unordered_map>
#include <string>
#include <cstdint>

typedef unsigned int GLuint;
typedef int GLint;

struct GPUFrameData {
    GLuint vao, vbo, ibo;
    int indexCount;
};

struct GPUModel {
    MDLModel mdl;
    GLuint texture = 0;
    std::unordered_map<int, GPUFrameData> frameVAOs;
};

struct LerpSnap {
    float prev[6]; // x,y,z, a0,a1,a2
    float curr[6];
};

class EntityRenderer {
public:
    EntityRenderer();
    void init();
    void loadModelFromData(const std::string& path, const uint8_t* data, size_t size);

    void render(const Mat4& viewProj, const std::unordered_map<int, EntityState>& entities,
                const std::vector<std::string>& modelPrecache, int viewEntity,
                const std::unordered_map<int, LerpSnap>* lerpData, float lerpT);

    void renderStatic(const Mat4& viewProj, const std::vector<EntityState>& staticEntities,
                      const std::vector<std::string>& modelPrecache);

    void dispose();

private:
    GLuint program_ = 0;
    GLint uViewProj_ = -1, uModel_ = -1, uTexture_ = -1;
    std::unordered_map<std::string, GPUModel> models_;
    GLuint fallbackTex_ = 0;

    GPUFrameData& getFrame(GPUModel& gm, int frameIndex);
    void renderEntity(const Mat4& viewProj, const float* origin, const float* angles,
                      GPUModel& gm, int frame);
};
