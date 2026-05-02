#pragma once
#include "dem_parser.h"
#include "protocol_parser.h"
#include <vector>
#include <functional>

class DemPlayer {
public:
    DemPlayer();

    struct LoadResult {
        int totalFrames;
        std::string mapPath;
        std::string levelName;
    };

    LoadResult load(const uint8_t* data, size_t size);

    void seekTo(int frameIndex);
    bool tick(float dt);

    void play();
    void pause();
    void toggle();

    int totalFrames() const { return (int)frames_.size(); }
    float demoTime() const { return state.time; }
    float progress() const { return frames_.empty() ? 0 : (float)currentFrame_ / frames_.size(); }

    // Public state
    DemoState state;
    bool playing = false;
    float playSpeed = 1.0f;
    float playbackTime = 0;
    int currentFrame_ = 0;

    // Callbacks
    std::function<void(const std::string&)> onMapNeeded;
    std::function<void(DemoState&, int)> onStateChange;

private:
    const uint8_t* data_ = nullptr;
    size_t dataSize_ = 0;
    std::vector<DemFrame> frames_;
    float startDemoTime_ = 0;

    void processSignonFrames();
    void processTo(int targetFrame);
};
