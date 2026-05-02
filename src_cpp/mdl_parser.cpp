#include "mdl_parser.h"
#include "quake_palette.h"
#include <cstring>
#include <stdexcept>
#include <algorithm>

static int32_t read_i32(const uint8_t* p) { int32_t v; std::memcpy(&v, p, 4); return v; }
static float read_f32(const uint8_t* p) { float v; std::memcpy(&v, p, 4); return v; }

MDLModel parse_mdl(const uint8_t* data, size_t size) {
    if (size < 84) throw std::runtime_error("MDL: file too small");

    size_t ofs = 0;
    auto ri32 = [&]() -> int32_t { int32_t v = read_i32(data + ofs); ofs += 4; return v; };
    auto rf32 = [&]() -> float   { float v = read_f32(data + ofs);   ofs += 4; return v; };
    auto ru8  = [&]() -> uint8_t { return data[ofs++]; };

    int ident = ri32();
    if (ident != 0x4F504449) throw std::runtime_error("Not a valid MDL file");
    int version = ri32();
    if (version != 6) throw std::runtime_error("MDL: unsupported version");

    MDLModel mdl;
    auto& h = mdl.header;
    for (int i = 0; i < 3; i++) h.scale[i] = rf32();
    for (int i = 0; i < 3; i++) h.origin[i] = rf32();
    h.boundingRadius = rf32();
    for (int i = 0; i < 3; i++) h.eyePosition[i] = rf32();
    h.numSkins = ri32(); h.skinWidth = ri32(); h.skinHeight = ri32();
    h.numVerts = ri32(); h.numTris = ri32(); h.numFrames = ri32();
    h.syncType = ri32(); h.flags = ri32(); h.size = rf32();

    // Skins
    for (int i = 0; i < h.numSkins; i++) {
        int group = ri32();
        if (group == 0) {
            MDLSkin skin;
            int sz = h.skinWidth * h.skinHeight;
            skin.indices.assign(data + ofs, data + ofs + sz);
            ofs += sz;
            mdl.skins.push_back(std::move(skin));
        } else {
            int numGroup = ri32();
            ofs += numGroup * 4; // skip intervals
            for (int j = 0; j < numGroup; j++) {
                MDLSkin skin;
                int sz = h.skinWidth * h.skinHeight;
                skin.indices.assign(data + ofs, data + ofs + sz);
                ofs += sz;
                mdl.skins.push_back(std::move(skin));
            }
        }
    }

    // Texture coordinates
    mdl.texCoords.resize(h.numVerts);
    for (int i = 0; i < h.numVerts; i++) {
        mdl.texCoords[i].onseam = ri32();
        mdl.texCoords[i].s = ri32();
        mdl.texCoords[i].t = ri32();
    }

    // Triangles
    mdl.triangles.resize(h.numTris);
    for (int i = 0; i < h.numTris; i++) {
        mdl.triangles[i].facesFront = ri32();
        mdl.triangles[i].vertices[0] = ri32();
        mdl.triangles[i].vertices[1] = ri32();
        mdl.triangles[i].vertices[2] = ri32();
    }

    // Frames
    for (int i = 0; i < h.numFrames; i++) {
        int frameType = ri32();
        if (frameType == 0) {
            // Simple frame
            ofs += 4 + 4; // bboxmin, bboxmax (each 3 bytes + 1 normal index = 4 bytes)
            char name[17] = {};
            std::memcpy(name, data + ofs, 16);
            ofs += 16;

            MDLFrame frame;
            frame.name = name;
            frame.vertices.resize(h.numVerts * 3);
            for (int v = 0; v < h.numVerts; v++) {
                uint8_t cx = data[ofs++], cy = data[ofs++], cz = data[ofs++];
                ofs++; // normal index
                frame.vertices[v*3]   = cx * h.scale[0] + h.origin[0];
                frame.vertices[v*3+1] = cy * h.scale[1] + h.origin[1];
                frame.vertices[v*3+2] = cz * h.scale[2] + h.origin[2];
            }
            mdl.frames.push_back(std::move(frame));
        } else {
            int numGroup = ri32();
            ofs += 4 + 4; // bboxmin + bboxmax
            ofs += numGroup * 4; // intervals
            for (int j = 0; j < numGroup; j++) {
                ofs += 4 + 4; // frame bboxmin, bboxmax
                char name[17] = {};
                std::memcpy(name, data + ofs, 16);
                ofs += 16;

                MDLFrame frame;
                frame.name = name;
                frame.vertices.resize(h.numVerts * 3);
                for (int v = 0; v < h.numVerts; v++) {
                    uint8_t cx = data[ofs++], cy = data[ofs++], cz = data[ofs++];
                    ofs++; // normal index
                    frame.vertices[v*3]   = cx * h.scale[0] + h.origin[0];
                    frame.vertices[v*3+1] = cy * h.scale[1] + h.origin[1];
                    frame.vertices[v*3+2] = cz * h.scale[2] + h.origin[2];
                }
                mdl.frames.push_back(std::move(frame));
            }
        }
    }

    return mdl;
}

MDLMesh build_mdl_mesh(const MDLModel& mdl, int frameIndex) {
    const auto& h = mdl.header;
    int fi = std::min(frameIndex, (int)mdl.frames.size() - 1);
    if (fi < 0) fi = 0;
    const auto& frame = mdl.frames[fi];

    int vertCount = (int)mdl.triangles.size() * 3;
    MDLMesh mesh;
    mesh.vertexData.resize(vertCount * 5);
    mesh.indexData.resize(vertCount);
    mesh.vertexCount = vertCount;
    mesh.indexCount = vertCount;

    int vi = 0;
    for (auto& tri : mdl.triangles) {
        for (int j = 0; j < 3; j++) {
            int vIdx = tri.vertices[j];
            float px = frame.vertices[vIdx*3];
            float py = frame.vertices[vIdx*3+1];
            float pz = frame.vertices[vIdx*3+2];

            const auto& tc = mdl.texCoords[vIdx];
            int s = tc.s;
            int t = tc.t;
            if (tc.onseam && !tri.facesFront) s += h.skinWidth / 2;
            float u = (s + 0.5f) / h.skinWidth;
            float v = (t + 0.5f) / h.skinHeight;

            int base = vi * 5;
            mesh.vertexData[base]   = px;
            mesh.vertexData[base+1] = py;
            mesh.vertexData[base+2] = pz;
            mesh.vertexData[base+3] = u;
            mesh.vertexData[base+4] = v;

            mesh.indexData[vi] = (uint16_t)vi;
            vi++;
        }
    }

    return mesh;
}

std::vector<uint8_t> skin_to_rgba(const MDLSkin& skin, int width, int height) {
    std::vector<uint8_t> rgba(width * height * 4);
    for (int i = 0; i < (int)skin.indices.size(); i++) {
        const uint8_t* c = QUAKE_PALETTE[skin.indices[i]];
        rgba[i*4]   = c[0];
        rgba[i*4+1] = c[1];
        rgba[i*4+2] = c[2];
        rgba[i*4+3] = 255;
    }
    return rgba;
}
