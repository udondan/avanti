import { spawnSync } from 'child_process';
import { getShellArgs } from '../shell';
import { verbose } from '../logger';

/**
 * Runs `command` through the platform shell and returns its stdout.
 * `displayCommand` is what verbose output shows; callers pass the command
 * before variable substitution so resolved values (tokens from `$env:`,
 * secrets from variables) do not end up in logs.
 */
export function fetchExec(
  command: string,
  displayCommand: string = command,
): Buffer {
  verbose(`exec: ${displayCommand}`);
  const { shell, args } = getShellArgs(command);
  const result = spawnSync(shell, args, {
    encoding: 'buffer',
    maxBuffer: 200 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`exec failed to spawn: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = result.stderr?.toString('utf8').trim() ?? '';
    throw new Error(
      `exec exited with code ${result.status}${stderr ? ': ' + stderr : ''}`,
    );
  }
  return result.stdout ?? Buffer.alloc(0);
}
