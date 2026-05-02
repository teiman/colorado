#pragma once
#include <vector>
#include <string>
#include <cstdint>

struct MDLHeader {
    float scale[3];
    float origin[3];
    float boundingRadius;
    float eyePosition[3];
    int numSkins, skinWidth, skinHeight;
    int numVerts, numTris, numFrames;
    int syncType, flags;
    float size;
};

struct MDLSkin {
    std::vector<uint8_t> indices; // palette indices
};

struct MDLTexCoord {
    int onseam, s, t;
};

struct MDLTriangle {
    int facesFront;
    int vertices[3];
};

struct MDLFrame {
    std::string name;
    std::vector<float> vertices; // flat x,y,z per vertex
};

struct MDLModel {
    MDLHeader header;
    std::vector<MDLSkin> skins;
    std::vector<MDLTexCoord> texCoords;
    std::vector<MDLTriangle> triangles;
    std::vector<MDLFrame> frames;
};

struct MDLMesh {
    std::vector<float> vertexData;    // pos(3) + uv(2) = 5 floats per vertex
    std::vector<uint16_t> indexData;
    int vertexCount;
    int indexCount;
};

MDLModel parse_mdl(const uint8_t* data, size_t size);
MDLMesh build_mdl_mesh(const MDLModel& mdl, int frameIndex = 0);
std::vector<uint8_t> skin_to_rgba(const MDLSkin& skin, int width, int height);
