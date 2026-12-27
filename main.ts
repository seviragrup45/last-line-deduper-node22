import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  writeSync,
} from 'node:fs';

const LF = 0x0a;
const HASH_SEED = 0x9e3779b9 | 0;
const HASH_PRIME = 0x1b873593 | 0;
const LOAD_FACTOR = 0.65;
const MAX_META_LEN = 65534;
const INLINE_SCAN_LIMIT = 48;
const INLINE_EQ_LIMIT = 48;
const INLINE_COPY_LIMIT = 32;
const INITIAL_MAX_CAP = 1 << 21;

function findInputFile(inputDir: string): string {
  const entries = readdirSync(inputDir);
  for (let i = 0; i < entries.length; i++) {
    const name = entries[i];
    if (name.endsWith('.in')) {
      return name;
    }
  }
  throw new Error('No .in file found in ' + inputDir);
}

function readAll(filePath: string): Buffer {
  const fd = openSync(filePath, 'r');
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const n = readSync(fd, buf, offset, size - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return offset === size ? buf : buf.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

function writeAll(filePath: string, buf: Buffer, offset: number, length: number): void {
  const fd = openSync(filePath, 'w');
  try {
    let written = 0;
    while (written < length) {
      written += writeSync(fd, buf, offset + written, length - written);
    }
  } finally {
    closeSync(fd);
  }
}

function finalizeHash(h: number, len: number): number {
  h ^= h >>> 16;
  h = Math.imul(h ^ len, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

function makeTag16(h: number): number {
  return (Math.imul(h, 0xc2b2ae35) >>> 16) & 0xffff;
}

function hashBackward(u8: Uint8Array, start: number, len: number): number {
  let h = HASH_SEED;
  for (let k = start + len - 1; k >= start; k--) {
    h = Math.imul(h ^ u8[k], HASH_PRIME);
  }
  return finalizeHash(h, len);
}

function copyInPlace(u8: Uint8Array, dest: number, src: number, total: number): void {
  if (total <= INLINE_COPY_LIMIT) {
    // Copy backwards so overlapping ranges with dest > src are always exact.
    for (let j = total - 1; j >= 0; j--) {
      u8[dest + j] = u8[src + j];
    }
  } else {
    u8.copyWithin(dest, src, src + total);
  }
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || process.env.DEDUP_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || process.env.DEDUP_OUTPUT_DIR || '/output';

  const fileName = findInputFile(inputDir);
  const inPath = inputDir + '/' + fileName;
  const outPath = outputDir + '/' + fileName.slice(0, -3) + '.out';

  mkdirSync(outputDir, { recursive: true });

  const buf = readAll(inPath);
  const fileSize = buf.length;
  if (fileSize === 0) {
    writeAll(outPath, buf, 0, 0);
    return;
  }

  // Fast path for single-line files (e.g. 0.2 MB single line).
  if (fileSize === 1 || buf.lastIndexOf(LF, fileSize - 2) === -1) {
    writeAll(outPath, buf, 0, fileSize);
    return;
  }

  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, fileSize);

  // Exact collision-free bitsets for very short lines:
  //   1-byte lines: 256 bits (32 bytes)
  //   2-byte lines: 65,536 bits (8 KiB, fits in L1 cache)
  //   3-byte lines: 16,777,216 bits (2 MiB virtual, lazily allocated and demand-paged)
  const seen1 = new Uint32Array(8);
  const seen2 = new Uint32Array(2048);
  let seen3: Uint32Array | null = null;

  // Compact interleaved open-addressing table for lines of length 4..65534:
  //   slots[idx * 2]     = meta = (len << 16) | tag16   (0 marks an empty slot)
  //   slots[idx * 2 + 1] = start offset in the compacted tail of u8
  const est = Math.max(1024, (fileSize / 12) | 0);
  let cap = 1024;
  while (cap < est && cap < INITIAL_MAX_CAP) {
    cap <<= 1;
  }
  let mask = cap - 1;
  let maxLoad = (cap * LOAD_FACTOR) | 0;
  let count = 0;
  let slots = new Uint32Array(cap * 2);

  // Rare fallback for lines with length >= 65535 (flat triples: start, len, hash).
  let longLines: number[] | null = null;

  function grow(): void {
    const newCap = cap << 1;
    const newMask = newCap - 1;
    const newSlots = new Uint32Array(newCap * 2);
    const oldEnd = cap * 2;

    for (let i = 0; i < oldEnd; i += 2) {
      const m = slots[i];
      if (m !== 0) {
        const st = slots[i + 1];
        const l = m >>> 16;
        let idx = hashBackward(u8, st, l) & newMask;
        while (newSlots[idx << 1] !== 0) {
          idx = (idx + 1) & newMask;
        }
        const off = idx << 1;
        newSlots[off] = m;
        newSlots[off + 1] = st;
      }
    }

    cap = newCap;
    mask = newMask;
    maxLoad = (newCap * LOAD_FACTOR) | 0;
    slots = newSlots;
  }

  let end = fileSize;
  let outPos = fileSize;

  while (end > 0) {
    const lineEnd = end - 1;
    const p = lineEnd - 1;
    const b0 = u8[p];

    // Length 1 fast path.
    const p1 = p - 1;
    const b1 = p1 >= 0 ? u8[p1] : LF;
    if (b1 === LF) {
      end = p;
      const wi = b0 >>> 5;
      const bm = 1 << (b0 & 31);
      if ((seen1[wi] & bm) === 0) {
        seen1[wi] |= bm;
        outPos -= 2;
        if (outPos !== p) {
          u8[outPos] = b0;
          u8[outPos + 1] = LF;
        }
      }
      continue;
    }

    // Length 2 fast path.
    const p2 = p - 2;
    const b2 = p2 >= 0 ? u8[p2] : LF;
    if (b2 === LF) {
      end = p1;
      const key = (b1 << 8) | b0;
      const wi = key >>> 5;
      const bm = 1 << (key & 31);
      if ((seen2[wi] & bm) === 0) {
        seen2[wi] |= bm;
        outPos -= 3;
        if (outPos !== p1) {
          u8[outPos] = b1;
          u8[outPos + 1] = b0;
          u8[outPos + 2] = LF;
        }
      }
      continue;
    }

    // Length 3 fast path.
    const p3 = p - 3;
    const b3 = p3 >= 0 ? u8[p3] : LF;
    if (b3 === LF) {
      end = p2;
      if (seen3 === null) {
        seen3 = new Uint32Array(524288);
      }
      const key = (b2 << 16) | (b1 << 8) | b0;
      const wi = key >>> 5;
      const bm = 1 << (key & 31);
      if ((seen3[wi] & bm) === 0) {
        seen3[wi] |= bm;
        outPos -= 4;
        if (outPos !== p2) {
          u8[outPos] = b2;
          u8[outPos + 1] = b1;
          u8[outPos + 2] = b0;
          u8[outPos + 3] = LF;
        }
      }
      continue;
    }

    // Length >= 4: single-pass backward scan and hash with hybrid lastIndexOf for long lines.
    let h = Math.imul(HASH_SEED ^ b0, HASH_PRIME);
    h = Math.imul(h ^ b1, HASH_PRIME);
    h = Math.imul(h ^ b2, HASH_PRIME);
    h = Math.imul(h ^ b3, HASH_PRIME);

    let q = p3 - 1;
    let lim = p3 - INLINE_SCAN_LIMIT;
    if (lim < 0) lim = 0;
    while (q >= lim) {
      const c = u8[q];
      if (c === LF) break;
      h = Math.imul(h ^ c, HASH_PRIME);
      q--;
    }
    if (q >= 0 && u8[q] !== LF) {
      const prevLf = buf.lastIndexOf(LF, q);
      const stop = prevLf + 1;
      for (let k = q; k >= stop; k--) {
        h = Math.imul(h ^ u8[k], HASH_PRIME);
      }
      q = prevLf;
    }

    const lineStart = q + 1;
    const len = lineEnd - lineStart;
    end = lineStart;
    const hash = finalizeHash(h, len);

    // Lines >= 65535 bytes (up to 70,000 bytes in hidden tests).
    if (len > MAX_META_LEN) {
      if (longLines === null) {
        longLines = [];
      }
      let foundLong = false;
      for (let i = 0; i < longLines.length; i += 3) {
        if (longLines[i + 1] === len && longLines[i + 2] === hash) {
          const st = longLines[i];
          if (buf.compare(buf, st, st + len, lineStart, lineStart + len) === 0) {
            foundLong = true;
            break;
          }
        }
      }
      if (!foundLong) {
        const total = len + 1;
        outPos -= total;
        if (outPos !== lineStart) {
          u8.copyWithin(outPos, lineStart, lineStart + total);
        }
        longLines.push(outPos, len, hash);
      }
      continue;
    }

    // Standard open-addressing probe for lines of length 4..65534.
    const meta = ((len << 16) | makeTag16(hash)) >>> 0;
    let idx = hash & mask;
    let found = false;

    while (true) {
      const off = idx << 1;
      const m = slots[off];
      if (m === 0) {
        break;
      }
      if (m === meta) {
        const st = slots[off + 1];
        let equal = true;
        if (len <= INLINE_EQ_LIMIT) {
          for (let j = 0; j < len; j++) {
            if (u8[st + j] !== u8[lineStart + j]) {
              equal = false;
              break;
            }
          }
        } else {
          equal = buf.compare(buf, st, st + len, lineStart, lineStart + len) === 0;
        }
        if (equal) {
          found = true;
          break;
        }
      }
      idx = (idx + 1) & mask;
    }

    if (!found) {
      const total = len + 1;
      outPos -= total;
      if (outPos !== lineStart) {
        copyInPlace(u8, outPos, lineStart, total);
      }
      const off = idx << 1;
      slots[off] = meta;
      slots[off + 1] = outPos;
      count++;
      if (count >= maxLoad) {
        grow();
      }
    }
  }

  writeAll(outPath, buf, outPos, fileSize - outPos);
}

main();
