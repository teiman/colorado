#pragma once
#include <vector>
#include <string>
#include <cstdint>
#include <array>

struct BSPFace {
    int16_t planeNum;
    int16_t side;
    int32_t firstEdge;
    int16_t numEdges;
    int16_t texinfo;
    uint8_t styles[4];
    int32_t lightofs;
};

struct BSPTexInfo {
    float vecs[2][4]; // S and T texture vectors
    int32_t miptex;
    int32_t flags;
};

struct BSPTexture {
    std::string name;
    uint32_t width;
    uint32_t height;
    std::vector<uint8_t> pixels; // palette indices, mip level 0
};

struct BSPModel {
    float mins[3];
    float maxs[3];
    float origin[3];
    int32_t headnode[4];
    int32_t visleafs;
    int32_t firstFace;
    int32_t numFaces;
};

struct BSPData {
    std::vector<float> vertices;       // flat x,y,z
    std::vector<uint16_t> edges;       // pairs v0,v1
    std::vector<int32_t> surfedges;
    std::vector<BSPFace> faces;
    std::vector<BSPTexInfo> texinfo;
    std::vector<BSPTexture> textures;  // some may be empty (WAD refs)
    std::vector<BSPModel> models;
    std::vector<uint8_t> lighting;
    std::string entities;
};

BSPData parse_bsp(const uint8_t* data, size_t size);
