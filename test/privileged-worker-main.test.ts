import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runSession } from '../src/privileged-worker/session';
import { main } from '../src/privileged-worker';

// The CLI tests spawn dist/privileged-worker.js, but coverage of those child
// processes is not reliable for the entry point. This runs main() in-process
// with the session itself mocked.
vi.mock('../src/privileged-worker/session', () => ({ runSession: vi.fn() }));

describe('privileged-worker main', () => {
  let tmpDir: string;
  let argv: string[];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avanti-worker-main-'));
    argv = process.argv;
  });

  afterEach(() => {
    process.argv = argv;
    vi.mocked(runSession).mockReset();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs the session on the channel chosen by the flags', async () => {
    const reqFile = path.join(tmpDir, 'req');
    fs.writeFileSync(reqFile, '{}\n');
    process.argv = [...argv, `--req-file=${reqFile}`];

    main();

    expect(runSession).toHaveBeenCalledTimes(1);
    const [input, output] = vi.mocked(runSession).mock.calls[0];
    expect(input).toBeInstanceOf(fs.ReadStream);
    expect(output).toBe(process.stdout);
    // The worker unlinks the request file once the stream is open.
    const stream = input as fs.ReadStream;
    await new Promise((resolve) => stream.once('open', resolve));
    expect(fs.existsSync(reqFile)).toBe(false);
    await new Promise((resolve) => stream.once('close', resolve).destroy());
  });
});
