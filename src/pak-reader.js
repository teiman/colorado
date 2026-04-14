/**
 * PAK file reader for browser (ArrayBuffer).
 * Adapted from modelcatalog/src/pak-reader.js
 */

const PAK_MAGIC = 0x4B434150; // "PACK" LE

export function listPakEntries(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12) return [];
  if (view.getInt32(0, true) !== PAK_MAGIC) return [];

  const dirOffset = view.getInt32(4, true);
  const dirLength = view.getInt32(8, true);
  const numEntries = (dirLength / 64) | 0;
  const entries = [];
  const bytes = new Uint8Array(buffer);

  for (let i = 0; i < numEntries; i++) {
    const base = dirOffset + i * 64;
    let name = '';
    for (let c = 0; c < 56; c++) {
      const ch = bytes[base + c];
      if (ch === 0) break;
      name += String.fromCharCode(ch);
    }
    entries.push({
      name,
      offset: view.getInt32(base + 56, true),
      length: view.getInt32(base + 60, true),
    });
  }
  return entries;
}

export function extractPakEntry(buffer, entry) {
  return buffer.slice(entry.offset, entry.offset + entry.length);
}

export function findPakEntry(buffer, name) {
  const entries = listPakEntries(buffer);
  const lower = name.toLowerCase();
  return entries.find(e => e.name.toLowerCase() === lower) || null;
}
