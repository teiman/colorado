/**
 * DEM demo player.
 * Processes demo frames sequentially, respecting svc_time timestamps.
 * Supports play/pause and seeking via frame index.
 */

import { parseDemFrames } from './dem-parser.js';
import { DemoState, parseFrameMessages } from './protocol-parser.js';

export class DemPlayer {
  constructor() {
    this.buffer = null;
    this.view = null;
    this.frames = [];
    this.cdTrack = -1;
    this.state = null;
    this.currentFrame = 0;
    this.playing = false;
    this.playSpeed = 1.0;

    // Playback clock: tracks real elapsed time mapped to demo time
    this.playbackTime = 0;  // current demo time we're playing to
    this.startDemoTime = 0; // demo time when playback started

    // Callbacks
    this.onStateChange = null;
    this.onMapNeeded = null;
  }

  load(buffer) {
    this.buffer = buffer;
    this.view = new DataView(buffer);
    const parsed = parseDemFrames(buffer);
    this.frames = parsed.frames;
    this.cdTrack = parsed.cdTrack;
    this.state = new DemoState();
    this.currentFrame = 0;
    this.playing = false;
    this.playbackTime = 0;
    this.startDemoTime = 0;

    // Process all signon frames to get serverinfo, baselines, etc.
    // Signon frames are the initial burst before gameplay starts.
    // Process until we get the first svc_time (that's when gameplay begins).
    this._processSignonFrames();

    if (this.state.serverInfo && this.onMapNeeded) {
      this.onMapNeeded(this.state.serverInfo.mapPath);
    }

    return {
      totalFrames: this.frames.length,
      mapPath: this.state.serverInfo ? this.state.serverInfo.mapPath : null,
      levelName: this.state.levelName,
    };
  }

  _processSignonFrames() {
    // Process frames until state.time is set (first svc_time message)
    while (this.currentFrame < this.frames.length) {
      const prevTime = this.state.time;
      const frame = this.frames[this.currentFrame];
      this.state.viewAngles = [...frame.viewAngles];
      const ok = parseFrameMessages(this.view, frame.msgOffset, frame.msgSize, this.state);
      if (!ok) break;
      this.currentFrame++;

      // Once we get the first time update after signon, stop
      if (this.state.time > 0 && prevTime === 0) {
        this.startDemoTime = this.state.time;
        this.playbackTime = this.state.time;
        break;
      }
    }
  }

  /**
   * Process frames up to (and including) targetFrame.
   */
  _processTo(targetFrame) {
    targetFrame = Math.min(targetFrame, this.frames.length - 1);
    while (this.currentFrame <= targetFrame) {
      const frame = this.frames[this.currentFrame];
      this.state.viewAngles = [...frame.viewAngles];
      const ok = parseFrameMessages(this.view, frame.msgOffset, frame.msgSize, this.state);
      if (!ok) break;
      this.currentFrame++;
    }
  }

  seekTo(frameIndex) {
    frameIndex = Math.max(0, Math.min(frameIndex, this.frames.length - 1));
    if (frameIndex < this.currentFrame) {
      this.state = new DemoState();
      this.currentFrame = 0;
    }
    this._processTo(frameIndex);
    this.playbackTime = this.state.time;

    if (this.onStateChange) {
      this.onStateChange(this.state, this.currentFrame);
    }
  }

  /**
   * Advance playback by dt real seconds.
   * Processes frames until demo time catches up to the playback clock.
   */
  tick(dt) {
    if (!this.playing || this.frames.length === 0) return false;
    if (this.currentFrame >= this.frames.length) {
      this.playing = false;
      return false;
    }

    // Advance our playback clock
    this.playbackTime += dt * this.playSpeed;

    // Process frames until demo time catches up
    let advanced = false;
    while (this.currentFrame < this.frames.length) {
      // Check if the demo is already ahead of our clock
      if (this.state.time > this.playbackTime) {
        break; // wait for real time to catch up
      }

      const frame = this.frames[this.currentFrame];
      this.state.viewAngles = [...frame.viewAngles];
      const ok = parseFrameMessages(this.view, frame.msgOffset, frame.msgSize, this.state);
      if (!ok) {
        this.playing = false;
        break;
      }
      this.currentFrame++;
      advanced = true;
    }

    if (advanced && this.onStateChange) {
      this.onStateChange(this.state, this.currentFrame);
    }

    return this.playing;
  }

  play() {
    if (!this.playing) {
      this.playing = true;
      // Sync playback clock to current demo time so we don't skip ahead
      this.playbackTime = this.state.time;
    }
  }

  pause() { this.playing = false; }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  get totalFrames() { return this.frames.length; }
  get demoTime() { return this.state ? this.state.time : 0; }
  get progress() { return this.frames.length > 0 ? this.currentFrame / this.frames.length : 0; }
}
