#include "bsp_parser.h"
#include <cstring>
#include <stdexcept>

static int32_t read_i32(const uint8_t* p) { int32_t v; std::memcpy(&v, p, 4); return v; }
static uint32_t read_u32(const uint8_t* p) { uint32_t v; std::memcpy(&v, p, 4); return v; }
static int16_t read_i16(const uint8_t* p) { int16_t v; std::memcpy(&v, p, 2); return v; }
static uint16_t read_u16(const uint8_t* p) { uint16_t v; std::memcpy(&v, p, 2); return v; }
static float read_f32(const uint8_t* p) { float v; std::memcpy(&v, p, 4); return v; }

struct Lump {
    int32_t offset;
    int32_t length;
};

static Lump read_lump(const uint8_t* data, int index) {
    int base = 4 + index * 8;
    return { read_i32(data + base), read_i32(data + base + 4) };
}

static std::string read_string(const uint8_t* bytes, int offset, int maxLen) {
    std::string s;
    for (int i = 0; i < maxLen; i++) {
        uint8_t ch = bytes[offset + i];
        if (ch == 0) break;
        s += (char)ch;
    }
    return s;
}

enum LumpIndex {
    LUMP_ENTITIES = 0, LUMP_PLANES = 1, LUMP_TEXTURES = 2, LUMP_VERTEXES = 3,
    LUMP_VISIBILITY = 4, LUMP_NODES = 5, LUMP_TEXINFO = 6, LUMP_FACES = 7,
    LUMP_LIGHTING = 8, LUMP_CLIPNODES = 9, LUMP_LEAFS = 10, LUMP_MARKSURFACES = 11,
    LUMP_EDGES = 12, LUMP_SURFEDGES = 13, LUMP_MODELS = 14,
};

BSPData parse_bsp(const uint8_t* data, size_t size) {
    if (size < 4 + 15 * 8)
        throw std::runtime_error("BSP: file too small");

    int32_t version = read_i32(data);
    if (version != 29)
        throw std::runtime_error("BSP: unsupported version " + std::to_string(version));

    BSPData bsp;

    // Vertices
    {
        auto l = read_lump(data, LUMP_VERTEXES);
        int count = l.length / 12;
        bsp.vertices.resize(count * 3);
        for (int i = 0; i < count; i++) {
            auto p = data + l.offset + i * 12;
            bsp.vertices[i*3]   = read_f32(p);
            bsp.vertices[i*3+1] = read_f32(p+4);
            bsp.vertices[i*3+2] = read_f32(p+8);
        }
    }

    // Edges
    {
        auto l = read_lump(data, LUMP_EDGES);
        int count = l.length / 4;
        bsp.edges.resize(count * 2);
        for (int i = 0; i < count; i++) {
            auto p = data + l.offset + i * 4;
            bsp.edges[i*2]   = read_u16(p);
            bsp.edges[i*2+1] = read_u16(p+2);
        }
    }

    // Surfedges
    {
        auto l = read_lump(data, LUMP_SURFEDGES);
        int count = l.length / 4;
        bsp.surfedges.resize(count);
        for (int i = 0; i < count; i++) {
            bsp.surfedges[i] = read_i32(data + l.offset + i * 4);
        }
    }

    // Texinfo
    {
        auto l = read_lump(data, LUMP_TEXINFO);
        int count = l.length / 40;
        bsp.texinfo.resize(count);
        for (int i = 0; i < count; i++) {
            auto p = data + l.offset + i * 40;
            BSPTexInfo& ti = bsp.texinfo[i];
            for (int r = 0; r < 2; r++)
                for (int c = 0; c < 4; c++)
                    ti.vecs[r][c] = read_f32(p + (r*4+c)*4);
            ti.miptex = read_i32(p + 32);
            ti.flags  = read_i32(p + 36);
        }
    }

    // Faces
    {
        auto l = read_lump(data, LUMP_FACES);
        int count = l.length / 20;
        bsp.faces.resize(count);
        for (int i = 0; i < count; i++) {
            auto p = data + l.offset + i * 20;
            BSPFace& f = bsp.faces[i];
            f.planeNum  = read_i16(p);
            f.side      = read_i16(p+2);
            f.firstEdge = read_i32(p+4);
            f.numEdges  = read_i16(p+8);
            f.texinfo   = read_i16(p+10);
            f.styles[0] = p[12]; f.styles[1] = p[13];
            f.styles[2] = p[14]; f.styles[3] = p[15];
            f.lightofs  = read_i32(p+16);
        }
    }

    // Textures
    {
        auto l = read_lump(data, LUMP_TEXTURES);
        if (l.length >= 4) {
            auto base = data + l.offset;
            int numMiptex = read_i32(base);
            if (numMiptex > 0 && numMiptex <= 4096) {
                bsp.textures.resize(numMiptex);
                for (int i = 0; i < numMiptex; i++) {
                    int dataOfs = read_i32(base + 4 + i * 4);
                    if (dataOfs < 0 || dataOfs + 40 > l.length) continue;

                    auto tp = base + dataOfs;
                    BSPTexture& tex = bsp.textures[i];
                    tex.name = read_string(tp, 0, 16);
                    tex.width  = read_u32(tp + 16);
                    tex.height = read_u32(tp + 20);

                    uint32_t mipOfs = read_u32(tp + 24);
                    if (mipOfs > 0 && dataOfs + mipOfs + tex.width * tex.height <= (uint32_t)l.length) {
                        tex.pixels.assign(tp + mipOfs, tp + mipOfs + tex.width * tex.height);
                    }
                }
            }
        }
    }

    // Models
    {
        auto l = read_lump(data, LUMP_MODELS);
        int count = l.length / 64;
        bsp.models.resize(count);
        for (int i = 0; i < count; i++) {
            auto p = data + l.offset + i * 64;
            BSPModel& m = bsp.models[i];
            for (int j = 0; j < 3; j++) m.mins[j] = read_f32(p + j*4);
            for (int j = 0; j < 3; j++) m.maxs[j] = read_f32(p + 12 + j*4);
            for (int j = 0; j < 3; j++) m.origin[j] = read_f32(p + 24 + j*4);
            for (int j = 0; j < 4; j++) m.headnode[j] = read_i32(p + 36 + j*4);
            m.visleafs  = read_i32(p + 52);
            m.firstFace = read_i32(p + 56);
            m.numFaces  = read_i32(p + 60);
        }
    }

    // Entities
    {
        auto l = read_lump(data, LUMP_ENTITIES);
        auto p = data + l.offset;
        bsp.entities.clear();
        for (int i = 0; i < l.length; i++) {
            if (p[i] == 0) break;
            bsp.entities += (char)p[i];
        }
    }

    // Lighting
    {
        auto l = read_lump(data, LUMP_LIGHTING);
        if (l.length > 0) {
            bsp.lighting.assign(data + l.offset, data + l.offset + l.length);
        }
    }

    return bsp;
}
