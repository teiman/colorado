#include "dem_player.h"
#include <algorithm>

DemPlayer::DemPlayer() {}

DemPlayer::LoadResult DemPlayer::load(const uint8_t* data, size_t size) {
    data_ = data;
    dataSize_ = size;
    auto dem = parse_dem_frames(data, size);
    frames_ = std::move(dem.frames);
    state.reset();
    currentFrame_ = 0;
    playing = false;
    playbackTime = 0;
    startDemoTime_ = 0;

    processSignonFrames();

    if (state.hasServerInfo && onMapNeeded) {
        onMapNeeded(state.serverInfo.mapPath);
    }

    return {
        (int)frames_.size(),
        state.hasServerInfo ? state.serverInfo.mapPath : "",
        state.levelName,
    };
}

void DemPlayer::processSignonFrames() {
    while (currentFrame_ < (int)frames_.size()) {
        float prevTime = state.time;
        auto& frame = frames_[currentFrame_];
        state.viewAngles[0] = frame.viewAngles[0];
        state.viewAngles[1] = frame.viewAngles[1];
        state.viewAngles[2] = frame.viewAngles[2];

        bool ok = parse_frame_messages(data_, frame.msgOffset, frame.msgSize, state);
        if (!ok) break;
        currentFrame_++;

        if (state.time > 0 && prevTime == 0) {
            startDemoTime_ = state.time;
            playbackTime = state.time;
            break;
        }
    }
}

void DemPlayer::processTo(int targetFrame) {
    targetFrame = std::min(targetFrame, (int)frames_.size() - 1);
    while (currentFrame_ <= targetFrame) {
        auto& frame = frames_[currentFrame_];
        state.viewAngles[0] = frame.viewAngles[0];
        state.viewAngles[1] = frame.viewAngles[1];
        state.viewAngles[2] = frame.viewAngles[2];
        bool ok = parse_frame_messages(data_, frame.msgOffset, frame.msgSize, state);
        if (!ok) break;
        currentFrame_++;
    }
}

void DemPlayer::seekTo(int frameIndex) {
    frameIndex = std::max(0, std::min(frameIndex, (int)frames_.size() - 1));
    if (frameIndex < currentFrame_) {
        state.reset();
        currentFrame_ = 0;
    }
    processTo(frameIndex);
    playbackTime = state.time;
    if (onStateChange) onStateChange(state, currentFrame_);
}

bool DemPlayer::tick(float dt) {
    if (!playing || frames_.empty()) return false;
    if (currentFrame_ >= (int)frames_.size()) {
        playing = false;
        return false;
    }

    playbackTime += dt * playSpeed;

    bool advanced = false;
    while (currentFrame_ < (int)frames_.size()) {
        if (state.time > playbackTime) break;

        auto& frame = frames_[currentFrame_];
        state.viewAngles[0] = frame.viewAngles[0];
        state.viewAngles[1] = frame.viewAngles[1];
        state.viewAngles[2] = frame.viewAngles[2];
        bool ok = parse_frame_messages(data_, frame.msgOffset, frame.msgSize, state);
        if (!ok) { playing = false; break; }
        currentFrame_++;
        advanced = true;
    }

    if (advanced && onStateChange) {
        onStateChange(state, currentFrame_);
    }

    return playing;
}

void DemPlayer::play() {
    if (!playing) {
        playing = true;
        playbackTime = state.time;
    }
}

void DemPlayer::pause() { playing = false; }

void DemPlayer::toggle() {
    if (playing) pause();
    else play();
}
