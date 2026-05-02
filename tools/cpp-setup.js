#!/usr/bin/env node
/**
 * Setup SDL2 dependency and configure cmake build.
 *
 * Strategy:
 *  1. Check if SDL2 is already findable by cmake
 *  2. If not, download SDL2 development libraries to src_cpp/deps/
 *  3. Configure cmake with the correct paths
 *
 * Supports: Windows (MSVC, MinGW), Linux, macOS
 */

const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const SRC_DIR = path.join(__dirname, '..', 'src_cpp');
const BUILD_DIR = path.join(SRC_DIR, 'build');
const DEPS_DIR = path.join(SRC_DIR, 'deps');

const SDL2_VERSION = '2.30.10';
const SDL2_WIN_URL = `https://github.com/libsdl-org/SDL/releases/download/release-${SDL2_VERSION}/SDL2-devel-${SDL2_VERSION}-VC.zip`;
const SDL2_MINGW_URL = `https://github.com/libsdl-org/SDL/releases/download/release-${SDL2_VERSION}/SDL2-devel-${SDL2_VERSION}-mingw.zip`;

function run(cmd, opts = {}) {
  console.log(`> ${cmd}`);
  try {
    return execSync(cmd, { stdio: 'inherit', ...opts });
  } catch (e) {
    if (!opts.ignoreError) throw e;
  }
}

function download(url, destPath) {
  return new Promise((resolve, reject) => {
    const doRequest = (url) => {
      const mod = url.startsWith('https') ? https : http;
      mod.get(url, { headers: { 'User-Agent': 'colorado-build' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          doRequest(res.headers.location);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }
        const out = fs.createWriteStream(destPath);
        res.pipe(out);
        out.on('finish', () => { out.close(); resolve(); });
      }).on('error', reject);
    };
    doRequest(url);
  });
}

async function setupSDL2Windows() {
  const sdlDir = path.join(DEPS_DIR, `SDL2-${SDL2_VERSION}`);
  if (fs.existsSync(sdlDir)) {
    console.log(`SDL2 already at ${sdlDir}`);
    return sdlDir;
  }

  fs.mkdirSync(DEPS_DIR, { recursive: true });
  const zipPath = path.join(DEPS_DIR, 'sdl2.zip');

  console.log(`Downloading SDL2 ${SDL2_VERSION}...`);
  await download(SDL2_WIN_URL, zipPath);

  console.log('Extracting...');
  // Use PowerShell to extract (available on all Windows)
  run(`powershell -Command "Expand-Archive -Force '${zipPath}' '${DEPS_DIR}'"`, { cwd: DEPS_DIR });
  fs.unlinkSync(zipPath);

  if (!fs.existsSync(sdlDir)) {
    // Sometimes extracts into a nested dir
    const entries = fs.readdirSync(DEPS_DIR).filter(e => e.startsWith('SDL2'));
    if (entries.length > 0 && entries[0] !== path.basename(sdlDir)) {
      fs.renameSync(path.join(DEPS_DIR, entries[0]), sdlDir);
    }
  }

  console.log(`SDL2 installed at ${sdlDir}`);
  return sdlDir;
}

async function setupSDL2Linux() {
  // Try system package first
  const result = spawnSync('pkg-config', ['--exists', 'sdl2']);
  if (result.status === 0) {
    console.log('SDL2 found via pkg-config');
    return null;
  }
  console.log('SDL2 not found. Install it with:');
  console.log('  Ubuntu/Debian: sudo apt install libsdl2-dev');
  console.log('  Fedora: sudo dnf install SDL2-devel');
  console.log('  Arch: sudo pacman -S sdl2');
  process.exit(1);
}

async function setupSDL2Mac() {
  const result = spawnSync('pkg-config', ['--exists', 'sdl2']);
  if (result.status === 0) {
    console.log('SDL2 found via pkg-config');
    return null;
  }
  // Check Homebrew
  if (fs.existsSync('/opt/homebrew/lib/libSDL2.dylib') || fs.existsSync('/usr/local/lib/libSDL2.dylib')) {
    console.log('SDL2 found via Homebrew');
    return null;
  }
  console.log('SDL2 not found. Install with: brew install sdl2');
  process.exit(1);
}

async function main() {
  const platform = process.platform;
  let sdlDir = null;
  let cmakeExtra = [];

  console.log(`Platform: ${platform}`);
  console.log(`Build dir: ${BUILD_DIR}`);

  // Setup SDL2
  if (platform === 'win32') {
    sdlDir = await setupSDL2Windows();
    cmakeExtra.push(`-DSDL2_DIR=${sdlDir.replace(/\\/g, '/')}/cmake`);
    cmakeExtra.push(`-DCMAKE_PREFIX_PATH=${sdlDir.replace(/\\/g, '/')}`);
  } else if (platform === 'linux') {
    await setupSDL2Linux();
  } else if (platform === 'darwin') {
    await setupSDL2Mac();
  }

  // Create build directory
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  // Detect generator
  let generator = '';
  if (platform === 'win32') {
    // Prefer the default (VS) generator — cmake auto-detects the newest
    // Users can override by setting CMAKE_GENERATOR env var
    if (process.env.CMAKE_GENERATOR) {
      generator = `-G "${process.env.CMAKE_GENERATOR}"`;
    }
    // else let cmake pick the default (Visual Studio)
  }

  // Configure
  const cmakeCmd = [
    'cmake',
    generator,
    ...cmakeExtra,
    '-DCMAKE_BUILD_TYPE=Release',
    '..'
  ].filter(Boolean).join(' ');

  console.log('\nConfiguring cmake...');
  run(cmakeCmd, { cwd: BUILD_DIR });
  console.log('\nSetup complete! Run: npm run cpp:build');
}

main().catch(e => { console.error(e.message); process.exit(1); });
