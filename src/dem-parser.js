/**
 * Quake 1 DEM file parser.
 * Reference: carviary/src_cpp/cl_demo.cpp + protocol.h
 *
 * DEM format:
 *   Header: ASCII line "%d\n" (forced CD track, or -1)
 *   Frames (repeating):
 *     - int32 LE: message size
 *     - float32[3] LE: view angles (pitch, yaw, roll)
 *     - byte[size]: network message data (svc_* commands)
 *
 * The network messages are the same as the Quake network protocol.
 * The first messages contain svc_serverinfo which tells us the map name.
 */

// Server-to-client message types
export const SVC = {
  BAD:             0,
  NOP:             1,
  DISCONNECT:      2,
  UPDATESTAT:      3,
  VERSION:         4,
  SETVIEW:         5,
  SOUND:           6,
  TIME:            7,
  PRINT:           8,
  STUFFTEXT:       9,
  SETANGLE:       10,
  SERVERINFO:     11,
  LIGHTSTYLE:     12,
  UPDATENAME:     13,
  UPDATEFRAGS:    14,
  CLIENTDATA:     15,
  STOPSOUND:      16,
  UPDATECOLORS:   17,
  PARTICLE:       18,
  DAMAGE:         19,
  SPAWNSTATIC:    20,
  SPAWNBASELINE:  22,
  TEMP_ENTITY:    23,
  SETPAUSE:       24,
  SIGNONNUM:      25,
  CENTERPRINT:    26,
  KILLEDMONSTER:  27,
  FOUNDSECRET:    28,
  SPAWNSTATICSOUND: 29,
  INTERMISSION:   30,
  FINALE:         31,
  CDTRACK:        32,
  SELLSCREEN:     33,
  CUTSCENE:       34,
};

/**
 * Simple message reader over a DataView.
 */
class MsgReader {
  constructor(view, offset, length) {
    this.view = view;
    this.ofs = offset;
    this.end = offset + length;
  }

  get remaining() { return this.end - this.ofs; }

  readByte() {
    if (this.ofs >= this.end) return -1;
    return this.view.getUint8(this.ofs++);
  }

  readShort() {
    const v = this.view.getInt16(this.ofs, true);
    this.ofs += 2;
    return v;
  }

  readLong() {
    const v = this.view.getInt32(this.ofs, true);
    this.ofs += 4;
    return v;
  }

  readFloat() {
    const v = this.view.getFloat32(this.ofs, true);
    this.ofs += 4;
    return v;
  }

  readCoord() {
    return this.readShort() * (1.0 / 8.0);
  }

  readAngle() {
    return this.readByte() * (360.0 / 256.0);
  }

  readString() {
    let s = '';
    while (this.ofs < this.end) {
      const ch = this.view.getUint8(this.ofs++);
      if (ch === 0) break;
      s += String.fromCharCode(ch);
    }
    return s;
  }

  skip(n) {
    this.ofs += n;
  }
}

/**
 * Parse the DEM header to extract the CD track number.
 * Returns { cdTrack, dataOffset }
 */
function parseHeader(bytes) {
  let line = '';
  let i = 0;
  while (i < bytes.length && i < 64) {
    const ch = bytes[i++];
    if (ch === 0x0A) break; // '\n'
    line += String.fromCharCode(ch);
  }
  return {
    cdTrack: parseInt(line, 10) || -1,
    dataOffset: i,
  };
}

/**
 * Parse raw DEM frames (no protocol decoding).
 * Returns array of { time (index), viewAngles, msgOffset, msgSize }
 */
export function parseDemFrames(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const { cdTrack, dataOffset } = parseHeader(bytes);

  const frames = [];
  let ofs = dataOffset;

  while (ofs + 16 <= buffer.byteLength) {
    const msgSize = view.getInt32(ofs, true);
    ofs += 4;

    const viewAngles = [
      view.getFloat32(ofs, true),
      view.getFloat32(ofs + 4, true),
      view.getFloat32(ofs + 8, true),
    ];
    ofs += 12;

    if (msgSize <= 0 || ofs + msgSize > buffer.byteLength) break;

    frames.push({
      viewAngles,
      msgOffset: ofs,
      msgSize,
    });

    ofs += msgSize;
  }

  return { cdTrack, frames };
}

/**
 * Extract the map name from the DEM by finding svc_serverinfo in the first messages.
 * svc_serverinfo (11): long version, string signon, string[0..n] models, string[0..n] sounds
 * The first model string is the map path (e.g. "maps/e1m1.bsp").
 */
export function extractMapName(buffer, frames) {
  const view = new DataView(buffer);

  for (const frame of frames) {
    const reader = new MsgReader(view, frame.msgOffset, frame.msgSize);

    while (reader.remaining > 0) {
      const cmd = reader.readByte();
      if (cmd === -1) break;

      if (cmd === SVC.SERVERINFO) {
        const protocol = reader.readLong();
        const maxClients = reader.readByte();
        const gameType = reader.readByte();
        const signonMsg = reader.readString();

        // Read model precache - first entry is the map
        const models = [];
        while (true) {
          const s = reader.readString();
          if (s === '') break;
          models.push(s);
        }

        if (models.length > 0) {
          // e.g. "maps/e1m1.bsp" -> "e1m1"
          const mapPath = models[0];
          const match = mapPath.match(/maps\/(.+)\.bsp/i);
          return {
            mapPath,
            mapName: match ? match[1] : mapPath,
            models,
            protocol,
            maxClients,
            signonMsg,
          };
        }
      }

      // Skip unknown messages - we only care about serverinfo for now
      // Most other messages require full protocol parsing to skip properly,
      // so we break on first non-serverinfo in each frame
      if (cmd !== SVC.SERVERINFO) break;
    }
  }

  return null;
}
