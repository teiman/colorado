#include "pak_reader.h"
#include <cstring>
#include <algorithm>
#include <cctype>

static int32_t read_i32(const uint8_t* p) {
    int32_t v;
    std::memcpy(&v, p, 4);
    return v;
}

std::vector<PakEntry> list_pak_entries(const uint8_t* data, size_t size) {
    std::vector<PakEntry> entries;
    if (size < 12) return entries;

    // Check magic "PACK"
    if (data[0] != 'P' || data[1] != 'A' || data[2] != 'C' || data[3] != 'K')
        return entries;

    int32_t dir_offset = read_i32(data + 4);
    int32_t dir_length = read_i32(data + 8);
    int num_entries = dir_length / 64;

    for (int i = 0; i < num_entries; i++) {
        size_t base = dir_offset + i * 64;
        if (base + 64 > size) break;

        char name[57] = {};
        std::memcpy(name, data + base, 56);
        name[56] = 0;

        PakEntry e;
        e.name = name;
        e.offset = read_i32(data + base + 56);
        e.length = read_i32(data + base + 60);
        entries.push_back(std::move(e));
    }
    return entries;
}

std::vector<uint8_t> extract_pak_entry(const uint8_t* data, const PakEntry& entry) {
    return std::vector<uint8_t>(data + entry.offset, data + entry.offset + entry.length);
}

const PakEntry* find_pak_entry(const std::vector<PakEntry>& entries, const std::string& name) {
    std::string lower_name = name;
    std::transform(lower_name.begin(), lower_name.end(), lower_name.begin(),
                   [](unsigned char c){ return std::tolower(c); });

    for (auto& e : entries) {
        std::string lower_entry = e.name;
        std::transform(lower_entry.begin(), lower_entry.end(), lower_entry.begin(),
                       [](unsigned char c){ return std::tolower(c); });
        if (lower_entry == lower_name) return &e;
    }
    return nullptr;
}
