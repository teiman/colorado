#include "dem_parser.h"
#include <cstring>
#include <cstdlib>

static int32_t read_i32(const uint8_t* p) { int32_t v; std::memcpy(&v, p, 4); return v; }
static float read_f32(const uint8_t* p) { float v; std::memcpy(&v, p, 4); return v; }

DemData parse_dem_frames(const uint8_t* data, size_t size) {
    DemData dem;
    dem.cdTrack = -1;

    // Parse header: ASCII line ending with \n
    size_t i = 0;
    char line[65] = {};
    while (i < size && i < 64) {
        if (data[i] == 0x0A) { i++; break; }
        line[i] = (char)data[i];
        i++;
    }
    dem.cdTrack = std::atoi(line);

    size_t ofs = i;
    while (ofs + 16 <= size) {
        int msgSize = read_i32(data + ofs);
        ofs += 4;

        DemFrame frame;
        frame.viewAngles[0] = read_f32(data + ofs);
        frame.viewAngles[1] = read_f32(data + ofs + 4);
        frame.viewAngles[2] = read_f32(data + ofs + 8);
        ofs += 12;

        if (msgSize <= 0 || ofs + msgSize > size) break;

        frame.msgOffset = (int)ofs;
        frame.msgSize = msgSize;
        dem.frames.push_back(frame);

        ofs += msgSize;
    }

    return dem;
}
