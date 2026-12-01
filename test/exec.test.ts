import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchExec } from '../src/sources/exec';
import * as logger from '../src/logger';
import { getShellArgs } from '../src/shell';

vi.mock('child_process', () => ({
  spawnSync: vi.fn(),
}));

import { spawnSync, type SpawnSyncReturns } from 'child_process';
import type { MockInstance } from 'vitest';

const mockSpawnSync = spawnSync as unknown as MockInstance<
  (
    cmd: string,
    args: readonly string[],
    opts: object,
  ) => SpawnSyncReturns<Buffer>
>;

function makeSpawnResult(opts: {
  stdout?: Buffer | string;
  stderr?: Buffer | string;
  status?: number | null;
  error?: Error;
}): SpawnSyncReturns<Buffer> {
  return {
    stdout: Buffer.isBuffer(opts.stdout)
      ? opts.stdout
      : Buffer.from(opts.stdout ?? ''),
    stderr: Buffer.isBuffer(opts.stderr)
      ? opts.stderr
      : Buffer.from(opts.stderr ?? ''),
    status: opts.status ?? 0,
    pid: 0,
    output: [],
    signal: null,
    error: opts.error,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchExec', () => {
  it('logs the display command instead of the resolved command', () => {
    const spy = vi.spyOn(logger, 'verbose').mockImplementation(() => {});
    mockSpawnSync.mockReturnValue(makeSpawnResult({ stdout: 'ok' }));

    fetchExec("curl -H 'token s3cr3t'", 'curl -H "token $env:TOKEN"');

    expect(spy).toHaveBeenCalledWith('exec: curl -H "token $env:TOKEN"');
    expect(spy.mock.calls.flat().join('\n')).not.toContain('s3cr3t');
    const { shell, args } = getShellArgs("curl -H 'token s3cr3t'");
    expect(mockSpawnSync).toHaveBeenCalledWith(shell, args, expect.any(Object));
  });

  it('logs the command itself when no display command is given', () => {
    const spy = vi.spyOn(logger, 'verbose').mockImplementation(() => {});
    mockSpawnSync.mockReturnValue(makeSpawnResult({ stdout: 'ok' }));

    fetchExec('echo hi');

    expect(spy).toHaveBeenCalledWith('exec: echo hi');
  });

  it('returns stdout as a Buffer on success', () => {
    mockSpawnSync.mockReturnValue(makeSpawnResult({ stdout: 'hello world' }));

    const result = fetchExec('echo hello world');

    expect(result.toString('utf8')).toBe('hello world');
  });

  it('throws when the command exits with non-zero status and no stderr', () => {
    mockSpawnSync.mockReturnValue(makeSpawnResult({ status: 1 }));

    expect(() => fetchExec('false')).toThrow('exec exited with code 1');
  });

  it('includes stderr in the error message on non-zero exit', () => {
    mockSpawnSync.mockReturnValue(
      makeSpawnResult({ status: 127, stderr: 'command not found: badcmd' }),
    );

    expect(() => fetchExec('badcmd')).toThrow(
      'exec exited with code 127: command not found: badcmd',
    );
  });

  it('throws when spawnSync itself fails to launch the process', () => {
    mockSpawnSync.mockReturnValue(
      makeSpawnResult({ error: new Error('ENOENT'), status: null }),
    );

    expect(() => fetchExec('nonexistent-tool')).toThrow(
      'exec failed to spawn: ENOENT',
    );
  });

  it('returns binary content as a Buffer', () => {
    const binary = Buffer.from([0x00, 0x01, 0x02, 0xff]);
    mockSpawnSync.mockReturnValue(makeSpawnResult({ stdout: binary }));

    const result = fetchExec('some-binary-command');

    expect(result).toEqual(binary);
  });

  it('returns an empty Buffer when stdout is absent', () => {
    mockSpawnSync.mockReturnValue({
      stdout: null as unknown as Buffer,
      stderr: Buffer.alloc(0),
      status: 0,
      pid: 0,
      output: [],
      signal: null,
    });

    const result = fetchExec('silent-command');

    expect(result).toEqual(Buffer.alloc(0));
  });

  it('omits stderr from the error message when stderr is absent', () => {
    mockSpawnSync.mockReturnValue({
      stdout: Buffer.alloc(0),
      stderr: null as unknown as Buffer,
      status: 3,
      pid: 0,
      output: [],
      signal: null,
    });

    expect(() => fetchExec('failing-command')).toThrow(
      /^exec exited with code 3$/,
    );
  });
});
