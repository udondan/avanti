import * as path from 'path';
import { entries } from 'tar';
import unzipper from 'unzipper';

export type ArchiveFormat = 'zip' | 'tar' | 'tar.gz' | 'tar.bz2' | 'tar.xz';

const ARCHIVE_SUFFIXES: readonly (readonly [string, ArchiveFormat])[] = [
  ['.zip', 'zip'],
  ['.tar.gz', 'tar.gz'],
  ['.tgz', 'tar.gz'],
  ['.tar.bz2', 'tar.bz2'],
  ['.tar.xz', 'tar.xz'],
  ['.tar', 'tar'],
];

export function detectArchiveFormat(filename: string): ArchiveFormat | null {
  const lower = filename.toLowerCase();
  const match = ARCHIVE_SUFFIXES.find(([suffix]) => lower.endsWith(suffix));
  return match ? match[1] : null;
}

/** Thrown when an untrusted path would escape its base directory. */
export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafePathError';
  }
}

/**
 * Normalises a relative path taken from untrusted remote data (archive entry,
 * object key, parameter name). Returns null for an empty path; throws when the
 * path is absolute or climbs out of its base with `..`.
 */
export function safeRelativePath(p: string, what = 'Archive'): string | null {
  const normalized = path.posix.normalize(p.replace(/\\/g, '/'));
  if (!normalized || normalized === '.') return null;
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').includes('..')
  ) {
    throw new UnsafePathError(
      `${what} contains unsafe entry path "${p}" — rejecting to prevent path traversal`,
    );
  }
  return normalized;
}

async function extractZip(buffer: Buffer): Promise<Map<string, Buffer>> {
  const directory = await unzipper.Open.buffer(buffer);
  const files = new Map<string, Buffer>();
  for (const entry of directory.files) {
    if (entry.type === 'Directory') continue;
    const normalized = safeRelativePath(entry.path);
    if (normalized === null) continue;
    if (files.has(normalized)) {
      throw new Error(
        `Archive contains duplicate path "${normalized}" (original entry: "${entry.path}")`,
      );
    }
    files.set(normalized, await entry.buffer());
  }
  return files;
}

async function extractTar(buffer: Buffer): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for await (const entry of entries(buffer)) {
    if (
      entry.type !== 'File' &&
      entry.type !== 'OldFile' &&
      entry.type !== 'ContiguousFile'
    ) {
      continue;
    }
    const normalized = safeRelativePath(entry.path);
    if (normalized === null) continue;
    if (files.has(normalized)) {
      throw new Error(
        `Archive contains duplicate path "${normalized}" (original entry: "${entry.path}")`,
      );
    }
    files.set(normalized, Buffer.from(await entry.bytes()));
  }
  return files;
}

export async function extractArchive(
  buffer: Buffer,
  filename: string,
): Promise<Map<string, Buffer>> {
  const format = detectArchiveFormat(filename);
  if (format === null) {
    throw new Error(
      `Cannot extract "${filename}": unrecognised archive format (.zip, .tar, .tar.gz, .tgz, .tar.bz2, .tar.xz)`,
    );
  }
  if (format === 'zip') return extractZip(buffer);
  if (format === 'tar.bz2' || format === 'tar.xz') {
    throw new Error(
      `Cannot extract "${filename}": ${format} is not yet supported; decompress the file first with bzip2/xz`,
    );
  }
  return extractTar(buffer);
}
