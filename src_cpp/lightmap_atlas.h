#pragma once
#include "bsp_parser.h"
#include <vector>
#include <unordered_map>
#include <cstdint>

struct FaceAtlasInfo {
    int x, y;   // position in atlas
    int w, h;   // lightmap size
    int bmins, bmint; // texel-space minimums
};

struct LightmapAtlas {
    std::vector<uint8_t> atlasData; // RGBA
    int atlasSize;
    std::unordered_map<int, FaceAtlasInfo> faceAtlasInfo;
};

LightmapAtlas build_lightmap_atlas(const BSPData& bsp, const std::vector<int>& faceIndices);
