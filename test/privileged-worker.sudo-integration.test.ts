import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  sudoAtomicWrite,
  sudoAtomicRead,
  openPrivilegedSessions,
  closeAllSessions,
  SudoWriteTarget,
} from '../src/writer';

// These tests run only when both variables are set (and never on Windows):
// - AVANTI_SUDO_TEST_DIR: a root-owned directory with mode 0700
// - AVANTI_SUDO_CALL_LOG: a log file that a `sudo` wrapper early in PATH
//   appends one line per call to ("sudo: <args>") before running the real
//   sudo. The tests read it to count the sudo calls.
// In CI, the step "Set up sudo integration test environment" of
// .github/workflows/test.yml creates both under ${{ runner.temp }}
// (avanti-sudo-test and sudo-call-log.txt) and puts the wrapper in PATH.
// Locally, with passwordless sudo:
//   sudo mkdir -p /tmp/avanti-sudo-test && sudo chmod 700 /tmp/avanti-sudo-test
//   mkdir -p /tmp/sudo-bin
//   printf '#!/bin/sh\necho "sudo: $*" >> "$AVANTI_SUDO_CALL_LOG"\nexec %s "$@"\n' "$(command -v sudo)" > /tmp/sudo-bin/sudo
//   chmod +x /tmp/sudo-bin/sudo
//   PATH="/tmp/sudo-bin:$PATH" AVANTI_SUDO_TEST_DIR=/tmp/avanti-sudo-test \
//     AVANTI_SUDO_CALL_LOG=/tmp/sudo-call-log.txt \
//     mise exec -- bunx vitest run test/privileged-worker.sudo-integration.test.ts
const sudoTestDir = process.env.AVANTI_SUDO_TEST_DIR ?? '';
const sudoCallLog = process.env.AVANTI_SUDO_CALL_LOG;

// Named-user sudo integration: AVANTI_SUDO_NAMED_USER is a non-root Unix user
// that the test runner can run sudo -u for without a password.
// AVANTI_SUDO_NAMED_USER_DIR must be a directory writable by that user and
// readable by the test runner (so assertions can read the output files).
// These tests also need AVANTI_SUDO_CALL_LOG. In CI (same workflow step):
//   sudo useradd -m testwriter
//   dir=$(mktemp -d /tmp/avanti-named-XXXXXX)
//   sudo chown testwriter:testwriter "$dir" && sudo chmod 755 "$dir"
//   AVANTI_SUDO_NAMED_USER=testwriter AVANTI_SUDO_NAMED_USER_DIR="$dir"
const sudoNamedUser = process.env.AVANTI_SUDO_NAMED_USER ?? '';
const sudoNamedUserDir = process.env.AVANTI_SUDO_NAMED_USER_DIR ?? '';

describe.skipIf(!sudoTestDir || !sudoCallLog || process.platform === 'win32')(
  'privileged worker — real sudo',
  () => {
    beforeEach(() => {
      if (sudoCallLog) {
        fs.writeFileSync(sudoCallLog, '');
      }
    });

    it('writes 3 files with exactly 1 sudo invocation', async () => {
      const runId = crypto.randomBytes(4).toString('hex');
      const targets: SudoWriteTarget[] = [
        {
          targetPath: path.join(sudoTestDir, `a-${runId}.txt`),
          content: Buffer.from(`content-a-${runId}`),
          sudo: true,
        },
        {
          targetPath: path.join(sudoTestDir, `b-${runId}.txt`),
          content: Buffer.from(`content-b-${runId}`),
          sudo: true,
        },
        {
          targetPath: path.join(sudoTestDir, `c-${runId}.txt`),
          content: Buffer.from(`content-c-${runId}`),
          sudo: true,
        },
      ];

      await sudoAtomicWrite(targets);

      // The key assertion: sudo was called exactly once for all 3 files.
      // Checked immediately after the write, before any read operations below
      // that would add their own sudo calls to the log.
      if (!sudoCallLog) {
        throw new Error(
          'AVANTI_SUDO_CALL_LOG must be set when running sudo integration tests',
        );
      }
      const calls = fs
        .readFileSync(sudoCallLog, 'utf8')
        .split('\n')
        .filter(Boolean);
      expect(calls).toHaveLength(1);

      // Verify all files landed with correct content. Batch all 3 reads into a
      // single sudoAtomicRead call so the privileged reader itself adds at most
      // one more log entry (separate from the count assertion above).
      const allReads = await sudoAtomicRead(
        targets.map((t) => ({ filePath: t.targetPath, sudo: true })),
      );
      for (const t of targets) {
        let body: string | null = null;
        try {
          body = fs.readFileSync(t.targetPath, 'utf8');
        } catch {
          const r = allReads.get(t.targetPath);
          if (r) body = Buffer.from(r.contentB64, 'base64').toString('utf8');
        }
        expect(body).not.toBeNull();
        expect(body).toBe(t.content.toString('utf8'));
      }
    });

    it('writes 3 files via SudoWorkerSession with exactly 1 sudo invocation', async () => {
      if (sudoCallLog) fs.writeFileSync(sudoCallLog, '');
      const runId = crypto.randomBytes(4).toString('hex');
      const targets: SudoWriteTarget[] = [
        {
          targetPath: path.join(sudoTestDir, `sess-a-${runId}.txt`),
          content: Buffer.from(`session-a-${runId}`),
          sudo: true,
        },
        {
          targetPath: path.join(sudoTestDir, `sess-b-${runId}.txt`),
          content: Buffer.from(`session-b-${runId}`),
          sudo: true,
        },
        {
          targetPath: path.join(sudoTestDir, `sess-c-${runId}.txt`),
          content: Buffer.from(`session-c-${runId}`),
          sudo: true,
        },
      ];

      const sessions = openPrivilegedSessions([true as const]);
      try {
        await sudoAtomicWrite(targets, [], sessions);
      } finally {
        closeAllSessions(sessions);
      }

      // The session is opened with one sudo spawn; subsequent exec() calls reuse
      // the same process. Exactly 1 sudo invocation total for 3 files.
      if (!sudoCallLog) {
        throw new Error(
          'AVANTI_SUDO_CALL_LOG must be set when running sudo integration tests',
        );
      }
      expect(
        fs.readFileSync(sudoCallLog, 'utf8').split('\n').filter(Boolean),
      ).toHaveLength(1);

      // Verify all files landed with correct content.
      const allReads = await sudoAtomicRead(
        targets.map((t) => ({ filePath: t.targetPath, sudo: true })),
      );
      for (const t of targets) {
        let body: string | null = null;
        try {
          body = fs.readFileSync(t.targetPath, 'utf8');
        } catch {
          const r = allReads.get(t.targetPath);
          if (r) body = Buffer.from(r.contentB64, 'base64').toString('utf8');
        }
        expect(body).not.toBeNull();
        expect(body).toBe(t.content.toString('utf8'));
      }
    });
  },
);

describe.skipIf(
  !sudoNamedUser ||
    !sudoNamedUserDir ||
    !sudoCallLog ||
    process.platform === 'win32',
)('privileged worker — named-user sudo', () => {
  beforeEach(() => {
    if (sudoCallLog) {
      fs.writeFileSync(sudoCallLog, '');
    }
  });

  it('writes a file via sudo -u <user>, exercising the worker binary copy path', async () => {
    // This test exercises the code path in runPrivilegedWorker that is unique
    // to named-user sudo: the worker binary is copied into a world-readable
    // /tmp subdirectory before exec, and the node executable may be resolved
    // from PATH instead of process.execPath. Neither of these paths is covered
    // by the root-sudo test above.
    const runId = crypto.randomBytes(4).toString('hex');
    const targetPath = path.join(sudoNamedUserDir, `named-${runId}.txt`);
    const content = `named-user-content-${runId}`;

    const targets: SudoWriteTarget[] = [
      {
        targetPath,
        content: Buffer.from(content),
        sudo: sudoNamedUser,
      },
    ];

    await sudoAtomicWrite(targets);

    // Assert count before the sudoAtomicRead fallback below, which would add a
    // second sudo invocation to the log and make the assertion fail.
    if (!sudoCallLog) {
      throw new Error(
        'AVANTI_SUDO_CALL_LOG must be set when running sudo integration tests',
      );
    }
    expect(
      fs.readFileSync(sudoCallLog, 'utf8').split('\n').filter(Boolean),
    ).toHaveLength(1);

    // The file must exist and contain the expected content.
    // Read via the named user's sudo if the test runner can't read it directly.
    let body: string | null = null;
    try {
      body = fs.readFileSync(targetPath, 'utf8');
    } catch {
      const reads = await sudoAtomicRead([
        { filePath: targetPath, sudo: sudoNamedUser },
      ]);
      const r = reads.get(targetPath);
      if (r) body = Buffer.from(r.contentB64, 'base64').toString('utf8');
    }
    expect(body).toBe(content);
  });
});
