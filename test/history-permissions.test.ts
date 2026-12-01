import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as os from 'os';
import * as path from 'path';

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, chmodSync: vi.fn(actual.chmodSync) };
});

import * as fs from 'fs';
import { HistoryManager } from '../src/history';

const mockChmod = fs.chmodSync as unknown as MockInstance;

let tmpDir: string;
let historyDir: string;
let workingDir: string;
let prevUmask: number;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avanti-history-perm-'));
  historyDir = path.join(tmpDir, 'history');
  workingDir = path.join(tmpDir, 'project');
  fs.mkdirSync(workingDir);
  process.env.AVANTI_HISTORY_DIR = historyDir;
  // A permissive umask shows that the modes come from avanti, not the umask.
  prevUmask = process.umask(0o022);
});

afterEach(() => {
  process.umask(prevUmask);
  delete process.env.AVANTI_HISTORY_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeManager(): HistoryManager {
  return new HistoryManager(path.join(workingDir, '.avanti.yml'), workingDir);
}

function modeOf(p: string): number {
  return fs.statSync(p).mode & 0o777;
}

/** Every directory and file below `root` (not `root` itself). */
function walk(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map((rel) => path.join(root, rel));
}

function projectDirOf(): string {
  const projectsDir = path.join(historyDir, 'projects');
  return path.join(projectsDir, fs.readdirSync(projectsDir)[0]);
}

describe.skipIf(process.platform === 'win32')('history permissions', () => {
  it('creates history directories with 0700 and files with 0600', () => {
    const h = makeManager();
    expect(h.ensureStorageDir()).toBe(true);

    const existing = path.join(workingDir, 'existing.txt');
    fs.writeFileSync(existing, 'secret original');
    const added = path.join(workingDir, 'added.txt');

    const pullId = h.openPullSession();
    const a = h.stageFileVersion(pullId, existing, Buffer.from('v1'), false);
    const b = h.stageFileVersion(pullId, added, Buffer.from('new'), true);
    h.closePullSession(pullId, path.join(workingDir, '.avanti.yml'), [
      a.fileRef,
      b.fileRef,
    ]);
    // A file that was never staged gets a minimal entry with its v0.
    const untracked = path.join(workingDir, 'untracked.ini');
    fs.writeFileSync(untracked, '[s]\nk = v\n');
    h.saveInsertedFragment(untracked, 'k = v', 'k = v');

    expect(modeOf(historyDir)).toBe(0o700);
    const entries = walk(historyDir);
    expect(entries.some((p) => path.basename(p) === 'v0')).toBe(true);
    expect(entries.some((p) => path.basename(p) === 'pulls.jsonl')).toBe(true);
    for (const p of entries) {
      const expected = fs.statSync(p).isDirectory() ? 0o700 : 0o600;
      expect({ path: p, mode: modeOf(p) }).toEqual({ path: p, mode: expected });
    }
  });

  it('restricts the project directory of an existing history', () => {
    makeManager().ensureStorageDir();
    const projectDir = projectDirOf();
    fs.chmodSync(projectDir, 0o755);

    expect(makeManager().ensureStorageDir()).toBe(true);

    expect(modeOf(projectDir)).toBe(0o700);
  });

  it('keeps the history working when the mode cannot be changed', () => {
    mockChmod.mockImplementationOnce(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });

    expect(makeManager().ensureStorageDir()).toBe(true);

    expect(fs.existsSync(path.join(projectDirOf(), 'meta.json'))).toBe(true);
  });
});
