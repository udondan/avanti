import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { computeContentSha256 } from '../sha';

export function defaultBaseDir(): string {
  return (
    process.env.AVANTI_HISTORY_DIR ??
    path.join(os.homedir(), '.config', 'avanti')
  );
}

export function normalizeDir(p: string): string {
  const norm = path.normalize(p);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export function sha256(input: string): string {
  return computeContentSha256(input);
}

export function uuid(): string {
  return crypto.randomUUID();
}

export function readJsonFile<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

// The history holds every written version, including secrets and the
// original content of root-only files, so only the owner may read it.
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

/** Creates a history directory (and missing parents) readable only by the owner. */
export function makePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
}

/**
 * Restricts an existing history directory to the owner. Directories of
 * older versions were created with the default mode of the umask. A failure
 * (a directory owned by another user, say) leaves the mode as it is and
 * does not stop the history from working.
 */
export function restrictDir(dir: string): void {
  try {
    fs.chmodSync(dir, PRIVATE_DIR_MODE);
  } catch {
    // Keep the current mode.
  }
}

/** Writes a history file; a new file is created readable only by the owner. */
export function writePrivateFile(
  filePath: string,
  data: string | Buffer,
): void {
  fs.writeFileSync(filePath, data, { mode: PRIVATE_FILE_MODE });
}

/** Appends to a history file, creating it readable only by the owner. */
export function appendPrivateFile(filePath: string, data: string): void {
  fs.appendFileSync(filePath, data, {
    encoding: 'utf8',
    mode: PRIVATE_FILE_MODE,
  });
}

export function writeJsonFile(filePath: string, value: unknown): void {
  writePrivateFile(filePath, JSON.stringify(value, null, 2));
}
