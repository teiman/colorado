/**
 * Colorado - Quake 1 DEM Demo Viewer (C++ / SDL2 / OpenGL)
 *
 * Usage: colorado [path-to-pak0.pak] [demo-or-bsp-file]
 *   If no arguments, looks for id1/pak0.pak in current directory.
 *   Plays demo1.dem from PAK if available, otherwise loads first BSP map.
 *
 * Controls:
 *   Click to capture mouse, WASD to move, mouse to look
 *   Space = up, Shift = down
 *   ESC = release mouse / quit
 *   P = play/pause demo
 *   L = toggle lightmaps
 *   Left/Right arrow = seek demo frames
 */

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include <SDL.h>
#include <SDL_opengl.h>

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include <fstream>
#include <algorithm>
#include <unordered_map>
#include <regex>

#include "pak_reader.h"
#include "bsp_parser.h"
#include "bsp_mesh.h"
#include "gl_renderer.h"
#include "camera.h"
#include "dem_player.h"
#include "entity_renderer.h"
#include "particle_engine.h"
#include "math_utils.h"

// --- Globals ---
static SDL_Window* window = nullptr;
static SDL_GLContext glContext = nullptr;
static int windowWidth = 1280, windowHeight = 720;

static GLRenderer renderer;
static Camera camera;
static DemPlayer demPlayer;
static EntityRenderer entityRenderer;
static ParticleEngine particles;

static bool running = true;
static bool followDemo = false;

// PAK data (kept in memory)
static std::vector<uint8_t> pakData;
static std::vector<PakEntry> pakEntries;

// DEM data (kept in memory for seeking)
static std::vector<uint8_t> demData;

// Camera interpolation
struct CamSnap { float x,y,z, pitch,yaw, time; };
static CamSnap camPrev = {}, camCurr = {};

// Entity interpolation
static std::unordered_map<int, LerpSnap> entLerp;

// Trail tracking
static std::unordered_map<int, std::array<float,3>> prevTrailPos;

// --- .env loader (reads PAK_PATH etc, same as server.js) ---
static std::unordered_map<std::string, std::string> loadDotEnv(const std::string& dir) {
    std::unordered_map<std::string, std::string> env;
    // Try .env in the given directory
    std::string envPath = dir + "/.env";
    std::ifstream ef(envPath);
    if (!ef.is_open()) {
        // Also try backslash (Windows paths from argv[0])
        envPath = dir + "\\.env";
        ef.open(envPath);
    }
    if (!ef.is_open()) return env;

    std::string line;
    while (std::getline(ef, line)) {
        // Trim
        while (!line.empty() && (line.back() == '\r' || line.back() == '\n' || line.back() == ' '))
            line.pop_back();
        if (line.empty() || line[0] == '#') continue;
        auto eq = line.find('=');
        if (eq == std::string::npos || eq == 0) continue;
        std::string key = line.substr(0, eq);
        std::string val = line.substr(eq + 1);
        // Trim key/val
        while (!key.empty() && key.back() == ' ') key.pop_back();
        while (!val.empty() && val.front() == ' ') val.erase(val.begin());
        env[key] = val;
    }
    return env;
}

// --- File I/O ---
static std::vector<uint8_t> readFile(const std::string& path) {
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    if (!f) return {};
    auto sz = f.tellg();
    f.seekg(0);
    std::vector<uint8_t> buf(sz);
    f.read((char*)buf.data(), sz);
    return buf;
}

// --- Find spawn point from entity string ---
static bool findSpawnPoint(const std::string& ents, float out[4]) {
    // Simple regex to find info_player_start
    std::regex re(R"(\{[^}]*classname\s+info_player_start[^}]*\})", std::regex::icase);
    std::smatch match;
    if (!std::regex_search(ents, match, re)) return false;

    std::string block = match[0];
    std::regex originRe(R"(origin\s+"?\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+))", std::regex::icase);
    std::regex angleRe(R"(angle\s+"?\s*(-?[\d.]+))", std::regex::icase);
    std::smatch om, am;
    if (!std::regex_search(block, om, originRe)) return false;

    out[0] = std::stof(om[1]);
    out[1] = std::stof(om[2]);
    out[2] = std::stof(om[3]);
    out[3] = std::regex_search(block, am, angleRe) ? std::stof(am[1]) : 0;
    return true;
}

// --- Extract file from PAK ---
static std::vector<uint8_t> extractFromPak(const std::string& name) {
    if (pakData.empty()) return {};
    auto* entry = find_pak_entry(pakEntries, name);
    if (!entry) return {};
    return extract_pak_entry(pakData.data(), *entry);
}

// --- Load BSP ---
static void loadBSP(const uint8_t* data, size_t size, const std::string& name) {
    auto bsp = parse_bsp(data, size);
    std::printf("Loaded %s: %d faces, %d textures, %d models\n",
                name.c_str(), (int)bsp.faces.size(), (int)bsp.textures.size(), (int)bsp.models.size());

    auto mesh = build_bsp_mesh(bsp);

    std::unordered_map<int, std::vector<uint8_t>> texMap;
    std::unordered_map<int, std::pair<int,int>> texSizes;
    for (auto& group : mesh.groups) {
        if (!texMap.count(group.texIndex)) {
            auto& tex = bsp.textures[group.texIndex];
            auto rgba = texture_to_rgba(tex);
            if (!rgba.empty()) {
                texMap[group.texIndex] = std::move(rgba);
                texSizes[group.texIndex] = {(int)tex.width, (int)tex.height};
            }
        }
    }

    renderer.uploadMesh(mesh, texMap, texSizes);

    // Upload submodels
    for (int i = 1; i < (int)bsp.models.size(); i++) {
        auto smMesh = build_submodel_mesh(bsp, i);
        if (!smMesh.groups.empty()) {
            for (auto& group : smMesh.groups) {
                auto& tex = bsp.textures[group.texIndex];
                auto rgba = texture_to_rgba(tex);
                if (!rgba.empty()) {
                    renderer.uploadTextureIfNeeded(group.texIndex, tex.width, tex.height, rgba.data());
                }
            }
            renderer.uploadSubmodel("*" + std::to_string(i), smMesh);
        }
    }

    // Set camera to spawn point
    float spawn[4];
    if (findSpawnPoint(bsp.entities, spawn)) {
        camera.pos[0] = spawn[0];
        camera.pos[1] = spawn[1];
        camera.pos[2] = spawn[2] + 22;
        camera.yaw = spawn[3];
    } else if (!bsp.models.empty()) {
        auto& m = bsp.models[0];
        camera.pos[0] = (m.mins[0] + m.maxs[0]) / 2;
        camera.pos[1] = (m.mins[1] + m.maxs[1]) / 2;
        camera.pos[2] = (m.mins[2] + m.maxs[2]) / 2;
    }

    std::printf("Uploaded: %d triangles, %d groups\n", mesh.totalTriangles, (int)mesh.groups.size());
}

// --- Load map from PAK ---
static void loadMapFromPak(const std::string& mapPath) {
    auto data = extractFromPak(mapPath);
    if (data.empty()) {
        std::fprintf(stderr, "Could not find %s in PAK\n", mapPath.c_str());
        return;
    }
    loadBSP(data.data(), data.size(), mapPath);
}

// --- Preload MDL models from PAK ---
static void preloadModels(const std::vector<std::string>& precache) {
    for (auto& path : precache) {
        if (path.empty()) continue;
        if (path.size() < 4 || path.substr(path.size()-4) != ".mdl") continue;
        auto data = extractFromPak(path);
        if (!data.empty()) {
            entityRenderer.loadModelFromData(path, data.data(), data.size());
        }
    }
}

// --- Demo state change callback ---
static void onDemoStateChange(DemoState& state, int frameIndex) {
    if (followDemo) {
        camPrev = camCurr;
        auto it = state.entities.find(state.viewEntity);
        if (it != state.entities.end()) {
            camCurr.x = it->second.origin[0];
            camCurr.y = it->second.origin[1];
            camCurr.z = it->second.origin[2] + 22;
        }
        camCurr.pitch = -state.viewAngles[0];
        camCurr.yaw = state.viewAngles[1] - 90;
        camCurr.time = state.time;

        if (camPrev.time == 0) camPrev = camCurr;
    }

    // Entity interpolation snapshots
    for (auto& [num, ent] : state.entities) {
        if (!ent.active) { entLerp.erase(num); continue; }
        auto it = entLerp.find(num);
        if (it == entLerp.end()) {
            LerpSnap s;
            for (int i = 0; i < 3; i++) { s.prev[i] = ent.origin[i]; s.curr[i] = ent.origin[i]; }
            for (int i = 0; i < 3; i++) { s.prev[3+i] = ent.angles[i]; s.curr[3+i] = ent.angles[i]; }
            entLerp[num] = s;
        } else {
            auto& s = it->second;
            std::memcpy(s.prev, s.curr, sizeof(s.prev));
            for (int i = 0; i < 3; i++) s.curr[i] = ent.origin[i];
            for (int i = 0; i < 3; i++) s.curr[3+i] = ent.angles[i];
            // Teleport detection
            float dx = s.curr[0]-s.prev[0], dy = s.curr[1]-s.prev[1], dz = s.curr[2]-s.prev[2];
            if (dx*dx + dy*dy + dz*dz > 512*512) {
                std::memcpy(s.prev, s.curr, sizeof(s.prev));
            }
        }
    }
}

// --- Load DEM ---
static void loadDEM(const uint8_t* data, size_t size, const std::string& name) {
    demData.assign(data, data + size);

    demPlayer.onMapNeeded = [](const std::string& mapPath) {
        loadMapFromPak(mapPath);
    };
    demPlayer.onStateChange = onDemoStateChange;

    auto info = demPlayer.load(demData.data(), demData.size());
    std::printf("DEM: %s - %d frames, map: %s (%s)\n",
                name.c_str(), info.totalFrames, info.mapPath.c_str(), info.levelName.c_str());

    // Preload entity models
    if (!demPlayer.state.modelPrecache.empty()) {
        preloadModels(demPlayer.state.modelPrecache);
    }

    // Auto-play
    followDemo = true;
    demPlayer.play();
}

// --- Main ---
int main(int argc, char* argv[]) {
    // Load .env from the directory where the executable lives
    std::string exeDir = ".";
    {
        std::string arg0 = argv[0];
        auto sep = arg0.find_last_of("/\\");
        if (sep != std::string::npos) exeDir = arg0.substr(0, sep);
    }
    auto dotenv = loadDotEnv(exeDir);

    // Default PAK path: .env PAK_PATH > id1/pak0.pak
    std::string pakPath = "id1/pak0.pak";
    if (dotenv.count("PAK_PATH")) pakPath = dotenv["PAK_PATH"];
    std::string loadFile;

    // Command-line args override .env
    for (int i = 1; i < argc; i++) {
        std::string arg = argv[i];
        std::string lower = arg;
        std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
        if (lower.find(".pak") != std::string::npos) pakPath = arg;
        else loadFile = arg;
    }

    // Init SDL
    if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_TIMER) < 0) {
        std::fprintf(stderr, "SDL_Init failed: %s\n", SDL_GetError());
        return 1;
    }

    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);
    SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 24);

    window = SDL_CreateWindow("Colorado - Quake DEM Viewer",
        SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
        windowWidth, windowHeight,
        SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE);
    if (!window) {
        std::fprintf(stderr, "SDL_CreateWindow failed: %s\n", SDL_GetError());
        SDL_Quit();
        return 1;
    }

    glContext = SDL_GL_CreateContext(window);
    if (!glContext) {
        std::fprintf(stderr, "SDL_GL_CreateContext failed: %s\n", SDL_GetError());
        SDL_DestroyWindow(window);
        SDL_Quit();
        return 1;
    }

    SDL_GL_SetSwapInterval(1); // vsync

    // Init renderers
    renderer.init();
    entityRenderer.init();
    particles.init();

    // Load PAK file
    pakData = readFile(pakPath);
    if (!pakData.empty()) {
        pakEntries = list_pak_entries(pakData.data(), pakData.size());
        std::printf("Loaded PAK: %s (%d entries)\n", pakPath.c_str(), (int)pakEntries.size());
    } else {
        std::printf("No PAK file found at %s\n", pakPath.c_str());
    }

    // Load file from command line or auto-detect
    if (!loadFile.empty()) {
        auto data = readFile(loadFile);
        if (!data.empty()) {
            std::string lower = loadFile;
            std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
            if (lower.find(".dem") != std::string::npos) {
                loadDEM(data.data(), data.size(), loadFile);
            } else if (lower.find(".bsp") != std::string::npos) {
                loadBSP(data.data(), data.size(), loadFile);
            }
        }
    } else if (!pakData.empty()) {
        // Try demo1.dem from PAK
        auto demBuf = extractFromPak("demo1.dem");
        if (!demBuf.empty()) {
            loadDEM(demBuf.data(), demBuf.size(), "demo1.dem");
        } else {
            // Load first BSP map
            for (auto& e : pakEntries) {
                std::string lower = e.name;
                std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
                if (lower.find("maps/") == 0 && lower.find(".bsp") != std::string::npos) {
                    auto data = extract_pak_entry(pakData.data(), e);
                    loadBSP(data.data(), data.size(), e.name);
                    break;
                }
            }
        }
    }

    // FPS tracking
    Uint64 lastTime = SDL_GetPerformanceCounter();
    Uint64 freq = SDL_GetPerformanceFrequency();
    int frameCount = 0;
    float fpsAccum = 0;

    // Main loop
    while (running) {
        SDL_Event event;
        while (SDL_PollEvent(&event)) {
            switch (event.type) {
                case SDL_QUIT:
                    running = false;
                    break;
                case SDL_KEYDOWN:
                    switch (event.key.keysym.scancode) {
                        case SDL_SCANCODE_ESCAPE:
                            if (camera.mouseLocked) {
                                SDL_SetRelativeMouseMode(SDL_FALSE);
                                camera.mouseLocked = false;
                            } else {
                                running = false;
                            }
                            break;
                        case SDL_SCANCODE_W: camera.keyW = true; break;
                        case SDL_SCANCODE_S: camera.keyS = true; break;
                        case SDL_SCANCODE_A: camera.keyA = true; break;
                        case SDL_SCANCODE_D: camera.keyD = true; break;
                        case SDL_SCANCODE_SPACE: camera.keySpace = true; break;
                        case SDL_SCANCODE_LSHIFT: case SDL_SCANCODE_LCTRL:
                            camera.keyShift = true; break;
                        case SDL_SCANCODE_P:
                            demPlayer.toggle();
                            followDemo = demPlayer.playing;
                            break;
                        case SDL_SCANCODE_L:
                            renderer.lightmapEnabled = !renderer.lightmapEnabled;
                            break;
                        case SDL_SCANCODE_LEFT:
                            if (demPlayer.totalFrames() > 0) {
                                int f = std::max(0, demPlayer.currentFrame_ - 10);
                                prevTrailPos.clear();
                                camPrev = {}; camCurr = {};
                                entLerp.clear();
                                demPlayer.seekTo(f);
                            }
                            break;
                        case SDL_SCANCODE_RIGHT:
                            if (demPlayer.totalFrames() > 0) {
                                int f = std::min(demPlayer.totalFrames()-1, demPlayer.currentFrame_ + 10);
                                prevTrailPos.clear();
                                camPrev = {}; camCurr = {};
                                entLerp.clear();
                                demPlayer.seekTo(f);
                            }
                            break;
                        default: break;
                    }
                    break;
                case SDL_KEYUP:
                    switch (event.key.keysym.scancode) {
                        case SDL_SCANCODE_W: camera.keyW = false; break;
                        case SDL_SCANCODE_S: camera.keyS = false; break;
                        case SDL_SCANCODE_A: camera.keyA = false; break;
                        case SDL_SCANCODE_D: camera.keyD = false; break;
                        case SDL_SCANCODE_SPACE: camera.keySpace = false; break;
                        case SDL_SCANCODE_LSHIFT: case SDL_SCANCODE_LCTRL:
                            camera.keyShift = false; break;
                        default: break;
                    }
                    break;
                case SDL_MOUSEBUTTONDOWN:
                    if (!camera.mouseLocked) {
                        SDL_SetRelativeMouseMode(SDL_TRUE);
                        camera.mouseLocked = true;
                    }
                    break;
                case SDL_MOUSEMOTION:
                    if (camera.mouseLocked) {
                        camera.handleMouseMotion((float)event.motion.xrel, (float)event.motion.yrel);
                        if (followDemo) followDemo = false; // user took control
                    }
                    break;
                case SDL_WINDOWEVENT:
                    if (event.window.event == SDL_WINDOWEVENT_SIZE_CHANGED) {
                        windowWidth = event.window.data1;
                        windowHeight = event.window.data2;
                        glViewport(0, 0, windowWidth, windowHeight);
                    }
                    break;
            }
        }

        // Delta time
        Uint64 now = SDL_GetPerformanceCounter();
        float dt = (float)(now - lastTime) / (float)freq;
        if (dt > 0.05f) dt = 0.05f;
        lastTime = now;

        // FPS counter
        frameCount++;
        fpsAccum += dt;
        if (fpsAccum >= 1.0f) {
            char title[128];
            std::snprintf(title, sizeof(title), "Colorado - %d fps - %d tris",
                         (int)(frameCount / fpsAccum), renderer.totalTriangles);
            SDL_SetWindowTitle(window, title);
            frameCount = 0;
            fpsAccum = 0;
        }

        // Demo playback
        if (demPlayer.playing) {
            demPlayer.tick(dt);
        }

        // Camera: WASD or demo-driven
        if (!followDemo || camera.mouseLocked) {
            camera.update(dt);
            if (camera.mouseLocked) followDemo = false;
        }

        // Camera interpolation from demo
        if (followDemo && demPlayer.playing) {
            float span = camCurr.time - camPrev.time;
            if (span > 0.001f) {
                float t = (demPlayer.playbackTime - camPrev.time) / span;
                t = std::clamp(t, 0.0f, 1.0f);
                camera.pos[0] = camPrev.x + (camCurr.x - camPrev.x) * t;
                camera.pos[1] = camPrev.y + (camCurr.y - camPrev.y) * t;
                camera.pos[2] = camPrev.z + (camCurr.z - camPrev.z) * t;
                camera.pitch = camPrev.pitch + (camCurr.pitch - camPrev.pitch) * t;
                float dyaw = camCurr.yaw - camPrev.yaw;
                if (dyaw > 180) dyaw -= 360;
                if (dyaw < -180) dyaw += 360;
                camera.yaw = camPrev.yaw + dyaw * t;
            } else {
                camera.pos[0] = camCurr.x; camera.pos[1] = camCurr.y; camera.pos[2] = camCurr.z;
                camera.pitch = camCurr.pitch; camera.yaw = camCurr.yaw;
            }
        }

        // Render
        float aspect = (windowHeight > 0) ? (float)windowWidth / windowHeight : 1.0f;
        Mat4 viewProj = camera.getViewProjMatrix(aspect);
        renderer.render(viewProj);

        // Render entities
        if (!demPlayer.state.entities.empty()) {
            float entT = 1;
            if (demPlayer.playing) {
                float span = camCurr.time - camPrev.time;
                if (span > 0.001f) {
                    entT = std::clamp((demPlayer.playbackTime - camPrev.time) / span, 0.0f, 1.0f);
                }
            }

            int skipEntity = followDemo ? demPlayer.state.viewEntity : 0;
            entityRenderer.render(viewProj, demPlayer.state.entities,
                                  demPlayer.state.modelPrecache, skipEntity, &entLerp, entT);

            // Temp entity events -> particles
            for (auto& evt : demPlayer.state.tempEvents) {
                switch (evt.type) {
                    case TE_EXPLOSION: case TE_TAREXPLOSION: case TE_EXPLOSION2:
                        particles.explosion(evt.pos[0], evt.pos[1], evt.pos[2]);
                        break;
                    case TE_WIZSPIKE:
                        particles.wizTrail(evt.pos[0], evt.pos[1], evt.pos[2]);
                        break;
                }
            }
            demPlayer.state.tempEvents.clear();

            // Projectile trails
            if (demPlayer.playing) {
                std::unordered_map<int, bool> activeTrails;
                for (auto& [num, ent] : demPlayer.state.entities) {
                    if (!ent.active || ent.modelindex <= 0) continue;
                    if (ent.modelindex >= (int)demPlayer.state.modelPrecache.size()) continue;
                    const auto& modelPath = demPlayer.state.modelPrecache[ent.modelindex];
                    if (modelPath.empty()) continue;

                    bool isSmoke = modelPath.find("rocket") != std::string::npos || modelPath.find("grenade") != std::string::npos;
                    bool isWiz = modelPath.find("w_spike") != std::string::npos;
                    if (!isSmoke && !isWiz) continue;

                    activeTrails[num] = true;
                    float ox = ent.origin[0], oy = ent.origin[1], oz = ent.origin[2];

                    auto pit = prevTrailPos.find(num);
                    if (pit != prevTrailPos.end()) {
                        float dx = ox - pit->second[0], dy = oy - pit->second[1], dz = oz - pit->second[2];
                        float dist = std::sqrt(dx*dx + dy*dy + dz*dz);
                        int steps = std::min((int)std::ceil(dist / 16.0f), 8);
                        for (int s = 0; s < steps; s++) {
                            float t = (s + 1.0f) / steps;
                            float px = pit->second[0]+dx*t, py = pit->second[1]+dy*t, pz = pit->second[2]+dz*t;
                            if (isWiz) particles.wizTrail(px, py, pz);
                            else particles.smokeTrail(px, py, pz);
                        }
                    } else {
                        if (isWiz) particles.wizTrail(ox, oy, oz);
                        else particles.smokeTrail(ox, oy, oz);
                    }
                    prevTrailPos[num] = {ox, oy, oz};
                }
                // Cleanup old trails
                for (auto it = prevTrailPos.begin(); it != prevTrailPos.end();) {
                    if (!activeTrails.count(it->first)) it = prevTrailPos.erase(it);
                    else ++it;
                }
            }
        }

        // BSP submodel entities (doors, platforms)
        if (!demPlayer.state.entities.empty()) {
            for (auto& [num, ent] : demPlayer.state.entities) {
                if (!ent.active || ent.modelindex <= 0) continue;
                if (ent.modelindex >= (int)demPlayer.state.modelPrecache.size()) continue;
                const auto& modelPath = demPlayer.state.modelPrecache[ent.modelindex];
                if (modelPath.empty() || modelPath[0] != '*') continue;

                float origin[3] = {ent.origin[0], ent.origin[1], ent.origin[2]};
                float angles[3] = {ent.angles[0], ent.angles[1], ent.angles[2]};

                auto lit = entLerp.find(num);
                if (lit != entLerp.end() && demPlayer.playing) {
                    float span = camCurr.time - camPrev.time;
                    float t = (span > 0.001f)
                        ? std::clamp((demPlayer.playbackTime - camPrev.time) / span, 0.0f, 1.0f) : 1.0f;
                    auto& s = lit->second;
                    for (int i = 0; i < 3; i++)
                        origin[i] = s.prev[i] + (s.curr[i] - s.prev[i]) * t;
                    for (int i = 0; i < 3; i++) {
                        float da = s.curr[3+i] - s.prev[3+i];
                        if (da > 180) da -= 360;
                        if (da < -180) da += 360;
                        angles[i] = s.prev[3+i] + da * t;
                    }
                }

                Mat4 mat = entity_model_matrix(origin, angles);
                renderer.renderSubmodel(viewProj, modelPath, mat);
            }
        }

        // Static entities
        if (!demPlayer.state.staticEntities.empty()) {
            entityRenderer.renderStatic(viewProj, demPlayer.state.staticEntities,
                                        demPlayer.state.modelPrecache);
        }

        // Particles
        particles.update(dt);
        particles.render(viewProj, windowWidth, windowHeight);

        SDL_GL_SwapWindow(window);
    }

    // Cleanup
    particles.dispose();
    entityRenderer.dispose();
    renderer.dispose();
    SDL_GL_DeleteContext(glContext);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}
