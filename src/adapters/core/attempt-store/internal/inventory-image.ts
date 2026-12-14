import { execFile } from 'node:child_process';
import { constants, lstatSync, openSync, readSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { endianness } from 'node:os';
import { promisify } from 'node:util';
import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { AttemptStoreError } from '#engine/index.js';

function unavailable(): never { throw new AttemptStoreError('ATTEMPT_STORE_READ_UNAVAILABLE'); }
function stamp(path: string) {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  if (!s.isFile() || s.nlink !== 1n || s.uid !== BigInt(process.getuid?.() ?? -1) || (s.mode & 0o777n) !== 0o600n) unavailable();
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}
function source(path: string) {
  const directory = lstatSync(dirname(path), { bigint: true });
  const files = ['', '-wal', '-shm', '-journal'].map(suffix => stamp(path + suffix));
  if (!files[0] || !!files[1] !== !!files[2] || files[3]) unavailable();
  return [directory.dev, directory.ino, directory.ctimeNs, ...files].join('|');
}

// SQLite's WAL index holds POSIX locks. Closing a second fd in this process would drop the service's
// locks. Read only the two 48-byte headers in an isolated Node process without an inherited environment.
const INDEX_HEADER = 48; // WalIndexHdr, duplicated at offset 48 (sqlite.org/walformat.html)
const indexHeaders = `
  const {openSync, readSync, constants} = require('node:fs');
  const fd = openSync(process.argv[1], constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const data = Buffer.alloc(${2 * INDEX_HEADER});
  if (readSync(fd, data, 0, data.length, 0) !== data.length) process.exit(1);
  process.stdout.write(data);`;
const nativeWord = (bytes: Buffer, offset: number) => endianness() === 'LE' ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);

// File format v3007000 (sqlite.org/fileformat2.html#walformat). Accept only the complete published
// prefix. Never recover a damaged log, skip a partial commit or take the main file as a fallback.
function committedImage(main: Buffer, wal: Buffer, index: Buffer, maximum: number) {
  const frames = nativeWord(index, 16);
  if (!index.subarray(0, INDEX_HEADER).equals(index.subarray(INDEX_HEADER)) || index[12] !== 1 || nativeWord(index, 0) !== 3007000) unavailable();
  let first = 0, second = 0;
  for (let i = 0; i < INDEX_HEADER - 8; i += 8) {
    first = (first + nativeWord(index, i) + second) >>> 0;
    second = (second + nativeWord(index, i + 4) + first) >>> 0;
  }
  if (first !== nativeWord(index, 40) || second !== nativeWord(index, 44)) unavailable();
  if (!wal.length && !frames) return main;
  const magic = wal.readUInt32BE(), page = wal.readUInt32BE(8), step = 24 + page;
  if ((magic !== 0x377f0682 && magic !== 0x377f0683) || wal.readUInt32BE(4) !== 3007000 || !frames
    || page < 512 || page > 65536 || (page & (page - 1)) || page !== (main.readUInt16BE(16) === 1 ? 65536 : main.readUInt16BE(16))
    || !wal.subarray(16, 24).equals(index.subarray(32, 40)) || wal.length < 32 + step * frames) unavailable();
  const size = nativeWord(index, 20) * page;
  if (!size || size > maximum || size > main.length + frames * page) unavailable();
  const image = Buffer.alloc(size);
  main.copy(image);
  const word = (offset: number) => magic === 0x377f0682 ? wal.readUInt32LE(offset) : wal.readUInt32BE(offset);
  let a = 0, b = 0;
  const checksum = (start: number, length: number) => {
    for (let i = start; i < start + length; i += 8) {
      a = (a + word(i) + b) >>> 0;
      b = (b + word(i + 4) + a) >>> 0;
    }
  };
  checksum(0, 24);
  if (a !== wal.readUInt32BE(24) || b !== wal.readUInt32BE(28)) unavailable();
  let offset = 32;
  for (let i = 1; i <= frames; i++, offset += step) {
    const number = wal.readUInt32BE(offset);
    if (!number || !wal.subarray(offset + 8, offset + 16).equals(wal.subarray(16, 24))) unavailable();
    checksum(offset, 8);
    checksum(offset + 24, page);
    if (a !== wal.readUInt32BE(offset + 16) || b !== wal.readUInt32BE(offset + 20)) unavailable();
    if (i === frames && wal.readUInt32BE(offset + 4) * page !== size) unavailable();
    if (number * page <= size) wal.copy(image, (number - 1) * page, offset + 24, offset + step);
  }
  // A reset may leave old frames of a different salt beyond the new log.
  if (a !== nativeWord(index, 24) || b !== nativeWord(index, 28) || (wal.length > offset &&
    (wal.length % step !== 32 || wal.subarray(offset + 8, offset + 16).equals(wal.subarray(16, 24))))) unavailable();
  return image;
}

export async function inventoryImage(path: string, maximum: number, timeout: number) {
  const initial = source(path);
  const check = () => { if (source(path) !== initial) unavailable(); };
  const size = lstatSync(path).size, log = lstatSync(path + '-wal', { throwIfNoEntry: false });
  if (!Number.isSafeInteger(maximum) || !size || size + (log?.size ?? 0) > maximum || (log && !timeout)) unavailable();
  const file = openLedgerDatabase(pathToFileURL(path).href + '?immutable=1', { readOnly: true, timeout });
  try {
    check();
    if (!log) return { db: file, check };
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=commonjs', '-e', indexHeaders, path + '-shm'],
      { env: {}, encoding: 'buffer', timeout, maxBuffer: 2 * INDEX_HEADER });
    check();
    const wal = Buffer.alloc(log.size);
    const fd = openSync(path + '-wal', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { if (readSync(fd, wal, 0, wal.length, 0) !== wal.length) unavailable(); } finally { closeSync(fd); }
    const bytes = file.serialize(), main = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (main.length !== size || main[18] !== 2 || main[19] !== 2) unavailable();
    const image = committedImage(main, wal, stdout, maximum);
    check();
    // sqlite3_deserialize requires rollback format. Change only the isolated memory image.
    image[18] = image[19] = 1;
    file.close();
    const db = openLedgerDatabase(':memory:');
    try {
      db.deserialize(image);
      db.exec('PRAGMA query_only=ON; PRAGMA temp_store=MEMORY');
      return { db, check };
    } catch { db.close(); return unavailable(); }
  } catch { if (file.isOpen) file.close(); return unavailable(); }
}
