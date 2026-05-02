#!/usr/bin/env node
/**
 * Clean the C++ build directory.
 */

const fs = require('fs');
const path = require('path');

const BUILD_DIR = path.join(__dirname, '..', 'src_cpp', 'build');

if (fs.existsSync(BUILD_DIR)) {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  console.log('Build directory cleaned.');
} else {
  console.log('Nothing to clean.');
}
