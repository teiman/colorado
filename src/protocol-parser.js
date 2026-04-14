/**
 * Quake 1 network protocol parser.
 * Reference: carviary/src_cpp/cl_parse.cpp + protocol.h
 *
 * Parses svc_* messages from DEM frame data to reconstruct world state.
 * Only handles standard Quake protocol 15 (no Tomaz extensions for now).
 */

// Entity update flags
const U_MOREBITS    = 1 << 0;
const U_ORIGIN1     = 1 << 1;
const U_ORIGIN2     = 1 << 2;
const U_ORIGIN3     = 1 << 3;
const U_ANGLE2      = 1 << 4;
const U_NOLERP      = 1 << 5;
const U_FRAME       = 1 << 6;
const U_SIGNAL      = 1 << 7;
const U_ANGLE1      = 1 << 8;
const U_ANGLE3      = 1 << 9;
const U_MODEL       = 1 << 10;
const U_COLORMAP    = 1 << 11;
const U_SKIN        = 1 << 12;
const U_EFFECTS     = 1 << 13;
const U_LONGENTITY  = 1 << 14;

// Client data flags
const SU_VIEWHEIGHT   = 1 << 0;
const SU_IDEALPITCH   = 1 << 1;
const SU_PUNCH1       = 1 << 2;
const SU_PUNCH2       = 1 << 3;
const SU_PUNCH3       = 1 << 4;
const SU_VELOCITY1    = 1 << 5;
const SU_VELOCITY2    = 1 << 6;
const SU_VELOCITY3    = 1 << 7;
const SU_ITEMS        = 1 << 9;
const SU_ONGROUND     = 1 << 10;
const SU_INWATER      = 1 << 11;
const SU_WEAPONFRAME  = 1 << 12;
const SU_ARMOR        = 1 << 13;
const SU_WEAPON       = 1 << 14;

// Sound flags
const SND_VOLUME      = 1 << 0;
const SND_ATTENUATION = 1 << 1;
const SND_LOOPING     = 1 << 2;

// SVC commands
const SVC = {
  BAD: 0, NOP: 1, DISCONNECT: 2, UPDATESTAT: 3, VERSION: 4,
  SETVIEW: 5, SOUND: 6, TIME: 7, PRINT: 8, STUFFTEXT: 9,
  SETANGLE: 10, SERVERINFO: 11, LIGHTSTYLE: 12, UPDATENAME: 13,
  UPDATEFRAGS: 14, CLIENTDATA: 15, STOPSOUND: 16, UPDATECOLORS: 17,
  PARTICLE: 18, DAMAGE: 19, SPAWNSTATIC: 20, SPAWNBASELINE: 22,
  TEMP_ENTITY: 23, SETPAUSE: 24, SIGNONNUM: 25, CENTERPRINT: 26,
  KILLEDMONSTER: 27, FOUNDSECRET: 28, SPAWNSTATICSOUND: 29,
  INTERMISSION: 30, FINALE: 31, CDTRACK: 32, SELLSCREEN: 33,
  CUTSCENE: 34,
};

// Temp entity types
export const TE = {
  SPIKE: 0, SUPERSPIKE: 1, GUNSHOT: 2, EXPLOSION: 3, TAREXPLOSION: 4,
  LIGHTNING1: 5, LIGHTNING2: 6, WIZSPIKE: 7, KNIGHTSPIKE: 8,
  LIGHTNING3: 9, LAVASPLASH: 10, TELEPORT: 11, EXPLOSION2: 12,
  BEAM: 13,
};

/**
 * Message reader for binary protocol data.
 */
class MsgReader {
  constructor(view, offset, length) {
    this.view = view;
    this.ofs = offset;
    this.end = offset + length;
    this.bad = false;
  }

  get remaining() { return this.end - this.ofs; }

  readByte() {
    if (this.ofs >= this.end) { this.bad = true; return -1; }
    return this.view.getUint8(this.ofs++);
  }

  readChar() {
    if (this.ofs >= this.end) { this.bad = true; return 0; }
    return this.view.getInt8(this.ofs++);
  }

  readShort() {
    if (this.ofs + 2 > this.end) { this.bad = true; return 0; }
    const v = this.view.getInt16(this.ofs, true);
    this.ofs += 2;
    return v;
  }

  readLong() {
    if (this.ofs + 4 > this.end) { this.bad = true; return 0; }
    const v = this.view.getInt32(this.ofs, true);
    this.ofs += 4;
    return v;
  }

  readFloat() {
    if (this.ofs + 4 > this.end) { this.bad = true; return 0; }
    const v = this.view.getFloat32(this.ofs, true);
    this.ofs += 4;
    return v;
  }

  readCoord() { return this.readShort() * (1.0 / 8.0); }
  readAngle() { return this.readByte() * (360.0 / 256.0); }

  readString() {
    let s = '';
    while (this.ofs < this.end) {
      const ch = this.view.getUint8(this.ofs++);
      if (ch === 0) break;
      s += String.fromCharCode(ch);
    }
    return s;
  }
}

/**
 * World state reconstructed from demo messages.
 */
export class DemoState {
  constructor() {
    this.time = 0;
    this.entities = new Map();   // num -> { modelindex, frame, origin[3], angles[3], ... }
    this.baselines = new Map();  // num -> baseline state
    this.modelPrecache = [];     // model names from serverinfo
    this.soundPrecache = [];
    this.viewEntity = 0;
    this.viewAngles = [0, 0, 0];
    this.serverInfo = null;
    this.intermission = 0;
    this.levelName = '';
    this.maxClients = 0;
    this.tempEvents = [];        // temp entity events this frame: { type, pos }
    this.staticEntities = [];    // permanent entities from svc_spawnstatic
  }

  getOrCreateEntity(num) {
    if (!this.entities.has(num)) {
      const baseline = this.baselines.get(num);
      this.entities.set(num, {
        modelindex: baseline ? baseline.modelindex : 0,
        frame: baseline ? baseline.frame : 0,
        skin: baseline ? baseline.skin : 0,
        effects: baseline ? baseline.effects : 0,
        origin: baseline ? [...baseline.origin] : [0, 0, 0],
        angles: baseline ? [...baseline.angles] : [0, 0, 0],
        colormap: baseline ? baseline.colormap : 0,
        active: true,
      });
    }
    return this.entities.get(num);
  }
}

/**
 * Parse a baseline (spawnbaseline or spawnstatic).
 */
function parseBaseline(msg) {
  return {
    modelindex: msg.readByte(),
    frame: msg.readByte(),
    colormap: msg.readByte(),
    skin: msg.readByte(),
    origin: [msg.readCoord(), msg.readCoord(), msg.readCoord()],
    angles: [msg.readAngle(), msg.readAngle(), msg.readAngle()],
    effects: 0,
  };
  // Note: origin and angles are interleaved in the real format:
  // origin[0], angle[0], origin[1], angle[1], origin[2], angle[2]
}

// Fix: the actual format interleaves origin/angle
function parseBaselineCorrect(msg) {
  const b = {
    modelindex: msg.readByte(),
    frame: msg.readByte(),
    colormap: msg.readByte(),
    skin: msg.readByte(),
    origin: [0, 0, 0],
    angles: [0, 0, 0],
    effects: 0,
  };
  for (let i = 0; i < 3; i++) {
    b.origin[i] = msg.readCoord();
    b.angles[i] = msg.readAngle();
  }
  return b;
}

/**
 * Parse entity update (fast update, high bit set).
 */
function parseEntityUpdate(msg, state, bits) {
  if (bits & U_MOREBITS) {
    bits |= msg.readByte() << 8;
  }

  const num = (bits & U_LONGENTITY) ? msg.readShort() : msg.readByte();
  const ent = state.getOrCreateEntity(num);
  const baseline = state.baselines.get(num);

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

/**
 * Parse svc_clientdata.
 */
function parseClientdata(msg, bits) {
  if (bits & SU_VIEWHEIGHT) msg.readChar();
  if (bits & SU_IDEALPITCH) msg.readChar();

  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) msg.readChar();
    if (bits & (SU_VELOCITY1 << i)) msg.readChar();
  }

  msg.readLong(); // items (always sent)

  if (bits & SU_WEAPONFRAME) msg.readByte();
  if (bits & SU_ARMOR)       msg.readByte();
  if (bits & SU_WEAPON)      msg.readByte();

  msg.readShort(); // health
  msg.readByte();  // ammo
  msg.readByte();  // shells
  msg.readByte();  // nails
  msg.readByte();  // rockets
  msg.readByte();  // cells
  msg.readByte();  // active weapon
}

/**
 * Parse svc_sound.
 */
function parseSound(msg) {
  const fieldMask = msg.readByte();
  if (fieldMask & SND_VOLUME) msg.readByte();
  if (fieldMask & SND_ATTENUATION) msg.readByte();
  msg.readShort(); // channel + entity
  msg.readByte();  // sound_num
  msg.readCoord(); msg.readCoord(); msg.readCoord(); // pos
}

/**
 * Parse svc_temp_entity. Records events in state.tempEvents for particle effects.
 */
function parseTempEntity(msg, state) {
  const type = msg.readByte();
  switch (type) {
    case TE.SPIKE:
    case TE.SUPERSPIKE:
    case TE.GUNSHOT:
    case TE.EXPLOSION:
    case TE.TAREXPLOSION:
    case TE.WIZSPIKE:
    case TE.KNIGHTSPIKE:
    case TE.LAVASPLASH:
    case TE.TELEPORT: {
      const pos = [msg.readCoord(), msg.readCoord(), msg.readCoord()];
      state.tempEvents.push({ type, pos });
      break;
    }
    case TE.LIGHTNING1:
    case TE.LIGHTNING2:
    case TE.LIGHTNING3:
    case TE.BEAM:
      msg.readShort(); // entity
      msg.readCoord(); msg.readCoord(); msg.readCoord(); // start
      msg.readCoord(); msg.readCoord(); msg.readCoord(); // end
      break;
    case TE.EXPLOSION2: {
      const pos = [msg.readCoord(), msg.readCoord(), msg.readCoord()];
      msg.readByte(); // colorStart
      msg.readByte(); // colorLength
      state.tempEvents.push({ type, pos });
      break;
    }
    default:
      // Unknown TE type, can't skip safely
      console.warn('Unknown temp_entity type:', type);
      break;
  }
}

/**
 * Parse svc_serverinfo.
 */
function parseServerInfo(msg, state) {
  const protocol = msg.readLong();
  state.maxClients = msg.readByte();
  const gameType = msg.readByte();
  state.levelName = msg.readString();

  state.modelPrecache = [''];  // index 0 is empty
  while (true) {
    const s = msg.readString();
    if (s === '') break;
    state.modelPrecache.push(s);
  }

  state.soundPrecache = [''];
  while (true) {
    const s = msg.readString();
    if (s === '') break;
    state.soundPrecache.push(s);
  }

  state.serverInfo = {
    protocol,
    gameType,
    mapPath: state.modelPrecache[1] || '',
  };
}

/**
 * Parse all messages in a single DEM frame.
 * Updates state in-place.
 */
export function parseFrameMessages(view, offset, length, state) {
  const msg = new MsgReader(view, offset, length);

  while (msg.remaining > 0 && !msg.bad) {
    const cmd = msg.readByte();
    if (cmd === -1) break;

    // Fast update (high bit set)
    if (cmd & 128) {
      parseEntityUpdate(msg, state, cmd & 127);
      continue;
    }

    switch (cmd) {
      case SVC.NOP:
        break;
      case SVC.TIME:
        state.time = msg.readFloat();
        state.tempEvents.length = 0; // clear previous frame events
        // Deactivate all entities — only those receiving an update this frame stay active
        for (const ent of state.entities.values()) {
          ent.active = false;
        }
        break;
      case SVC.CLIENTDATA:
        parseClientdata(msg, msg.readShort());
        break;
      case SVC.VERSION:
        msg.readLong();
        break;
      case SVC.DISCONNECT:
        return false;
      case SVC.PRINT:
        msg.readString();
        break;
      case SVC.CENTERPRINT:
        msg.readString();
        break;
      case SVC.STUFFTEXT:
        msg.readString();
        break;
      case SVC.DAMAGE:
        msg.readByte(); msg.readByte(); // armor, blood
        msg.readCoord(); msg.readCoord(); msg.readCoord(); // from
        break;
      case SVC.SERVERINFO:
        parseServerInfo(msg, state);
        break;
      case SVC.SETANGLE:
        state.viewAngles[0] = msg.readAngle();
        state.viewAngles[1] = msg.readAngle();
        state.viewAngles[2] = msg.readAngle();
        break;
      case SVC.SETVIEW:
        state.viewEntity = msg.readShort();
        break;
      case SVC.LIGHTSTYLE:
        msg.readByte(); msg.readString();
        break;
      case SVC.SOUND:
        parseSound(msg);
        break;
      case SVC.STOPSOUND:
        msg.readShort();
        break;
      case SVC.UPDATENAME:
        msg.readByte(); msg.readString();
        break;
      case SVC.UPDATEFRAGS:
        msg.readByte(); msg.readShort();
        break;
      case SVC.UPDATECOLORS:
        msg.readByte(); msg.readByte();
        break;
      case SVC.PARTICLE:
        msg.readCoord(); msg.readCoord(); msg.readCoord(); // origin
        msg.readChar(); msg.readChar(); msg.readChar(); // direction
        msg.readByte(); msg.readByte(); // count, color
        break;
      case SVC.SPAWNBASELINE: {
        const num = msg.readShort();
        const bl = parseBaselineCorrect(msg);
        state.baselines.set(num, bl);
        break;
      }
      case SVC.SPAWNSTATIC: {
        const se = parseBaselineCorrect(msg);
        se.active = true;
        state.staticEntities.push(se);
        break;
      }
      case SVC.TEMP_ENTITY:
        parseTempEntity(msg, state);
        break;
      case SVC.SETPAUSE:
        msg.readByte();
        break;
      case SVC.SIGNONNUM:
        msg.readByte();
        break;
      case SVC.KILLEDMONSTER:
      case SVC.FOUNDSECRET:
        break;
      case SVC.UPDATESTAT:
        msg.readByte(); msg.readLong();
        break;
      case SVC.SPAWNSTATICSOUND:
        msg.readCoord(); msg.readCoord(); msg.readCoord();
        msg.readByte(); msg.readByte(); msg.readByte();
        break;
      case SVC.CDTRACK:
        msg.readByte(); msg.readByte();
        break;
      case SVC.INTERMISSION:
        state.intermission = 1;
        break;
      case SVC.FINALE:
        state.intermission = 2;
        msg.readString();
        break;
      case SVC.CUTSCENE:
        state.intermission = 3;
        msg.readString();
        break;
      case SVC.SELLSCREEN:
        break;
      default:
        console.warn(`Unknown svc command: ${cmd} at offset ${msg.ofs - 1}`);
        return false; // Can't continue - unknown message length
    }
  }
  return true;
}
