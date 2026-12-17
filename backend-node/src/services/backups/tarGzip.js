/**
 * Pure Node.js streaming POSIX ustar .tar.gz writer (zero shell invocations).
 *
 * Used by workspaceBackupRunner.js to archive private Supabase Storage objects safely on
 * any platform without spawning external tar binaries.
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const BLOCK_SIZE = 512;

function writeOctal(buf, offset, length, value) {
  const str = Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, '0');
  buf.write(str.slice(-(length - 1)), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function buildUstarHeader(entryName, byteSize, mtimeSec = Math.floor(Date.now() / 1000)) {
  const safeName = String(entryName || 'blob').replace(/^\/+/, '').replace(/\.\./g, '_');
  const header = Buffer.alloc(BLOCK_SIZE, 0);

  // Split path into ustar prefix (155 bytes) + name (100 bytes) if longer than 100 chars.
  let namePart = safeName;
  let prefixPart = '';
  if (Buffer.byteLength(safeName, 'utf8') > 100) {
    const slashIdx = safeName.lastIndexOf('/');
    if (slashIdx > 0 && slashIdx <= 155 && safeName.length - slashIdx - 1 <= 100) {
      prefixPart = safeName.slice(0, slashIdx);
      namePart = safeName.slice(slashIdx + 1);
    } else {
      namePart = safeName.slice(-100);
    }
  }

  header.write(namePart, 0, 100, 'utf8');
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, byteSize);
  writeOctal(header, 136, 12, mtimeSec);
  // Fill checksum field with spaces prior to calculating header sum.
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // '0' regular file
  header.write('ustar', 257, 5, 'ascii');
  header[262] = 0;
  header.write('00', 263, 2, 'ascii');
  if (prefixPart) {
    header.write(prefixPart, 345, 155, 'utf8');
  }

  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    checksum += header[i];
  }
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/**
 * Create a streaming .tar.gz file writer.
 *
 * @param {string} outPath
 * @returns {{ addBuffer: (name: string, data: Buffer) => Promise<void>, finalize: () => Promise<number> }}
 */
export function createTarGzArchive(outPath) {
  const gzip = zlib.createGzip({ level: 6 });
  const fileStream = fs.createWriteStream(outPath);
  const finished = new Promise((resolve, reject) => {
    fileStream.on('finish', resolve);
    fileStream.on('error', reject);
    gzip.on('error', reject);
  });
  gzip.pipe(fileStream);

  async function writeChunk(chunk) {
    if (!gzip.write(chunk)) {
      await new Promise((resolve, reject) => {
        gzip.once('drain', resolve);
        gzip.once('error', reject);
      });
    }
  }

  return {
    async addBuffer(name, data) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      await writeChunk(buildUstarHeader(name, buf.length));
      if (buf.length > 0) {
        await writeChunk(buf);
        const remainder = buf.length % BLOCK_SIZE;
        if (remainder !== 0) {
          await writeChunk(Buffer.alloc(BLOCK_SIZE - remainder, 0));
        }
      }
    },
    async finalize() {
      // POSIX tar EOF marker: two 512-byte zero blocks.
      await writeChunk(Buffer.alloc(BLOCK_SIZE * 2, 0));
      gzip.end();
      await finished;
      const stat = await fs.promises.stat(outPath);
      return stat.size;
    },
  };
}
