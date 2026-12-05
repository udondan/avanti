import { execSync, spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { isWindows } from '../src/shell';

const CLI = resolve(__dirname, '../src/cli.ts');
const PROJECT_ROOT = resolve(__dirname, '..');

// Keep the history of the CLI runs out of the real ~/.config/avanti.
const HISTORY_DIR = mkdtempSync(join(tmpdir(), 'avanti-history-'));
afterAll(() => {
  rmSync(HISTORY_DIR, { recursive: true, force: true });
});

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function runAvanti(configPath: string, workingDir: string): RunResult {
  try {
    const stdout = execSync(
      `bunx tsx "${CLI}" --config "${configPath}" --working-dir "${workingDir}" pull --yes`,
      {
        encoding: 'utf8',
        cwd: PROJECT_ROOT,
        env: { ...process.env, AVANTI_HISTORY_DIR: HISTORY_DIR },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    return { stdout, stderr: '', exitCode: 0 };
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
      exitCode: err.status ?? 2,
    };
  }
}

function writeConfig(dir: string, content: string): string {
  const configPath = join(dir, 'avanti.yml');
  writeFileSync(configPath, content);
  return configPath;
}

const hasBitbucketCreds = !!process.env.BITBUCKET_TOKEN?.trim();

describe('Integration', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'avanti-integration-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('local source', () => {
    it('fetches a single local file', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'hello integration test');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'hello integration test',
      );
    });

    it('fetches a local directory recursively', () => {
      const sourceDir = join(tmpDir, 'source-dir');
      mkdirSync(sourceDir);
      writeFileSync(join(sourceDir, 'a.txt'), 'file a');
      writeFileSync(join(sourceDir, 'b.txt'), 'file b');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output-dir/:
    src: ${sourceDir}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output-dir', 'a.txt'), 'utf8')).toBe(
        'file a',
      );
      expect(readFileSync(join(tmpDir, 'output-dir', 'b.txt'), 'utf8')).toBe(
        'file b',
      );
    });

    it('auto-merges YAML files from a directory into a single target', () => {
      const sourceDir = join(tmpDir, 'services');
      mkdirSync(sourceDir);
      writeFileSync(
        join(sourceDir, 'db.yml'),
        'services:\n  db:\n    image: postgres\n',
      );
      writeFileSync(
        join(sourceDir, 'app.yml'),
        'services:\n  app:\n    image: nginx\n',
      );

      const config = writeConfig(
        tmpDir,
        `files:
  ./docker-compose.yml:
    src: ${sourceDir}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'docker-compose.yml'), 'utf8');
      const parsed = parseDocument(content).toJSON() as {
        services: { db: { image: string }; app: { image: string } };
      };
      expect(parsed.services).toHaveProperty('db');
      expect(parsed.services).toHaveProperty('app');
      expect(parsed.services.db.image).toBe('postgres');
      expect(parsed.services.app.image).toBe('nginx');
    });

    it('merges files alphabetically so later names win on conflict', () => {
      const sourceDir = join(tmpDir, 'layers');
      mkdirSync(sourceDir);
      writeFileSync(join(sourceDir, 'a-base.yml'), 'env: dev\nversion: 1\n');
      writeFileSync(join(sourceDir, 'z-override.yml'), 'env: prod\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./config.yml:
    src: ${sourceDir}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'config.yml'), 'utf8');
      const parsed = parseDocument(content).toJSON() as {
        env: string;
        version: number;
      };
      expect(parsed.env).toBe('prod');
      expect(parsed.version).toBe(1);
    });

    it('auto-merges JSON files from a directory into a single target', () => {
      const sourceDir = join(tmpDir, 'configs');
      mkdirSync(sourceDir);
      writeFileSync(
        join(sourceDir, 'base.json'),
        JSON.stringify({ a: 1, b: 'original' }),
      );
      writeFileSync(
        join(sourceDir, 'overrides.json'),
        JSON.stringify({ b: 'overridden', c: 3 }),
      );

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src: ${sourceDir}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as { a: number; b: string; c: number };
      expect(merged.a).toBe(1);
      expect(merged.b).toBe('overridden');
      expect(merged.c).toBe(3);
    });
  });

  describe('config-relative source resolution', () => {
    it('resolves a relative src path relative to the config file directory, not cwd', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      const sourceFile = join(configDir, 'source.txt');
      writeFileSync(sourceFile, 'from config dir');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src: ./source.txt
`,
      );

      const { exitCode, stderr } = runAvanti(configPath, tmpDir);
      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'from config dir',
      );
    });

    it('resolves a relative path: {path:} object src relative to the config file directory for local configs', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      const sourceFile = join(configDir, 'source.txt');
      writeFileSync(sourceFile, 'from config dir via path');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src:
      path: ./source.txt
`,
      );

      const { exitCode, stderr } = runAvanti(configPath, tmpDir);
      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'from config dir via path',
      );
    });

    it('resolves $workingDir in a path: object src against the working directory, overriding config-relative resolution', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      // source.txt is in tmpDir (workingDir), not in configDir
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'from working dir via $workingDir');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src:
      path: $workingDir/source.txt
`,
      );

      const { exitCode, stderr } = runAvanti(configPath, tmpDir);
      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'from working dir via $workingDir',
      );
    });

    it('resolves $workingDir in a plain-string src against the working directory', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'from working dir via plain string');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src: $workingDir/source.txt
`,
      );

      const { exitCode, stderr } = runAvanti(configPath, tmpDir);
      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'from working dir via plain string',
      );
    });

    it('resolves $cwd as an alias for $workingDir', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'from working dir via $cwd');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src: $cwd/source.txt
`,
      );

      const { exitCode, stderr } = runAvanti(configPath, tmpDir);
      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'from working dir via $cwd',
      );
    });

    it('does not affect absolute src paths', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      const sourceFile = join(tmpDir, 'abs-source.txt');
      writeFileSync(sourceFile, 'absolute source');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src: ${sourceFile}
`,
      );

      const { exitCode } = runAvanti(configPath, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'absolute source',
      );
    });

    it('when config is in cwd, relative src behaves as before (resolves to cwd)', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'cwd source');

      const configPath = join(tmpDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `files:
  ./output.txt:
    src: ./source.txt
`,
      );

      const { exitCode } = runAvanti(configPath, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'cwd source',
      );
    });

    it('resolves a relative variable src: path relative to the config file directory', () => {
      const configDir = join(tmpDir, 'configs');
      mkdirSync(configDir);
      // token.txt lives next to the config, not in workingDir
      writeFileSync(join(configDir, 'token.txt'), 'secret-value');
      // template source also lives next to the config
      writeFileSync(join(configDir, 'template.txt'), 'TOKEN=PLACEHOLDER');

      const configPath = join(configDir, 'avanti.yml');
      writeFileSync(
        configPath,
        `variables:
  token:
    src: ./token.txt
files:
  ./output.txt:
    src: ./template.txt
    replace:
      - from: PLACEHOLDER
        to: $token
`,
      );

      const { exitCode, stderr } = runAvanti(configPath, tmpDir);
      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'TOKEN=secret-value',
      );
    });
  });

  describe('HTTP source', () => {
    it('fetches a file from a URL', { timeout: 60_000 }, () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./license.txt:
    src: https://raw.githubusercontent.com/udondan/avanti/v0.4.0/LICENSE
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'license.txt'), 'utf8');
      expect(content).toContain('MIT');
      expect(content).toContain('Daniel Schroeder');
    });
  });

  describe('GitHub source', () => {
    it(
      'fetches a single file from a public GitHub repo',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./license.txt:
    src:
      github:
        repo: udondan/avanti
        file: LICENSE
        ref: v0.4.0
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        const content = readFileSync(join(tmpDir, 'license.txt'), 'utf8');
        expect(content).toContain('MIT');
      },
    );

    it(
      'fetches a directory from a public GitHub repo',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./processors/:
    src:
      github:
        repo: udondan/avanti
        file: src/processors
        ref: v0.4.0
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        expect(existsSync(join(tmpDir, 'processors', 'json.ts'))).toBe(true);
        expect(existsSync(join(tmpDir, 'processors', 'post.ts'))).toBe(true);
        expect(existsSync(join(tmpDir, 'processors', 'replace.ts'))).toBe(true);
      },
    );

    it(
      'resolves $latest ref to the most recent release',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./license.txt:
    src:
      github:
        repo: udondan/avanti
        file: LICENSE
        ref: $latest
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        expect(readFileSync(join(tmpDir, 'license.txt'), 'utf8')).toContain(
          'MIT',
        );
      },
    );
  });

  describe('GitLab source', () => {
    // Runs pull with --verbose and stops it before the test timeout, so a slow
    // or failed run prints the HTTP requests and retries instead of an empty
    // "Test timed out" (see #516).
    function runAvantiGitLab(configPath: string, workingDir: string): number {
      const started = Date.now();
      const result = spawnSync(
        'bunx',
        [
          'tsx',
          CLI,
          '--verbose',
          '--config',
          configPath,
          '--working-dir',
          workingDir,
          'pull',
          '--yes',
        ],
        {
          encoding: 'utf8',
          cwd: PROJECT_ROOT,
          env: { ...process.env, AVANTI_HISTORY_DIR: HISTORY_DIR },
          timeout: 50_000,
        },
      );
      const elapsed = Date.now() - started;
      if (result.status !== 0 || elapsed > 15_000) {
        const log = (result.stderr ?? '')
          .split('\n')
          .filter((l) => l.startsWith('[verbose]') || /error/i.test(l))
          .join('\n');
        console.log(
          `avanti GitLab run: exit ${result.status ?? result.signal}, ${elapsed}ms\n${log}`,
        );
      }
      return result.status ?? 2;
    }

    it(
      'fetches a single file from a public GitLab repo',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./license.txt:
    src:
      gitlab:
        project: gitlab-org/cli
        file: LICENSE
        ref: main
`,
        );

        expect(runAvantiGitLab(config, tmpDir)).toBe(0);
        const content = readFileSync(join(tmpDir, 'license.txt'), 'utf8');
        expect(content).toContain('MIT');
      },
    );

    it(
      'fetches a directory from a public GitLab repo',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./config/:
    src:
      gitlab:
        project: gitlab-org/cli
        file: internal/config/confighelp
        ref: main
`,
        );

        expect(runAvantiGitLab(config, tmpDir)).toBe(0);
        const outputDir = join(tmpDir, 'config');
        expect(existsSync(outputDir)).toBe(true);
        const entries = readdirSync(outputDir, { recursive: true });
        expect(entries.length).toBeGreaterThan(0);
      },
    );
  });

  describe('git source', () => {
    it(
      'fetches a single file from a public git remote',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./license.txt:
    src:
      git:
        repo: https://github.com/udondan/avanti.git
        file: LICENSE
        ref: v0.4.0
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        const content = readFileSync(join(tmpDir, 'license.txt'), 'utf8');
        expect(content).toContain('MIT');
        expect(content).toContain('Daniel Schroeder');
      },
    );

    it(
      'fetches a directory from a public git remote',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./processors/:
    src:
      git:
        repo: https://github.com/udondan/avanti.git
        file: src/processors
        ref: v0.4.0
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        expect(existsSync(join(tmpDir, 'processors', 'json.ts'))).toBe(true);
        expect(existsSync(join(tmpDir, 'processors', 'post.ts'))).toBe(true);
        expect(existsSync(join(tmpDir, 'processors', 'replace.ts'))).toBe(true);
      },
    );

    it('fetches a file at a specific commit hash', { timeout: 60_000 }, () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./license.txt:
    src:
      git:
        repo: https://github.com/udondan/avanti.git
        file: LICENSE
        ref: 8e12e2a0c9f1e4c9c39e89aef1a4f2c8d3b7e5f1
`,
      );

      // Invalid commit hash → should fail cleanly with exit code 2
      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(2);
    });
  });

  describe.skipIf(!hasBitbucketCreds)('Bitbucket source', () => {
    it(
      'fetches a single file from a public Bitbucket repo',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./license.txt:
    src:
      bitbucket:
        workspace: atlassian
        repo: aui
        file: LICENSE
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        const content = readFileSync(join(tmpDir, 'license.txt'), 'utf8');
        expect(content.length).toBeGreaterThan(0);
      },
    );

    it(
      'fetches a directory from a public Bitbucket repo',
      { timeout: 60_000 },
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./licenses/:
    src:
      bitbucket:
        workspace: atlassian
        repo: aui
        file: licenses/
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        const outputDir = join(tmpDir, 'licenses');
        expect(existsSync(outputDir)).toBe(true);
        const entries = readdirSync(outputDir, { recursive: true });
        expect(entries.length).toBeGreaterThan(0);
      },
    );
  });

  describe('exec source', () => {
    it('runs a shell command and captures its output', () => {
      const execCmd = isWindows
        ? "[Console]::Out.Write('hello from exec')"
        : "printf 'hello from exec'";
      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      exec: "${execCmd}"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toContain(
        'hello from exec',
      );
    });
  });

  describe('raw source', () => {
    it('uses inline raw content verbatim', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      raw: "this is raw inline content"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'this is raw inline content',
      );
    });
  });

  describe('replace processor', () => {
    it('replaces all occurrences of a plain string', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'foo and foo again');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    replace:
      - from: foo
        to: bar
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'bar and bar again',
      );
    });

    it('replaces using a regex pattern with flags', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'abc 123 def 456');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    replace:
      - from: "/\\\\d+/g"
        to: NUM
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'abc NUM def NUM',
      );
    });

    it('applies multiple replacement rules in order', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'one two three');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    replace:
      - from: one
        to: "1"
      - from: two
        to: "2"
      - from: three
        to: "3"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe('1 2 3');
    });
  });

  describe('on.write processor', () => {
    it('pipes content through a shell command', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'hello world');

      const writeCmd = isWindows
        ? '[Console]::Out.Write([Console]::In.ReadToEnd().ToUpper())'
        : 'tr a-z A-Z';
      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    on:
      write: "${writeCmd}"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'HELLO WORLD',
      );
    });

    it('chains replace and on.write processors', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'foo bar');

      const writeCmd = isWindows
        ? '[Console]::Out.Write([Console]::In.ReadToEnd().ToUpper())'
        : 'tr a-z A-Z';
      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    replace:
      - from: foo
        to: hello
    on:
      write: "${writeCmd}"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'HELLO BAR',
      );
    });
  });

  describe('on: lifecycle hooks', () => {
    it.skipIf(!isWindows)(
      'fires on.create only for new files (Windows)',
      () => {
        const sourceFile = join(tmpDir, 'source.txt');
        writeFileSync(sourceFile, 'hello');
        const marker = join(tmpDir, 'marker.txt');
        const outPath = join(tmpDir, 'output.txt');
        // Use forward slashes in paths embedded in YAML double-quoted strings to
        // avoid YAML escape processing corrupting backslash sequences like \a, \t.
        // PowerShell accepts forward slashes as path separators.
        // Escape single quotes so paths with apostrophes are valid PS literals.
        const markerFwd = marker.replace(/\\/g, '/').replace(/'/g, "''");

        const config = writeConfig(
          tmpDir,
          `files:
  ./output.txt:
    src: ${sourceFile}
    on:
      create: "[System.IO.File]::WriteAllText('${markerFwd}', 'created:' + $AVANTI_TARGET)"
      update: "[System.IO.File]::WriteAllText('${markerFwd}', 'updated:' + $AVANTI_TARGET)"
`,
        );

        const { exitCode: e1 } = runAvanti(config, tmpDir);
        expect(e1).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe(`created:${outPath}`);

        unlinkSync(marker);
        const { exitCode: e2 } = runAvanti(config, tmpDir);
        expect(e2).toBe(0);
        expect(existsSync(marker)).toBe(false);

        writeFileSync(sourceFile, 'hello updated');
        const { exitCode: e3 } = runAvanti(config, tmpDir);
        expect(e3).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe(`updated:${outPath}`);
      },
    );

    it.skipIf(isWindows)('fires on.create only for new files', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'hello');
      const marker = join(tmpDir, 'marker.txt');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    on:
      create: printf '%s' "created:$AVANTI_TARGET" > "${marker}"
      update: printf '%s' "updated:$AVANTI_TARGET" > "${marker}"
`,
      );

      // First run: file is new → on.create fires
      const { exitCode: e1 } = runAvanti(config, tmpDir);
      expect(e1).toBe(0);
      expect(readFileSync(marker, 'utf8')).toBe(
        `created:${join(tmpDir, 'output.txt')}`,
      );

      // Second run: file exists, no content change → no hook fires
      unlinkSync(marker);
      const { exitCode: e2 } = runAvanti(config, tmpDir);
      expect(e2).toBe(0);
      expect(existsSync(marker)).toBe(false);

      // Third run: content changed → on.update fires
      writeFileSync(sourceFile, 'hello updated');
      const { exitCode: e3 } = runAvanti(config, tmpDir);
      expect(e3).toBe(0);
      expect(readFileSync(marker, 'utf8')).toBe(
        `updated:${join(tmpDir, 'output.txt')}`,
      );
    });

    it.skipIf(!isWindows)(
      'fires on.beforeCreate before writing (Windows)',
      () => {
        const sourceFile = join(tmpDir, 'source2.txt');
        writeFileSync(sourceFile, 'data');
        const marker = join(tmpDir, 'before_marker.txt');
        const markerFwd = marker.replace(/\\/g, '/').replace(/'/g, "''");

        const config = writeConfig(
          tmpDir,
          `files:
  ./output2.txt:
    src: ${sourceFile}
    on:
      beforeCreate: "[System.IO.File]::WriteAllText('${markerFwd}', 'before')"
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe('before');
        expect(existsSync(join(tmpDir, 'output2.txt'))).toBe(true);
      },
    );

    it.skipIf(!isWindows)(
      'passes AVANTI_IS_NEW env var correctly (Windows)',
      () => {
        const sourceFile = join(tmpDir, 'source3.txt');
        writeFileSync(sourceFile, 'data');
        const marker = join(tmpDir, 'isnew_marker.txt');
        const markerFwd = marker.replace(/\\/g, '/').replace(/'/g, "''");

        const config = writeConfig(
          tmpDir,
          `files:
  ./output3.txt:
    src: ${sourceFile}
    on:
      beforeWrite: "[System.IO.File]::WriteAllText('${markerFwd}', $AVANTI_IS_NEW)"
`,
        );

        const { exitCode: e1 } = runAvanti(config, tmpDir);
        expect(e1).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe('true');

        writeFileSync(sourceFile, 'updated data');
        const { exitCode: e2 } = runAvanti(config, tmpDir);
        expect(e2).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe('false');
      },
    );

    it.skipIf(isWindows)('fires on.beforeCreate before writing', () => {
      const sourceFile = join(tmpDir, 'source2.txt');
      writeFileSync(sourceFile, 'data');
      const marker = join(tmpDir, 'before_marker.txt');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output2.txt:
    src: ${sourceFile}
    on:
      beforeCreate: printf '%s' "before" > "${marker}"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(marker, 'utf8')).toBe('before');
      expect(existsSync(join(tmpDir, 'output2.txt'))).toBe(true);
    });

    it.skipIf(isWindows)(
      'fires on.beforeUpdate only on existing file changes',
      () => {
        const sourceFile = join(tmpDir, 'source_bu.txt');
        writeFileSync(sourceFile, 'initial');
        const marker = join(tmpDir, 'bu_marker.txt');

        const config = writeConfig(
          tmpDir,
          `files:
  ./output_bu.txt:
    src: ${sourceFile}
    on:
      beforeCreate: printf '%s' "created" > "${marker}"
      beforeUpdate: printf '%s' "updated" > "${marker}"
`,
        );

        // First run: new file → beforeCreate fires, not beforeUpdate
        const { exitCode: e1 } = runAvanti(config, tmpDir);
        expect(e1).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe('created');

        // Second run: content changed → beforeUpdate fires, not beforeCreate
        writeFileSync(sourceFile, 'changed');
        const { exitCode: e2 } = runAvanti(config, tmpDir);
        expect(e2).toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe('updated');
      },
    );

    it.skipIf(isWindows)('passes AVANTI_IS_NEW env var correctly', () => {
      const sourceFile = join(tmpDir, 'source3.txt');
      writeFileSync(sourceFile, 'data');
      const marker = join(tmpDir, 'isnew_marker.txt');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output3.txt:
    src: ${sourceFile}
    on:
      beforeWrite: printf '%s' "$AVANTI_IS_NEW" > "${marker}"
`,
      );

      const { exitCode: e1 } = runAvanti(config, tmpDir);
      expect(e1).toBe(0);
      expect(readFileSync(marker, 'utf8')).toBe('true');

      writeFileSync(sourceFile, 'updated data');
      const { exitCode: e2 } = runAvanti(config, tmpDir);
      expect(e2).toBe(0);
      expect(readFileSync(marker, 'utf8')).toBe('false');
    });
  });

  describe('JSON merge', () => {
    it('merges two disjoint JSON files', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ a: 1, b: 'original' }));
      writeFileSync(bFile, JSON.stringify({ c: 3, d: 4 }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
    json: {}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as unknown;
      expect(merged).toMatchObject({ a: 1, b: 'original', c: 3, d: 4 });
    });

    it('resolves conflicts with last_wins strategy', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ key: 'first' }));
      writeFileSync(bFile, JSON.stringify({ key: 'second' }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
    json:
      conflicts: last_wins
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as { key: string };
      expect(merged.key).toBe('second');
    });

    it('resolves conflicts with first_wins strategy', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ key: 'first' }));
      writeFileSync(bFile, JSON.stringify({ key: 'second' }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
    json:
      conflicts: first_wins
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as { key: string };
      expect(merged.key).toBe('first');
    });

    it('concatenates arrays', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ items: [1, 2] }));
      writeFileSync(bFile, JSON.stringify({ items: [3, 4] }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
    json:
      arrays: concat
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as { items: number[] };
      expect(merged.items).toEqual([1, 2, 3, 4]);
    });

    it('deep-merges nested objects', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ nested: { x: 1, y: 2 } }));
      writeFileSync(bFile, JSON.stringify({ nested: { z: 3 } }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
    json:
      objects: merge
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as { nested: Record<string, number> };
      expect(merged.nested).toEqual({ x: 1, y: 2, z: 3 });
    });

    it('pretty-prints a single JSON file', () => {
      const sourceFile = join(tmpDir, 'source.json');
      writeFileSync(sourceFile, '{"a":1,"b":2}');

      const config = writeConfig(
        tmpDir,
        `files:
  ./pretty.json:
    src: ${sourceFile}
    json: {}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'pretty.json'), 'utf8');
      expect(content).toContain('\n');
      expect(JSON.parse(content)).toEqual({ a: 1, b: 2 });
    });

    it('merges JSON fetched from HTTP', { timeout: 60_000 }, () => {
      const localFile = join(tmpDir, 'overrides.json');
      writeFileSync(localFile, JSON.stringify({ extra: true }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - https://raw.githubusercontent.com/udondan/avanti/v0.4.0/package.json
      - ${localFile}
    json:
      conflicts: last_wins
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as { name: string; extra: boolean };
      expect(merged.name).toBe('@udondan/avanti');
      expect(merged.extra).toBe(true);
    });
  });

  describe('variables', () => {
    it('resolves variables in replace rules', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'greeting: hi there');

      const config = writeConfig(
        tmpDir,
        `variables:
  word: hello
files:
  ./output.txt:
    src: ${sourceFile}
    replace:
      - from: hi
        to: $word
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'greeting: hello there',
      );
    });

    it('resolves environment variables', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'user: PLACEHOLDER');
      const prior = process.env['AVANTI_TEST_USER'];
      process.env['AVANTI_TEST_USER'] = 'testuser';

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
    replace:
      - from: PLACEHOLDER
        to: $env:AVANTI_TEST_USER
`,
      );

      try {
        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        const content = readFileSync(join(tmpDir, 'output.txt'), 'utf8');
        expect(content).toContain('user: testuser');
      } finally {
        if (prior === undefined) delete process.env['AVANTI_TEST_USER'];
        else process.env['AVANTI_TEST_USER'] = prior;
      }
    });
  });

  describe('environment block', () => {
    it('exposes an environment: entry as $NAME, $env:NAME, and to exec: subprocesses', () => {
      // Deliberately avoid a literal `$MY_TOKEN` in the exec command string —
      // that would be substituted by avanti's own token resolution. This
      // reads the value purely via OS process.env inheritance instead.
      const execCmd = isWindows
        ? "[Console]::Out.Write([Environment]::GetEnvironmentVariable('MY_TOKEN'))"
        : 'printenv MY_TOKEN';

      const config = writeConfig(
        tmpDir,
        `environment:
  MY_TOKEN:
    src:
      raw: secret-value
files:
  ./from-var.txt:
    src:
      raw: "token is PLACEHOLDER"
    replace:
      - from: PLACEHOLDER
        to: $MY_TOKEN
  ./from-env.txt:
    src:
      raw: "token is PLACEHOLDER"
    replace:
      - from: PLACEHOLDER
        to: $env:MY_TOKEN
  ./from-exec.txt:
    src:
      exec: "${execCmd}"
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'from-var.txt'), 'utf8')).toBe(
        'token is secret-value',
      );
      expect(readFileSync(join(tmpDir, 'from-env.txt'), 'utf8')).toBe(
        'token is secret-value',
      );
      expect(readFileSync(join(tmpDir, 'from-exec.txt'), 'utf8')).toContain(
        'secret-value',
      );
    });

    it('resolves a cross-block dependency end to end through avanti pull', () => {
      const config = writeConfig(
        tmpDir,
        `variables:
  header: "Bearer $API_TOKEN"
environment:
  API_TOKEN: abc123
files:
  ./output.txt:
    src:
      raw: "PLACEHOLDER"
    replace:
      - from: PLACEHOLDER
        to: $header
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'Bearer abc123',
      );
    });
  });

  describe('JSON merge — auto-detection and json: true/false', () => {
    it('auto-merges when all sources are .json files (no json: key needed)', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ from: 'a' }));
      writeFileSync(bFile, JSON.stringify({ from: 'b', extra: 1 }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as unknown;
      expect(merged).toMatchObject({ from: 'b', extra: 1 });
    });

    it('auto-merges when all sources are .jsonc files', () => {
      const aFile = join(tmpDir, 'a.jsonc');
      const bFile = join(tmpDir, 'b.jsonc');
      writeFileSync(aFile, '{ "x": 1 }');
      writeFileSync(bFile, '{ "y": 2 }');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.jsonc:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.jsonc'), 'utf8'),
      ) as unknown;
      expect(merged).toEqual({ x: 1, y: 2 });
    });

    it('does NOT auto-merge when sources have mixed extensions', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.txt');
      writeFileSync(aFile, '{"a":1}');
      writeFileSync(bFile, '{"b":2}');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'output.txt'), 'utf8');
      // Plain concatenation — not valid JSON as a whole
      expect(content).toContain('{"a":1}');
      expect(content).toContain('{"b":2}');
    });

    it('json: true enables merge with defaults for .json sources', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, JSON.stringify({ key: 'first', a: 1 }));
      writeFileSync(bFile, JSON.stringify({ key: 'second', b: 2 }));

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.json:
    src:
      - ${aFile}
      - ${bFile}
    json: true
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const merged = JSON.parse(
        readFileSync(join(tmpDir, 'merged.json'), 'utf8'),
      ) as unknown;
      expect(merged).toMatchObject({ key: 'second', a: 1, b: 2 });
    });

    it('json: false disables auto-merge even for .json sources', () => {
      const aFile = join(tmpDir, 'a.json');
      const bFile = join(tmpDir, 'b.json');
      writeFileSync(aFile, '{"a":1}');
      writeFileSync(bFile, '{"b":2}');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.json:
    src:
      - ${aFile}
      - ${bFile}
    json: false
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'output.json'), 'utf8');
      expect(content).toContain('{"a":1}');
      expect(content).toContain('{"b":2}');
    });
  });

  describe('YAML merge', () => {
    it('merges two disjoint YAML files', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(aFile, 'a: 1\nb: original\n');
      writeFileSync(bFile, 'c: 3\nd: 4\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yaml:
    src:
      - ${aFile}
      - ${bFile}
    yaml: {}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yaml'), 'utf8');
      const merged = parseDocument(content).toJSON() as unknown;
      expect(merged).toMatchObject({ a: 1, b: 'original', c: 3, d: 4 });
    });

    it('auto-merges when all sources are .yaml files', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(aFile, 'from: a\n');
      writeFileSync(bFile, 'from: b\nextra: 1\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yaml:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yaml'), 'utf8');
      const merged = parseDocument(content).toJSON() as unknown;
      expect(merged).toMatchObject({ from: 'b', extra: 1 });
    });

    it('auto-merges when all sources are .yml files', () => {
      const aFile = join(tmpDir, 'a.yml');
      const bFile = join(tmpDir, 'b.yml');
      writeFileSync(aFile, 'x: 1\n');
      writeFileSync(bFile, 'y: 2\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yml:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yml'), 'utf8');
      expect(parseDocument(content).toJSON() as unknown).toEqual({
        x: 1,
        y: 2,
      });
    });

    it('resolves conflicts with last_wins strategy', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(aFile, 'key: first\n');
      writeFileSync(bFile, 'key: second\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yaml:
    src:
      - ${aFile}
      - ${bFile}
    yaml:
      conflicts: last_wins
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yaml'), 'utf8');
      expect((parseDocument(content).toJSON() as { key: string }).key).toBe(
        'second',
      );
    });

    it('deep-merges nested objects', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(aFile, 'db:\n  host: localhost\n  port: 5432\n');
      writeFileSync(bFile, 'db:\n  port: 5433\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yaml:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yaml'), 'utf8');
      expect(parseDocument(content).toJSON() as unknown).toEqual({
        db: { host: 'localhost', port: 5433 },
      });
    });

    it('concatenates arrays with arrays: concat', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(aFile, 'tags:\n  - alpha\n  - beta\n');
      writeFileSync(bFile, 'tags:\n  - gamma\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yaml:
    src:
      - ${aFile}
      - ${bFile}
    yaml:
      arrays: concat
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yaml'), 'utf8');
      expect(
        (parseDocument(content).toJSON() as { tags: string[] }).tags,
      ).toEqual(['alpha', 'beta', 'gamma']);
    });

    it('yaml: false disables auto-merge even for .yaml sources', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(aFile, 'a: 1\n');
      writeFileSync(bFile, 'b: 2\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.yaml:
    src:
      - ${aFile}
      - ${bFile}
    yaml: false
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'output.yaml'), 'utf8');
      expect(content).toContain('a: 1');
      expect(content).toContain('b: 2');
    });

    it('does NOT auto-merge when sources have mixed extensions', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.txt');
      writeFileSync(aFile, 'a: 1\n');
      writeFileSync(bFile, 'b: 2\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'output.txt'), 'utf8');
      expect(content).toContain('a: 1');
      expect(content).toContain('b: 2');
    });

    it('pretty-prints a single .yaml source', () => {
      const srcFile = join(tmpDir, 'input.yaml');
      writeFileSync(srcFile, 'host: localhost\nport: 5432\n');

      const config = writeConfig(
        tmpDir,
        `files:
  ./out.yaml:
    src: ${srcFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'out.yaml'), 'utf8');
      expect(parseDocument(content).toJSON()).toEqual({
        host: 'localhost',
        port: 5432,
      });
    });

    it('preserves comments from all sources in merged output', () => {
      const aFile = join(tmpDir, 'a.yaml');
      const bFile = join(tmpDir, 'b.yaml');
      writeFileSync(
        aFile,
        '# database config\ndb:\n  host: localhost # primary\n  port: 5432\n',
      );
      writeFileSync(
        bFile,
        '# app settings\napp:\n  name: myapp # service name\n',
      );

      const config = writeConfig(
        tmpDir,
        `files:
  ./merged.yaml:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'merged.yaml'), 'utf8');
      expect(content).toContain('# database config');
      expect(content).toContain('# primary');
      expect(content).toContain('# app settings');
      expect(content).toContain('# service name');
      expect(parseDocument(content).toJSON() as unknown).toEqual({
        db: { host: 'localhost', port: 5432 },
        app: { name: 'myapp' },
      });
    });
  });

  describe('config file as a write target', () => {
    it('writes the config file to disk without triggering re-evaluation', () => {
      const fileBSource = join(tmpDir, 'file-b-source.txt');
      writeFileSync(fileBSource, 'content of file b');

      const configV2Path = join(tmpDir, 'config-v2.yml');
      writeFileSync(
        configV2Path,
        `files:\n  ./file-b.txt:\n    src: ${fileBSource}\n`,
      );

      const fileASource = join(tmpDir, 'file-a-source.txt');
      writeFileSync(fileASource, 'content of file a');

      const config = writeConfig(
        tmpDir,
        `files:
  ./file-a.txt:
    src: ${fileASource}
  ./avanti.yml:
    src: ${configV2Path}
`,
      );

      const { exitCode, stdout } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      // No re-evaluation message — writing to the config path is just a normal write now
      expect(stdout).not.toContain('re-evaluating');
      // file-a.txt is written (first-pass result)
      expect(existsSync(join(tmpDir, 'file-a.txt'))).toBe(true);
      // config is overwritten with v2 content
      const writtenConfig = readFileSync(join(tmpDir, 'avanti.yml'), 'utf8');
      expect(writtenConfig).toContain('file-b.txt');
      // file-b.txt is NOT created (no second pass ran)
      expect(existsSync(join(tmpDir, 'file-b.txt'))).toBe(false);
    });
  });

  describe('multi-source concatenation', () => {
    it('concatenates multiple text sources with newlines', () => {
      const aFile = join(tmpDir, 'a.txt');
      const bFile = join(tmpDir, 'b.txt');
      writeFileSync(aFile, 'part one');
      writeFileSync(bFile, 'part two');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      - ${aFile}
      - ${bFile}
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      const content = readFileSync(join(tmpDir, 'output.txt'), 'utf8');
      expect(content).toContain('part one');
      expect(content).toContain('part two');
    });
  });

  describe('$self', () => {
    it('composes config from two local avanti YAMLs, applies the merged result, and writes it to the local config file', () => {
      const sourceA = join(tmpDir, 'source-a.txt');
      const sourceB = join(tmpDir, 'source-b.txt');
      writeFileSync(sourceA, 'content from A');
      writeFileSync(sourceB, 'content from B');

      const remoteA = join(tmpDir, 'remote-a.yml');
      const remoteB = join(tmpDir, 'remote-b.yml');
      writeFileSync(
        remoteA,
        `files:\n  ./output-a.txt:\n    src: ${sourceA}\n`,
      );
      writeFileSync(
        remoteB,
        `files:\n  ./output-b.txt:\n    src: ${sourceB}\n`,
      );

      const config = writeConfig(
        tmpDir,
        `files:\n  $self:\n    src:\n      - path: ${remoteA}\n      - path: ${remoteB}\n    yaml: true\n`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);

      // Files declared by the merged config are written
      expect(readFileSync(join(tmpDir, 'output-a.txt'), 'utf8')).toBe(
        'content from A',
      );
      expect(readFileSync(join(tmpDir, 'output-b.txt'), 'utf8')).toBe(
        'content from B',
      );

      // The local config file is updated with the merged $self content
      const writtenConfig = readFileSync(config, 'utf8');
      expect(writtenConfig).toContain('output-a.txt');
      expect(writtenConfig).toContain('output-b.txt');

      // No file literally named $self is created
      expect(existsSync(join(tmpDir, '$self'))).toBe(false);
    });
  });

  describe('$self as variable', () => {
    it('expands $self to the config file path in a replace rule', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      raw: "config is at: PLACEHOLDER"
    replace:
      - from: PLACEHOLDER
        to: $self
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        `config is at: ${config}`,
      );
    });

    it('expands $self to the config file path in an exists condition', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src:
      raw: "written"
    if:
      exists: $self
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe('written');
    });

    it.skipIf(isWindows)(
      'expands $self to the config file path in an exec source',
      () => {
        const config = writeConfig(
          tmpDir,
          `files:
  ./output.txt:
    src:
      exec: "cat $self"
`,
        );

        const { exitCode } = runAvanti(config, tmpDir);
        expect(exitCode).toBe(0);
        expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toContain(
          'output.txt',
        );
      },
    );

    it('rejects "self" as a user-defined variable name', () => {
      const config = writeConfig(
        tmpDir,
        `variables:
  self: /some/path
files:
  ./output.txt:
    src:
      raw: "hello"
`,
      );

      const { exitCode, stderr } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(2);
      expect(stderr).toContain('"self" is reserved');
    });
  });

  describe('scaffold pattern — target used as source in same run', () => {
    it('first run: file-A gets default content and file-B includes it', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./file-a.txt:
    src:
      raw: DEFAULT CONTENT
    if:
      target_exists: true
      not: true
  ./file-b.txt:
    src:
      - path: ./file-a.txt
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'file-a.txt'), 'utf8')).toBe(
        'DEFAULT CONTENT',
      );
      expect(readFileSync(join(tmpDir, 'file-b.txt'), 'utf8')).toBe(
        'DEFAULT CONTENT',
      );
    });

    it('second run: file-A is untouched, file-B picks up user modifications', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./file-a.txt:
    src:
      raw: DEFAULT CONTENT
    if:
      target_exists: true
      not: true
  ./file-b.txt:
    src:
      - path: ./file-a.txt
`,
      );

      // Simulate user having modified file-A after the first run
      writeFileSync(join(tmpDir, 'file-a.txt'), 'CUSTOM USER CONTENT');

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      // file-A is untouched because target_exists: true condition is now false (not: true means skip)
      expect(readFileSync(join(tmpDir, 'file-a.txt'), 'utf8')).toBe(
        'CUSTOM USER CONTENT',
      );
      // file-B now uses the user's modified content
      expect(readFileSync(join(tmpDir, 'file-b.txt'), 'utf8')).toBe(
        'CUSTOM USER CONTENT',
      );
    });

    it('auto-reorders so file-A is processed before file-B even when defined after', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./file-b.txt:
    src:
      - path: ./file-a.txt
  ./file-a.txt:
    src:
      raw: REORDERED CONTENT
    if:
      target_exists: true
      not: true
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'file-a.txt'), 'utf8')).toBe(
        'REORDERED CONTENT',
      );
      expect(readFileSync(join(tmpDir, 'file-b.txt'), 'utf8')).toBe(
        'REORDERED CONTENT',
      );
    });

    it('detects a circular dependency and exits with error', () => {
      const config = writeConfig(
        tmpDir,
        `files:
  ./file-a.txt:
    src:
      - path: ./file-b.txt
  ./file-b.txt:
    src:
      - path: ./file-a.txt
`,
      );

      const { exitCode, stderr } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(2);
      expect(stderr).toContain('Circular dependency');
    });
  });

  describe('--verbose flag', () => {
    function runAvantiVerbose(
      configPath: string,
      workingDir: string,
    ): RunResult {
      const result = spawnSync(
        'bunx',
        [
          'tsx',
          CLI,
          '--verbose',
          '--config',
          configPath,
          '--working-dir',
          workingDir,
          'diff',
        ],
        {
          encoding: 'utf8',
          cwd: PROJECT_ROOT,
          env: { ...process.env, AVANTI_HISTORY_DIR: HISTORY_DIR },
        },
      );
      return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        exitCode: result.status ?? 2,
      };
    }

    it('prints [verbose] lines to stderr and not to stdout', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'verbose test content');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
`,
      );

      const { stdout, stderr } = runAvantiVerbose(config, tmpDir);

      expect(stderr).toContain('[verbose]');
      expect(stdout).not.toContain('[verbose]');
    });

    it('-v short form produces the same verbose output', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'verbose test content');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
`,
      );

      const result = spawnSync(
        'bunx',
        ['tsx', CLI, '-v', '--config', config, '--working-dir', tmpDir, 'diff'],
        {
          encoding: 'utf8',
          cwd: PROJECT_ROOT,
          env: { ...process.env, AVANTI_HISTORY_DIR: HISTORY_DIR },
        },
      );

      expect(result.stderr).toContain('[verbose]');
    });

    it('includes source path in verbose output for local sources', () => {
      const sourceFile = join(tmpDir, 'source.txt');
      writeFileSync(sourceFile, 'hello');

      const config = writeConfig(
        tmpDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
`,
      );

      const { stderr } = runAvantiVerbose(config, tmpDir);

      expect(stderr).toContain('fetching source:');
      expect(stderr).toContain('local: reading');
    });
  });

  describe('template processor', () => {
    it('renders a handlebars template with config variables', () => {
      const sourceFile = join(tmpDir, 'greeting.hbs');
      writeFileSync(sourceFile, 'Hello {{name}}!');

      const config = writeConfig(
        tmpDir,
        `variables:
  name: world
files:
  ./output.txt:
    src: ${sourceFile}
    template: handlebars
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'Hello world!',
      );
    });

    it('auto-detects engine from .hbs extension when template: true', () => {
      const sourceFile = join(tmpDir, 'greeting.hbs');
      writeFileSync(sourceFile, 'Hello {{name}}!');

      const config = writeConfig(
        tmpDir,
        `variables:
  name: world
files:
  ./output.txt:
    src: ${sourceFile}
    template: true
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'Hello world!',
      );
    });

    it('renders a nunjucks template (jinja2 alias) with config variables', () => {
      const sourceFile = join(tmpDir, 'greeting.njk');
      writeFileSync(sourceFile, '{{ greeting }} {{ name }}!');

      const config = writeConfig(
        tmpDir,
        `variables:
  greeting: Hi
  name: world
files:
  ./output.txt:
    src: ${sourceFile}
    template: jinja2
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'Hi world!',
      );
    });

    it('expands tilde in --working-dir to the home directory', () => {
      // Use a fake home dir inside tmpDir so we never touch the real home
      const fakeHome = join(tmpDir, 'fake-home');
      const workDir = join(fakeHome, 'project');
      mkdirSync(workDir, { recursive: true });

      const sourceFile = join(workDir, 'source.txt');
      writeFileSync(sourceFile, 'tilde expansion test');

      const config = writeConfig(
        workDir,
        `files:
  ./output.txt:
    src: ${sourceFile}
`,
      );

      let exitCode: number;
      try {
        execSync(
          `bunx tsx "${CLI}" --config "${config}" --working-dir "~/project" pull --yes`,
          {
            encoding: 'utf8',
            cwd: PROJECT_ROOT,
            env: {
              ...process.env,
              AVANTI_HISTORY_DIR: HISTORY_DIR,
              HOME: fakeHome,
              USERPROFILE: fakeHome,
            },
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        exitCode = 0;
      } catch (e: unknown) {
        const err = e as { status?: number };
        exitCode = err.status ?? 2;
      }

      expect(exitCode).toBe(0);
      expect(existsSync(join(workDir, 'output.txt'))).toBe(true);
      expect(readFileSync(join(workDir, 'output.txt'), 'utf8')).toBe(
        'tilde expansion test',
      );
    });

    it('applies replace rules to already-rendered template output', () => {
      const sourceFile = join(tmpDir, 'tmpl.hbs');
      writeFileSync(sourceFile, 'Hello {{name}}!');

      const config = writeConfig(
        tmpDir,
        `variables:
  name: world
files:
  ./output.txt:
    src: ${sourceFile}
    template: handlebars
    replace:
      - from: Hello
        to: Hi
`,
      );

      const { exitCode } = runAvanti(config, tmpDir);
      expect(exitCode).toBe(0);
      expect(readFileSync(join(tmpDir, 'output.txt'), 'utf8')).toBe(
        'Hi world!',
      );
    });
  });
});
