#include "lightmap_atlas.h"
#include <cmath>
#include <algorithm>
#include <cstdio>

static const int ATLAS_SIZE = 4096;

struct FaceLMSize {
    int w, h, bmins, bmint;
};

static FaceLMSize face_lightmap_size(const BSPData& bsp, int fi) {
    const BSPFace& face = bsp.faces[fi];
    const BSPTexInfo& ti = bsp.texinfo[face.texinfo];

    float sMin = 1e18f, sMax = -1e18f;
    float tMin = 1e18f, tMax = -1e18f;

    for (int e = 0; e < face.numEdges; e++) {
        int surfedge = bsp.surfedges[face.firstEdge + e];
        int vertIdx;
        if (surfedge >= 0) vertIdx = bsp.edges[surfedge * 2];
        else               vertIdx = bsp.edges[(-surfedge) * 2 + 1];

        float vx = bsp.vertices[vertIdx * 3];
        float vy = bsp.vertices[vertIdx * 3 + 1];
        float vz = bsp.vertices[vertIdx * 3 + 2];

        float s = ti.vecs[0][0]*vx + ti.vecs[0][1]*vy + ti.vecs[0][2]*vz + ti.vecs[0][3];
        float t = ti.vecs[1][0]*vx + ti.vecs[1][1]*vy + ti.vecs[1][2]*vz + ti.vecs[1][3];

        sMin = std::min(sMin, s); sMax = std::max(sMax, s);
        tMin = std::min(tMin, t); tMax = std::max(tMax, t);
    }

    int bmins = (int)std::floor(sMin / 16.0f);
    int bmint = (int)std::floor(tMin / 16.0f);
    int bmaxs = (int)std::ceil(sMax / 16.0f);
    int bmaxt = (int)std::ceil(tMax / 16.0f);

    return { bmaxs - bmins + 1, bmaxt - bmint + 1, bmins, bmint };
}

// Simple shelf-based packer
struct ShelfPacker {
    int size;
    int shelfY = 0, shelfH = 0, curX = 0;

    ShelfPacker(int sz) : size(sz) {}

    bool pack(int w, int h, int& outX, int& outY) {
        int pw = w + 1, ph = h + 1;
        if (curX + pw > size) {
            shelfY += shelfH;
            shelfH = 0;
            curX = 0;
        }
        if (shelfY + ph > size) return false;
        outX = curX;
        outY = shelfY;
        curX += pw;
        if (ph > shelfH) shelfH = ph;
        return true;
    }
};

LightmapAtlas build_lightmap_atlas(const BSPData& bsp, const std::vector<int>& faceIndices) {
    LightmapAtlas atlas;
    atlas.atlasSize = ATLAS_SIZE;
    atlas.atlasData.resize(ATLAS_SIZE * ATLAS_SIZE * 4, 0);

    // Alpha = 255 everywhere
    for (size_t i = 3; i < atlas.atlasData.size(); i += 4)
        atlas.atlasData[i] = 255;

    // Reserved fullbright pixel at (0,0)
    atlas.atlasData[0] = 127;
    atlas.atlasData[1] = 127;
    atlas.atlasData[2] = 127;
    atlas.atlasData[3] = 255;

    ShelfPacker packer(ATLAS_SIZE);
    packer.curX = 2;

    int packed = 0;
    for (int fi : faceIndices) {
        const BSPFace& face = bsp.faces[fi];
        if (face.lightofs < 0 || bsp.lighting.empty()) continue;

        const BSPTexInfo& ti = bsp.texinfo[face.texinfo];
        if (ti.flags & 1) continue;

        auto [w, h, bmins, bmint] = face_lightmap_size(bsp, fi);
        if (w <= 0 || h <= 0 || w > 128 || h > 128) continue;

        int px, py;
        if (!packer.pack(w, h, px, py)) continue;

        // Copy lightmap samples
        int srcOfs = face.lightofs;
        for (int ty = 0; ty < h; ty++) {
            for (int tx = 0; tx < w; tx++) {
                int srcIdx = srcOfs + ty * w + tx;
                if (srcIdx < 0 || srcIdx >= (int)bsp.lighting.size()) continue;

                uint8_t lum = bsp.lighting[srcIdx];
                int dstIdx = ((py + ty) * ATLAS_SIZE + (px + tx)) * 4;
                atlas.atlasData[dstIdx]     = lum;
                atlas.atlasData[dstIdx + 1] = lum;
                atlas.atlasData[dstIdx + 2] = lum;
                atlas.atlasData[dstIdx + 3] = 255;
            }
        }

        atlas.faceAtlasInfo[fi] = { px, py, w, h, bmins, bmint };
        packed++;
    }

    std::printf("Lightmap atlas: %d/%d faces packed into %dx%d\n",
                packed, (int)faceIndices.size(), ATLAS_SIZE, ATLAS_SIZE);
    return atlas;
}
