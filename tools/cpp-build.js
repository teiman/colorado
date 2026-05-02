#!/usr/bin/env node
/**
 * Build the C++ project.
 * Usage: node cpp-build.js [release|debug]
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const BUILD_DIR = path.join(__dirname, '..', 'src_cpp', 'build');
const config = (process.argv[2] || 'release').charAt(0).toUpperCase() + (process.argv[2] || 'release').slice(1).toLowerCase();

if (!fs.existsSync(path.join(BUILD_DIR, 'CMakeCache.txt'))) {
  console.error('Build not configured. Run: npm run cpp:setup');
  process.exit(1);
}

console.log(`Building (${config})...`);
try {
  execSync(`cmake --build . --config ${config} --parallel`, {
    cwd: BUILD_DIR,
    stdio: 'inherit',
  });
  // Copy executable (and SDL2.dll on Windows) to project root
  const ROOT_DIR = path.join(__dirname, '..');
  const isWin = process.platform === 'win32';
  const exeName = isWin ? 'colorado.exe' : 'colorado';

  const candidates = [
    path.join(BUILD_DIR, config, exeName),
    path.join(BUILD_DIR, exeName),
  ];

  let copied = false;
  for (const src of candidates) {
    if (fs.existsSync(src)) {
      const dest = path.join(ROOT_DIR, exeName);
      fs.copyFileSync(src, dest);
      console.log(`\n-> ${path.relative(ROOT_DIR, dest)}`);

      // Also copy SDL2.dll if present next to the exe
      if (isWin) {
        const dllSrc = path.join(path.dirname(src), 'SDL2.dll');
        if (fs.existsSync(dllSrc)) {
          const dllDest = path.join(ROOT_DIR, 'SDL2.dll');
          fs.copyFileSync(dllSrc, dllDest);
          console.log(`-> SDL2.dll`);
        }
      }

      copied = true;
      break;
    }
  }

  if (!copied) {
    console.warn('Warning: could not find built executable to copy');
  }

  console.log('\nBuild complete!')
} catch (e) {
  console.error('Build failed');
  process.exit(1);
}
