import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { create as tarCreate } from 'tar';

/**
 * Builds a tar.gz from a layout of relative paths. A path ending in "/" makes
 * an empty directory. setup runs in the staging directory before packing, for
 * entries such as symlinks that a plain layout cannot describe.
 */
export async function makeTarGzLayout(
  layout: Record<string, string>,
  setup?: (dir: string) => void,
): Promise<Buffer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avanti-test-'));
  try {
    for (const [rel, content] of Object.entries(layout)) {
      const full = path.join(tmpDir, rel);
      if (rel.endsWith('/')) {
        fs.mkdirSync(full, { recursive: true });
        continue;
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    setup?.(tmpDir);
    const stream = tarCreate(
      { gzip: true, cwd: tmpDir, portable: true },
      fs.readdirSync(tmpDir),
    );
    return Buffer.from(await new Response(stream).arrayBuffer());
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Build a raw (uncompressed) tar buffer with arbitrary entry paths so we can
// inject paths that tar.create() would normally normalise away.
export function makeRawTar(
  entries: Array<{ path: string; content: string; type?: string }>,
): Buffer {
  const blocks: Buffer[] = [];
  for (const { path: entryPath, content, type = '0' } of entries) {
    const header = Buffer.alloc(512, 0);
    header.write(entryPath.slice(0, 100), 0, 'ascii');
    header.write('0000644\0', 100, 'ascii');
    header.write('0001750\0', 108, 'ascii');
    header.write('0001750\0', 116, 'ascii');
    const size = Buffer.byteLength(content);
    header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    header.write(
      Math.floor(Date.now() / 1000)
        .toString(8)
        .padStart(11, '0') + '\0',
      136,
      'ascii',
    );
    header.write(type, 156, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    header.write('00', 263, 'ascii');
    // Checksum: fill field with spaces, sum all bytes, then write octal
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
    blocks.push(header);
    if (size > 0) {
      const contentBuf = Buffer.from(content, 'utf8');
      const padded = Buffer.alloc(Math.ceil(size / 512) * 512, 0);
      contentBuf.copy(padded);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}
