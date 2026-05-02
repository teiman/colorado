#!/usr/bin/env node
/**
 * Run the built C++ executable.
 * Passes all extra arguments to the executable.
 * Usage: node cpp-run.js [pak0.pak] [demo.dem]
 */

const { execSync, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const BUILD_DIR = path.join(__dirname, '..', 'src_cpp', 'build');
const args = process.argv.slice(2);

// Find the executable (prefer root copy, fallback to build dir)
const ROOT_DIR = path.join(__dirname, '..');
const candidates = [
  path.join(ROOT_DIR, 'colorado.exe'),
  path.join(ROOT_DIR, 'colorado'),
  path.join(BUILD_DIR, 'Release', 'colorado.exe'),
  path.join(BUILD_DIR, 'Debug', 'colorado.exe'),
  path.join(BUILD_DIR, 'colorado.exe'),
  path.join(BUILD_DIR, 'colorado'),
];

let exe = null;
for (const p of candidates) {
  if (fs.existsSync(p)) { exe = p; break; }
}

if (!exe) {
  console.error('Executable not found. Run: npm run cpp:build');
  process.exit(1);
}

console.log(`Running: ${path.relative(process.cwd(), exe)} ${args.join(' ')}`);
const result = spawnSync(exe, args, { stdio: 'inherit', cwd: process.cwd() });
process.exit(result.status || 0);
