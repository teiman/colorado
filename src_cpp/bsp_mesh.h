#pragma once
#include "bsp_parser.h"
#include "lightmap_atlas.h"
#include <vector>
#include <cstdint>

struct MeshGroup {
    int texIndex;
    std::vector<float> vertexData;     // interleaved: pos(3) + uv(2) + lm(2) = 7 floats
    std::vector<uint32_t> indexData;
    int vertexCount;
    int indexCount;
};

struct BSPMesh {
    std::vector<MeshGroup> groups;
    int totalTriangles;
    LightmapAtlas lightmapAtlas;
};

BSPMesh build_bsp_mesh(const BSPData& bsp);
BSPMesh build_submodel_mesh(const BSPData& bsp, int modelIndex);

// Convert palette-indexed texture to RGBA
std::vector<uint8_t> texture_to_rgba(const BSPTexture& tex);
