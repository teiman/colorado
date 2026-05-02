/**
 * Colorado dev server.
 * Serves static files + PAK/BSP from Quake directory.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

// Minimal .env loader (no dependencies)
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] === '#') continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = val;
  }
}

const PORT = parseInt(process.env.PORT, 10) || 8090;
const STATIC_ROOT = __dirname;
const PAK_PATH = process.env.PAK_PATH || path.join(__dirname, 'PAK0.PAK');

const MIME = {
  '.html': 'text/html',
  '.js':   'application/javascript',
  '.css':  'text/css',
  '.json': 'application/json',
  '.png':  'image/png',
  '.woff2':'font/woff2',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // API: serve PAK file
  if (url.pathname === '/api/pak0') {
    if (!fs.existsSync(PAK_PATH)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('PAK0.PAK not found at ' + PAK_PATH);
      return;
    }
    const stat = fs.statSync(PAK_PATH);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=86400',
    });
    fs.createReadStream(PAK_PATH).pipe(res);
    return;
  }

  // API: list available maps
  if (url.pathname === '/api/maps') {
    const maps = listMaps();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(maps));
    return;
  }

  // API: list available demos
  if (url.pathname === '/api/demos') {
    const demos = listDemos();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(demos));
    return;
  }

  // API: serve a specific file from the PAK (by name)
  // e.g. /api/pak0/maps/e1m1.bsp
  if (url.pathname.startsWith('/api/pak0/')) {
    const entryName = url.pathname.slice('/api/pak0/'.length);
    servePakEntry(res, entryName);
    return;
  }

  // Static files
  let filePath = path.join(STATIC_ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
  const ext = path.extname(filePath);

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
    });
    res.end(data);
  });
});

// Read PAK directory once at startup for entry lookups
let pakEntries = null;
let pakFd = null;

function loadPakDirectory() {
  if (!fs.existsSync(PAK_PATH)) return;
  const fd = fs.openSync(PAK_PATH, 'r');
  const header = Buffer.alloc(12);
  fs.readSync(fd, header, 0, 12, 0);

  const magic = header.readInt32LE(0);
  if (magic !== 0x4B434150) { fs.closeSync(fd); return; } // "PACK"

  const dirOffset = header.readInt32LE(4);
  const dirLength = header.readInt32LE(8);
  const numEntries = (dirLength / 64) | 0;

  const dirBuf = Buffer.alloc(dirLength);
  fs.readSync(fd, dirBuf, 0, dirLength, dirOffset);

  pakEntries = [];
  for (let i = 0; i < numEntries; i++) {
    const base = i * 64;
    let name = '';
    for (let c = 0; c < 56; c++) {
      const ch = dirBuf[base + c];
      if (ch === 0) break;
      name += String.fromCharCode(ch);
    }
    pakEntries.push({
      name,
      offset: dirBuf.readInt32LE(base + 56),
      length: dirBuf.readInt32LE(base + 60),
    });
  }
  pakFd = fd;
  console.log(`PAK0: ${pakEntries.length} entries loaded`);
}

function servePakEntry(res, entryName) {
  if (!pakEntries) {
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('PAK not loaded');
    return;
  }

  const entry = pakEntries.find(e => e.name.toLowerCase() === entryName.toLowerCase());
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Entry not found: ' + entryName);
    return;
  }

  const buf = Buffer.alloc(entry.length);
  fs.readSync(pakFd, buf, 0, entry.length, entry.offset);

  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': entry.length,
    'Cache-Control': 'public, max-age=3600',
  });
  res.end(buf);
}

// API: list BSP maps in PAK
function listMaps() {
  if (!pakEntries) return [];
  return pakEntries
    .filter(e => e.name.toLowerCase().endsWith('.bsp'))
    .map(e => e.name);
}

function listDemos() {
  if (!pakEntries) return [];
  return pakEntries
    .filter(e => e.name.toLowerCase().endsWith('.dem'))
    .map(e => e.name);
}

loadPakDirectory();

server.listen(PORT, () => {
  const maps = listMaps();
  console.log(`Colorado server: http://localhost:${PORT}`);
  console.log(`Maps in PAK0: ${maps.join(', ')}`);
});
