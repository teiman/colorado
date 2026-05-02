#include "protocol_parser.h"
#include <cstring>
#include <cstdio>

// Entity update flags
enum {
    U_MOREBITS   = 1 << 0, U_ORIGIN1  = 1 << 1, U_ORIGIN2    = 1 << 2,
    U_ORIGIN3    = 1 << 3, U_ANGLE2   = 1 << 4, U_NOLERP     = 1 << 5,
    U_FRAME      = 1 << 6, U_SIGNAL   = 1 << 7, U_ANGLE1     = 1 << 8,
    U_ANGLE3     = 1 << 9, U_MODEL    = 1 << 10, U_COLORMAP   = 1 << 11,
    U_SKIN       = 1 << 12, U_EFFECTS  = 1 << 13, U_LONGENTITY = 1 << 14,
};

// Client data flags
enum {
    SU_VIEWHEIGHT = 1<<0, SU_IDEALPITCH = 1<<1,
    SU_PUNCH1 = 1<<2, SU_PUNCH2 = 1<<3, SU_PUNCH3 = 1<<4,
    SU_VELOCITY1 = 1<<5, SU_VELOCITY2 = 1<<6, SU_VELOCITY3 = 1<<7,
    SU_ITEMS = 1<<9, SU_ONGROUND = 1<<10, SU_INWATER = 1<<11,
    SU_WEAPONFRAME = 1<<12, SU_ARMOR = 1<<13, SU_WEAPON = 1<<14,
};

enum {
    SND_VOLUME = 1<<0, SND_ATTENUATION = 1<<1, SND_LOOPING = 1<<2,
};

enum SVC {
    SVC_BAD=0, SVC_NOP=1, SVC_DISCONNECT=2, SVC_UPDATESTAT=3, SVC_VERSION=4,
    SVC_SETVIEW=5, SVC_SOUND=6, SVC_TIME=7, SVC_PRINT=8, SVC_STUFFTEXT=9,
    SVC_SETANGLE=10, SVC_SERVERINFO=11, SVC_LIGHTSTYLE=12, SVC_UPDATENAME=13,
    SVC_UPDATEFRAGS=14, SVC_CLIENTDATA=15, SVC_STOPSOUND=16, SVC_UPDATECOLORS=17,
    SVC_PARTICLE=18, SVC_DAMAGE=19, SVC_SPAWNSTATIC=20,
    SVC_SPAWNBASELINE=22, SVC_TEMP_ENTITY=23, SVC_SETPAUSE=24, SVC_SIGNONNUM=25,
    SVC_CENTERPRINT=26, SVC_KILLEDMONSTER=27, SVC_FOUNDSECRET=28,
    SVC_SPAWNSTATICSOUND=29, SVC_INTERMISSION=30, SVC_FINALE=31,
    SVC_CDTRACK=32, SVC_SELLSCREEN=33, SVC_CUTSCENE=34,
};

// Message reader
class MsgReader {
    const uint8_t* data_;
    int ofs_, end_;
public:
    bool bad = false;

    MsgReader(const uint8_t* data, int offset, int length)
        : data_(data), ofs_(offset), end_(offset + length) {}

    int remaining() const { return end_ - ofs_; }

    uint8_t readByte() {
        if (ofs_ >= end_) { bad = true; return 0; }
        return data_[ofs_++];
    }
    int8_t readChar() {
        if (ofs_ >= end_) { bad = true; return 0; }
        return (int8_t)data_[ofs_++];
    }
    int16_t readShort() {
        if (ofs_ + 2 > end_) { bad = true; return 0; }
        int16_t v; std::memcpy(&v, data_ + ofs_, 2); ofs_ += 2; return v;
    }
    int32_t readLong() {
        if (ofs_ + 4 > end_) { bad = true; return 0; }
        int32_t v; std::memcpy(&v, data_ + ofs_, 4); ofs_ += 4; return v;
    }
    float readFloat() {
        if (ofs_ + 4 > end_) { bad = true; return 0; }
        float v; std::memcpy(&v, data_ + ofs_, 4); ofs_ += 4; return v;
    }
    float readCoord() { return readShort() * (1.0f / 8.0f); }
    float readAngle() { return readByte() * (360.0f / 256.0f); }

    std::string readString() {
        std::string s;
        while (ofs_ < end_) {
            uint8_t ch = data_[ofs_++];
            if (ch == 0) break;
            s += (char)ch;
        }
        return s;
    }
};

void DemoState::reset() {
    time = 0;
    entities.clear();
    baselines.clear();
    modelPrecache.clear();
    soundPrecache.clear();
    viewEntity = 0;
    viewAngles[0] = viewAngles[1] = viewAngles[2] = 0;
    hasServerInfo = false;
    intermission = 0;
    levelName.clear();
    maxClients = 0;
    tempEvents.clear();
    staticEntities.clear();
}

EntityState& DemoState::get_or_create_entity(int num) {
    auto it = entities.find(num);
    if (it != entities.end()) return it->second;

    EntityState ent;
    auto bit = baselines.find(num);
    if (bit != baselines.end()) {
        ent = bit->second;
    }
    ent.active = true;
    entities[num] = ent;
    return entities[num];
}

static EntityState parse_baseline(MsgReader& msg) {
    EntityState b;
    b.modelindex = msg.readByte();
    b.frame = msg.readByte();
    b.colormap = msg.readByte();
    b.skin = msg.readByte();
    for (int i = 0; i < 3; i++) {
        b.origin[i] = msg.readCoord();
        b.angles[i] = msg.readAngle();
    }
    return b;
}

static void parse_entity_update(MsgReader& msg, DemoState& state, int bits) {
    if (bits & U_MOREBITS) bits |= msg.readByte() << 8;

    int num = (bits & U_LONGENTITY) ? msg.readShort() : msg.readByte();
    auto& ent = state.get_or_create_entity(num);

    if (bits & U_MODEL)    ent.modelindex = msg.readByte();
    if (bits & U_FRAME)    ent.frame = msg.readByte();
    if (bits & U_COLORMAP) ent.colormap = msg.readByte();
    if (bits & U_SKIN)     ent.skin = msg.readByte();
    if (bits & U_EFFECTS)  ent.effects = msg.readByte();

    if (bits & U_ORIGIN1)  ent.origin[0] = msg.readCoord();
    if (bits & U_ANGLE1)   ent.angles[0] = msg.readAngle();
    if (bits & U_ORIGIN2)  ent.origin[1] = msg.readCoord();
    if (bits & U_ANGLE2)   ent.angles[1] = msg.readAngle();
    if (bits & U_ORIGIN3)  ent.origin[2] = msg.readCoord();
    if (bits & U_ANGLE3)   ent.angles[2] = msg.readAngle();

    ent.active = true;
}

static void parse_clientdata(MsgReader& msg, int bits) {
    if (bits & SU_VIEWHEIGHT)  msg.readChar();
    if (bits & SU_IDEALPITCH)  msg.readChar();
    for (int i = 0; i < 3; i++) {
        if (bits & (SU_PUNCH1 << i))    msg.readChar();
        if (bits & (SU_VELOCITY1 << i)) msg.readChar();
    }
    msg.readLong(); // items
    if (bits & SU_WEAPONFRAME) msg.readByte();
    if (bits & SU_ARMOR)       msg.readByte();
    if (bits & SU_WEAPON)      msg.readByte();
    msg.readShort(); // health
    msg.readByte(); msg.readByte(); msg.readByte(); msg.readByte(); msg.readByte(); // ammo
    msg.readByte(); // active weapon
}

static void parse_sound(MsgReader& msg) {
    int fieldMask = msg.readByte();
    if (fieldMask & SND_VOLUME) msg.readByte();
    if (fieldMask & SND_ATTENUATION) msg.readByte();
    msg.readShort(); msg.readByte();
    msg.readCoord(); msg.readCoord(); msg.readCoord();
}

static void parse_temp_entity(MsgReader& msg, DemoState& state) {
    int type = msg.readByte();
    switch (type) {
        case TE_SPIKE: case TE_SUPERSPIKE: case TE_GUNSHOT:
        case TE_EXPLOSION: case TE_TAREXPLOSION:
        case TE_WIZSPIKE: case TE_KNIGHTSPIKE:
        case TE_LAVASPLASH: case TE_TELEPORT: {
            TempEvent e;
            e.type = type;
            e.pos[0] = msg.readCoord();
            e.pos[1] = msg.readCoord();
            e.pos[2] = msg.readCoord();
            state.tempEvents.push_back(e);
            break;
        }
        case TE_LIGHTNING1: case TE_LIGHTNING2: case TE_LIGHTNING3: case TE_BEAM:
            msg.readShort();
            msg.readCoord(); msg.readCoord(); msg.readCoord();
            msg.readCoord(); msg.readCoord(); msg.readCoord();
            break;
        case TE_EXPLOSION2: {
            TempEvent e;
            e.type = type;
            e.pos[0] = msg.readCoord();
            e.pos[1] = msg.readCoord();
            e.pos[2] = msg.readCoord();
            msg.readByte(); msg.readByte();
            state.tempEvents.push_back(e);
            break;
        }
        default:
            std::fprintf(stderr, "Unknown temp_entity type: %d\n", type);
            break;
    }
}

static void parse_server_info(MsgReader& msg, DemoState& state) {
    int protocol = msg.readLong();
    state.maxClients = msg.readByte();
    int gameType = msg.readByte();
    state.levelName = msg.readString();

    state.modelPrecache.clear();
    state.modelPrecache.push_back(""); // index 0 empty
    while (true) {
        auto s = msg.readString();
        if (s.empty()) break;
        state.modelPrecache.push_back(s);
    }

    state.soundPrecache.clear();
    state.soundPrecache.push_back("");
    while (true) {
        auto s = msg.readString();
        if (s.empty()) break;
        state.soundPrecache.push_back(s);
    }

    state.serverInfo.protocol = protocol;
    state.serverInfo.gameType = gameType;
    state.serverInfo.mapPath = state.modelPrecache.size() > 1 ? state.modelPrecache[1] : "";
    state.hasServerInfo = true;
}

bool parse_frame_messages(const uint8_t* data, int offset, int length, DemoState& state) {
    MsgReader msg(data, offset, length);

    while (msg.remaining() > 0 && !msg.bad) {
        uint8_t cmd = msg.readByte();
        if (msg.bad) break;

        // Fast update (high bit set)
        if (cmd & 128) {
            parse_entity_update(msg, state, cmd & 127);
            continue;
        }

        switch (cmd) {
            case SVC_NOP: break;
            case SVC_TIME:
                state.time = msg.readFloat();
                state.tempEvents.clear();
                for (auto& [num, ent] : state.entities) ent.active = false;
                break;
            case SVC_CLIENTDATA:
                parse_clientdata(msg, msg.readShort());
                break;
            case SVC_VERSION: msg.readLong(); break;
            case SVC_DISCONNECT: return false;
            case SVC_PRINT: msg.readString(); break;
            case SVC_CENTERPRINT: msg.readString(); break;
            case SVC_STUFFTEXT: msg.readString(); break;
            case SVC_DAMAGE:
                msg.readByte(); msg.readByte();
                msg.readCoord(); msg.readCoord(); msg.readCoord();
                break;
            case SVC_SERVERINFO:
                parse_server_info(msg, state);
                break;
            case SVC_SETANGLE:
                state.viewAngles[0] = msg.readAngle();
                state.viewAngles[1] = msg.readAngle();
                state.viewAngles[2] = msg.readAngle();
                break;
            case SVC_SETVIEW: state.viewEntity = msg.readShort(); break;
            case SVC_LIGHTSTYLE: msg.readByte(); msg.readString(); break;
            case SVC_SOUND: parse_sound(msg); break;
            case SVC_STOPSOUND: msg.readShort(); break;
            case SVC_UPDATENAME: msg.readByte(); msg.readString(); break;
            case SVC_UPDATEFRAGS: msg.readByte(); msg.readShort(); break;
            case SVC_UPDATECOLORS: msg.readByte(); msg.readByte(); break;
            case SVC_PARTICLE:
                msg.readCoord(); msg.readCoord(); msg.readCoord();
                msg.readChar(); msg.readChar(); msg.readChar();
                msg.readByte(); msg.readByte();
                break;
            case SVC_SPAWNBASELINE: {
                int num = msg.readShort();
                state.baselines[num] = parse_baseline(msg);
                break;
            }
            case SVC_SPAWNSTATIC: {
                auto se = parse_baseline(msg);
                se.active = true;
                state.staticEntities.push_back(se);
                break;
            }
            case SVC_TEMP_ENTITY:
                parse_temp_entity(msg, state);
                break;
            case SVC_SETPAUSE: msg.readByte(); break;
            case SVC_SIGNONNUM: msg.readByte(); break;
            case SVC_KILLEDMONSTER: case SVC_FOUNDSECRET: break;
            case SVC_UPDATESTAT: msg.readByte(); msg.readLong(); break;
            case SVC_SPAWNSTATICSOUND:
                msg.readCoord(); msg.readCoord(); msg.readCoord();
                msg.readByte(); msg.readByte(); msg.readByte();
                break;
            case SVC_CDTRACK: msg.readByte(); msg.readByte(); break;
            case SVC_INTERMISSION: state.intermission = 1; break;
            case SVC_FINALE: state.intermission = 2; msg.readString(); break;
            case SVC_CUTSCENE: state.intermission = 3; msg.readString(); break;
            case SVC_SELLSCREEN: break;
            default:
                std::fprintf(stderr, "Unknown svc command: %d\n", cmd);
                return false;
        }
    }
    return true;
}
