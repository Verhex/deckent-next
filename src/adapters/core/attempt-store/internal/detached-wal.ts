import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { AttemptStoreError } from '#engine/index.js';

function unavailable(): never { throw new AttemptStoreError('ATTEMPT_STORE_READ_UNAVAILABLE'); }

/** A detached WAL can outlive its last writer. SQLite can silently recover an older prefix
 * from a torn commit. Check its frame chain before opening, without copying the database or
 * touching the SHM descriptor (a close would release this process's SQLite locks).
 * Format 3007000, sqlite.org/fileformat.html#walformat. The service anchor needs no recovery. */
export function checkDetachedWal(path: string) {
  const fd = openSync(path + '-wal', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const size = fstatSync(fd).size;
    if (!size) return;
    const header = Buffer.alloc(32);
    if (readSync(fd, header, 0, header.length, 0) !== header.length) unavailable();
    const magic = header.readUInt32BE(), page = header.readUInt32BE(8);
    if ((magic !== 0x377f0682 && magic !== 0x377f0683) || header.readUInt32BE(4) !== 3007000
      || page < 512 || page > 65536 || (page & (page - 1))) unavailable();
    let a = 0, b = 0;
    function checksum(bytes: Buffer, start: number, end: number) {
      const word = (offset: number) => magic === 0x377f0682 ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
      for (let i = start; i < end; i += 8) {
        a = (a + word(i) + b) >>> 0;
        b = (b + word(i + 4) + a) >>> 0;
      }
    }
    checksum(header, 0, 24);
    if (a !== header.readUInt32BE(24) || b !== header.readUInt32BE(28)) unavailable();
    const frame = Buffer.alloc(24 + page);
    const salt = header.subarray(16, 24);
    for (let offset = 32; offset < size; offset += frame.length) {
      if (readSync(fd, frame, 0, frame.length, offset) !== frame.length) unavailable();
      if (!frame.subarray(8, 16).equals(salt)) {
        // A WAL reset changes both salt words. A torn salt cannot establish a new generation.
        if (offset === 32 || !header.readUInt32BE(12) || frame.readUInt32BE(8) === salt.readUInt32BE()
          || frame.readUInt32BE(12) === salt.readUInt32BE(4)) unavailable();
        break;
      }
      checksum(frame, 0, 8);
      checksum(frame, 24, frame.length);
      // A zero commit marker can belong to a committed multi-page transaction. Never let
      // SQLite recover an older authorization by treating a broken interior frame as a spill.
      if (!frame.readUInt32BE() || a !== frame.readUInt32BE(16) || b !== frame.readUInt32BE(20)) unavailable();
    }
  } finally { closeSync(fd); }
}
