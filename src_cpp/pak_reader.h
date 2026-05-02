#pragma once
#include <vector>
#include <string>
#include <cstdint>

struct PakEntry {
    std::string name;
    int32_t offset;
    int32_t length;
};

std::vector<PakEntry> list_pak_entries(const uint8_t* data, size_t size);
std::vector<uint8_t> extract_pak_entry(const uint8_t* data, const PakEntry& entry);
const PakEntry* find_pak_entry(const std::vector<PakEntry>& entries, const std::string& name);
