import fs from 'node:fs';
import path from 'node:path';

/**
 * A small reader and writer for plain tar archives (the POSIX ustar layout), enough for backups:
 * regular files only, names up to 255 bytes, sizes up to 8 GB a file. Files are streamed in pieces,
 * so an archive may be far larger than memory. `tar -tf` and `tar -xf` read what the writer makes.
 */
const BLOCK = 512;
const CHUNK = 1 << 20;
export const MAX_TAR_FILE = 8 * 1024 ** 3 - 1;

function splitName(name: string): { name: string; prefix: string } {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: '' };
  // the prefix field holds the leading directories, cut at a slash
  for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
    const prefix = name.slice(0, i), rest = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100 && rest) return { name: rest, prefix };
  }
  throw new Error(`The name is too long for a tar archive: ${name}`);
}

function header(entry: string, size: number, mtime: Date): Buffer {
  if (size > MAX_TAR_FILE) throw new Error(`${entry} is larger than 8 GB, which this archive format cannot hold`);
  const { name, prefix } = splitName(entry);
  const h = Buffer.alloc(BLOCK);
  const octal = (value: number, width: number, at: number) => h.write(`${value.toString(8).padStart(width - 1, '0')}\0`, at, width, 'latin1');
  h.write(name, 0, 100, 'utf8');
  octal(0o644, 8, 100);
  octal(0, 8, 108);
  octal(0, 8, 116);
  octal(size, 12, 124);
  octal(Math.floor(mtime.getTime() / 1000), 12, 136);
  h.fill(0x20, 148, 156); // the checksum is computed with its own field as spaces
  h.write('0', 156, 1, 'latin1'); // a regular file
  h.write('ustar\0', 257, 6, 'latin1');
  h.write('00', 263, 2, 'latin1');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
  return h;
}

export class TarWriter {
  private fd: number;
  private names = new Set<string>();
  // a backup holds password hashes, so the file is readable by its owner only
  constructor(file: string) { this.fd = fs.openSync(file, 'w', 0o600); }

  private pad(size: number): void {
    const rest = size % BLOCK;
    if (rest) fs.writeSync(this.fd, Buffer.alloc(BLOCK - rest));
  }
  private claim(name: string): void {
    if (this.names.has(name)) throw new Error(`The archive already holds ${name}`);
    this.names.add(name);
  }
  addBytes(name: string, data: Uint8Array, mtime = new Date()): void {
    this.claim(name);
    fs.writeSync(this.fd, header(name, data.byteLength, mtime));
    fs.writeSync(this.fd, data);
    this.pad(data.byteLength);
  }
  addFile(name: string, source: string): void {
    this.claim(name);
    const st = fs.statSync(source);
    fs.writeSync(this.fd, header(name, st.size, st.mtime));
    const src = fs.openSync(source, 'r');
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, Math.max(st.size, 1)));
      let left = st.size;
      while (left > 0) {
        const n = fs.readSync(src, buf, 0, Math.min(buf.length, left), null);
        if (n <= 0) throw new Error(`${source} became shorter while it was being read`);
        fs.writeSync(this.fd, buf, 0, n);
        left -= n;
      }
    } finally { fs.closeSync(src); }
    this.pad(st.size);
  }
  close(): void {
    fs.writeSync(this.fd, Buffer.alloc(BLOCK * 2));
    fs.fsyncSync(this.fd);
    fs.closeSync(this.fd);
  }
}

export interface TarEntry { name: string; size: number }

/** A name inside an archive is only accepted when it stays inside the folder it is unpacked into. */
function safeName(name: string): string {
  const parts = name.split('/');
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0') || parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`The archive holds a file name that is not allowed: ${JSON.stringify(name)}`);
  return name;
}

/**
 * Walk an archive. `onFile` is called once per regular file with a function that reads its bytes in pieces.
 * Anything that is not a regular file (links, devices, directories with content) makes the archive invalid.
 */
export function readTar(file: string, onFile: (entry: TarEntry, read: (sink: (chunk: Buffer) => void) => void) => void): TarEntry[] {
  const fd = fs.openSync(file, 'r');
  const entries: TarEntry[] = [];
  try {
    const total = fs.fstatSync(fd).size;
    const head = Buffer.alloc(BLOCK);
    let pos = 0;
    for (;;) {
      if (pos + BLOCK > total) throw new Error('The archive ends before its closing blocks. It is cut short');
      fs.readSync(fd, head, 0, BLOCK, pos);
      pos += BLOCK;
      if (head.every((b) => b === 0)) break;
      const stored = parseInt(head.toString('latin1', 148, 156).replace(/[\0 ]/g, '') || '0', 8);
      let sum = 0;
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : head[i]!;
      if (sum !== stored) throw new Error('The archive is damaged: a file header does not match its checksum');
      const text = (from: number, len: number) => { const s = head.subarray(from, from + len); const end = s.indexOf(0); return s.toString('utf8', 0, end < 0 ? len : end); };
      const prefix = text(345, 155);
      const name = safeName((prefix ? `${prefix}/` : '') + text(0, 100));
      const size = parseInt(text(124, 12).trim() || '0', 8);
      const type = String.fromCharCode(head[156]!);
      if (type !== '0' && type !== '\0') throw new Error(`The archive holds something other than a plain file: ${name}`);
      if (!Number.isFinite(size) || size < 0 || pos + size > total) throw new Error(`The archive is cut short inside ${name}`);
      const start = pos;
      onFile({ name, size }, (sink) => {
        const buf = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)));
        let at = start, left = size;
        while (left > 0) {
          const n = fs.readSync(fd, buf, 0, Math.min(buf.length, left), at);
          if (n <= 0) throw new Error(`The archive is cut short inside ${name}`);
          sink(buf.subarray(0, n));
          at += n; left -= n;
        }
      });
      entries.push({ name, size });
      pos = start + Math.ceil(size / BLOCK) * BLOCK;
    }
  } finally { fs.closeSync(fd); }
  return entries;
}

/** Unpack one file of an archive walk into `dir`, creating folders as needed. */
export function writeEntry(dir: string, entry: TarEntry, read: (sink: (chunk: Buffer) => void) => void): string {
  const out = path.join(dir, ...entry.name.split('/'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const fd = fs.openSync(out, 'wx');
  try { read((chunk) => { fs.writeSync(fd, chunk); }); } finally { fs.closeSync(fd); }
  return out;
}
