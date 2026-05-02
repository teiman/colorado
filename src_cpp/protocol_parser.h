#pragma once
#include <vector>
#include <string>
#include <unordered_map>
#include <cstdint>

// Temp entity types
enum TE_Type {
    TE_SPIKE = 0, TE_SUPERSPIKE = 1, TE_GUNSHOT = 2, TE_EXPLOSION = 3,
    TE_TAREXPLOSION = 4, TE_LIGHTNING1 = 5, TE_LIGHTNING2 = 6,
    TE_WIZSPIKE = 7, TE_KNIGHTSPIKE = 8, TE_LIGHTNING3 = 9,
    TE_LAVASPLASH = 10, TE_TELEPORT = 11, TE_EXPLOSION2 = 12, TE_BEAM = 13,
};

struct TempEvent {
    int type;
    float pos[3];
};

struct EntityState {
    int modelindex = 0;
    int frame = 0;
    int skin = 0;
    int effects = 0;
    float origin[3] = {};
    float angles[3] = {};
    int colormap = 0;
    bool active = false;
};

struct ServerInfo {
    int protocol;
    int gameType;
    std::string mapPath;
};

struct DemoState {
    float time = 0;
    std::unordered_map<int, EntityState> entities;
    std::unordered_map<int, EntityState> baselines;
    std::vector<std::string> modelPrecache;
    std::vector<std::string> soundPrecache;
    int viewEntity = 0;
    float viewAngles[3] = {};
    ServerInfo serverInfo;
    bool hasServerInfo = false;
    int intermission = 0;
    std::string levelName;
    int maxClients = 0;
    std::vector<TempEvent> tempEvents;
    std::vector<EntityState> staticEntities;

    EntityState& get_or_create_entity(int num);
    void reset();
};

bool parse_frame_messages(const uint8_t* data, int offset, int length, DemoState& state);
