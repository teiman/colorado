#pragma once
#include <vector>
#include <cstdint>

struct DemFrame {
    float viewAngles[3];
    int msgOffset;
    int msgSize;
};

struct DemData {
    int cdTrack;
    std::vector<DemFrame> frames;
};

DemData parse_dem_frames(const uint8_t* data, size_t size);
